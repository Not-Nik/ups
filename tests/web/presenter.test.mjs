import test from 'node:test';
import assert from 'node:assert/strict';
import {loadPage} from './harness.mjs';

const run = loadPage();
const plain = x => JSON.parse(JSON.stringify(x));
const p = (name, a, b, id = 1) => ({id, name, score_a: a, score_b: b});
const m = (id, stage, group, round, extra = {}) => ({
    id, stage_name: stage, group_name: group, round_name: round, stage_type: 'league',
    team_a: 'A', team_b: 'B', logo_a: null, logo_b: null, score_a: null, score_b: null, ...extra,
});
const J = JSON.stringify;

test('crowdSplit counts winners, draws and percentage picks by side', () => {
    const preds = [p('A', 3, 1), p('B', 3, 2), p('C', 1, 3), p('D', 2, 2), p('E', 60, 40), p('F', 50, 50), p('G', 30, 70)];
    assert.deepEqual(plain(run(`crowdSplit(${J(preds)})`)), {a: 3, draw: 1, b: 2, total: 6});
});
test('crowdSplit is null without predictions, and with only 50:50 picks', () => {
    assert.equal(run('crowdSplit([])'), null);
    assert.equal(run(`crowdSplit(${J([p('F', 50, 50)])})`), null);
});
test('mostPicked ranks score picks by count, ignores percentage picks', () => {
    const preds = [p('A', 3, 1), p('B', 3, 1), p('C', 3, 2), p('D', 60, 40), p('E', 60, 40), p('F', 60, 40), p('G', 1, 3)];
    assert.deepEqual(plain(run(`mostPicked(${J(preds)}, 2)`)), [{text: '3:1', count: 2}, {text: '3:2', count: 1}]);
});
test('mostPicked breaks equal counts by margin for team A, then by A\'s score', () => {
    const preds = [p('A', 1, 3), p('B', 3, 2), p('C', 3, 0)];
    assert.deepEqual(plain(run(`mostPicked(${J(preds)})`)).map(x => x.text), ['3:0', '3:2', '1:3']);
});
test('highlightPicks keeps the given order, a null text for no pick, no colour before the result', () => {
    const match = {id: 1, score_a: null, score_b: null};
    const preds = [p('Bob', 3, 2), p('Alice', 60, 40)];
    const chance = run(`predictionText({score_a: 60, score_b: 40}, ' : ')`);
    assert.deepEqual(plain(run(`highlightPicks(${J(preds)}, ['Alice', 'Bob', 'Casper'], ${J(match)})`)), [
        {name: 'Alice', text: chance, cls: ''},
        {name: 'Bob', text: '3 : 2', cls: ''},
        {name: 'Casper', text: null, cls: ''},
    ]);
});
test('highlightPicks colours picks on finished matches, forfeits included', () => {
    const won = {id: 1, score_a: 3, score_b: 1};
    const ff = {id: 1, score_a: -1, score_b: 0}; // team A forfeited: B wins
    const preds = [p('Alice', 3, 0), p('Bob', 1, 3)];
    const cls = mt => plain(run(`highlightPicks(${J(preds)}, ['Alice', 'Bob'], ${J(mt)})`)).map(x => x.cls);
    assert.deepEqual(cls(won), ['text-success', 'text-danger']);
    assert.deepEqual(cls(ff), ['text-danger', 'text-success']);
});
test('presenterDays leaves bracket stages out and sorts like the tab bar', () => {
    const matches = [
        m(1, 'Erste Liga', 'Division 1', 'Day 2'),
        m(2, 'Erste Liga', 'Division 1', 'Day 10'),
        m(3, 'Erste Liga', 'Division 1', 'Day 1'),
        m(4, 'Playoffs', '', 'Round 1', {stage_type: 'single_elimination'}),
        m(5, 'Wildcard Liga', 'Group A', 'Day 1'),
        m(6, 'Zweite Liga', 'Division 1', 'Day 1'),
    ];
    const days = plain(run(`presenterDays(${J(matches)})`));
    assert.deepEqual(days, [
        {day: 'Day 1', label: 'Day 1'},
        {day: 'Day 2', label: 'Day 2'},
        {day: 'Day 10', label: 'Day 10'},
        {day: 'Wildcard Liga$Day 1', label: 'Wildcard Liga · Day 1'},
    ]);
});
test('presenterStages lists the stages with matches on that day in league order', () => {
    const matches = [
        m(1, 'Zweite Liga', 'Division 1', 'Day 5'),
        m(2, 'Erste Liga', 'Division 1', 'Day 5'),
        m(3, 'Dritte Liga', 'Division 1', 'Day 4'),
    ];
    assert.deepEqual(plain(run(`presenterStages(${J(matches)}, 'Day 5')`)), ['Erste Liga', 'Zweite Liga']);
});
test('presenterStages leaves out a bracket stage whose round shares the day\'s name', () => {
    const matches = [
        m(1, 'Vierte Liga', '', 'Round 1', {stage_type: 'swiss'}),
        m(2, 'Playoffs', '', 'Round 1', {stage_type: 'single_elimination'}),
    ];
    assert.deepEqual(plain(run(`presenterStages(${J(matches)}, 'Round 1')`)), ['Vierte Liga']);
});
test('presenterGroups lists a stage\'s groups on that day, numerically; [] for a stage without groups', () => {
    const matches = [
        m(1, 'Erste Liga', 'Division 10', 'Day 5'),
        m(2, 'Erste Liga', 'Division 2', 'Day 5'),
        m(3, 'Erste Liga', 'Division 2', 'Day 5'),
        m(4, 'Erste Liga', 'Division 1', 'Day 4'),
        m(5, 'Vierte Liga', '', 'Day 5'),
    ];
    assert.deepEqual(plain(run(`presenterGroups(${J(matches)}, 'Day 5', 'Erste Liga')`)), ['Division 2', 'Division 10']);
    assert.deepEqual(plain(run(`presenterGroups(${J(matches)}, 'Day 5', 'Vierte Liga')`)), []);
});
test('slideSections keeps the chosen groups in section order', () => {
    const matches = [
        m(1, 'Erste Liga', 'Division 2', 'Day 5'),
        m(2, 'Erste Liga', 'Division 1', 'Day 5'),
        m(3, 'Erste Liga', 'Division 2', 'Day 5'),
        m(4, 'Erste Liga', 'Division 3', 'Day 5'),
        m(5, 'Zweite Liga', 'Division 1', 'Day 5'),
        m(6, 'Erste Liga', 'Division 1', 'Day 4'),
    ];
    const slide = {type: 'matches', day: 'Day 5', stage: 'Erste Liga', groups: ['Division 2', 'Division 1']};
    const sections = plain(run(`slideSections(${J(matches)}, ${J(slide)})`));
    assert.deepEqual(sections.map(s => s.key), [
        plain(run(`sectionKey(${J(matches[1])})`)),
        plain(run(`sectionKey(${J(matches[0])})`)),
    ]);
    assert.deepEqual(sections.map(s => s.matches.map(x => x.id)), [[2], [1, 3]]);
});
test('slideSections with groups [] takes the whole stage-day; an unknown stage gives []', () => {
    const matches = [
        m(1, 'Vierte Liga', '', 'Day 5'),
        m(2, 'Vierte Liga', '', 'Day 5'),
        m(3, 'Vierte Liga', '', 'Day 4'),
        m(4, 'Erste Liga', 'Division 1', 'Day 5'),
    ];
    const slide = stage => ({type: 'matches', day: 'Day 5', stage, groups: []});
    const sections = plain(run(`slideSections(${J(matches)}, ${J(slide('Vierte Liga'))})`));
    assert.equal(sections.length, 1);
    assert.deepEqual(sections[0].matches.map(x => x.id), [1, 2]);
    assert.deepEqual(plain(run(`slideSections(${J(matches)}, ${J(slide('Nope'))})`)), []);
});
test('slideSections leaves out bracket matches, even for a stored slide naming their stage', () => {
    const matches = [
        m(1, 'Vierte Liga', '', 'Round 1', {stage_type: 'swiss'}),
        m(2, 'Playoffs', '', 'Round 1', {stage_type: 'single_elimination'}),
    ];
    const slide = stage => ({type: 'matches', day: 'Round 1', stage, groups: []});
    assert.deepEqual(plain(run(`slideSections(${J(matches)}, ${J(slide('Vierte Liga'))})`)).map(s => s.matches.map(x => x.id)), [[1]]);
    assert.deepEqual(plain(run(`slideSections(${J(matches)}, ${J(slide('Playoffs'))})`)), []);
});
test('presenterNames merges match and league predictors, unique, A to Z', () => {
    const names = run(`presenterNames(${J([p('bob', 1, 0), p('Alice', 1, 0), p('bob', 2, 0)])}, ${J([{name: 'Casper', group_id: 1, position: 1, team_id: 1}])})`);
    assert.deepEqual(plain(names), ['Alice', 'bob', 'Casper']);
});
test('filterNames matches every typed word, accent- and case-insensitively, and drops excluded names', () => {
    assert.deepEqual(plain(run(`filterNames(['Jörg Meier', 'Jorge', 'Anna'], 'jor mei', [])`)), ['Jörg Meier']);
    assert.deepEqual(plain(run(`filterNames(['Alice', 'Alina'], 'ali', ['Alice'])`)), ['Alina']);
    assert.deepEqual(plain(run(`filterNames(['Alice', 'Alina'], '', [])`)), ['Alice', 'Alina']);
});
test('stepSlide walks, clamps at both ends, and ignores other keys', () => {
    const step = (i, k) => run(`stepSlide(${i}, ${J(k)}, 3)`);
    assert.equal(step(0, 'ArrowRight'), 1);
    assert.equal(step(0, 'PageDown'), 1);
    assert.equal(step(0, ' '), 1);
    assert.equal(step(2, 'ArrowRight'), 2);
    assert.equal(step(1, 'ArrowLeft'), 0);
    assert.equal(step(1, 'PageUp'), 0);
    assert.equal(step(0, 'ArrowLeft'), 0);
    assert.equal(step(1, 'Home'), 0);
    assert.equal(step(0, 'End'), 2);
    assert.equal(step(0, 'ArrowDown'), null);
    assert.equal(step(0, 'a'), null);
});
test('isStale: never fetched, or fetched 30 s or more ago', () => {
    assert.equal(run('isStale(undefined, 1000)'), true);
    assert.equal(run('isStale(0, 29999)'), false);
    assert.equal(run('isStale(0, 30000)'), true);
});
test('presenter state round-trips through storage per tournament, bad data falls back to empty', () => {
    run(`savePresenterState(sessionStorage, 7, {highlight: ['Alice'], slides: [{type: 'standings', table: 'Erste Liga:Division 1'}]})`);
    assert.equal(run(`sessionStorage.getItem('ups_presenter_7') !== null`), true);
    assert.deepEqual(plain(run('loadPresenterState(sessionStorage, 7)')), {highlight: ['Alice'], slides: [{type: 'standings', table: 'Erste Liga:Division 1'}]});
    assert.deepEqual(plain(run('loadPresenterState(sessionStorage, 8)')), {highlight: [], slides: []});
    run(`sessionStorage.setItem('ups_presenter_9', '{not json')`);
    assert.deepEqual(plain(run('loadPresenterState(sessionStorage, 9)')), {highlight: [], slides: []});
    run(`sessionStorage.setItem('ups_presenter_10', JSON.stringify({highlight: ['A', 5], slides: [{type: 'bogus'}, {type: 'leaderboard', panel: 'matches', stage: null, tab: 'All'}]}))`);
    assert.deepEqual(plain(run('loadPresenterState(sessionStorage, 10)')), {highlight: ['A'], slides: [{type: 'leaderboard', panel: 'matches', stage: null, tab: 'All'}]});
});
test('slideLabel describes each slide type', () => {
    assert.equal(run(`slideLabel({type: 'matches', day: 'Day 5', stage: 'Erste Liga', groups: ['Division 1', 'Division 2']})`), 'Erste Liga · Day 5 · Division 1, Division 2');
    assert.equal(run(`slideLabel({type: 'matches', day: 'Wildcard Liga$Day 1', stage: 'Wildcard Liga', groups: []})`), 'Wildcard Liga · Day 1');
    assert.equal(run(`slideLabel({type: 'standings', table: 'Erste Liga:Division 1'})`), 'Erste Liga · Division 1');
    assert.equal(run(`slideLabel({type: 'standings', table: 'Vierte Liga'})`), 'Vierte Liga');
    assert.equal(run(`slideLabel({type: 'leaderboard', panel: 'league', stage: null, tab: 'All'})`), 'League predictions · All');
    assert.equal(run(`slideLabel({type: 'leaderboard', panel: 'matches', stage: 'Erste Liga', tab: 'Division 1'})`), 'Match predictions · Erste Liga · Division 1');
});
test('loadPresenterState drops slides whose fields don\'t fit their type', () => {
    const good = [
        {type: 'matches', day: 'Day 5', stage: 'Erste Liga', groups: ['Division 1']},
        {type: 'matches', day: 'Day 5', stage: 'Vierte Liga', groups: []},
        {type: 'standings', table: 'Vierte Liga'},
        {type: 'leaderboard', panel: 'league', stage: 'Erste Liga', tab: 'Division 1'},
        {type: 'leaderboard', panel: 'matches', stage: null, tab: 'All'},
    ];
    const bad = [
        null, 'matches', [],
        {type: 'matches', stage: 'Erste Liga', groups: []},
        {type: 'matches', day: 5, stage: 'Erste Liga', groups: []},
        {type: 'matches', day: 'Day 5', stage: null, groups: []},
        {type: 'matches', day: 'Day 5', stage: 'Erste Liga'},
        {type: 'matches', day: 'Day 5', stage: 'Erste Liga', groups: 'Division 1'},
        {type: 'matches', day: 'Day 5', stage: 'Erste Liga', groups: ['Division 1', 2]},
        {type: 'standings'},
        {type: 'standings', table: ['Vierte Liga']},
        {type: 'leaderboard', panel: 'both', stage: null, tab: 'All'},
        {type: 'leaderboard', panel: 'league', tab: 'All'},
        {type: 'leaderboard', panel: 'league', stage: 3, tab: 'All'},
        {type: 'leaderboard', panel: 'league', stage: null},
        {type: 'leaderboard', panel: 'league', stage: null, tab: null},
    ];
    run(`sessionStorage.setItem('ups_presenter_11', ${J(J({highlight: [], slides: [...bad, ...good]}))})`);
    assert.deepEqual(plain(run('loadPresenterState(sessionStorage, 11)')), {highlight: [], slides: good});
});
test('the split bar leaves out the number of a share under 16 %, not its segment', () => {
    const preds = [...Array(13)].map((_, i) => p(`W${i}`, 3, 1)).concat([p('L', 1, 3)]); // 1 of 14: 7 %
    const html = run(`presenterSplitHTML(${J(preds)})`);
    assert.match(html, />93%</);
    assert.doesNotMatch(html, />7%</);
    assert.match(html, /presenter-split-b" style="width: 7\.14/);
    const small = run(`presenterSplitHTML(${J([...preds, p('L2', 1, 3)])})`); // 2 of 15: 13 %
    assert.doesNotMatch(small, />13%</);
    const fits = run(`presenterSplitHTML(${J([...preds, p('L2', 1, 3), p('L3', 1, 3)])})`); // 3 of 16: 19 %
    assert.match(fits, />19%</);
});
test('the editor does not open before the tournament is known', () => {
    run('presenterState = null; state.activeTournament = null; presenterEditor.open()');
    assert.equal(run('presenterState'), null);
    assert.equal(run(`localStorage.getItem('ups_presenter_null')`), null);
    assert.equal(run(`sessionStorage.getItem('ups_presenter_null')`), null);
});
test('the slide list outlives the browser session: the editor reads and saves it in localStorage', () => {
    const saved = {highlight: ['Alice'], slides: [{type: 'standings', table: 'Erste Liga'}]};
    run(`localStorage.setItem('ups_presenter_12', ${J(J(saved))})`);
    run('presenterState = null; state.activeTournament = 12; presenterEditor.open()');
    assert.deepEqual(plain(run('presenterState')), saved);
    run(`presenterState.slides.push({type: 'leaderboard', panel: 'league', stage: null, tab: 'All'}); storePresenterState()`);
    assert.equal(JSON.parse(run(`localStorage.getItem('ups_presenter_12')`)).slides.length, 2);
    assert.equal(run(`sessionStorage.getItem('ups_presenter_12')`), null);
    run('presenterEditor.close(); presenterState = null; state.activeTournament = null');
});

// A stub api() answering the matches and the predictions POST, recording every request.
function stubApi(matches) {
    run(`var presenterTestCalls = []; dataCache.clear(); presenter.keyFetched.clear();
        api = async (url, {body} = {}) => {
            presenterTestCalls.push(url);
            return url.startsWith('/api/matches/') ? ${J(matches)} : body.map(id => ({id, name: 'Alice', score_a: 1, score_b: 0}));
        }`);
    return () => run('presenterTestCalls.splice(0)');
}
test('slideData reloads a shared key on arrival only once that key is 30 s old; the timer forces', async () => {
    const matches = [m(1, 'Erste Liga', 'Division 1', 'Day 5'), m(2, 'Erste Liga', 'Division 2', 'Day 5')];
    const calls = stubApi(matches);
    const slide = group => ({type: 'matches', day: 'Day 5', stage: 'Erste Liga', groups: [group]});
    const arrive = (group, force = false) => run(`slideData(${J(slide(group))}, 1, ${force})`);
    // Cached by a view before the presentation: reloaded on the first arrival.
    await run(`cachedLoad('matches:1', async () => ${J(matches)})`);
    await arrive('Division 1');
    assert.deepEqual(plain(calls()), ['/api/matches/1', '/api/predictions']);
    // Another slide reading the same matches: only its own predictions load.
    const data = await arrive('Division 2');
    assert.deepEqual(plain(calls()), ['/api/predictions']);
    assert.deepEqual(plain([...data.predictions.keys()]), [2]);
    await arrive('Division 1');
    assert.deepEqual(plain(calls()), []);
    // The matches 30 s old: reloaded, the slide's predictions still fresh.
    run(`presenter.keyFetched.set('matches:1', Date.now() - PRESENTER_MIN_RELOAD_MS)`);
    await arrive('Division 2');
    assert.deepEqual(plain(calls()), ['/api/matches/1']);
    // The minute reload drops every key the slide reads.
    await arrive('Division 2', true);
    assert.deepEqual(plain(calls()), ['/api/matches/1', '/api/predictions']);
});
test('slideData: standings and leaderboard slides share the standings keys\' freshness', async () => {
    const calls = stubApi([]);
    run(`api = (inner => async (url, opts) => url.startsWith('/api/standings') ? (presenterTestCalls.push(url), []) : inner(url, opts))(api)`);
    await run(`slideData({type: 'standings', table: 'Vierte Liga'}, 1, false)`);
    assert.deepEqual(plain(calls()).sort(), ['/api/standings/1', '/api/standings/predictions/1']);
    await run(`slideData({type: 'leaderboard', panel: 'league', stage: null, tab: 'All'}, 1, false)`);
    assert.deepEqual(plain(calls()), ['/api/matches/1']);
});
