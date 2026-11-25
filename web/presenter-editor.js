// Presenter mode's slide editor: the #presenter-modal dialog that builds the slide list and
// the highlighted names in presenterState (presenter.js), saved after every change.

const PRESENTER_NAME_LIMIT = 8;

// What the add form and the name search offer, from the loads the views share. Only the
// matches are needed; a failed optional load leaves its slide type with nothing to offer.
async function presenterEditorData(id) {
    const matchesLoad = loadMatches(id);
    const [matches, standingRows, leaderboard, predictions, standingPicks] = await Promise.all([
        matchesLoad,
        tryFetch(() => loadStandingsRows(id)),
        tryFetch(() => leaderboardData(id)),
        tryFetch(async () => {
            const all = await matchesLoad;
            return all.length ? api('/api/predictions', {method: 'POST', body: all.map(m => m.id)}) : [];
        }),
        tryFetch(() => loadStandingPredictions(id)),
    ]);
    return {
        matches,
        standingRows: standingRows ?? [],
        leaderboard,
        names: presenterNames(predictions ?? [], standingPicks ?? []),
    };
}

const presenterOptionsHTML = (options, selected) => options.map(({value, text}) =>
    `<option value="${escapeAttr(value)}"${value === selected ? ' selected' : ''}>${escapeHtml(text)}</option>`).join('');

const presenterSelectHTML = (id, label, options, selected) => `
    <label for="${id}" class="form-label small mb-1">${label}</label>
    <select id="${id}" class="form-select form-select-sm">${presenterOptionsHTML(options, selected)}</select>`;

// Every tab of a leaderboard panel, in the view's order; `stage` is null in the panel-wide
// All category.
function presenterLeaderboardTabs(data, panel) {
    if (!data.leaderboard) return [];
    const {matches, predictions, standingRows, standingPicks} = data.leaderboard;
    const categories = panel === 'league'
        ? leagueLeaderboardCategories(standingRows, standingPicks)
        : matchLeaderboardCategories(matches, predictions);
    return categories.flatMap((category, i) => category.tabs.map(tab =>
        ({type: 'leaderboard', panel, stage: i === 0 ? null : category.label, tab: tab.label})));
}

const presenterEditor = {
    data: null, // presenterEditorData's answer; null while it loads or after it failed
    failed: false,
    loadToken: 0,
    // The open add/edit form: the slide it edits (null for a new one), the chosen type and
    // each type's choices, so switching types keeps them. Null while the form is closed.
    draft: null,

    // Not before the tournament is known: its slides are stored under its id.
    open() {
        if (state.activeTournament == null) return;
        presenterState ??= loadPresenterState(sessionStorage, state.activeTournament);
        const modal = $('presenter-modal');
        this.data = null;
        this.failed = false;
        this.closeForm();
        $('presenter-name-search').value = '';
        this.closeNames();
        this.render();
        show(modal);
        openDialog(modal, () => this.close());
        focusables(modal)[0]?.focus();
        this.load();
    },

    close() {
        this.loadToken++;
        const modal = $('presenter-modal');
        hide(modal);
        closeDialog(modal);
        if (isVisible($('present-btn'))) $('present-btn').focus();
    },

    async load() {
        const token = ++this.loadToken;
        let data = null;
        try {
            data = await presenterEditorData(state.activeTournament);
        } catch {
            // Shown in the form and the search box below.
        }
        if (token !== this.loadToken) return;
        this.data = data;
        this.failed = !data;
        this.renderSearch();
        if (this.draft) this.renderFields();
    },

    render() {
        this.renderChips();
        this.renderSearch();
        this.renderSlides();
        if (this.draft) this.renderForm();
    },

    // ============== Highlighted users ==============
    renderChips() {
        $('presenter-chips').innerHTML = presenterState.highlight.map((name, i) => `
            <span class="presenter-chip">
                <span class="text-truncate">${escapeHtml(name)}</span>
                <button type="button" class="presenter-chip-remove" data-index="${i}"
                        aria-label="Remove ${escapeAttr(name)}" title="Remove">&times;</button>
            </span>`).join('');
    },

    renderSearch() {
        const search = $('presenter-name-search');
        search.disabled = !this.data;
        search.placeholder = this.data || this.failed ? 'Add a name…' : 'Loading…';
        if (!this.data) this.closeNames();
    },

    // The names left for the search box's words, as many as the list shows.
    nameMatches() {
        const {value} = $('presenter-name-search');
        return filterNames(this.data?.names ?? [], value, presenterState.highlight).slice(0, PRESENTER_NAME_LIMIT);
    },

    openNames() {
        const list = $('presenter-name-list');
        const names = this.nameMatches();
        list.replaceChildren(...names.map(name =>
            makeEl('button', {type: 'button', className: 'user-dropdown-item presenter-name-item', textContent: name})));
        if (!names.length) list.append(makeEl('div', {className: 'text-secondary small px-2 py-1', textContent: 'No one found'}));
        show(list);
    },

    closeNames() {
        hide($('presenter-name-list'));
    },

    namesOpen: () => !$('presenter-name-list').classList.contains('d-none'),

    addName(name) {
        if (!name || presenterState.highlight.includes(name)) return;
        presenterState.highlight.push(name);
        storePresenterState();
        this.renderChips();
        const search = $('presenter-name-search');
        search.value = '';
        this.closeNames();
        search.focus();
    },

    removeName(index) {
        presenterState.highlight.splice(index, 1);
        storePresenterState();
        this.renderChips();
        const next = $('presenter-chips').querySelectorAll('.presenter-chip-remove');
        (next[Math.min(index, next.length - 1)] ?? $('presenter-name-search')).focus();
        if (this.namesOpen()) this.openNames();
    },

    // ============== Slides ==============
    renderSlides() {
        const {slides} = presenterState;
        const button = (action, i, text, label) =>
            `<button type="button" class="btn btn-sm btn-outline-secondary" data-action="${action}" data-index="${i}"
                     aria-label="${label} ${i + 1}">${text}</button>`;
        $('presenter-slides').innerHTML = slides.length ? slides.map((slide, i) => `
            <li class="presenter-slide${slide === this.draft?.slide ? ' editing' : ''}" data-index="${i}">
                <button type="button" class="pick-handle" aria-label="Move slide ${i + 1}"
                        title="Drag, or use the arrow keys">&#8801;</button>
                <span class="presenter-slide-num">${i + 1}</span>
                <span class="presenter-slide-type">${escapeHtml(slideTypeLabel(slide))}</span>
                <span class="presenter-slide-label" title="${escapeAttr(slideLabel(slide))}">${escapeHtml(slideLabel(slide))}</span>
                <span class="presenter-slide-actions">
                    ${button('edit', i, 'Edit', 'Edit slide')}
                    ${button('remove', i, '&times;', 'Remove slide')}
                </span>
            </li>`).join('') : '<li class="presenter-slides-empty text-secondary small">No slides yet.</li>';
        $('presenter-start').disabled = !slides.length;
    },

    // After a drag or an arrow-key move (makePickable): the rows are already where they
    // belong, so put the slides in their order and renumber the rows in place. Rendering
    // the list again would drop the row under the pointer mid-drag.
    syncSlideOrder() {
        const rows = [...$('presenter-slides').querySelectorAll('.presenter-slide')];
        const {slides} = presenterState;
        slides.splice(0, slides.length, ...rows.map(row => slides[Number(row.dataset.index)]));
        rows.forEach((row, i) => {
            row.dataset.index = i;
            row.querySelector('.presenter-slide-num').textContent = i + 1;
            row.querySelector('.pick-handle').setAttribute('aria-label', `Move slide ${i + 1}`);
            row.querySelectorAll('[data-action]').forEach(btn => {
                btn.dataset.index = i;
                btn.setAttribute('aria-label', `${btn.dataset.action === 'edit' ? 'Edit' : 'Remove'} slide ${i + 1}`);
            });
        });
        storePresenterState();
    },

    // Focus the first of `actions` that row `index` has, else the Add button, or the open
    // form in its place.
    focusSlide(index, ...actions) {
        const target = actions.map(action => $('presenter-slides')
            .querySelector(`[data-action="${action}"][data-index="${index}"]`)).find(Boolean);
        (target ?? (this.draft ? $('presenter-form').querySelector('[data-type].active') : $('presenter-add-btn'))).focus();
    },

    slideAction(action, index) {
        const {slides} = presenterState;
        if (action === 'edit') {
            this.openForm(slides[index]);
            return;
        }
        const [removed] = slides.splice(index, 1);
        if (removed === this.draft?.slide) this.closeForm();
        storePresenterState();
        this.renderSlides();
        this.focusSlide(Math.min(index, slides.length - 1), 'remove');
    },

    // ============== Add / edit form ==============
    openForm(slide = null) {
        this.draft = {
            slide,
            type: slide?.type ?? 'matches',
            day: slide?.type === 'matches' ? slide.day : null,
            stage: slide?.type === 'matches' ? slide.stage : null,
            groups: slide?.type === 'matches' ? [...slide.groups] : null, // null: all of them
            table: slide?.type === 'standings' ? slide.table : null,
            panel: slide?.type === 'leaderboard' ? slide.panel : 'league',
            board: slide?.type === 'leaderboard' ? {stage: slide.stage, tab: slide.tab} : null,
        };
        hide($('presenter-add-btn'));
        show($('presenter-form'));
        $('presenter-form-submit').textContent = slide ? 'Save' : 'Add';
        this.renderForm();
        this.renderSlides();
        $('presenter-form').querySelector('[data-type].active').focus();
    },

    closeForm() {
        this.draft = null;
        hide($('presenter-form'));
        show($('presenter-add-btn'));
    },

    renderForm() {
        $('presenter-form').querySelectorAll('[data-type]').forEach(btn => {
            const active = btn.dataset.type === this.draft.type;
            btn.classList.toggle('active', active);
            btn.setAttribute('aria-pressed', String(active));
        });
        this.renderFields();
    },

    // The chosen type's fields, its choices first brought in line with what the data holds
    // (the open day by default, every group of a newly chosen league). Focus stays on the
    // field that had it.
    renderFields() {
        const fields = $('presenter-form-fields');
        const focused = fields.contains(document.activeElement) ? document.activeElement.id : null;
        if (this.data) {
            fields.innerHTML = this.fieldsHTML();
        } else {
            renderStatus(fields, this.failed
                ? {cls: 'text-danger', text: 'Failed to load the tournament. Close and reopen to try again.'}
                : {text: 'Loading…'}).classList.replace('py-5', 'py-3');
        }
        if (focused && $(focused)) $(focused).focus();
        this.updateSubmit();
    },

    fieldsHTML() {
        const draft = this.draft;
        if (draft.type === 'standings') {
            const tables = standingsStages(this.data.standingRows).flatMap(stage => stage.tables)
                .map(({param}) => ({value: param, text: slideLabel({type: 'standings', table: param})}));
            if (!tables.some(t => t.value === draft.table)) draft.table = tables[0]?.value ?? null;
            return tables.length ? presenterSelectHTML('presenter-table', 'Table', tables, draft.table)
                : '<p class="text-secondary small mb-0">No standings to show.</p>';
        }
        if (draft.type === 'leaderboard') {
            const tabs = presenterLeaderboardTabs(this.data, draft.panel);
            const at = Math.max(0, tabs.findIndex(t => t.stage === draft.board?.stage && t.tab === draft.board?.tab));
            draft.board = tabs[at] ?? null;
            const panels = [['league', 'League'], ['matches', 'Matches']].map(([panel, text]) =>
                `<button type="button" class="tab-btn btn category-btn${panel === draft.panel ? ' active' : ''}"
                         data-panel="${panel}" aria-pressed="${panel === draft.panel}">${text}</button>`).join('');
            const options = tabs.map((tab, i) => ({value: String(i), text: slideLabel(tab)}));
            return `<div class="d-flex flex-wrap mb-2" role="group" aria-label="Leaderboard">${panels}</div>
                ${tabs.length ? presenterSelectHTML('presenter-tab', 'Tab', options, String(at))
                    : '<p class="text-secondary small mb-0">No leaderboard to show.</p>'}`;
        }
        const {matches} = this.data;
        const days = presenterDays(matches);
        if (!days.some(d => d.day === draft.day)) {
            draft.day = (days.find(d => d.day === state.activeTab) ?? days[0])?.day ?? null;
        }
        if (!draft.day) return '<p class="text-secondary small mb-0">No league matches to show.</p>';
        const stages = presenterStages(matches, draft.day);
        if (!stages.includes(draft.stage)) {
            draft.stage = stages[0];
            draft.groups = null;
        }
        const groups = presenterGroups(matches, draft.day, draft.stage);
        draft.groups = draft.groups === null ? [...groups] : groups.filter(g => draft.groups.includes(g));
        const checks = groups.map((group, i) => `
            <div class="form-check form-check-inline">
                <input type="checkbox" id="presenter-group-${i}" class="form-check-input" data-group="${escapeAttr(group)}"${draft.groups.includes(group) ? ' checked' : ''}>
                <label for="presenter-group-${i}" class="form-check-label small">${escapeHtml(group)}</label>
            </div>`).join('');
        return `<div class="row g-2">
                <div class="col-sm-6">${presenterSelectHTML('presenter-day', 'Day',
                    days.map(d => ({value: d.day, text: d.label})), draft.day)}</div>
                <div class="col-sm-6">${presenterSelectHTML('presenter-stage', 'League',
                    stages.map(s => ({value: s, text: s})), draft.stage)}</div>
            </div>
            ${groups.length ? `<fieldset class="mt-2"><legend class="form-label small mb-1">Groups</legend>${checks}</fieldset>` : ''}`;
    },

    // The slide the form describes, null while it can't describe one (still loading,
    // nothing to choose, a league with groups but none checked).
    formSlide() {
        const draft = this.draft;
        if (!this.data || !draft) return null;
        if (draft.type === 'standings') return draft.table ? {type: 'standings', table: draft.table} : null;
        if (draft.type === 'leaderboard') return draft.board;
        if (!draft.day || !draft.stage) return null;
        const groups = presenterGroups(this.data.matches, draft.day, draft.stage);
        if (groups.length && !draft.groups.length) return null;
        return {type: 'matches', day: draft.day, stage: draft.stage, groups: groups.filter(g => draft.groups.includes(g))};
    },

    updateSubmit() {
        $('presenter-form-submit').disabled = !this.formSlide();
    },

    // A change in the form: the day and the league pick their defaults again below them.
    formChange(target) {
        const draft = this.draft;
        if (target.id === 'presenter-day') {
            draft.day = target.value;
            draft.stage = null;
        } else if (target.id === 'presenter-stage') {
            draft.stage = target.value;
            draft.groups = null;
        } else if (target.id === 'presenter-table') {
            draft.table = target.value;
        } else if (target.id === 'presenter-tab') {
            draft.board = presenterLeaderboardTabs(this.data, draft.panel)[Number(target.value)] ?? null;
        } else if (target.dataset.group !== undefined) {
            draft.groups = [...$('presenter-form-fields').querySelectorAll('[data-group]:checked')]
                .map(box => box.dataset.group);
            this.updateSubmit();
            return;
        }
        this.renderFields();
    },

    submit() {
        const slide = this.formSlide();
        if (!slide) return;
        const {slides} = presenterState;
        const at = slides.indexOf(this.draft.slide);
        if (at >= 0) slides[at] = slide;
        else slides.push(slide);
        storePresenterState();
        this.closeForm();
        this.renderSlides();
        if (at >= 0) this.focusSlide(at, 'edit');
        else $('presenter-add-btn').focus();
    },

    start() {
        if (!presenterState.slides.length) return;
        this.close();
        startPresentation(0);
    },
};

// Up and down walk the search box and the listed names, Enter in the box takes the first
// name, Escape closes the list but not the dialog.
function bindPresenterEditor() {
    const editor = presenterEditor;
    const search = $('presenter-name-search');
    const names = $('presenter-names');
    const list = $('presenter-name-list');
    onClick('present-btn', () => editor.open());
    onClick('presenter-close', () => editor.close());
    onClick('presenter-start', () => editor.start());
    onClick('presenter-add-btn', () => editor.openForm());
    onClick('presenter-form-cancel', () => {
        const editing = presenterState.slides.indexOf(editor.draft?.slide);
        editor.closeForm();
        editor.renderSlides();
        if (editing >= 0) editor.focusSlide(editing, 'edit');
        else $('presenter-add-btn').focus();
    });
    onClick('presenter-form-submit', () => editor.submit());
    $('presenter-form').addEventListener('change', e => editor.formChange(e.target));
    $('presenter-form').addEventListener('click', e => {
        const type = e.target.closest('[data-type]')?.dataset.type;
        const panel = e.target.closest('[data-panel]')?.dataset.panel;
        if (type && type !== editor.draft.type) {
            editor.draft.type = type;
            editor.renderForm();
        } else if (panel && panel !== editor.draft.panel) {
            editor.draft.panel = panel;
            editor.draft.board = null;
            editor.renderFields();
            $('presenter-form-fields').querySelector(`[data-panel="${panel}"]`).focus();
        }
    });
    $('presenter-slides').addEventListener('click', e => {
        const btn = e.target.closest('button[data-action]');
        if (btn) editor.slideAction(btn.dataset.action, Number(btn.dataset.index));
    });
    makePickable($('presenter-slides'), () => editor.syncSlideOrder(), {row: '.presenter-slide'});
    $('presenter-chips').addEventListener('click', e => {
        const btn = e.target.closest('.presenter-chip-remove');
        if (btn) editor.removeName(Number(btn.dataset.index));
    });

    search.addEventListener('input', () => {
        if (search.value.trim()) editor.openNames();
        else editor.closeNames();
    });
    // Keeps the focus in the box on a click, so the list doesn't close under the pointer.
    list.addEventListener('mousedown', e => e.preventDefault());
    list.addEventListener('click', e => {
        const item = e.target.closest('.presenter-name-item');
        if (item) editor.addName(item.textContent);
    });
    names.addEventListener('focusout', e => {
        if (!names.contains(e.relatedTarget)) editor.closeNames();
    });
    names.addEventListener('keydown', e => {
        const items = [...list.querySelectorAll('.presenter-name-item')];
        const stops = [search, ...items];
        const at = stops.indexOf(document.activeElement);
        if (e.key === 'Enter' && e.target === search) {
            if (search.value.trim()) editor.addName(editor.nameMatches()[0]);
        } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && at >= 0) {
            if (!editor.namesOpen()) {
                if (e.key === 'ArrowDown' && !search.disabled) editor.openNames();
            } else {
                stops[Math.min(Math.max(at + (e.key === 'ArrowDown' ? 1 : -1), 0), stops.length - 1)].focus();
            }
        } else {
            return;
        }
        e.preventDefault();
    });
    // Ahead of the dialog's own Escape (a capturing listener on document), so an open list
    // closes alone.
    window.addEventListener('keydown', e => {
        if (e.key !== 'Escape' || !editor.namesOpen() || !names.contains(e.target)) return;
        e.preventDefault();
        e.stopPropagation();
        editor.closeNames();
        search.focus();
    }, true);
}

document.addEventListener('DOMContentLoaded', bindPresenterEditor);
