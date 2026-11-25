// Presenter mode: a full-screen slide show of predictions, standings and leaderboards.
// This first section is the DOM-free model (tests/web/presenter.test.mjs).

// ============== Model ==============
const PRESENTER_STORAGE_PREFIX = 'ups_presenter_';
const PRESENTER_REFRESH_MS = 60000;
const PRESENTER_MIN_RELOAD_MS = 30000;
const PRESENTER_KEYS = {ArrowRight: 1, PageDown: 1, ' ': 1, ArrowLeft: -1, PageUp: -1, Home: 'first', End: 'last'};

// How a match's picks split: team A wins, draws, team B wins. A percentage pick counts for
// its larger side and not at all at 50:50. Null when nothing counts.
function crowdSplit(predictions) {
    const split = {a: 0, draw: 0, b: 0};
    for (const pick of predictions) {
        const sign = Math.sign(pick.score_a - pick.score_b);
        if (sign > 0) split.a++;
        else if (sign < 0) split.b++;
        else if (!isPercentPrediction(pick)) split.draw++;
    }
    const total = split.a + split.draw + split.b;
    return total ? {...split, total} : null;
}

// The most picked scores (percentage picks left out), most picked first; equal counts go
// to the bigger margin for team A, then to the bigger score for A.
function mostPicked(predictions, n = 3) {
    const counts = new Map();
    for (const pick of predictions) {
        if (isPercentPrediction(pick)) continue;
        const text = predictionText(pick, ':');
        const entry = counts.get(text) ?? counts.set(text, {text, count: 0, pick}).get(text);
        entry.count++;
    }
    return [...counts.values()]
        .sort((x, y) => y.count - x.count
            || (y.pick.score_a - y.pick.score_b) - (x.pick.score_a - x.pick.score_b)
            || y.pick.score_a - x.pick.score_a)
        .slice(0, n)
        .map(({text, count}) => ({text, count}));
}

// The highlighted players' picks for a match, in the order given. Coloured once the match
// has a result; text is null for a player without a pick.
function highlightPicks(predictions, names, match) {
    const byName = new Map(predictions.map(pick => [pick.name, pick]));
    const finished = match.score_a != null && match.score_b != null;
    return names.map(name => {
        const pick = byName.get(name);
        if (!pick) return {name, text: null, cls: ''};
        const cls = !finished ? '' : sameOutcome(pick, match) ? 'text-success' : 'text-danger';
        return {name, text: predictionText(pick, ' : '), cls};
    });
}

const presenterDayLabel = day => dayParts(day).filter(Boolean).join(' · ');
const presenterIsLeagueMatch = m => !BRACKET_STAGE_TYPES.has(m.stage_type);

// The days a matches slide can show: every day with a league match, in tab-bar order.
function presenterDays(matches) {
    const days = new Set(matches.filter(presenterIsLeagueMatch).map(dayKey));
    return [...days].sort(compareDays).map(day => ({day, label: presenterDayLabel(day)}));
}

// The stages with league matches on a day, in league order. A bracket's round can share a
// league day's name, and its stage is no league.
function presenterStages(matches, day) {
    const stages = new Set(matches.filter(m => presenterIsLeagueMatch(m) && dayKey(m) === day).map(m => m.stage_name));
    return [...stages].sort((a, b) => ligaRank(a) - ligaRank(b) || a.localeCompare(b));
}

// A stage's groups on a day; [] for a stage without groups.
function presenterGroups(matches, day, stage) {
    const groups = new Set(matches
        .filter(m => dayKey(m) === day && m.stage_name === stage && m.group_name)
        .map(m => m.group_name));
    return [...groups].sort((a, b) => a.localeCompare(b, undefined, {numeric: true}));
}

// The league matches a matches slide shows, as sections in the tab bar's order.
function slideSections(matches, slide) {
    const chosen = matches.filter(m => presenterIsLeagueMatch(m)
        && dayKey(m) === slide.day && m.stage_name === slide.stage
        && (!slide.groups.length || slide.groups.includes(m.group_name)));
    return [...groupBy(chosen, sectionKey)]
        .map(([key, items]) => ({key, matches: items.map(([m]) => m)}))
        .sort((a, b) => sectionOrder(a.key, b.key));
}

// Everyone who can be highlighted: the match predictors and the league predictors.
function presenterNames(predictions, standingPicks) {
    const names = new Set([...predictions, ...standingPicks].map(x => x.name));
    return [...names].sort((a, b) => a.localeCompare(b, undefined, {sensitivity: 'base'}));
}

// The names containing every typed word, ignoring case and accents, minus the excluded.
function filterNames(names, query, exclude = []) {
    const words = searchKey(query).split(/\s+/).filter(Boolean);
    return names.filter(name => !exclude.includes(name)
        && words.every(word => searchKey(name).includes(word)));
}

// The slide index a key leads to, clamped to the slides; null for a key that navigates nowhere.
function stepSlide(index, key, count) {
    const step = PRESENTER_KEYS[key];
    if (step === undefined) return null;
    const target = step === 'first' ? 0 : step === 'last' ? count - 1 : index + step;
    return Math.max(0, Math.min(count - 1, target));
}

const isStale = (fetchedAt, now) => fetchedAt === undefined || now - fetchedAt >= PRESENTER_MIN_RELOAD_MS;

// Whether a stored slide has the fields its type is drawn and edited from.
function presenterSlideValid(s) {
    if (!s || typeof s !== 'object') return false;
    const text = x => typeof x === 'string';
    switch (s.type) {
        case 'matches':
            return text(s.day) && text(s.stage) && Array.isArray(s.groups) && s.groups.every(text);
        case 'standings':
            return text(s.table);
        case 'leaderboard':
            return (s.panel === 'league' || s.panel === 'matches') && (s.stage === null || text(s.stage)) && text(s.tab);
        default:
            return false;
    }
}

function loadPresenterState(storage, tournamentId) {
    const empty = {highlight: [], slides: []};
    let data;
    try {
        data = JSON.parse(storage.getItem(PRESENTER_STORAGE_PREFIX + tournamentId));
    } catch {
        return empty;
    }
    if (!data || typeof data !== 'object') return empty;
    const list = Array.isArray;
    return {
        highlight: list(data.highlight) ? data.highlight.filter(name => typeof name === 'string') : [],
        slides: list(data.slides) ? data.slides.filter(presenterSlideValid) : [],
    };
}

function savePresenterState(storage, tournamentId, st) {
    storage.setItem(PRESENTER_STORAGE_PREFIX + tournamentId, JSON.stringify(st));
}

// The tab a leaderboard slide shows: `stage` null is the panel-wide All (the first
// category), otherwise the category of that name; null when it or the tab is gone.
function findLeaderboardTab(categories, stage, tab) {
    const category = stage === null ? categories[0] : categories.find(c => c.label === stage);
    return category?.tabs.find(t => t.label === tab) ?? null;
}

const PRESENTER_TYPE_LABELS = {matches: 'Matches', standings: 'Standings', leaderboard: 'Leaderboard'};
const slideTypeLabel = slide => PRESENTER_TYPE_LABELS[slide.type];

// A one-line description of a slide, for the editor's list.
function slideLabel(slide) {
    if (slide.type === 'standings') return slide.table.replace(':', ' · ');
    if (slide.type === 'leaderboard') {
        const panel = slide.panel === 'league' ? 'League predictions' : 'Match predictions';
        return [panel, slide.stage, slide.tab].filter(part => part != null).join(' · ');
    }
    const [ownStage] = dayParts(slide.day);
    const label = ownStage !== null ? presenterDayLabel(slide.day) : `${slide.stage} · ${presenterDayLabel(slide.day)}`;
    return slide.groups.length ? `${label} · ${slide.groups.join(', ')}` : label;
}

// ============== State ==============
// The slide list and the highlighted names, built in the editor (presenter-editor.js) and
// shown by the presentation, kept in this browser between sessions. Null until the editor
// first opens, which loads the tournament's.
let presenterState = null;

// Saved after every change. A storage that refuses only loses the list at the next reload.
function storePresenterState() {
    try {
        savePresenterState(localStorage, state.activeTournament, presenterState);
    } catch {
        // Nothing to tell the user: the list stays usable in this page.
    }
}

// ============== Presentation ==============
// The #presenter layer: one slide at a time on a fixed 16:9 stage, scaled to the window,
// driven by the keyboard. A slide's data comes from the loaders the views share; on arrival
// each cache key it reads is reloaded unless that key was fetched in the last 30 s (by this
// slide or another), and all of them every minute the slide stays up.
const PRESENTER_STAGE_WIDTH = 1600;
const PRESENTER_STAGE_HEIGHT = 900;
const PRESENTER_COUNTER_MS = 1200;

const presenter = {
    index: 0,
    token: 0,             // bumped by every load and by leaving; a load renders only if still current
    keyFetched: new Map(), // cache key -> when this presentation last reloaded it
    rendered: new Map(),  // slide index -> its last render, put back up while a reload runs
    sorts: new Map(),     // slide index -> its table's sort ({key, asc}), kept across reloads
    timer: null,          // the minute reload of the slide on screen
    counterTimer: null,
};

const presenting = () => !$('presenter').classList.contains('d-none');

// The stage fills the whole window: scaled as a whole so at least a
// PRESENTER_STAGE_WIDTH × PRESENTER_STAGE_HEIGHT box fits, then stretched over the rest of
// the window in the stage's own px, so a 16:9 window shows exactly that box and any other
// shape gets more room instead of bars.
function presenterFit() {
    const zoom = Math.min(innerWidth / PRESENTER_STAGE_WIDTH, innerHeight / PRESENTER_STAGE_HEIGHT);
    const frame = $('presenter-frame');
    frame.style.zoom = zoom;
    frame.style.width = `${innerWidth / zoom}px`;
    frame.style.height = `${innerHeight / zoom}px`;
}

// Starts at slide `index`; does nothing without slides. Full screen is asked for, and the
// layer covers the window just the same when it is refused.
function startPresentation(index = 0) {
    const count = presenterState?.slides.length ?? 0;
    if (!count) return;
    const layer = $('presenter');
    presenter.keyFetched.clear();
    presenter.rendered.clear();
    presenter.sorts.clear();
    show(layer);
    document.body.classList.add('presenting');
    presenterFit();
    // Full screen granted only after an early Escape has already left is given back.
    layer.requestFullscreen?.()?.then(() => {
        if (!presenting()) document.exitFullscreen().catch(() => {});
    }, () => {});
    layer.focus();
    showSlide(Math.max(0, Math.min(count - 1, index)));
}

// Back to the editor, the list intact. Safe to call twice: leaving full screen fires
// fullscreenchange after Escape has already left.
function stopPresentation() {
    if (!presenting()) return;
    clearInterval(presenter.timer);
    clearTimeout(presenter.counterTimer);
    presenter.timer = presenter.counterTimer = null;
    presenter.token++;
    presenter.rendered.clear();
    hide($('presenter'));
    $('presenter-stage').replaceChildren();
    $('presenter-counter').classList.remove('shown');
    document.body.classList.remove('presenting');
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    presenterEditor.open();
}

// Puts slide `index` up: its last render if it has one, else "Loading…", scrolled to the
// top, then loads it, reloading only its stale keys. The minute reload, forcing all of
// them, starts over with every slide.
function showSlide(index) {
    const count = presenterState.slides.length;
    if (!count) return;
    presenter.index = index;
    const stage = $('presenter-stage');
    stage.replaceChildren(presenter.rendered.get(index) ?? statusLine({text: 'Loading…'}));
    stage.scrollTop = 0;

    const counter = $('presenter-counter');
    counter.textContent = `${index + 1} / ${count}`;
    counter.classList.add('shown');
    clearTimeout(presenter.counterTimer);
    presenter.counterTimer = setTimeout(() => counter.classList.remove('shown'), PRESENTER_COUNTER_MS);

    clearInterval(presenter.timer);
    presenter.timer = setInterval(() => presenterLoad(presenter.index, true), PRESENTER_REFRESH_MS);
    presenterLoad(index, false);
}

// Loads slide `index` (every key from the server when `force`, else only the stale ones)
// and swaps the render in, keeping the scroll. A failure keeps what is on screen.
async function presenterLoad(index, force) {
    const token = ++presenter.token;
    const slide = presenterState.slides[index];
    const stage = $('presenter-stage');
    let el;
    try {
        const data = await slideData(slide, state.activeTournament, force);
        if (token !== presenter.token) return;
        el = renderSlide(slide, data, presenterSlideSort(index));
    } catch (err) {
        if (token !== presenter.token) return;
        console.error(err);
        if (!presenter.rendered.has(index)) renderStatus(stage, {cls: 'text-danger', text: 'Failed to load this slide.'});
        return;
    }
    presenter.rendered.set(index, el);
    const top = stage.scrollTop;
    stage.replaceChildren(el);
    stage.scrollTop = top;
    presenterKeepFocus();
}

// The keys are heard on the layer, so the focus must stay inside it: a header the pointer
// sorted by hands it back, and a re-render that took the focused element along gives it back.
function presenterKeepFocus() {
    const layer = $('presenter');
    if (presenting() && document.activeElement !== layer) {
        layer.focus({preventScroll: true});
    }
}

// Drops the cached loads of `keys` that are due: all of them when `force`, else those this
// presentation hasn't reloaded in the last 30 s. A dropped key counts as fetched now; should
// its reload fail, the cache drops the failure and the next read tries again anyway.
function presenterRefreshKeys(keys, force) {
    const now = Date.now();
    for (const key of keys) {
        if (!force && !isStale(presenter.keyFetched.get(key), now)) continue;
        invalidateLoad(key);
        presenter.keyFetched.set(key, now);
    }
}

// The predictions of the matches with these ids, per match id, through the per-match cache
// the match cards' panels read (one batched POST for all the misses, as in app.js's
// openAllPredictions). Each match's key is refreshed on its own.
async function presenterPredictions(ids, force) {
    presenterRefreshKeys(ids.map(id => `predictions:${id}`), force);
    let batch;
    const loadBatch = () => batch ??= api('/api/predictions', {method: 'POST', body: ids});
    const lists = await Promise.all(ids.map(id => cachedLoad(`predictions:${id}`,
        () => loadBatch().then(all => all.filter(p => p.id === id)))));
    return new Map(ids.map((id, i) => [id, lists[i]]));
}

// What a slide shows, for renderSlide, its due cached loads dropped first (presenterRefreshKeys).
// The leaderboard's predictions POST has no cache and runs every time.
async function slideData(slide, tournamentId, force) {
    const refresh = names => presenterRefreshKeys(names.map(name => `${name}:${tournamentId}`), force);
    switch (slide.type) {
        case 'matches': {
            refresh(['matches']);
            const sections = slideSections(await loadMatches(tournamentId), slide);
            const ids = sections.flatMap(section => section.matches.map(m => m.id));
            return {sections, predictions: ids.length ? await presenterPredictions(ids, force) : new Map()};
        }
        case 'standings': {
            refresh(['standings', 'standings-predictions']);
            const [rows, picks] = await Promise.all([
                loadStandingsRows(tournamentId),
                // A failed load of everyone's picks costs the C column and nothing else.
                tryFetch(() => loadStandingPredictions(tournamentId)).then(all => all ?? []),
            ]);
            return {rows, picks};
        }
        case 'leaderboard':
            refresh(['matches', 'standings', 'standings-predictions']);
            return leaderboardData(tournamentId);
        default:
            return null;
    }
}

const presenterGoneLine = () => statusLine({text: 'This slide no longer matches anything in the tournament.'});

// The sort of slide `index`'s table, the object sortableTable updates on every header
// click, so a reload or a return to the slide keeps the column. A null key is the table's
// own first order (position, rank).
function presenterSlideSort(index) {
    if (!presenter.sorts.has(index)) presenter.sorts.set(index, {key: null, asc: true});
    return presenter.sorts.get(index);
}

// A slide as an element, built off-screen; `sort` is its table's (presenterSlideSort).
function renderSlide(slide, data, sort) {
    switch (slide.type) {
        case 'matches':
            return data.sections.length ? presenterMatchesSlide(slide, data) : presenterGoneLine();
        case 'standings':
            return presenterStandingsSlide(slide, data, sort);
        case 'leaderboard':
            return presenterLeaderboardSlide(slide, data, sort);
        default:
            return presenterGoneLine();
    }
}

// ============== Standings and leaderboard slides ==============
const presenterSlideTitle = slide => `<h1 class="slide-title">${escapeHtml(slideLabel(slide))}</h1>`;

// One group's standings table, sortable like the view's and opening in position order,
// with its C column where anyone predicted the group; the view's dropdown and "Your top N"
// box are not built.
function presenterStandingsSlide(slide, {rows, picks}, sort) {
    const table = findStandingsTable(standingsStages(rows), slide.table);
    if (!table) return presenterGoneLine();
    const {group_id} = table.rows[0];
    const crowd = crowdAverages(table.rows, picks.filter(p => p.group_id === group_id));
    const root = makeEl('div', {className: 'slide-standings'});
    root.insertAdjacentHTML('beforeend', presenterSlideTitle(slide));
    root.append(standingsTable(table.rows, crowd && crowdColumn(crowd), {sort}).card);
    return root;
}

// One tab of one panel, its whole table, sortable like the view's; the stage scrolls it.
function presenterLeaderboardSlide(slide, {matches, predictions, standingRows, standingPicks}, sort) {
    const categories = slide.panel === 'league'
        ? leagueLeaderboardCategories(standingRows, standingPicks)
        : matchLeaderboardCategories(matches, predictions);
    const tab = findLeaderboardTab(categories, slide.stage, slide.tab);
    if (!tab) return presenterGoneLine();
    const {rows, columns, empty} = tab.rank();
    const root = makeEl('div', {className: 'slide-leaderboard'});
    root.insertAdjacentHTML('beforeend', presenterSlideTitle(slide));
    root.append(rows.length
        ? leaderboardTable(rows, columns, null, {highlight: new Set(presenterState.highlight), sort})
        : statusLine({text: empty}));
    return root;
}

// ============== Match slides ==============
// The stage and the day, then per section the matches view's header and its card grid.
function presenterMatchesSlide(slide, {sections, predictions}) {
    const root = makeEl('div', {className: 'slide-matches'});
    root.insertAdjacentHTML('beforeend', `
        <h1 class="slide-title">${escapeHtml(slideLabel({...slide, groups: []}))}</h1>
        ${sections.map(({key, matches}) => `
            ${sectionTitle(key) ? `<div class="section-header">
                <span class="section-title">${escapeHtml(sectionTitle(key))}</span>
            </div>` : ''}
            <div class="matches-grid">
                ${matches.map(m => presenterMatchCard(m, predictions.get(m.id) ?? [])).join('')}
            </div>`).join('')}`);
    return root;
}

// The match card's team row without its input and team link.
const presenterTeamRowHTML = ({name, logo, score, other, color, side}) => `
    <div class="team-row${side === 1 ? ' mt-1' : ''}">
        ${logo ? `<img src="${escapeAttr(proxied(logo))}" class="team-logo" alt="">` : ''}
        <span class="team-name fw-semibold small ${color}">${escapeHtml(name)}</span>
        ${score != null ? `<span class="actual-score small ${color || 'text-secondary'}">${escapeHtml(scoreText(score, other))}</span>` : ''}
    </div>`;

// Who the crowd backs: team A, draws (only where there are any) and team B, the larger of
// A and B in the accent colour. A share under PRESENTER_SPLIT_LABEL_MIN % keeps its segment
// but not its number, which would run over the next one.
const PRESENTER_SPLIT_LABEL_MIN = 16;

function presenterSplitHTML(predictions) {
    const split = crowdSplit(predictions);
    if (!split) return '<p class="presenter-split-none text-secondary">No predictions yet.</p>';
    const share = n => 100 * n / split.total;
    const lead = side => split[side] > split[OTHER_SIDE[side]] ? ' presenter-split-lead' : '';
    const segment = side => {
        const width = share(split[side]);
        const label = width >= PRESENTER_SPLIT_LABEL_MIN ? `<span>${Math.round(width)}%</span>` : '';
        return `<span class="presenter-split-${side}${lead(side)}" style="width: ${width}%">${label}</span>`;
    };
    return `
        <div class="presenter-split">
            ${segment('a')}
            ${split.draw > 0 ? `<span class="presenter-split-draw" style="width: ${share(split.draw)}%"></span>` : ''}
            ${segment('b')}
        </div>`;
}

function presenterTopHTML(predictions) {
    const top = mostPicked(predictions);
    if (!top.length) return '';
    return `
        <div class="presenter-top">
            <span class="presenter-label">Most picked</span>
            <span>${top.map(({text, count}) => escapeHtml(`${text} (${count})`)).join(' &middot; ')}</span>
        </div>`;
}

// One row per highlighted user, in the predictions panel's own row markup
// (predictionRowHTML's, without its vertical padding), the pick coloured once the match
// has a result.
function presenterPicksHTML(predictions, match) {
    const rows = highlightPicks(predictions, presenterState.highlight, match);
    if (!rows.length) return '';
    return `
        <div class="presenter-picks">
            ${rows.map(({name, text, cls}) => `
                <div class="d-flex justify-content-between align-items-baseline gap-3">
                    <span class="small text-truncate">${escapeHtml(name)}</span>
                    <span class="small fw-semibold text-nowrap flex-shrink-0 ${text === null || !cls ? 'text-secondary' : cls}">${escapeHtml(text ?? '–')}</span>
                </div>`).join('')}
        </div>`;
}

// A match card as the matches view draws it, minus its controls, plus the crowd's split,
// the most picked scores and the highlighted users' picks. `predictions` are this match's.
function presenterMatchCard(match, predictions) {
    const hasFinal = match.score_a != null && match.score_b != null;
    const rows = SIDES.map((k, side) => presenterTeamRowHTML({
        name: match[`team_${k}`],
        logo: match[`logo_${k}`],
        score: match[`score_${k}`],
        other: match[`score_${OTHER_SIDE[k]}`],
        color: hasFinal ? winnerColor(match[`score_${k}`], match[`score_${OTHER_SIDE[k]}`]) : '',
        side,
    }));
    return `
        <div class="card presenter-card">
            <div class="card-body">
                <div class="score-box">${rows.join('')}</div>
                ${presenterSplitHTML(predictions)}
                ${presenterTopHTML(predictions)}
                ${presenterPicksHTML(predictions, match)}
            </div>
        </div>`;
}

// ============== Keys ==============
// The slide keys of PRESENTER_KEYS, Up and Down scroll, Escape leaves. Tab is held so the
// focus can't wander onto the page underneath.
function presenterKeydown(e) {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const stage = $('presenter-stage');
    const target = stepSlide(presenter.index, e.key, presenterState.slides.length);
    if (target !== null) {
        if (target !== presenter.index) showSlide(target);
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        const top = (e.key === 'ArrowUp' ? -0.1 : 0.1) * stage.clientHeight;
        stage.scrollBy({top, behavior: reducedMotion() ? 'auto' : 'smooth'});
    } else if (e.key === 'Escape') {
        stopPresentation();
    } else if (e.key !== 'Tab') {
        return;
    }
    e.preventDefault();
}

function bindPresenter() {
    const layer = $('presenter');
    const stage = $('presenter-stage');
    layer.addEventListener('keydown', presenterKeydown);
    stage.addEventListener('click', e => {
        if (e.target.closest('.sort-btn')) presenterKeepFocus();
    });
    // The wheel over the counter scrolls the slide too.
    layer.addEventListener('wheel', e => {
        if (!stage.contains(e.target)) stage.scrollBy(0, e.deltaY);
    }, {passive: true});
    document.addEventListener('fullscreenchange', () => {
        if (!document.fullscreenElement) stopPresentation();
    });
    window.addEventListener('resize', () => {
        if (presenting()) presenterFit();
    });
}

document.addEventListener('DOMContentLoaded', bindPresenter);
