// Presenter mode: a full-screen slide show of predictions, standings and leaderboards.
// This first section is the DOM-free model (tests/web/presenter.test.mjs).

// ============== Model ==============
const PRESENTER_STORAGE_PREFIX = 'ups_presenter_';
const PRESENTER_REFRESH_MS = 60000;
const PRESENTER_MIN_RELOAD_MS = 30000;
const PRESENTER_KEYS = {ArrowRight: 1, PageDown: 1, ' ': 1, ArrowLeft: -1, PageUp: -1, Home: 'first', End: 'last'};
const PRESENTER_SLIDE_TYPES = ['matches', 'standings', 'leaderboard'];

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

// The stages with matches on a day, in league order.
function presenterStages(matches, day) {
    const stages = new Set(matches.filter(m => dayKey(m) === day).map(m => m.stage_name));
    return [...stages].sort((a, b) => ligaRank(a) - ligaRank(b) || a.localeCompare(b));
}

// A stage's groups on a day; [] for a stage without groups.
function presenterGroups(matches, day, stage) {
    const groups = new Set(matches
        .filter(m => dayKey(m) === day && m.stage_name === stage && m.group_name)
        .map(m => m.group_name));
    return [...groups].sort((a, b) => a.localeCompare(b, undefined, {numeric: true}));
}

// The matches a matches slide shows, as sections in the tab bar's order.
function slideSections(matches, slide) {
    const chosen = matches.filter(m => dayKey(m) === slide.day && m.stage_name === slide.stage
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
        slides: list(data.slides)
            ? data.slides.filter(s => s && typeof s === 'object' && PRESENTER_SLIDE_TYPES.includes(s.type))
            : [],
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
// shown by the presentation. Null until the editor first opens, which loads this tab's.
let presenterState = null;

// Saved after every change. A storage that refuses only loses the list at the next reload.
function storePresenterState() {
    try {
        savePresenterState(sessionStorage, state.activeTournament, presenterState);
    } catch {
        // Nothing to tell the user: the list stays usable in this page.
    }
}
