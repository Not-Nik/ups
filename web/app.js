// $, makeEl, firstInt, the section/day ordering helpers, show/hide/setHidden,
// onClick/onEnter/shakeEl/withDisabled, getToken/saveToken, api(), tryFetch(),
// showToast() and theming all live in common.js; nameModal, loadCurrentUser and
// the header's login/user menu in auth.js. Both load before this script.

// ============== DOM helpers (app-only) ==============
const loadImage = src => new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
});

function groupBy(items, key) {
    const map = new Map();
    items.forEach((item, i) => {
        const k = key(item, i);
        if (!map.has(k)) map.set(k, []);
        map.get(k).push([item, i]);
    });
    return map;
}

// A card holding a `.data-table` whose headers sort it (the Leaderboard and Players
// views). `columns` is a list of {key, head, cls, title, asc, compare, cell}:
//   cell(row)      the cell's HTML (escape user strings), `row[key]` as text by default;
//   compare(a, b)  ascending order, `a[key] - b[key]` by default;
//   asc            whether the column's first click sorts ascending.
// Clicking a header sorts by it; clicking the sorted one again flips it. The sort is
// stable, so ties keep the order `rows` came in. It isn't kept in the URL.
// `sortKey` is the column sorted at first (ascending); a `sort` object ({key, asc}),
// shared between tables, overrides it and is updated by every click. Returns
// {card, trs, resort}, `trs` a Map from each row to its <tr>, `resort` re-applying `sort`.
function sortableTable(rows, columns, {sortKey = columns[0].key, sort = null, tableClass = '', bodyClass = ''} = {}) {
    const card = makeEl('div', {className: 'card'});
    card.insertAdjacentHTML('beforeend', `
        <div class="card-body ${bodyClass}">
            <table class="data-table ${tableClass}">
                <thead>
                    <tr>
                        ${columns.map(c => `
                            <th class="${c.cls ?? ''} sort-col-${c.key}"${c.title ? ` title="${escapeAttr(c.title)}"` : ''}>
                                <button class="sort-btn" data-key="${c.key}">${c.head}</button>
                            </th>`).join('')}
                    </tr>
                </thead>
                <tbody></tbody>
            </table>
        </div>`);
    const body = card.querySelector('tbody');
    const trs = new Map(rows.map(r => {
        const tr = makeEl('tr');
        tr.insertAdjacentHTML('beforeend', columns
            .map(c => `<td class="${c.cls ?? ''}">${c.cell ? c.cell(r) : escapeHtml(r[c.key] ?? '')}</td>`).join(''));
        return [r, tr];
    }));

    // A shared `sort` is how several tables keep one order: a table lacking its column
    // falls back to `sortKey` ascending, the choice left standing for the tables that have it.
    sort ??= {key: sortKey, asc: true};
    const current = () => {
        const col = columns.find(c => c.key === sort.key);
        return col ? {col, asc: sort.asc} : {col: columns.find(c => c.key === sortKey) ?? columns[0], asc: true};
    };
    const apply = () => {
        const {col, asc} = current();
        const compare = col.compare ?? ((a, b) => a[col.key] - b[col.key]);
        const sorted = [...rows].sort((a, b) => asc ? compare(a, b) : compare(b, a));
        body.replaceChildren(...sorted.map(r => trs.get(r)));
        card.querySelectorAll('.sort-btn').forEach(btn => {
            const th = btn.parentElement;
            if (btn.dataset.key === col.key) th.setAttribute('aria-sort', asc ? 'ascending' : 'descending');
            else th.removeAttribute('aria-sort');
        });
    };
    card.querySelectorAll('.sort-btn').forEach(btn => btn.addEventListener('click', () => {
        const col = columns.find(c => c.key === btn.dataset.key);
        const shown = current();
        sort.asc = shown.col === col ? !shown.asc : !!col.asc;
        sort.key = col.key;
        apply();
    }));
    apply();
    return {card, trs, resort: apply};
}

// ============== State ==============
const state = {
    activeTournament: null,
    activeView: null, // one of VIEWS: which header tab (and main panel) is open
    activeTab: null, // internal day key of the open tab (a round name or a bracketDayKey)
    tabs: [],        // the last render's tabs in display order, as {day, param, unfinished}
    categories: [],  // the last render's labelled tab groups, as {label, name, entries}
    invalidDays: new Set(), // days whose hidden cards hold invalid inputs; drives .invalid-day
    matches: [],
    brackets: [], // rendered bracket entries {stage, key, label, nodes, stage_id, open}
    // Whose predictions the standings' C column and the brackets' lower boxes show: a
    // name in its stored spelling, null for the community. See predictor.js.
    predictor: null,
    predictorNames: null, // lowercased name -> stored spelling; null until loaded
    scores: {},   // { index: [scoreA, scoreB] } — set only when both inputs are valid ints
    submitted: new Set(),
    pendingIndices() {
        return Object.keys(this.scores).map(Number).filter(i => !this.submitted.has(i));
    },
};

const findCard = index => document.querySelector(`.card[data-index="${index}"]`);

// ============== Location state ==============
// Where you are — the tournament and the open tab — lives in the query string, so a
// link reproduces the exact view and Back walks through it. Nothing about it is kept
// in localStorage; only the token and the theme are.

// URL form of a tab, assigned by renderTabs: a league day is its own name ("Day 5"), a
// bracket is "bracket:<stage>" (plus ":<group>" only where a stage holds several). A
// bracket's internal day key joins its parts on NUL and has no place in a URL. The param
// is only ever compared against the rendered tabs, so it must be stable, not reversible.
const tabParam = day => state.tabs.find(t => t.day === day)?.param ?? null;

// The current query, always re-read: it is the state, so nothing may cache it.
const urlParams = () => new URLSearchParams(location.search);

function syncUrl(replace = false) {
    const params = urlParams();
    const set = (key, value) => value == null ? params.delete(key) : params.set(key, value);
    set(TOURNAMENT_PARAM, state.activeTournament);
    set('view', state.activeView);
    set('tab', state.activeTab && tabParam(state.activeTab));
    set('table', activeStandingsTable());
    set('predictor', state.predictor);
    set('search', state.activeView === 'players' ? $('players-search').value || null : null);
    const query = params.toString();
    history[replace ? 'replaceState' : 'pushState'](null, '', query ? `?${query}` : location.pathname);
}

// Adopt whatever the URL says on back/forward. The tournament is fixed for the page's
// lifetime (switching one is a page load from the landing grid), so only the view, the
// tab, the standings table and the players search move.
function applyLocation() {
    setRosterSearch('players', urlParams().get('search') ?? '');
    activateView(wantedView(), null);
    // The predictor and the standings first: activateWantedTab replaces the URL from the
    // state, which would otherwise still hold the table and predictor being left.
    state.predictor = wantedPredictor();
    activateWantedStandingsTable();
    refreshPredictorViews();
    activateWantedTab();
}

// ============== Views ==============
// The Matches / Standings / Teams / Players / Leaderboard tabs. Each shows the main-area
// elements marked with its data-view-panel. The matches load with the page; every other
// view loads the first time it opens, through its loader (defined in standings.js,
// roster.js and leaderboard.js, loaded after this script, hence the arrows).
const VIEW_LOADERS = {
    matches: null,
    standings: id => loadStandings(id),
    teams: id => loadTeams(id),
    players: id => loadPlayers(id),
    leaderboard: id => loadLeaderboard(id),
};
const VIEWS = Object.keys(VIEW_LOADERS);

// Unknown or missing ?view= falls back to the matches.
const wantedView = () => {
    const view = urlParams().get('view');
    return VIEWS.includes(view) ? view : VIEWS[0];
};

// `record` works as in activateTab.
function activateView(view, record = 'push') {
    state.activeView = view;
    $('view-bar').querySelectorAll('.view-btn').forEach(btn => {
        const active = btn.dataset.view === view;
        btn.classList.toggle('active', active);
        if (active) btn.setAttribute('aria-current', 'page');
        else btn.removeAttribute('aria-current');
    });
    document.querySelectorAll('[data-view-panel]').forEach(el => {
        setHidden(el, el.dataset.viewPanel !== view);
    });
    VIEW_LOADERS[view]?.(state.activeTournament);
    if (record) syncUrl(record === 'replace');
}

// Where every team link leads: the Players view, searched for the team.
function openTeamPlayers(team) {
    setRosterSearch('players', team);
    activateView('players');
}

// ============== Tournament ==============
// The one the URL names, or undefined when it names none we know.
async function findTournament() {
    const tournaments = await api('/api/tournaments');
    const wanted = Number(urlParams().get(TOURNAMENT_PARAM));
    return tournaments.find(t => t.tournament_id === wanted);
}

async function loadTournament(id) {
    try {
        const matches = await loadMatches(id);
        const brackets = await loadBrackets(id);
        // The user's name before the brackets render: their own picks are found by it.
        if (getToken()) myName = (await tryFetch(loadMe))?.name ?? '';
        // Before the first render, whose syncUrl writes ?predictor= back from the state.
        await settlePredictor(id);
        await loadBracketPicks(id, brackets);
        renderGrid(matches, brackets);
        await loadPastPredictions();
        applyFinalScoreStates();
    } catch (err) {
        console.error(err);
        renderStatus($('grid'), {text: 'Failed to load matches. Please refresh.'});
    }
}

// ============== Predictions ==============
const isValidScore = v => /^\d+$/.test(v.trim());

const findInvalidInputs = () =>
    [...document.querySelectorAll('.card .score-input:not(:disabled)')]
        .filter(input => input.value.trim() && !isValidScore(input.value));

const predictionFor = (predicted, actual) =>
    predicted > actual ? {cls: 'prediction-high', sign: '>'}
        : predicted < actual ? {cls: 'prediction-low', sign: '<'}
            : {cls: 'prediction-exact', sign: '='};

const winnerColor = (a, b) => a > b ? 'text-success' : a < b ? 'text-danger' : '';

// "Submit Predictions" is there while something on the page is unsubmitted: match scores
// and, one per bracket stage, changed bracket picks (bracket-picks.js).
function updateSubmitAll() {
    const count = state.pendingIndices().length + pendingBracketStages().length;
    $('submit-all-count').textContent = count;
    setHidden($('submit-all-container'), count === 0);
    $('main').classList.toggle('pb-5', count > 0);
}

function updateCardState(card, index) {
    const values = [...card.querySelectorAll('.score-input')].map(i => i.value);
    if (values.every(isValidScore)) state.scores[index] = values.map(Number);
    else delete state.scores[index];
    updateSubmitAll();
}

// ============== Cards ==============
// The logged-in user's name, so their row in a prediction panel can be marked "You".
// Loaded once by loadPastPredictions, through the same cached loader as the header.
let myName = '';

const youRowHTML = p => predictionRowHTML(p, ' : ', ' : ', {you: myName});

// A percentage prediction, with the row itself as the bar. Its background is split at
// team A's share (`--share`), team A on the left, and the bigger share is tinted in the
// accent color (neither at 50:50). Team B's chance sits at the right end; team A's at
// the right end of its own part of the bar, or right after the name where the name
// needs more room than that.
const percentRowHTML = p => {
    const fav = p.score_a > p.score_b ? ' chance-fav-a' : p.score_b > p.score_a ? ' chance-fav-b' : '';
    return `
  <div class="chance-row${fav}" style="--share: ${escapeAttr(String(p.score_a))}%" title="${escapeAttr(predictionText(p, ' : '))}">
    <span class="chance-a">
      <span class="small text-truncate">${escapeHtml(p.name)}</span>
      <span class="chance-num small fw-semibold">${escapeHtml(String(p.score_a))}%</span>
    </span>
    <span class="chance-b chance-num small fw-semibold">${escapeHtml(String(p.score_b))}%</span>
  </div>`;
};

const statusMsg = (cls, text) => `<p class="${cls} small text-center my-2">${escapeHtml(text)}</p>`;

const setPanelHTML = (panel, html) => {
    const inner = panel.querySelector('.predictions-inner');
    inner.replaceChildren();
    inner.insertAdjacentHTML('beforeend', html);
};

const setPanelStatus = (panel, cls, text) => setPanelHTML(panel, statusMsg(cls, text));

const winnerSign = p => Math.sign(p.score_a - p.score_b);

// With a final score: predictions that picked the winner correctly come first,
// then incorrect — each group sorted by closeness. Without a score: A-wins on
// top, then draws, then B-wins, by how strongly each side is favoured.
// Percentage predictions (60:40) are sorted as a list of their own; they can't be
// measured against a map score, so "closeness" is the chance they gave the winner.
function sortPredictions(predictions, match) {
    const hasFinal = match.score_a != null && match.score_b != null;
    const byScore = (a, b) => (a.score_a - b.score_a) || (a.score_b - b.score_b);
    const byName = (a, b) => a.name.localeCompare(b.name, undefined, {sensitivity: 'base'});
    if (hasFinal) {
        const target = winnerSign(match);
        const wrong = p => winnerSign(p) === target ? 0 : 1;
        const dist = p => isPercentPrediction(p)
            ? -target * (p.score_a - p.score_b)
            : Math.abs(p.score_a - match.score_a) + Math.abs(p.score_b - match.score_b);
        return [...predictions].sort((a, b) =>
            (wrong(a) - wrong(b)) || (dist(a) - dist(b)) || byScore(a, b) || byName(a, b)
        );
    }
    return [...predictions].sort((a, b) =>
        (winnerSign(b) - winnerSign(a))
        || ((a.score_b - a.score_a) - (b.score_b - b.score_a))
        || byScore(a, b)
        || byName(a, b)
    );
}

// One sorted list of rows, with a line where the right picks end (final score) or
// where team B's backers start (no score yet).
function predictionRowsHTML(predictions, match, rowHTML) {
    const sorted = sortPredictions(predictions, match);
    const hasFinal = match.score_a != null && match.score_b != null;
    const splitAt = hasFinal
        ? sorted.findIndex(p => winnerSign(p) !== winnerSign(match))
        : sorted.findIndex(p => p.score_b > p.score_a);
    return sorted.map((p, i) => {
        const divider = i === splitAt && i > 0 ? '<hr class="prediction-divider">' : '';
        return divider + rowHTML(p);
    }).join('');
}

// Score predictions first, then the percentage ones under a "Win chance" heading.
const renderPanelPredictions = (panel, match, predictions) => {
    if (!predictions.length) return setPanelStatus(panel, 'text-secondary', 'No predictions yet.');
    const scores = predictions.filter(p => !isPercentPrediction(p));
    const chances = predictions.filter(isPercentPrediction);
    let html = predictionRowsHTML(scores, match, youRowHTML);
    if (chances.length) {
        html += `<div class="chance-heading text-secondary small${scores.length ? ' chance-heading-after' : ''}">Win chance</div>`
            + predictionRowsHTML(chances, match, percentRowHTML);
    }
    setPanelHTML(panel, html);
};

const loadMatchPredictions = id =>
    cachedLoad(`predictions:${id}`, () => api(`/api/predictions/${id}`));

// Whether to render into a panel: it may have been collapsed, or its card
// replaced by a re-render, while the request was in flight.
const panelStillOpen = panel => panel.isConnected && panel.classList.contains('open');

async function togglePredictions(match, panel, btn) {
    const opening = !panel.classList.contains('open');
    [panel, btn].forEach(el => el.classList.toggle('open', opening));
    if (!opening) return;

    setPanelStatus(panel, 'text-secondary', 'Loading…');
    try {
        const predictions = await loadMatchPredictions(match.id);
        if (panelStillOpen(panel)) renderPanelPredictions(panel, match, predictions);
    } catch {
        if (panelStillOpen(panel)) setPanelStatus(panel, 'text-danger', 'Failed to load.');
    }
}

const teamRowHTML = ({name, logo, score, other, color, side}) => `
  <div class="team-row${side === 1 ? ' mt-1' : ''}">
    ${logo ? `<img src="${escapeAttr(proxied(logo))}" class="team-logo" alt="">` : ''}
    <span class="team-name fw-semibold small ${color}">${teamLinkHTML(state.activeTournament, name)}</span>
    <input type="text" class="form-control score-input" data-side="${side}" inputmode="numeric" placeholder="0"
           aria-label="Predicted score for ${escapeAttr(name)}">
    ${score != null ? `<span class="actual-score small ${color || 'text-secondary'}">${escapeHtml(scoreText(score, other))}</span>` : ''}
  </div>`;

function createCard(match, index, day) {
    const card = makeEl('div', {className: 'card', dataset: {index, day}});
    const hasFinal = match.score_a != null && match.score_b != null;

    const rows = SIDES.map((k, side) => teamRowHTML({
        name: match[`team_${k}`],
        logo: match[`logo_${k}`],
        score: match[`score_${k}`],
        other: match[`score_${OTHER_SIDE[k]}`],
        color: hasFinal ? winnerColor(match[`score_${k}`], match[`score_${OTHER_SIDE[k]}`]) : '',
        side,
    }));

    card.innerHTML = `
      <div class="card-body">
        <div class="score-box">${rows.join('')}</div>
        <div class="toggle-row">
          <button class="toggle-btn" aria-label="Show predictions"></button>
        </div>
        <div class="predictions-panel"><div class="predictions-inner"></div></div>
      </div>`;

    const toggleBtn = card.querySelector('.toggle-btn');
    const panel = card.querySelector('.predictions-panel');
    toggleBtn.addEventListener('click', () => {
        togglePredictions(match, panel, toggleBtn);
        refreshExpandIcons();
    });
    card.querySelectorAll('.score-input').forEach(input =>
        input.addEventListener('input', () => {
            input.classList.remove('invalid');
            updateCardState(card, index);
        })
    );
    return card;
}

const EDIT_ICON_HTML = `
    <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 16 16" fill="currentColor"
         aria-hidden="true">
        <path d="M12.146.146a.5.5 0 0 1 .708 0l3 3a.5.5 0 0 1 0 .708l-10 10a.5.5 0 0 1-.168.11l-5 2a.5.5 0 0 1-.65-.65l2-5a.5.5 0 0 1 .11-.168l10-10zM11.207 2.5 13.5 4.793 14.793 3.5 12.5 1.207 11.207 2.5zm1.586 3L10.5 3.207 4 9.707V10h.5a.5.5 0 0 1 .5.5v.5h.5a.5.5 0 0 1 .5.5v.5h.293l6.5-6.5zm-9.761 5.175-.106.106-1.528 3.821 3.821-1.528.106-.106A.5.5 0 0 1 5 12.5V12h-.5a.5.5 0 0 1-.5-.5V11h-.5a.5.5 0 0 1-.468-.325z"/>
    </svg>`;

const setScoresDisabled = (card, disabled) =>
    card.querySelectorAll('.score-input').forEach(input => {
        input.disabled = disabled;
    });

function markSubmitted(index) {
    state.submitted.add(index);
    delete state.scores[index];

    const card = findCard(index);
    if (!card) return;

    setScoresDisabled(card, true);
    if (!card.querySelector('.submitted-badge')) {
        card.querySelector('.toggle-btn').after(makeEl('span', {
            className: 'submitted-badge text-success small',
            textContent: '✓',
        }));
    }
    // Edit affordance only makes sense before the match is decided.
    if (!card.querySelector('.pred-sign') && !card.querySelector('.edit-overlay')) {
        const editBtn = makeEl('button', {
            className: 'edit-overlay d-flex align-items-center justify-content-center border-0 p-0 lh-1',
            type: 'button',
            title: 'Edit prediction',
            ariaLabel: 'Edit prediction',
            innerHTML: EDIT_ICON_HTML,
        });
        editBtn.addEventListener('click', () => unlockPrediction(index));
        card.querySelector('.score-box').append(editBtn);
    }
    updateSubmitAll();
}

function unlockPrediction(index) {
    state.submitted.delete(index);
    const card = findCard(index);
    if (!card) return;
    setScoresDisabled(card, false);
    card.querySelector('.submitted-badge')?.remove();
    card.querySelector('.edit-overlay')?.remove();
    updateCardState(card, index);
    // The edit button is gone; land focus on a field the user can now type into.
    card.querySelector('.score-input')?.focus();
}

// Section helpers (sectionKey, sectionTitle, dayOf, sectionOrder, compareDays) live in common.js.

// ============== Tabs ==============
// `record` says what the URL should do about it: 'push' for a click (Back returns to
// the previous tab), 'replace' when we only settle on a default, null when the URL
// already says this (back/forward).
function activateTab(day, record = 'push') {
    state.activeTab = day;
    state.invalidDays.delete(day);
    renderCategoryTabs();
    refreshTabStates();
    $('grid').querySelectorAll('[data-day]').forEach(el => {
        setHidden(el, el.dataset.day !== day);
    });
    refreshExpandIcons();
    if (record) syncUrl(record === 'replace');
}

// The bar is two lines: a button per category on top (plus tabs that have none), and
// the open tab's category's tabs below.
const categoryIndexOf = day => state.categories.findIndex(g => g.entries.some(e => e.day === day));

function renderCategoryTabs() {
    const row = $('category-tabs');
    row.replaceChildren();
    const g = state.categories[categoryIndexOf(state.activeTab)];
    // A category holding a single bracket tab is fully carried by its own button.
    if (!g || (g.bracket && g.entries.length === 1)) {
        hide(row);
        return;
    }
    show(row);
    g.entries.forEach(e => appendTabBtn(row, e));
}

// Clicking a category opens its first tab, unless one of its tabs is already open.
function selectCategory(group) {
    if (group.entries.some(e => e.day === state.activeTab)) return;
    activateTab(group.entries[0].day);
}

// Re-apply .active, .invalid-day and aria-selected across both lines after a re-render.
function refreshTabStates() {
    const i = categoryIndexOf(state.activeTab);
    $('tab-categories').querySelectorAll('.category-btn').forEach((btn, k) => {
        const active = k === i;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-selected', String(active));
        btn.classList.toggle('invalid-day', state.categories[k].entries.some(e => state.invalidDays.has(e.day)));
    });
    $('tabs-bar').querySelectorAll('.tab-btn[data-day]').forEach(btn => {
        const active = btn.dataset.day === state.activeTab;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-selected', String(active));
        btn.classList.toggle('invalid-day', state.invalidDays.has(btn.dataset.day));
    });
}

// A tab button for an entry {day, text}, wired to activateTab.
function appendTabBtn(row, e) {
    const btn = makeEl('button', {
        className: 'tab-btn btn', textContent: e.text, dataset: {day: e.day},
    });
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', 'false');
    btn.addEventListener('click', () => activateTab(e.day));
    row.appendChild(btn);
    return btn;
}

// The button standing in for a day: its own tab where one is rendered, else the
// category button holding it.
function tabButtonFor(day) {
    const i = categoryIndexOf(day);
    return $('tabs-bar').querySelector(`.tab-btn[data-day="${CSS.escape(day)}"]`)
        ?? (i >= 0 ? $('tab-categories').querySelectorAll('.category-btn')[i] : null);
}

// Open the tab the URL asks for; failing that the first one still missing a result,
// else the last. Normalises the URL, which may have named a tab this tournament
// doesn't have.
function activateWantedTab() {
    const wanted = urlParams().get('tab');
    const tab = state.tabs.find(t => t.param === wanted)
        ?? state.tabs.find(t => t.unfinished)
        ?? state.tabs.at(-1);
    activateTab(tab?.day ?? null, 'replace');
}

const visibleToggleBtns = () =>
    [...document.querySelectorAll('.card:not(.d-none) .toggle-btn')];

const sectionToggleBtns = sec =>
    [...$('grid').querySelectorAll(
        `.card[data-section="${CSS.escape(sec)}"]:not(.d-none) .toggle-btn`
    )];

function toggleBtnsToTargets(btns, opening) {
    return btns
        .filter(btn => btn.classList.contains('open') !== opening)
        .map(btn => {
            const card = btn.closest('.card');
            return {
                btn,
                panel: card.querySelector('.predictions-panel'),
                match: state.matches[+card.dataset.index],
            };
        });
}

function togglePredictionsForBtns(btns) {
    if (!btns.length) return;
    const opening = btns.some(btn => !btn.classList.contains('open'));
    const targets = toggleBtnsToTargets(btns, opening);
    if (opening) openAllPredictions(targets);
    else targets.forEach(({btn, panel}) => [btn, panel].forEach(el => el.classList.remove('open')));
    refreshExpandIcons();
}

function toggleAllPredictions() {
    togglePredictionsForBtns(visibleToggleBtns());
}

function toggleSectionPredictions(sec) {
    togglePredictionsForBtns(sectionToggleBtns(sec));
}

async function openAllPredictions(targets) {
    if (!targets.length) return;
    targets.forEach(({btn, panel}) => {
        [btn, panel].forEach(el => el.classList.add('open'));
        setPanelStatus(panel, 'text-secondary', 'Loading…');
    });
    // The panels read the same predictions:<id> cache togglePredictions uses; one
    // batched POST feeds all the misses, and only the first cachedLoad call starts it.
    let batch;
    const loadBatch = () => batch ??= api('/api/predictions', {method: 'POST', body: targets.map(t => t.match.id)});
    const loads = targets.map(({match}) => cachedLoad(`predictions:${match.id}`,
        () => loadBatch().then(all => all.filter(p => p.id === match.id))));
    const results = await Promise.allSettled(loads);
    results.forEach((r, i) => {
        const {panel, match} = targets[i];
        if (!panelStillOpen(panel)) return;
        if (r.status === 'fulfilled') renderPanelPredictions(panel, match, r.value);
        else setPanelStatus(panel, 'text-danger', 'Failed to load.');
    });
}

function updateExpandAllIcon() {
    const btns = visibleToggleBtns();
    const allOpen = btns.length > 0 && btns.every(btn => btn.classList.contains('open'));
    $('expand-all-btn').classList.toggle('open', allOpen);
}

function updateSectionExpandIcons() {
    $('grid').querySelectorAll('.section-header').forEach(header => {
        const btn = header.querySelector('.section-expand-btn');
        if (!btn) return;
        const cardBtns = sectionToggleBtns(header.dataset.section);
        const allOpen = cardBtns.length > 0 && cardBtns.every(b => b.classList.contains('open'));
        btn.classList.toggle('open', allOpen);
    });
}

function refreshExpandIcons() {
    updateExpandAllIcon();
    updateSectionExpandIcons();
}

function createSectionHeader(key, day) {
    const header = makeEl('div', {
        className: 'section-header',
        dataset: {day, section: key},
    });
    header.insertAdjacentHTML('beforeend', `
        <span class="section-title">${escapeHtml(sectionTitle(key))}</span>
        <button class="section-expand-btn btn btn-sm btn-outline-secondary flex-shrink-0"
                aria-label="Show or hide all predictions in this section"
                title="Show or hide all predictions in this section">
            <span class="chevron-icon">
                <span class="chevron-arrow"></span>
                <span class="chevron-arrow"></span>
            </span>
        </button>`);
    header.querySelector('.section-expand-btn').addEventListener('click', () => toggleSectionPredictions(key));
    return header;
}

// Render the two-line tab bar — a category button per labelled group (league
// day-prefixes and bracket stages alike) on top, the open category's tabs below —
// and return all tabs in display order (each {day, param, unfinished}) so the
// caller can pick a default.
function renderTabs(days, brackets, matches) {
    // A day tab is unfinished only because of the matches it actually shows — bracket
    // matches are drawn as brackets (and some carry "Day N" round names), so exclude
    // them here just like the day grid does.
    const dayUnfinished = day => matches.some(m =>
        !BRACKET_STAGE_TYPES.has(m.stage_type) && dayKey(m) === day
        && (m.score_a == null || m.score_b == null));
    // A stage with days of its own (a wildcard round robin) is one category, named
    // after the stage, its buttons carrying the round names.
    const ownDays = new Map();
    days.forEach(day => {
        const [stage, round] = dayParts(day);
        if (stage != null) pushTo(ownDays, stage, {day, round});
    });
    const ownDayGroups = [...ownDays].map(([stage, list]) => ({
        name: stage,
        label: stage,
        entries: list.map(({day, round}) => ({
            day, param: `${stage}:${round}`, text: round, unfinished: dayUnfinished(day),
        })),
    }));
    // League days grouped by their non-digit prefix (e.g. "Day"). When every day in a
    // group has a suffix, the prefix is its category and the buttons carry bare
    // suffixes; otherwise the group has no category and the buttons carry the full name.
    const sharedDays = days.filter(day => dayParts(day)[0] == null);
    const leagueGroups = [...groupBy(sharedDays, letters)].map(([prefix, group]) => {
        const items = group.map(([day]) => ({day, suffix: day.slice(prefix.length).trim()}));
        const labelled = prefix && items.every(i => i.suffix);
        return {
            name: labelled ? prefix : (items[0]?.day ?? prefix),
            label: labelled ? prefix : '',
            entries: items.map(i => ({
                day: i.day, param: i.day, text: labelled ? i.suffix : i.day, unfinished: dayUnfinished(i.day),
            })),
        };
    });
    // Bracket stages, one category each. A bracket is "unfinished" while it has a known
    // matchup that hasn't been played (a predictable node without a score).
    const bracketUnfinished = b => b.nodes.some(n => n.match_id != null && n.score_a == null);
    const byStage = new Map();
    brackets.forEach(b => pushTo(byStage, b.stage, b));
    const bracketGroups = [...byStage].map(([stage, list]) => ({
        name: stage,
        label: stage,
        bracket: true,
        entries: list.map(b => ({
            day: bracketDayKey(b.stage, b.key),
            param: bracketTabParam(b, brackets),
            text: b.label,
            unfinished: bracketUnfinished(b),
        })),
    }));

    const bar = $('tabs-bar');
    bar.innerHTML = '';
    // Categories (labelled groups) get a top-line button each; groups without a label
    // (a lone tab like "Seedingwoche") have no category, so their tabs sit in the top
    // line next to the category buttons.
    const groups = [...leagueGroups, ...ownDayGroups, ...bracketGroups]
        .sort((a, b) => a.name.localeCompare(b.name));
    const categories = groups.filter(g => g.label);
    const loose = groups.filter(g => !g.label).flatMap(g => g.entries);
    state.categories = categories;

    const top = makeEl('div', {id: 'tab-categories', className: 'd-flex flex-wrap'});
    top.setAttribute('role', 'tablist');
    categories.forEach(g => {
        const btn = makeEl('button', {
            className: 'tab-btn btn category-btn', textContent: g.label,
        });
        btn.setAttribute('role', 'tab');
        btn.setAttribute('aria-selected', 'false');
        btn.addEventListener('click', () => selectCategory(g));
        top.appendChild(btn);
    });
    loose.forEach(e => appendTabBtn(top, e));
    bar.appendChild(top);
    const sub = makeEl('div', {id: 'category-tabs', className: 'd-flex flex-wrap d-none'});
    sub.setAttribute('role', 'tablist');
    bar.appendChild(sub);

    return [...categories.flatMap(g => g.entries), ...loose];
}

// ============== Grid render ==============
function renderGrid(matches, brackets = []) {
    state.matches = matches;
    state.brackets = brackets;
    const grid = $('grid');
    grid.innerHTML = '';

    // Bracket-format stages are drawn as brackets (see bracket.js), not in the
    // day-grid, so leave their sections out here.
    const groups = groupBy(matches, sectionKey);
    const isBracketKey = key => BRACKET_STAGE_TYPES.has(groups.get(key)[0]?.[0]?.stage_type);
    const sortedSections = [...groups.keys()].sort(sectionOrder).filter(key => !isBracketKey(key));
    const days = [...new Set(sortedSections.map(dayOf))].sort(compareDays);

    sortedSections.forEach((key, si) => {
        const day = dayOf(key);
        const prevDay = si > 0 ? dayOf(sortedSections[si - 1]) : null;

        if (si > 0 && prevDay === day) {
            grid.appendChild(makeEl('div', {className: 'section-divider', dataset: {day}}));
        }
        if (sectionTitle(key)) {
            grid.appendChild(createSectionHeader(key, day));
        }
        groups.get(key).forEach(([match, i]) => {
            const card = createCard(match, i, day);
            card.dataset.section = key;
            grid.appendChild(card);
        });
    });

    // One block per bracket; its tab is added by renderTabs alongside the league days.
    brackets.forEach(b => grid.appendChild(renderBracketBlock(b)));

    // Tabs for league days and brackets together, sorted by group name; which one opens
    // is up to the URL (see activateWantedTab).
    state.tabs = renderTabs(days, brackets, matches);
    activateWantedTab();
}

// ============== Image dialog ==============
const activeDay = () => state.activeTab;

const sectionsForDay = day => {
    const set = new Set();
    state.matches.forEach(m => {
        if (dayKey(m) === day) set.add(sectionKey(m));
    });
    return [...set].sort(sectionOrder);
};

const userHasPredictionInSection = key =>
    state.matches.some((m, i) =>
        sectionKey(m) === key && (i in state.scores || state.submitted.has(i))
    );

// The bracket shown on the active tab, if any (its day key is a bracketDayKey).
const activeBracket = () =>
    (state.brackets ?? []).find(b => bracketDayKey(b.stage, b.key) === activeDay());

// Toggle options for the image dialog. On a bracket tab the options are the bracket's
// branches (Winners/Losers Bracket, full names) so each can be toggled even when a stage
// keeps both in one group; on a league day they're the day's sections. Each is
// {value, label, checked} — value is what the export hide logic keys on.
const imageSectionItems = () => {
    const bracket = activeBracket();
    if (bracket) {
        const branches = [...new Set(bracket.nodes.map(n => n.branch ?? ''))].sort((a, b) => branchRank(a) - branchRank(b));
        const single = branches.length <= 1;
        return branches.map(b => ({
            value: b,
            label: !single && BRANCH_LABEL[b]
                ? BRANCH_LABEL[b]
                : bracket.nodes.find(n => (n.branch ?? '') === b).group_name,
            checked: true,
        }));
    }
    const sections = sectionsForDay(activeDay());
    const withPredictions = sections.filter(userHasPredictionInSection);
    const pre = new Set(withPredictions.length ? withPredictions : sections);
    return sections.map(key => ({value: key, label: sectionTitle(key), checked: pre.has(key)}));
};

const imageDialog = {
    _restore: null,
    open() {
        const list = $('image-section-list');
        list.replaceChildren();
        imageSectionItems().forEach((item, i) => {
            const id = `image-section-${i}`;
            list.insertAdjacentHTML('beforeend', `
                <div class="form-check">
                    <input type="checkbox" id="${escapeAttr(id)}" class="form-check-input" data-section="${escapeAttr(item.value)}"${item.checked ? ' checked' : ''}>
                    <label for="${escapeAttr(id)}" class="form-check-label small">${escapeHtml(item.label)}</label>
                </div>`);
        });

        $('image-include-predictions').checked = true;
        this.updateSaveEnabled();
        this._restore = document.activeElement;
        show($('image-modal'));
        openDialog($('image-modal'), () => this.close());
        focusables($('image-modal'))[0]?.focus();
    },

    close() {
        hide($('image-modal'));
        closeDialog($('image-modal'));
        if (isVisible(this._restore)) this._restore.focus();
        this._restore = null;
    },

    updateSaveEnabled() {
        const any = !!$('image-section-list').querySelector('input[type="checkbox"]:checked');
        $('image-modal-save').disabled = !any;
    },

    readOptions() {
        const sections = new Set();
        $('image-section-list').querySelectorAll('input[type="checkbox"]:checked')
            .forEach(cb => sections.add(cb.dataset.section));
        return {
            sections,
            includePredictions: $('image-include-predictions').checked,
        };
    },
};

// ============== Submission ==============
// `body` is the /api/submit body without the name: {predictions} and/or {standings}.
async function postSubmission(body, name = null) {
    const data = await api('/api/submit', {method: 'POST', body: getToken() ? body : {...body, name}});
    if (data.token) {
        saveToken(data.token);
        loadCurrentUser();
    }
    return !!data.token;
}

const failSubmission = () => showToast('Submission failed. Please try again.');

// Submit, asking a logged-out user for a name first (and again while it's taken).
// Resolves true once stored; false when cancelled or failed, after telling the user.
async function submitWithName(body) {
    if (getToken()) {
        try {
            await postSubmission(body);
            return true;
        } catch (e) {
            if (!e.rateLimited) failSubmission();
            return false;
        }
    }

    let name = await nameModal.prompt();
    while (name) {
        try {
            const isNew = await postSubmission(body, name);
            if (isNew) await nameModal.promptPassword(name);
            nameModal.closeUnlessPending();
            return true;
        } catch (e) {
            if (e.rateLimited) {
                nameModal.closeUnlessPending();
                return false;
            }
            if (e.code !== 'AccountExists') {
                nameModal.closeUnlessPending();
                failSubmission();
                return false;
            }
            name = await nameModal.prompt('That name is already taken. Please choose another.');
        }
    }
    return false;
}

async function doSubmit(indices) {
    const predictions = indices.map(i => {
        const [score_a, score_b] = state.scores[i];
        return {id: state.matches[i].id, score_a, score_b};
    });
    // Changed bracket picks go out in the same request.
    const brackets = await bracketSubmission();
    if (!brackets || !(predictions.length || brackets.length)) return;
    const body = {};
    if (predictions.length) body.predictions = predictions;
    if (brackets.length) body.brackets = brackets;
    if (await submitWithName(body)) {
        predictions.forEach(p => invalidateLoad(`predictions:${p.id}`));
        indices.forEach(markSubmitted);
        if (brackets.length) await bracketsSubmitted(brackets);
    }
}

// ============== Past predictions / finished matches ==============
const predSignHTML = ({cls, sign}) => `<span class="pred-sign small ${cls}">${sign}</span>`;

function applyPastPrediction(p) {
    const index = state.matches.findIndex(m => m.id === p.id);
    if (index === -1) return;
    const card = findCard(index);
    if (!card) return;

    const match = state.matches[index];
    const hasFinal = match.score_a != null && match.score_b != null;
    // A forfeit (FF:W) has no map score to be above or below.
    const forfeit = match.score_a < 0 || match.score_b < 0;

    [...card.querySelectorAll('.score-input')].forEach((input, i) => {
        const k = SIDES[i];
        input.value = p[`score_${k}`];
        if (hasFinal && !forfeit) {
            const pred = predictionFor(p[`score_${k}`], match[`score_${k}`]);
            input.classList.add(pred.cls);
            input.insertAdjacentHTML('afterend', predSignHTML(pred));
        }
    });
    markSubmitted(index);
}

async function loadPastPredictions() {
    if (!getToken()) return;
    const [me, predictions] = await Promise.all([
        tryFetch(loadMe),
        tryFetch(loadMyPredictions),
    ]);
    if (me) myName = me.name;
    predictions?.matches.forEach(applyPastPrediction);
}

function applyFinalScoreStates() {
    state.matches.forEach((match, index) => {
        if (match.score_a == null || match.score_b == null) return;
        if (state.submitted.has(index)) return;
        findCard(index)?.querySelectorAll('.score-input').forEach(el => el.remove());
    });
}

// ============== Save as image ==============
function collectImageHides({sections, includePredictions}) {
    const toHide = [];
    let sectionEls = [], keep = false, anyKept = false;
    const flush = () => {
        if (!sectionEls.length) return;
        if (keep) {
            // Drop the divider that would lead the very first kept section.
            if (!anyKept) {
                while (sectionEls.length && sectionEls[0].classList.contains('section-divider')) {
                    toHide.push(sectionEls.shift());
                }
            }
            anyKept = true;
        } else {
            toHide.push(...sectionEls);
        }
        sectionEls = [];
        keep = false;
    };
    // A batch is [divider?, header, ...cards] — the divider belongs to the
    // following section, so its keep/drop decision is set by the header we
    // haven't read yet. Only flush at the next divider or at end of grid.
    let currentSection = '';
    for (const el of $('grid').children) {
        if (el.classList.contains('d-none')) continue;
        // A bracket tab is a single block; hide the cells/edges of unchecked branches.
        if (el.classList.contains('bracket-block')) {
            collectBracketHides(el, sections, toHide);
            continue;
        }
        if (el.classList.contains('section-divider')) {
            flush();
            sectionEls.push(el);
        } else if (el.classList.contains('section-header')) {
            currentSection = el.dataset.section ?? '';
            keep = sections.has(currentSection);
            sectionEls.push(el);
        } else {
            if (!sectionEls.length) keep = sections.has(currentSection);
            sectionEls.push(el);
        }
    }
    flush();

    // Submitted-badges and edit overlays are UI affordances and never belong in
    // the image; score inputs and prediction signs are stripped only when the
    // user opts out. An expanded predictions panel lists every user's picks, so
    // it is always stripped — the export must never leak other people's data.
    const always = '.submitted-badge, .edit-overlay, .predictions-panel.open';
    const selector = includePredictions ? always : `.score-input, .pred-sign, ${always}`;
    exportVisibleCards(toHide).forEach(card =>
        card.querySelectorAll(selector).forEach(n => toHide.push(n)));
    forEachKeptEl(toHide, '.section-header', header => {
        header.querySelectorAll('.section-expand-btn').forEach(n => toHide.push(n));
    });

    return toHide;
}

// Hide a bracket's cells and edges for any branch the user unchecked. An edge is
// dropped when either endpoint's branch is hidden so no line dangles; a branch label
// goes with its branch.
function collectBracketHides(block, sections, toHide) {
    const branchOf = new Map();
    block.querySelectorAll('.bracket-cell').forEach(cell => {
        branchOf.set(cell.dataset.node, cell.dataset.branch);
        if (!sections.has(cell.dataset.branch)) toHide.push(cell);
    });
    block.querySelectorAll('.bracket-edge').forEach(edge => {
        if (!sections.has(branchOf.get(edge.dataset.from)) || !sections.has(branchOf.get(edge.dataset.to)))
            toHide.push(edge);
    });
    block.querySelectorAll('.bracket-branch-label').forEach(label => {
        if (!sections.has(label.dataset.branch)) toHide.push(label);
    });
}

function forEachKeptEl(toHide, selector, fn) {
    const hidden = new Set(toHide);
    for (const el of $('grid').children) {
        if (hidden.has(el) || el.classList.contains('d-none')) continue;
        if (el.matches(selector)) fn(el);
    }
}

// Every kept, on-screen card (league grid + bracket cells), skipping ones inside a
// hidden container — so prediction affordances get stripped from brackets too.
function exportVisibleCards(toHide) {
    const hidden = new Set(toHide);
    const visible = el => {
        for (let n = el; n && n !== $('grid'); n = n.parentElement)
            if (hidden.has(n) || n.classList.contains('d-none')) return false;
        return true;
    };
    return [...$('grid').querySelectorAll('.card')].filter(visible);
}

async function renderGridCanvas() {
    const bg = getComputedStyle(document.documentElement).getPropertyValue('--bs-body-bg').trim();
    // On a bracket tab, capture just the bracket's canvas (its own content width) rather
    // than the full-width grid, so the image isn't padded out with empty space.
    const target = $('grid').querySelector('.bracket-block:not(.d-none) .bracket-canvas') ?? $('grid');
    const canvas = await html2canvas(target, {
        backgroundColor: bg,
        scale: window.devicePixelRatio,
    });
    const pad = 16 * window.devicePixelRatio;
    const padded = makeEl('canvas');
    padded.width = canvas.width + pad * 2;
    padded.height = canvas.height + pad * 2;
    const ctx = padded.getContext('2d');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, padded.width, padded.height);
    ctx.drawImage(canvas, pad, pad);
    try {
        const wm = await loadImage('/pulow.png');
        const wmH = 32 * window.devicePixelRatio;
        const wmW = (wm.naturalWidth / wm.naturalHeight) * wmH;
        ctx.globalAlpha = 0.5;
        ctx.drawImage(wm, padded.width - wmW - pad / 2, padded.height - wmH - pad / 2, wmW, wmH);
        ctx.globalAlpha = 1;
    } catch { /* watermark is non-critical */
    }
    return padded;
}

async function saveImage({sections, includePredictions}) {
    // Suspend the bracket reflow: the hides below resize cells, which would otherwise
    // trigger a relayout that rebuilds the SVG and undoes the per-branch edge hiding.
    bracketReflowPaused = true;
    const toHide = collectImageHides({sections, includePredictions});
    toHide.forEach(el => {
        el.style.display = 'none';
    });

    // Submitted predictions live in disabled inputs — re-enable them just for
    // the render so they appear in their normal active styling, not greyed out.
    const reEnabled = [];
    if (includePredictions) {
        exportVisibleCards(toHide).forEach(card => {
            card.querySelectorAll('.score-input:disabled').forEach(input => {
                input.disabled = false;
                reEnabled.push(input);
            });
        });
    }

    try {
        const padded = await renderGridCanvas();
        makeEl('a', {
            download: 'predictions.png',
            href: padded.toDataURL('image/png'),
        }).click();
    } finally {
        toHide.forEach(el => {
            el.style.display = '';
        });
        reEnabled.forEach(input => {
            input.disabled = true;
        });
        bracketReflowPaused = false;
    }
}

// ============== Init ==============
function bindEvents() {
    onClick('expand-all-btn', toggleAllPredictions);
    onClick('save-image-btn', () => imageDialog.open());

    const overlayInfoModal = $('overlay-info-modal');
    const closeOverlayInfo = () => {
        hide(overlayInfoModal);
        closeDialog(overlayInfoModal);
        $('overlay-info-btn').focus();
    };
    onClick('overlay-info-btn', () => {
        show(overlayInfoModal);
        openDialog(overlayInfoModal, closeOverlayInfo);
        focusables(overlayInfoModal)[0]?.focus();
    });
    onClick('overlay-info-close', closeOverlayInfo);
    overlayInfoModal.addEventListener('click', e => {
        if (e.target === overlayInfoModal) closeOverlayInfo();
    });
    onClick('image-modal-cancel', () => imageDialog.close());
    onClick('image-modal-save', () => withDisabled(['image-modal-save'], async () => {
        const opts = imageDialog.readOptions();
        imageDialog.close();
        try {
            await saveImage(opts);
        } catch {
            showToast('Failed to create the image. Please try again.');
        }
    }));
    $('image-section-list').addEventListener('change', () => imageDialog.updateSaveEnabled());
    onClick('submit-all-btn', () => withDisabled(['submit-all-btn'], async () => {
        const invalid = findInvalidInputs();
        if (invalid.length) {
            // The inputs to fix live on the matches view.
            if (state.activeView !== 'matches') activateView('matches');
            const hiddenDays = new Set();
            invalid.forEach(input => {
                input.classList.add('invalid');
                const card = input.closest('.card');
                if (card.classList.contains('d-none')) hiddenDays.add(card.dataset.day);
                else shakeEl(input);
            });
            hiddenDays.forEach(day => {
                state.invalidDays.add(day);
                const tab = tabButtonFor(day);
                if (tab) shakeEl(tab);
            });
            refreshTabStates();
            return;
        }
        await doSubmit(state.pendingIndices());
    }));

    $('view-bar').querySelectorAll('.view-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            if (btn.dataset.view !== state.activeView) activateView(btn.dataset.view);
        });
    });

    // Back/forward move between views instead of leaving the page.
    window.addEventListener('popstate', applyLocation);

    // Team links open the Players view in place; a modified or middle click still
    // follows the href, into a new tab.
    document.addEventListener('click', e => {
        const link = e.target.closest('a.team-link');
        if (!link || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        openTeamPlayers(link.dataset.team);
    });
    // The players search is part of the location; typing replaces rather than pushes.
    $('players-search').addEventListener('input', () => syncUrl(true));
}

document.addEventListener('DOMContentLoaded', async () => {
    bindEvents();

    let tournament;
    try {
        tournament = await findTournament();
    } catch {
        $('grid').innerHTML = '<p class="text-secondary text-center py-5">Failed to load tournaments. Please refresh.</p>';
        return;
    }
    // A link to a tournament that doesn't exist (any more) lands on the full list.
    if (!tournament) {
        location.replace('/');
        return;
    }

    state.activeTournament = tournament.tournament_id;
    $('tournament-name').textContent = tournament.name;
    document.title = `${tournament.name} – PULOW`;
    // The matches' render settles the tab and replaces the URL with the full view.
    // The predictor is kept as the URL has it until then (see settlePredictor), so a view
    // that renders first and syncs the URL doesn't drop it.
    state.predictor = wantedPredictor();
    setRosterSearch('players', urlParams().get('search') ?? '');
    activateView(wantedView(), null);
    await loadTournament(tournament.tournament_id);
});
