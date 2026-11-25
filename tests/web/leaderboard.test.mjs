import test from 'node:test';
import assert from 'node:assert/strict';
import {loadPage} from './harness.mjs';

const run = loadPage();
const plain = x => JSON.parse(JSON.stringify(x));
const J = JSON.stringify;

const match = (id, group) => ({
    id, stage_name: 'Erste Liga', group_name: group, round_name: 'Round 1', stage_type: 'league',
    team_a: 'A', team_b: 'B', score_a: 2, score_b: 1,
});
const matches = [match(1, 'Division 1'), match(2, 'Division 2')];
const pick = (id, name, a, b) => ({id, name, score_a: a, score_b: b});
const predictions = [pick(1, 'Alice', 2, 1), pick(2, 'Alice', 1, 0), pick(1, 'Bob', 0, 1), pick(2, 'Bob', 2, 1)];
const M = J(matches);
const P = J(predictions);

const standing = (group_id, group, team_id, position) => ({
    stage_name: 'Erste Liga', stage_number: 1, group_id, group_name: group, team_id, position, pick_count: 2,
});
const rows = [
    standing(1, 'Division 1', 10, 1), standing(1, 'Division 1', 11, 2), standing(1, 'Division 1', 12, 3),
    standing(2, 'Division 2', 20, 1), standing(2, 'Division 2', 21, 2), standing(2, 'Division 2', 22, 3),
];
const sPick = (group_id, team_id, position) => ({name: 'Alice', group_id, team_id, position});
const R = J(rows);

test('matchLeaderboardCategories: panel-wide All first, then a stage with All and its groups', () => {
    const cats = run(`matchLeaderboardCategories(${M}, ${P}).map(c => [c.label, c.tabs.map(t => t.label)])`);
    assert.deepEqual(plain(cats), [['All', ['All']], ['Erste Liga', ['All', 'Division 1', 'Division 2']]]);
});
test('a match tab ranks the same rows rankLeaderboard does', () => {
    assert.deepEqual(
        plain(run(`matchLeaderboardCategories(${M}, ${P})[0].tabs[0].rank().rows`)),
        plain(run(`rankLeaderboard(${M}, ${P})`)));
});
test('a match tab carries its empty text and no predictor tables', () => {
    const r = run(`(({empty, tables}) => ({empty, tables}))(matchLeaderboardCategories(${M}, ${P})[0].tabs[0].rank())`);
    assert.deepEqual(plain(r), {empty: 'No predictions on finished matches yet.', tables: null});
});
test('leagueLeaderboardCategories leaves out groups nobody predicted', () => {
    const picks = J([sPick(1, 10, 1), sPick(1, 11, 2)]);
    const cats = run(`leagueLeaderboardCategories(${R}, ${picks}).map(c => [c.label, c.tabs.map(t => t.label)])`);
    assert.deepEqual(plain(cats), [['All', ['All']], ['Erste Liga', ['Division 1']]]);
});
test('a league tab ranks with the weights of the whole tournament and links predictors', () => {
    const picks = J([sPick(1, 10, 1), sPick(2, 20, 1)]);
    const r = run(`(t => [t.rank().rows.map(x => x.name), t.rank().tables instanceof Map])(leagueLeaderboardCategories(${R}, ${picks})[0].tabs[0])`);
    assert.deepEqual(plain(r), [['Alice'], true]);
    // Division 1 is half of its stage: its tab tops out at half the stage's points, not all of them.
    const division = J(rows.filter(r => r.group_id === 1));
    const points = expr => run(`${expr}[0].points`);
    const tab = points(`leagueLeaderboardCategories(${R}, ${picks})[1].tabs.find(t => t.label === 'Division 1').rank().rows`);
    assert.equal(tab, points(`rankLeaguePredictions(${division}, ${picks}, groupWeights(${R}))`));
    assert.equal(tab * 2, points(`rankLeaguePredictions(${division}, ${picks})`));
});
test('findLeaderboardTab resolves the panel-wide All, a stage tab, and null for unknown', () => {
    const find = (s, t) => run(`findLeaderboardTab(matchLeaderboardCategories(${M}, ${P}), ${J(s)}, ${J(t)})?.label ?? null`);
    assert.equal(find(null, 'All'), 'All');
    assert.equal(find('Erste Liga', 'Division 2'), 'Division 2');
    assert.equal(find('Erste Liga', 'Division 9'), null);
    assert.equal(find('Zweite Liga', 'All'), null);
});
