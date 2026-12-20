// ============== Leaderboard ==============
// The Leaderboard view: everyone who predicted a finished match of the tournament,
// ranked by points, then by exact scores. Computed on the client from the tournament's
// matches and all predictions on the finished ones. Loaded once, the first time the
// view opens, into its panels — league predictions, bracket predictions (where the
// tournament has brackets) and match predictions — each with a stage and group tab line
// of its own (see "Stages and groups of a leaderboard").

let leaderboardLoad = null;

const loadLeaderboard = id => leaderboardLoad ??= renderLeaderboard(id);

// Points per prediction: the right winner earns WINNER_POINTS, an exact score
// EXACT_POINTS in total (not on top of the winner's).
const WINNER_POINTS = 1;
const EXACT_POINTS = 2;

// [{name, predicted, correct, exact, points, rank}], best first. Ties (same points
// and exact) share a rank; the name breaks them for display order.
function rankLeaderboard(matches, predictions) {
    const finished = new Map(matches.map(m => [m.id, m]));
    const byName = new Map();
    predictions.forEach(p => {
        const m = finished.get(p.id);
        if (!m) return;
        if (!byName.has(p.name)) byName.set(p.name, {name: p.name, predicted: 0, correct: 0, exact: 0, points: 0});
        const e = byName.get(p.name);
        // Percentage predictions (60:40) count like any other, but earn no points.
        const scores = !isPercentPrediction(p);
        e.predicted++;
        if (p.score_a === m.score_a && p.score_b === m.score_b) {
            e.exact++;
            e.correct++;
            if (scores) e.points += EXACT_POINTS;
        } else if (sameOutcome(p, m)) {
            e.correct++;
            if (scores) e.points += WINNER_POINTS;
        }
    });
    const rows = [...byName.values()].sort((a, b) =>
        b.points - a.points || b.exact - a.exact || a.name.localeCompare(b.name));
    rows.forEach((r, i) => {
        const prev = rows[i - 1];
        r.rank = prev && prev.points === r.points && prev.exact === r.exact ? prev.rank : i + 1;
    });
    return rows;
}

// A league prediction is scored against its group's standings as they stand now, so a
// league still ahead of its first match already ranks everyone by how well its picks fit
// the seeding the table starts from.
// Per predicted team, with `diff` = |predicted place - current place| and
//   max = teams in the group - 1: a team earns (max - diff) — never negative, since no
//   pick can be more than max places off, and max for an exact one. A group's sum is
//   divided by (max * the picks the user could have made there), the most this user
//   could score, and scaled to STAGE_POINTS, shared equally by the stage's groups (40
//   for one group, 20 each for two). A perfect league is worth exactly STAGE_POINTS and
//   every place a pick is off costs it its full share; leaving a pick out costs the
//   whole share a correct one would have added. The total over a user's groups is
//   rounded to quarters, the exact number shown on hover.
//   exact: diff is 0; top: the team currently sits inside the predicted range, the
//   top `pick_count` of its group (4, or what the admin panel sets for the stage).
const STAGE_POINTS = 40;
const roundQuarter = x => Math.round(x * 4) / 4;

// Every group's share of its stage's points: STAGE_POINTS for a stage on its own, half
// of it where the stage holds two groups, and so on. Computed over a whole tournament,
// so a single group's table still shows only what that group adds up to.
function groupWeights(standingRows) {
    const stages = new Map();
    standingRows.forEach(r => {
        if (!stages.has(r.stage_number)) stages.set(r.stage_number, new Set());
        stages.get(r.stage_number).add(r.group_id);
    });
    const weights = new Map();
    stages.forEach(ids => ids.forEach(g => weights.set(g, STAGE_POINTS / ids.size)));
    return weights;
}

// [{name, leagues, points, pointsExact, exact, top, rank}], best first: most points (the
// exact sum, not the rounded one shown, so two equal-looking scores still read in order),
// then exact, then teams inside the predicted range. Ties share a rank.
function rankLeaguePredictions(standingRows, predictions, groupWeight = groupWeights(standingRows)) {
    const current = new Map();
    const teamSizes = new Map();
    const pickCount = new Map();
    standingRows.forEach(r => {
        // A row without a usable pick_count scores against the server's default (the
        // shared constant), so a group's points are never divided by zero slots.
        const picks = Number(r.pick_count);
        pickCount.set(r.group_id, picks > 0 ? picks : DEFAULT_PICK_COUNT);
        teamSizes.set(r.group_id, (teamSizes.get(r.group_id) ?? 0) + 1);
        current.set(`${r.group_id}:${r.team_id}`, r.position);
    });
    const maxPickPoints = groupId => teamSizes.get(groupId) - 1;
    // The picks a user was expected to make: the stage's pick count, cut down to the
    // group's size, since nobody can predict more teams than it holds.
    const pickSlots = groupId => Math.min(pickCount.get(groupId), teamSizes.get(groupId));

    const byName = new Map();
    // name -> group_id -> summed points of its scored picks
    const perGroup = new Map();
    predictions.forEach(p => {
        const now = current.get(`${p.group_id}:${p.team_id}`);
        if (now === undefined) return;
        if (!byName.has(p.name)) {
            byName.set(p.name, {name: p.name, leagues: 0, points: 0, pointsExact: 0, exact: 0, top: 0});
            perGroup.set(p.name, new Map());
        }
        const e = byName.get(p.name);
        const g = perGroup.get(p.name);
        const diff = Math.abs(p.position - now);
        g.set(p.group_id, (g.get(p.group_id) ?? 0) + maxPickPoints(p.group_id) - diff);
        if (diff === 0) e.exact++;
        if (now <= pickCount.get(p.group_id)) e.top++;
    });
    byName.forEach((e, name) => {
        perGroup.get(name).forEach((sum, groupId) => {
            const max = maxPickPoints(groupId);
            // Picks already stored outlive a lowered pick count, so a group can hold more
            // slots' worth of points than it has: cap it at its share of the stage.
            if (max > 0) e.pointsExact += Math.min(1, sum / (max * pickSlots(groupId))) * groupWeight.get(groupId);
            e.leagues++;
        });
        e.points = roundQuarter(e.pointsExact);
    });
    const key = e => [-e.pointsExact, -e.exact, -e.top];
    // Sums of the same value can differ in their last bits; that is still a tie.
    const cmp = (a, b) => key(a).map((v, i) => v - key(b)[i]).find(d => Math.abs(d) > 1e-9) ?? 0;
    const rows = [...byName.values()].sort((a, b) => cmp(a, b) || a.name.localeCompare(b.name));
    rows.forEach((r, i) => {
        r.rank = i && cmp(rows[i - 1], r) === 0 ? rows[i - 1].rank : i + 1;
    });
    return rows;
}

function showLeaderboardPanel(panels, buttons, active) {
    panels.forEach((p, i) => {
        p.node.classList.toggle('d-none', p !== active);
        buttons[i].classList.toggle('active', p === active);
    });
}

// ============== Stages and groups of a leaderboard ==============
// Both tables open on everyone combined, then a category per stage with a tab per group
// of it below and an "All" ahead of those, holding the stage's groups together — the
// same two lines the matches and standings views use. Every tab ranks on its own subset,
// so each one is a race of its own (a group's table tops out at STAGE_POINTS by itself).
// Neither line is kept in the URL.

const ALL_TAB = 'All';

const tabButton = (label, onClick) => {
    const btn = makeEl('button', {className: 'tab-btn btn category-btn', textContent: label});
    btn.addEventListener('click', onClick);
    return btn;
};

// Two lines of tabs above one table each: a button per category, and under it the tabs
// of the open category. A category with a single tab shows no second line, and a tab's
// `build` only runs the first time it opens, so a leaderboard with a tab per group
// builds no table nobody looks at.
function leaderboardTabs(categories) {
    const panel = makeEl('div');
    const nodeOf = tab => tab.node ??= tab.build();
    const hasGroups = category => category.tabs.length > 1;
    if (categories.length < 2 && !hasGroups(categories[0])) return nodeOf(categories[0].tabs[0]);

    const cats = makeEl('div', {className: 'd-flex flex-wrap'});
    const subs = makeEl('div', {className: 'd-flex flex-wrap'});
    categories.forEach(category => {
        category.button = tabButton(category.label, () => select(category.tabs[0]));
        category.tabs.forEach(tab => {
            tab.button = tabButton(tab.label, () => select(tab));
        });
        cats.append(category.button);
    });
    const select = active => {
        const category = categories.find(c => c.tabs.includes(active));
        const shown = nodeOf(active);
        if (shown.parentElement !== panel) panel.append(shown);
        categories.forEach(c => {
            c.button.classList.toggle('active', c === category);
            c.tabs.forEach(t => {
                t.button.classList.toggle('active', t === active);
                if (t.node) setHidden(t.node, t !== active);
            });
        });
        subs.replaceChildren(...category.tabs.map(t => t.button));
        setHidden(subs, !hasGroups(category));
    };
    const bars = makeEl('div', {className: 'd-flex flex-column mb-3'});
    bars.append(cats, subs);
    panel.append(bars);
    select(categories[0].tabs[0]);
    return panel;
}

// A tab covers one stage/group pair: a section key without the round, so a whole league
// group or bracket is one tab. A match with no group (a seeding week) is named by its
// round instead, which is what the matches view shows for it.
const matchSubgroupKey = m => [m.stage_name ?? '', m.group_name ?? '', m.group_name ? '' : m.round_name ?? '']
    .join(SECTION_SEP);
const groupSubgroupKey = r => [r.stage_name ?? '', r.group_name ?? '', ''].join(SECTION_SEP);
// A key's stage and group with its round blanked, so ordering falls through to the
// league (Erste < Zweite < …) and the group name.
const stageGroupOf = key => {
    const [stage, group] = sectionParts(key);
    return [stage, group, ''].join(SECTION_SEP);
};

// One category per stage of `items`, its tabs the stage's groups, both in the order the
// matches view uses, with "All" in front of them once a stage has more than one.
// `tabOf(label, items)` builds a tab, or returns null to leave that group out; a stage
// whose groups all drop out gets no category.
function stageCategories(items, keyOf, tabOf) {
    const pairs = [...groupBy(items, keyOf)].map(([key, listed]) => {
        const [stage, ...rest] = sectionParts(key);
        return {key, stage, label: rest.find(Boolean) ?? stage, items: listed.map(([item]) => item)};
    }).sort((a, b) => sectionOrder(stageGroupOf(a.key), stageGroupOf(b.key)));
    return [...groupBy(pairs, p => p.stage)].map(([stage, listed]) => {
        const groups = listed.map(([pair]) => pair);
        const tabs = groups.map(g => tabOf(g.label, g.items)).filter(Boolean);
        if (tabs.length > 1) tabs.unshift(tabOf(ALL_TAB, groups.flatMap(g => g.items)));
        return {label: stage, tabs: tabs.filter(Boolean)};
    }).filter(category => category.tabs.length);
}

const subgroupTable = (rows, columns, empty, tables = null, makeLink = predictorLink) => rows.length
    ? leaderboardTable(rows, columns, tables, makeLink)
    : statusLine({text: empty});

// Everyone on the tournament's leagues, then everyone on one stage or group.
// Every table scores with the weights of the whole tournament, so a group's own table
// tops out at the share it adds to the total. The Leagues column counts the groups a
// score spans, which a group's table doesn't need. Each name links to its picks in the
// Standings view: the tab's group, or on an All tab the first of its groups they predicted.
function leagueLeaderboard(standingRows, standingPicks) {
    const weights = groupWeights(standingRows);
    return leaderboardTabs([
        {
            label: ALL_TAB,
            tabs: [{
                label: ALL_TAB,
                build: () => subgroupTable(rankLeaguePredictions(standingRows, standingPicks, weights), LEAGUE_COLUMNS,
                    'No league predictions yet.', predictorTables(standingRows, standingRows, standingPicks)),
            }],
        },
        ...stageCategories(standingRows, groupSubgroupKey, (label, items) => {
            const groups = new Set(items.map(r => r.group_id));
            const picks = standingPicks.filter(p => groups.has(p.group_id));
            if (!picks.length) return null;
            const max = [...groups].reduce((sum, g) => sum + weights.get(g), 0);
            return {
                label,
                build: () => subgroupTable(rankLeaguePredictions(items, picks, weights), leagueGroupColumns(max),
                    'No predictions on this league yet.', predictorTables(items, standingRows, picks)),
            };
        }),
    ]);
}

// Everyone who picked a bracket of the tournament, then a category per bracket stage with
// a tab per bracket of it (and an "All" ahead of them where the stage holds several). A
// bracket's picks produce a final order, scored against the real one like a league
// prediction against its table (scoreBracket in bracket-order.js): a stage is worth
// STAGE_POINTS, shared by its brackets. Every table scores with the weights of the whole
// tournament, so a bracket's own table tops out at the share it adds to the total. A
// bracket nobody picked gets no tab. Each name links to that person's picks on the
// bracket: the tab's, or on an All tab the first of its brackets they picked.
function bracketLeaderboard(brackets, picks) {
    const weights = bracketWeights(brackets, STAGE_POINTS);
    const onBracket = b => picksOnBracket(b, picks);
    const rowsOf = list => rankBracketPredictions(list, picks, weights)
        .map(r => ({...r, points: roundQuarter(r.pointsExact)}));
    // name -> the first bracket of `list` they picked.
    const firstBrackets = list => {
        const first = new Map();
        list.forEach(b => onBracket(b).forEach(p => {
            if (!first.has(p.name)) first.set(p.name, b);
        }));
        return first;
    };
    const makeLink = (name, bracket) => bracketPredictorLink(name, bracket, brackets);
    const tab = (label, list, columns, empty) => ({
        label,
        build: () => subgroupTable(rowsOf(list), columns, empty, firstBrackets(list), makeLink),
    });
    const stages = new Map();
    brackets.forEach(b => pushTo(stages, b.stage, b));
    return leaderboardTabs([
        {label: ALL_TAB, tabs: [tab(ALL_TAB, brackets, BRACKET_COLUMNS, 'No bracket predictions yet.')]},
        ...[...stages].map(([stage, list]) => {
            const tabs = list.filter(b => onBracket(b).length)
                .map(b => tab(list.length > 1 ? b.label : stage, [b], bracketTabColumns(weights.get(b)),
                    'No predictions on this bracket yet.'));
            if (tabs.length > 1) {
                tabs.unshift(tab(ALL_TAB, list, BRACKET_COLUMNS, 'No predictions on these brackets yet.'));
            }
            return {label: stage, tabs};
        }).filter(category => category.tabs.length),
    ]);
}

// Everyone on the tournament's finished matches, then everyone on one group of matches.
function matchLeaderboard(matches, predictions) {
    return leaderboardTabs([
        {
            label: ALL_TAB,
            tabs: [{
                label: ALL_TAB,
                build: () => subgroupTable(rankLeaderboard(matches, predictions), LEADERBOARD_COLUMNS,
                    'No predictions on finished matches yet.'),
            }],
        },
        ...stageCategories(matches, matchSubgroupKey, (label, items) => {
            const ids = new Set(items.map(m => m.id));
            const picks = predictions.filter(p => ids.has(p.id));
            if (!picks.length) return null;
            return {
                label,
                build: () => subgroupTable(rankLeaderboard(items, picks), LEADERBOARD_COLUMNS,
                    'No predictions on these matches yet.'),
            };
        }),
    ]);
}

async function renderLeaderboard(id) {
    const root = $('leaderboard');
    renderStatus(root, {text: 'Loading…'});
    try {
        // The matches and standings of the page, from the same loads the other views
        // already ran, so opening this one never asks the server for them again.
        const [allMatches, standingRows, standingPicks, brackets, bracketRows] = await Promise.all([
            loadMatches(id),
            loadStandingsRows(id),
            loadStandingPredictions(id),
            loadBrackets(id),
            loadBracketPredictions(id),
        ]);
        const matches = allMatches.filter(m => m.score_a != null && m.score_b != null);
        const predictions = matches.length
            ? await api('/api/predictions', {method: 'POST', body: matches.map(m => m.id)})
            : [];
        // League predictions come first; the bracket panel only where there are brackets.
        const panels = [
            {label: 'League predictions', node: leagueLeaderboard(standingRows, standingPicks)},
            ...(brackets.length
                ? [{label: 'Bracket predictions', node: bracketLeaderboard(brackets, bracketRows)}]
                : []),
            {label: 'Match predictions', node: matchLeaderboard(matches, predictions)},
        ];
        const bar = makeEl('div', {className: 'd-flex flex-wrap mb-3'});
        const buttons = panels.map(panel => {
            const btn = makeEl('button', {className: 'tab-btn btn category-btn', textContent: panel.label});
            btn.addEventListener('click', () => showLeaderboardPanel(panels, buttons, panel));
            bar.append(btn);
            return btn;
        });
        root.replaceChildren(bar, ...panels.map(p => p.node));
        showLeaderboardPanel(panels, buttons, panels[0]);
    } catch (e) {
        // Let the next open try again.
        leaderboardLoad = null;
        // api() already toasted a rate limit; the panel must not add a refresh hint that
        // a reload can't honour, since waiting is what fixes that one.
        renderStatus(root, {
            cls: 'text-danger',
            text: e.rateLimited
                ? 'Too many requests — please wait a moment and try again.'
                : 'Failed to load leaderboard. Please refresh.',
        });
    }
}

// `asc` is the direction a column sorts in on its first click: rank and name read
// top-down, the counts biggest first.
const LEADERBOARD_COLUMNS = [
    {key: 'rank', head: 'Rank', cls: 'standings-rank', asc: true},
    {
        key: 'name', head: 'Name', cls: 'standings-team text-truncate', asc: true,
        compare: (a, b) => a.name.localeCompare(b.name), cell: r => escapeHtml(r.name)
    },
    {key: 'predicted', head: 'Predicted', cls: 'standings-num', title: 'Predictions on finished matches'},
    {key: 'correct', head: 'Winners', cls: 'standings-num', title: 'Correct winners, exact scores included'},
    {key: 'exact', head: 'Exact', cls: 'standings-num', title: 'Exact scores'},
    {
        key: 'accuracy',
        head: '%',
        cls: 'standings-num',
        title: 'Accuracy: share of predictions with the correct winner',
        compare: (a, b) => a.correct / a.predicted - b.correct / b.predicted,
        cell: r => escapeHtml(`${Math.round(100 * r.correct / r.predicted)}%`)
    },
    {
        key: 'points', head: 'Points', cls: 'standings-num fw-semibold',
        title: `${WINNER_POINTS} per correct winner, ${EXACT_POINTS} per exact score`
    },
];

const RANK_NAME_COLUMNS = LEADERBOARD_COLUMNS.slice(0, 2);

// League predictions; Points is the main score, higher is better.
const LEAGUE_COLUMNS = [
    ...RANK_NAME_COLUMNS,
    {key: 'leagues', head: 'Leagues', cls: 'standings-num', title: 'Leagues with a scored prediction'},
    {
        key: 'top', head: 'In top', cls: 'standings-num',
        title: 'Predicted teams currently inside the predicted range (the top 4 of their league, or as many as it asks for)'
    },
    {key: 'exact', head: 'Exact', cls: 'standings-num', title: 'Teams predicted on exactly their current place'},
    {
        key: 'points', head: 'Points', cls: 'standings-num fw-semibold',
        title: `Up to ${STAGE_POINTS} per league (shared by its groups), less for every place a pick is off. Rounded to quarters, the exact number on hover`,
        compare: (a, b) => a.pointsExact - b.pointsExact,
        cell: r => exactCell(r.points.toFixed(2), r.pointsExact)
    },
];

// One group's (or one stage's) table: everyone on that subset alone, so the Leagues
// column, which counts the groups a score spans, has nothing to say, and Points says
// what its groups are worth in the total.
const leagueGroupColumns = max => {
    const cap = String(Number(max.toFixed(2)));
    const whole = max === STAGE_POINTS ? '' : `, ${STAGE_POINTS} for the whole league`;
    return LEAGUE_COLUMNS.filter(c => c.key !== 'leagues')
        .map(c => c.key === 'points'
            ? {...c, title: `Up to ${cap} here${whole}, less for every place a pick is off. Rounded to quarters, the exact number on hover`}
            : c);
};

// Bracket predictions; Points is the main score, higher is better.
const BRACKET_COLUMNS = [
    ...RANK_NAME_COLUMNS,
    {key: 'brackets', head: 'Brackets', cls: 'standings-num', title: 'Brackets with a prediction'},
    {key: 'exact', head: 'Exact', cls: 'standings-num', title: 'Teams predicted on exactly their final place'},
    {
        key: 'points', head: 'Points', cls: 'standings-num fw-semibold',
        title: `Up to ${STAGE_POINTS} per bracket stage (shared by its brackets), less for every place a team is off. Rounded to quarters, the exact number on hover`,
        compare: (a, b) => a.pointsExact - b.pointsExact,
        cell: r => exactCell(r.points.toFixed(2), r.pointsExact)
    },
];

// One bracket's table: the Brackets column, which counts the brackets a score spans, has
// nothing to say, and Points says what the bracket is worth in the total.
const bracketTabColumns = max => {
    const cap = String(Number(max.toFixed(2)));
    const whole = max === STAGE_POINTS ? '' : `, ${STAGE_POINTS} for the whole stage`;
    return BRACKET_COLUMNS.filter(c => c.key !== 'brackets')
        .map(c => c.key === 'points'
            ? {...c, title: `Up to ${cap} here${whole}, less for every place a team is off. Rounded to quarters, the exact number on hover`}
            : c);
};

// A sortableTable (app.js) of leaderboard rows. They arrive in rank order, and the sort
// is stable, so ties keep that order either way. The rank shown is always the points rank.
// `tables` (name -> where their picks are: a ?table= param from predictorTables, or a
// bracket) turns the names into links there, built by `makeLink`; a name it lacks stays
// plain text.
function leaderboardTable(rows, columns, tables = null, makeLink = predictorLink) {
    const {card, trs} = sortableTable(rows, columns, {
        sortKey: 'rank',
        tableClass: 'leaderboard-table',
        bodyClass: 'leaderboard-scroll',
    });
    // The logged-in user's name is marked; empty when logged out.
    const me = $('user-menu').classList.contains('d-none') ? '' : $('user-name').textContent;
    trs.forEach((tr, r) => {
        const table = tables?.get(r.name);
        if (table) tr.querySelector('.standings-team').replaceChildren(makeLink(r.name, table));
        if (r.name !== me) return;
        tr.querySelector('.standings-team').append(' ', makeEl('span', {
            className: 'leaderboard-you',
            textContent: 'You',
        }));
    });
    return card;
}

// A name opening its picks on one standings table. A plain left click stays on the page
// (openStandingsPredictor); a modified or middle click follows the href, like a team link.
function predictorLink(name, table) {
    const link = makeEl('a', {
        className: 'predictor-link',
        href: standingsPredictorHref(state.activeTournament, table, name),
        textContent: name,
        title: `${name}'s prediction in the standings`,
    });
    link.addEventListener('click', e => {
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        openStandingsPredictor(table, name);
    });
    return link;
}

// A name opening its picks on one bracket, the same way: in place on a plain left click
// (openBracketPredictor), by its href otherwise. `brackets` are all of the tournament's,
// which tell whether the tab's param needs the bracket's own key.
function bracketPredictorLink(name, bracket, brackets) {
    const link = makeEl('a', {
        className: 'predictor-link',
        href: bracketPredictorHref(state.activeTournament, bracket, brackets, name),
        textContent: name,
        title: `${name}'s bracket`,
    });
    link.addEventListener('click', e => {
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        openBracketPredictor(bracket, name);
    });
    return link;
}
