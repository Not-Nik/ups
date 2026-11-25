import test from 'node:test';
import assert from 'node:assert/strict';
import {loadPage} from './harness.mjs';

const run = loadPage();
const plain = x => JSON.parse(JSON.stringify(x));
const row = (stage_number, stage_name, group_number, group_name, team) => ({
    stage_number, stage_name, group_number, group_name, group_id: stage_number * 10 + group_number, team, rank: 1,
});
const rows = [
    row(1, 'Erste Liga', 1, 'Division 1', 'A'),
    row(1, 'Erste Liga', 1, 'Division 1', 'B'),
    row(1, 'Erste Liga', 2, 'Division 2', 'C'),
    row(2, 'Vierte Liga', 1, 'Gruppe A', 'D'),
];
const J = JSON.stringify;

test('standingsStages groups rows by stage and group, params as the ?table= values', () => {
    const stages = plain(run(`standingsStages(${J(rows)})`));
    assert.deepEqual(stages.map(s => s.name), ['Erste Liga', 'Vierte Liga']);
    assert.deepEqual(stages[0].tables.map(t => t.param), ['Erste Liga:Division 1', 'Erste Liga:Division 2']);
    assert.deepEqual(stages[0].tables[0].rows.map(r => r.team), ['A', 'B']);
    assert.deepEqual(stages[1].tables.map(t => [t.param, t.label]), [['Vierte Liga', 'Gruppe A']]);
});
test('findStandingsTable finds by param, null for an unknown one', () => {
    assert.equal(run(`findStandingsTable(standingsStages(${J(rows)}), 'Erste Liga:Division 2').label`), 'Division 2');
    assert.equal(run(`findStandingsTable(standingsStages(${J(rows)}), 'Erste Liga:Division 9')`), null);
});
