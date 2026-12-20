// ============== Bracket order ==============
// What follows from bracket picks, as plain data: the final order a bracket's shape
// defines, who a set of picks (or the real results) puts on which place, the community's
// bracket, and how a prediction scores against the real order. bracket-picks.js draws it
// and leaderboard.js ranks with it.
//
// Nothing here touches the document or any other file's names, and everything is a
// function declaration, so the file can be loaded on its own and checked from Node.
//
// A `node` is an /api/bracket node. A `pick` is {winner, loser} in team ids: who wins a
// node and who loses it. `picks` is a Map from node id to pick; the real results come in
// the same shape (realPicks), so one set of functions serves both.

// The nodes feeding `node` from inside the bracket, as [{id, type}], type being 'winner'
// or 'loser': which of the feeding node's two teams moves on into this one.
function bracketSources(node, byId) {
    return [[node.source_a, node.source_type_a], [node.source_b, node.source_type_b]]
        .filter(([id]) => id != null && byId.has(id))
        .map(([id, type]) => ({id, type}));
}

// The shape of a bracket: per node its column (the longest feed path leading to it) and
// how many losses a team in it has taken at most on the way, plus the nodes in an order
// that has every node after the ones feeding it.
function bracketShape(nodes) {
    const byId = new Map(nodes.map(n => [n.node_id, n]));
    const col = new Map();
    const losses = new Map();
    const visit = id => {
        if (col.has(id)) return;
        // Set before the sources are visited: guards against a malformed cycle.
        col.set(id, 0);
        losses.set(id, 0);
        let c = 0, l = 0;
        for (const s of bracketSources(byId.get(id), byId)) {
            visit(s.id);
            c = Math.max(c, col.get(s.id) + 1);
            l = Math.max(l, losses.get(s.id) + (s.type === 'loser' ? 1 : 0));
        }
        col.set(id, c);
        losses.set(id, l);
    };
    nodes.forEach(n => visit(n.node_id));
    const order = nodes.slice().sort((a, b) => col.get(a.node_id) - col.get(b.node_id));
    return {byId, col, losses, order};
}

// Where teams leave the bracket, best place first, as [{node_id, side, place}]. An exit is
// the winner or loser side of a node that no node of the bracket takes on, so every team
// leaves through exactly one. Teams that win a last match come first, those with fewer
// losses on the way ahead (a Winners Bracket survivor above a Losers Bracket one); then
// the eliminated teams, the latest elimination first. Exits that compare equal share a
// place and the next one skips ahead (1, 2, 3, 3, 5), so an exit's place depends on the
// bracket's shape alone, never on who ends up in it.
function bracketExits(nodes) {
    const {byId, col, losses} = bracketShape(nodes);
    const taken = new Set();
    for (const n of nodes) {
        for (const s of bracketSources(n, byId)) taken.add(`${s.id}\u0000${s.type}`);
    }
    const exits = [];
    for (const n of nodes) {
        for (const side of ['winner', 'loser']) {
            if (taken.has(`${n.node_id}\u0000${side}`)) continue;
            const key = side === 'winner' ? [0, losses.get(n.node_id)] : [1, -col.get(n.node_id)];
            exits.push({node_id: n.node_id, side, key});
        }
    }
    exits.sort((a, b) => a.key[0] - b.key[0] || a.key[1] - b.key[1]);
    let place = 0;
    return exits.map((e, i) => {
        const prev = exits[i - 1];
        if (!prev || prev.key[0] !== e.key[0] || prev.key[1] !== e.key[1]) place = i + 1;
        return {node_id: e.node_id, side: e.side, place};
    });
}

// The real results in the shape of picks. A node is decided once it has both teams and
// two different scores, the higher one winning (a forfeit is -1 against 0). A draw, a
// double forfeit and a node without a score are undecided and get no entry.
function realPicks(nodes) {
    const picks = new Map();
    for (const n of nodes) {
        if (n.team_a_id == null || n.team_b_id == null) continue;
        if (n.score_a == null || n.score_b == null || n.score_a === n.score_b) continue;
        const aWon = n.score_a > n.score_b;
        picks.set(n.node_id, {
            winner: aWon ? n.team_a_id : n.team_b_id,
            loser: aWon ? n.team_b_id : n.team_a_id,
        });
    }
    return picks;
}

// The order `picks` produce: [{place, team, node_id, side}] for every exit whose node has
// a pick, best place first.
function orderOf(exits, picks) {
    return exits.filter(e => picks.has(e.node_id))
        .map(e => ({place: e.place, team: picks.get(e.node_id)[e.side], node_id: e.node_id, side: e.side}));
}

// The two teams of a node for someone holding `picks`, as [team | null, team | null]: on
// each side the node's real team where it has one, else the winner or loser (as that side
// asks) of their pick on the node feeding it, else nobody. The server checks a submitted
// tree by the same rule (bracket_picks_fit in src/predictions.rs).
function slotTeams(node, picks, byId) {
    const side = (team, source, type) => {
        if (team != null) return team;
        const pick = source != null && byId.has(source) ? picks.get(source) : null;
        return pick && (type === 'winner' || type === 'loser') ? pick[type] : null;
    };
    return [
        side(node.team_a_id, node.source_a, node.source_type_a),
        side(node.team_b_id, node.source_b, node.source_type_b),
    ];
}

// `picks` without the ones that don't fit the bracket: a pick stays when its two teams
// are the two teams its node has for the picks kept before it. So a changed pick takes
// along every later one that named a team which no longer gets there, and a pick on a
// seed toornament has since changed goes with everything resting on it.
function fittingPicks(nodes, picks) {
    const {byId, order} = bracketShape(nodes);
    const kept = new Map();
    for (const node of order) {
        const pick = picks.get(node.node_id);
        if (!pick) continue;
        const [a, b] = slotTeams(node, kept, byId);
        if (a == null || b == null || a === b) continue;
        const fits = (pick.winner === a && pick.loser === b) || (pick.winner === b && pick.loser === a);
        if (fits) kept.set(node.node_id, pick);
    }
    return kept;
}

// The community's bracket from everyone's picks ([{node_id, winner, loser}], any number
// per node), as a Map from node id to {winner, loser, share}. Built forward from the
// seeds: a node's two teams are the ones the community's own picks send there, and of
// those two the winner is the one more people named as this node's winner, a tie going
// to the node's first side. `share` is that count over all picks on the node (0..1). A
// node the community's tree can't fill, or where nobody named either of its two teams as
// the winner, has no pick.
function communityPicks(nodes, allPicks) {
    const {byId, order} = bracketShape(nodes);
    const onNode = new Map();
    for (const p of allPicks) {
        if (!onNode.has(p.node_id)) onNode.set(p.node_id, []);
        onNode.get(p.node_id).push(p);
    }
    const community = new Map();
    for (const node of order) {
        const picks = onNode.get(node.node_id) ?? [];
        const [a, b] = slotTeams(node, community, byId);
        if (a == null || b == null || a === b) continue;
        const forA = picks.filter(p => p.winner === a).length;
        const forB = picks.filter(p => p.winner === b).length;
        if (!forA && !forB) continue;
        const aWins = forA >= forB;
        community.set(node.node_id, {
            winner: aWins ? a : b,
            loser: aWins ? b : a,
            share: Math.max(forA, forB) / picks.length,
        });
    }
    return community;
}

// How `picks` score against the real order, the league way: with `max` the most places a
// pick can be off (the last place - 1) and `n` the exits, every team that has really left
// the bracket earns max - |predicted place - real place|, and `fraction` is the sum over
// max * n, the most anyone can score (0..1). A team the picks gave no place earns
// nothing, and so does one that is still playing. `exact` counts the teams predicted on
// exactly their real place.
function scoreBracket(nodes, picks) {
    const exits = bracketExits(nodes);
    const n = exits.length;
    const max = n ? exits[n - 1].place - 1 : 0;
    const predicted = new Map(orderOf(exits, picks).map(e => [e.team, e.place]));
    let sum = 0, exact = 0;
    for (const e of orderOf(exits, realPicks(nodes))) {
        const place = predicted.get(e.team);
        if (place == null) continue;
        sum += Math.max(0, max - Math.abs(place - e.place));
        if (place === e.place) exact++;
    }
    return {fraction: max * n ? Math.min(1, sum / (max * n)) : 0, exact, max, n};
}

// Every bracket's share of its stage's points: `stagePoints` for a stage with one bracket,
// half of it each where the stage holds two, and so on, like a league stage's groups.
// A bracket here is an entry {stage, nodes, ...}; the Map is keyed by the entry itself.
function bracketWeights(brackets, stagePoints) {
    const perStage = new Map();
    brackets.forEach(b => perStage.set(b.stage, (perStage.get(b.stage) ?? 0) + 1));
    return new Map(brackets.map(b => [b, stagePoints / perStage.get(b.stage)]));
}

// Everyone with a pick on one of `brackets`, ranked: [{name, brackets, exact, pointsExact,
// rank}], best first. `picks` are everyone's ([{name, node_id, winner, loser}]). A bracket
// adds its scoreBracket fraction times its weight; `brackets` counts the brackets a
// person picked, `exact` their teams on exactly the real place. Most points first, then
// most exact; ties share a rank and the name only orders them for display. Someone whose
// bracket has no team out yet is listed with nothing.
function rankBracketPredictions(brackets, picks, weights) {
    const byName = new Map();
    for (const bracket of brackets) {
        const ids = new Set(bracket.nodes.map(n => n.node_id));
        const perName = new Map();
        for (const p of picks) {
            if (!ids.has(p.node_id)) continue;
            if (!perName.has(p.name)) perName.set(p.name, new Map());
            perName.get(p.name).set(p.node_id, {winner: p.winner, loser: p.loser});
        }
        for (const [name, own] of perName) {
            if (!byName.has(name)) byName.set(name, {name, brackets: 0, exact: 0, pointsExact: 0});
            const entry = byName.get(name);
            const score = scoreBracket(bracket.nodes, own);
            entry.brackets++;
            entry.exact += score.exact;
            entry.pointsExact += score.fraction * weights.get(bracket);
        }
    }
    const key = e => [-e.pointsExact, -e.exact];
    // Sums of the same value can differ in their last bits; that is still a tie.
    const cmp = (a, b) => key(a).map((v, i) => v - key(b)[i]).find(d => Math.abs(d) > 1e-9) ?? 0;
    const rows = [...byName.values()].sort((a, b) => cmp(a, b) || a.name.localeCompare(b.name));
    rows.forEach((r, i) => {
        r.rank = i && cmp(rows[i - 1], r) === 0 ? rows[i - 1].rank : i + 1;
    });
    return rows;
}
