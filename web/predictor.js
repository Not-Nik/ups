// ============== Whose prediction ==============
// One choice for the whole tournament page: whose predictions are shown next to the real
// thing, the community's (null) or one person's. The standings' C column and the boxes
// under a bracket's matches both follow it, so picking a person in one place selects them
// in the other. It is ?predictor=<name>, left out for the community, and lives in
// state.predictor (app.js) as the name's stored spelling.
//
// Loaded after app.js and before the files that show a prediction (bracket-picks.js,
// standings.js), which each hold a dropdown from createPredictorPicker.

// Everyone who predicted a league group or picked a bracket of the tournament, into
// state.predictorNames (lowercased name -> stored spelling). A list that fails to load
// just adds nobody.
async function loadPredictorNames(id) {
    const [league, bracket] = await Promise.all([
        tryFetch(() => loadStandingPredictions(id)),
        tryFetch(() => loadBracketPredictions(id)),
    ]);
    state.predictorNames = new Map([...(league ?? []), ...(bracket ?? [])].map(p => [p.name.toLowerCase(), p.name]));
}

// The stored spelling of `name`, or null (the community) for a name that predicted
// nothing in this tournament.
const knownPredictorName = name =>
    name == null ? null : state.predictorNames?.get(name.toLowerCase()) ?? null;

// The predictor the URL asks for. Until the names have loaded it is taken as written, so
// nothing that syncs the URL in the meantime drops it.
const wantedPredictor = () => {
    const name = urlParams().get('predictor');
    return state.predictorNames ? knownPredictorName(name) : name;
};

// Load the names and settle state.predictor on a stored spelling (or the community).
async function settlePredictor(id) {
    await loadPredictorNames(id);
    const known = knownPredictorName(state.predictor);
    if (known === state.predictor) return;
    state.predictor = known;
    refreshPredictorViews();
}

// Both places that show a prediction; each is a no-op until its view has rendered.
function refreshPredictorViews() {
    refreshStandingsPredictor();
    refreshBracketPredictor();
}

// Choose whose predictions are shown. `record` works as in activateTab.
function setPredictor(name, record = 'push') {
    state.predictor = name ?? null;
    refreshPredictorViews();
    if (record) syncUrl(record === 'replace');
}

// ============== The dropdown ==============
// A button naming whose predictions are shown, over a menu of "Community" and the people
// who predicted here, behind a search box (every typed word, like the roster searches).
// Up and down walk the search box and the visible names, Enter in the box takes the first
// name left, Escape closes the menu back onto its button. Choosing an entry calls
// setPredictor. `label` is what the button says in front of the name ("C:").
function createPredictorPicker({label = ''} = {}) {
    const el = makeEl('div', {className: 'predictor-picker d-none'});
    el.innerHTML = `
        <button type="button" class="predictor-btn" aria-haspopup="menu" aria-expanded="false">
            ${label ? `<span class="predictor-label">${escapeHtml(label)}</span> ` : ''}<span class="predictor-name">Community</span><span class="predictor-label predictor-absent d-none"></span>
            <span class="predictor-caret" aria-hidden="true"></span>
        </button>
        <div class="user-dropdown predictor-menu d-none" role="menu">
            <input type="search" class="form-control form-control-sm predictor-search"
                   placeholder="Search" aria-label="Search predictors" autocomplete="off">
            <div class="predictor-list"></div>
            <div class="predictor-empty text-secondary small px-2 py-1 d-none">No one found</div>
        </div>`;
    const part = cls => el.querySelector(`.${cls}`);
    const [btn, menu, search, list] = ['predictor-btn', 'predictor-menu', 'predictor-search', 'predictor-list'].map(part);
    const visibleItems = () => [...list.querySelectorAll('.predictor-item:not(.d-none)')];

    // The search box keeps the names holding every typed word; the community always stays.
    const filter = () => {
        const terms = searchKey(search.value).split(/\s+/).filter(Boolean);
        let shown = 0;
        list.querySelectorAll('.predictor-item[data-key]').forEach(item => {
            const match = terms.every(t => item.dataset.key.includes(t));
            setHidden(item, !match);
            if (match) shown++;
        });
        setHidden(part('predictor-empty'), shown > 0);
    };
    const setOpen = open => {
        setPredictorMenuOpen(el, open);
        if (!open) return;
        search.value = '';
        filter();
        search.focus();
    };

    btn.addEventListener('click', () => setOpen(menu.classList.contains('d-none')));
    search.addEventListener('input', filter);
    el.addEventListener('keydown', e => {
        if (menu.classList.contains('d-none')) return;
        const stops = [search, ...visibleItems()];
        const at = stops.indexOf(document.activeElement);
        if (e.key === 'Escape') {
            setOpen(false);
            btn.focus();
        } else if (e.key === 'Enter' && e.target === search) {
            (visibleItems().find(item => item.dataset.key) ?? visibleItems()[0])?.click();
        } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && at >= 0) {
            stops[Math.min(Math.max(at + (e.key === 'ArrowDown' ? 1 : -1), 0), stops.length - 1)].focus();
        } else {
            return;
        }
        e.preventDefault();
    });

    // `names`: who predicted here. `shown`: whose predictions this place really shows, null
    // for the community's. Where a person is chosen who predicted nothing here, the button
    // still names them, followed by `absentText`. Hidden where nobody predicted.
    const render = ({names, shown, absentText = '', title = ''}) => {
        const absent = state.predictor != null && shown == null;
        setHidden(el, !names.length);
        part('predictor-name').textContent = state.predictor ?? 'Community';
        part('predictor-absent').textContent = absentText;
        setHidden(part('predictor-absent'), !absent);
        btn.title = title;
        const sorted = [...names].sort((a, b) => a.localeCompare(b, undefined, {sensitivity: 'base'}));
        list.replaceChildren(...[null, ...sorted].map(name => {
            const item = makeEl('button', {
                type: 'button',
                className: 'user-dropdown-item predictor-item',
                textContent: name ?? 'Community',
                dataset: name == null ? {} : {key: searchKey(name)},
            });
            item.setAttribute('role', 'menuitemradio');
            item.setAttribute('aria-checked', String(name === shown));
            if (name != null && name === myName) {
                item.append(makeEl('span', {className: 'leaderboard-you', textContent: 'You'}));
            }
            item.addEventListener('click', () => {
                setOpen(false);
                btn.focus();
                if (name !== state.predictor) setPredictor(name);
            });
            return item;
        }));
        filter();
    };

    return {el, render};
}

// Open or close a dropdown's menu (`picker` is its outermost element).
function setPredictorMenuOpen(picker, open) {
    setHidden(picker.querySelector('.predictor-menu'), !open);
    picker.querySelector('.predictor-btn').setAttribute('aria-expanded', String(open));
}

// A click anywhere else closes every open menu. One listener for all dropdowns, so the
// ones a re-render throws away leave nothing behind.
document.addEventListener('click', e => {
    document.querySelectorAll('.predictor-picker').forEach(picker => {
        if (!picker.contains(e.target) && !picker.querySelector('.predictor-menu').classList.contains('d-none')) {
            setPredictorMenuOpen(picker, false);
        }
    });
});
