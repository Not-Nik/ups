// ============== Bracket picks ==============
// Predicting a whole bracket: above every match of a bracket sits the user's pick for that
// slot, who wins it. The winners (and, in a double elimination, the losers) of the picks
// fill the later slots, so the whole tree can be picked before a single match is played,
// and the picks add up to a predicted final order ("Your order", under the bracket).
// Picks are submitted per stage through /api/submit and lock with the stage's first
// result (`open` on a bracket entry). They are not match predictions and carry no score.
//
// bracket.js draws the bracket and calls in here: bracketPad for the room the boxes need,
// decorateBracketBlock to put them on a drawn block. What picks mean (slots, the order)
// is bracket-order.js. Loaded after both.

// Height of a collapsed pick box, which is what a bracket's rows grow by per box.
const PICK_BOX_H = 28;

const bracketPicks = {
    // Everyone's picks of the tournament, the rows of /api/bracket/predictions/:id.
    all: [],
    // The user's own picks as they stand on the page, unsubmitted changes included:
    // stage_id -> Map(node_id -> {winner, loser}).
    mine: new Map(),
    // stage_id -> picksKey of what the server holds for the user, to tell a change.
    saved: new Map(),
    // bracket entry -> what decorateBracketBlock put on its block.
    views: new Map(),
};

// One string per set of picks, whatever order they were made in.
const picksKey = picks => JSON.stringify([...picks].map(([id, p]) => [id, p.winner, p.loser]).sort());

// The nodes of every bracket of a stage together. Picks are stored and replaced per
// stage, so whatever checks or sends them has to look at all of its brackets.
const stageNodes = (brackets, stageId) => brackets.filter(b => b.stage_id === stageId).flatMap(b => b.nodes);

const picksOnBracket = (bracket, rows) => {
    const ids = new Set(bracket.nodes.map(n => n.node_id));
    return rows.filter(p => ids.has(p.node_id));
};

// Load everyone's picks and take the user's own out of them (by `myName`, so after it is
// known). A stage that still takes picks drops the ones that no longer fit its bracket
// (toornament changed a seed since), with whatever rested on them, so the user sees what
// to pick again; a locked stage shows them as stored.
async function loadBracketPicks(id, brackets) {
    bracketPicks.all = (await tryFetch(() => loadBracketPredictions(id))) ?? [];
    bracketPicks.mine = new Map();
    bracketPicks.saved = new Map();
    bracketPicks.views = new Map();
    for (const stageId of new Set(brackets.map(b => b.stage_id))) {
        const nodes = stageNodes(brackets, stageId);
        const stored = storedPicks(nodes);
        const open = brackets.find(b => b.stage_id === stageId).open;
        bracketPicks.saved.set(stageId, picksKey(stored));
        bracketPicks.mine.set(stageId, open ? fittingPicks(nodes, stored) : stored);
    }
    updateSubmitAll();
}

// The stages whose picks on the page differ from what the server holds: what the page's
// "Submit Predictions" counts, one per stage, and sends. A stage that takes no picks any
// more has nothing to send.
const pendingBracketStages = () => [...new Set(state.brackets.filter(b => b.open).map(b => b.stage_id))]
    .filter(id => picksKey(bracketPicks.mine.get(id) ?? new Map()) !== (bracketPicks.saved.get(id) ?? picksKey(new Map())));

// What the server holds for the user on `nodes`, as a picks Map.
function storedPicks(nodes) {
    const ids = new Set(nodes.map(n => n.node_id));
    return new Map(bracketPicks.all
        .filter(p => myName && p.name === myName && ids.has(p.node_id))
        .map(p => [p.node_id, {winner: p.winner, loser: p.loser}]));
}

// Whoever is logged in now need not be who the page loaded its picks for: a login from the
// header changes the account without a reload. A submit replaces everything the account
// has stored on the stage, so before one, that account's stored picks are taken under the
// ones made on this page (which win where both name a slot, and take along whatever no
// longer fits them). Answers 'same' when the account is the one the page knows, 'clean'
// when a new one has nothing stored on any of `stageIds`, 'adopted' when stored picks of
// one of those stages came onto the page that it had not shown, and 'failed' when the
// account or its picks could not be read: then nothing may be sent.
async function adoptAccountPicks(stageIds) {
    if (!getToken()) return 'same';
    const me = await tryFetch(loadMe);
    if (!me?.name) return 'failed';
    if (me.name === myName) return 'same';
    const all = await tryFetch(() => loadBracketPredictions(state.activeTournament));
    if (!all) return 'failed';
    myName = me.name;
    bracketPicks.all = all;
    let adopted = false;
    for (const id of new Set(state.brackets.map(b => b.stage_id))) {
        const nodes = stageNodes(state.brackets, id);
        const stored = storedPicks(nodes);
        bracketPicks.saved.set(id, picksKey(stored));
        if (!stored.size) continue;
        if (stageIds.includes(id)) adopted = true;
        const open = state.brackets.find(b => b.stage_id === id).open;
        const merged = new Map([...stored, ...(bracketPicks.mine.get(id) ?? new Map())]);
        bracketPicks.mine.set(id, open ? fittingPicks(nodes, merged) : stored);
    }
    bracketPicks.views.forEach(renderBracketPicks);
    return adopted ? 'adopted' : 'clean';
}

const myPicks = bracket => bracketPicks.mine.get(bracket.stage_id) ?? new Map();

// A bracket can be picked while its stage is open and it has been drawn: a slot needs
// its two teams, so an undrawn bracket has nothing to pick yet.
const isPickable = bracket =>
    bracket.open && bracket.nodes.some(n => n.team_a_id != null && n.team_b_id != null);

const hasMyPicks = bracket => bracket.nodes.some(n => myPicks(bracket).has(n.node_id));

// The room a bracket's cards need for their pick boxes: one box above each for the user's
// pick, where the bracket can be picked or they have picks on it, and one below for the
// community's or one person's, where anybody picked it. A bracket with neither is drawn
// exactly as it was before there were picks. `head` is the room above the first row for
// its upper boxes to expand into, one more line: the block scrolls sideways and so cuts
// off whatever reaches above it, and nothing else is sure to be there (a bracket of one
// branch has no label, and the bar is hidden while nobody has picked).
function bracketPad(bracket) {
    const top = isPickable(bracket) || hasMyPicks(bracket) ? PICK_BOX_H : 0;
    return {
        top,
        bottom: picksOnBracket(bracket, bracketPicks.all).length ? PICK_BOX_H : 0,
        head: top,
    };
}

// Team id -> {name, logo}, from the real teams of the bracket's nodes. Every team a pick
// can name sits in one of them: picks only move the bracket's own teams around.
function bracketTeams(bracket) {
    const teams = new Map();
    for (const n of bracket.nodes) {
        SIDES.forEach(k => {
            const id = n[`team_${k}_id`];
            if (id != null) teams.set(id, {name: n[`team_${k}`], logo: n[`logo_${k}`]});
        });
    }
    return teams;
}

// ============== Pick boxes ==============
// A pick box names the predicted winner of its slot and, expanded, the loser too. It
// slides open on hover, on keyboard focus and on a tap (.slot-pick-open, since touch has
// no hover), over whatever is next to it: the box itself keeps its height, only its inner
// part grows, away from the match. `where` is 'top' (the user's pick) or 'bottom'.

const pickTeamHTML = (team, mark = '') => `
    ${team?.logo ? `<img src="${escapeAttr(proxied(team.logo))}" class="team-logo" alt="">` : ''}
    <span class="slot-pick-name text-truncate">${escapeHtml(team?.name ?? 'Unknown team')}</span>
    ${mark}`;

const PICK_MARK_HTML = '<span class="slot-pick-mark" aria-hidden="true">&#10003;</span>';

// Whether a box shows more than its face right now, however it came to (hover, focus, tap).
// A collapsed extra line is still laid out, at no height (it slides open, see style.css).
const isPickBoxExpanded = box => [...box.querySelectorAll('.slot-pick-extra')].some(row => row.offsetHeight > 0);

function pickBox(where, label) {
    const box = makeEl('div', {className: `slot-pick slot-pick-${where}`, tabIndex: 0});
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', label);
    const inner = makeEl('div', {className: 'slot-pick-inner'});
    box.appendChild(inner);
    // A tap, or Enter and Space on the box, expands it for good; the pointer leaving or the
    // focus arriving or moving on lifts a box out of the shut state a pick left it in.
    // A finger on a collapsed box only ever opens it. Between the touch and the click it
    // turns into, the browser may expand the box by itself (the hover and the focus a tap
    // brings), and the click would then land on whichever team has come up under the finger.
    box.addEventListener('pointerdown', e => {
        box.tapOpens = e.pointerType === 'touch' && !isPickBoxExpanded(box);
    });
    box.addEventListener('click', e => {
        const opens = box.tapOpens;
        box.tapOpens = false;
        if (opens) {
            box.classList.remove('slot-pick-shut');
            box.classList.add('slot-pick-open');
            return;
        }
        if (e.target.closest('button')) return;
        box.classList.remove('slot-pick-shut');
        box.classList.toggle('slot-pick-open');
    });
    box.addEventListener('keydown', e => {
        if (e.target !== box) return;
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            box.classList.remove('slot-pick-shut');
            box.classList.toggle('slot-pick-open');
        } else if (e.key === 'Escape') {
            box.classList.remove('slot-pick-open');
        }
    });
    box.addEventListener('mouseleave', () => box.classList.remove('slot-pick-shut'));
    box.addEventListener('focusin', () => box.classList.remove('slot-pick-shut'));
    box.addEventListener('focusout', e => {
        if (!box.contains(e.relatedTarget)) box.classList.remove('slot-pick-shut');
    });
    return {box, inner};
}

// A line of a box: `face` is what the collapsed box shows, `extra` only shows expanded.
const slotPickRow = (kind, html, cls = '') => {
    const row = makeEl('div', {className: `slot-pick-row slot-pick-${kind} ${cls}`.trim()});
    row.innerHTML = html;
    return row;
};

// A box that only shows a pick: the winner, and the loser once expanded (on the side away
// from the match). `share` is the community's, a fraction, or null.
function shownPickBox(where, label, pick, teams, share = null) {
    const {box, inner} = pickBox(where, label);
    const percent = share == null ? '' : `<span class="slot-pick-share">${Math.round(share * 100)}%</span>`;
    const winner = slotPickRow('face', pickTeamHTML(teams.get(pick.winner), percent), 'slot-pick-winner');
    const loser = slotPickRow('extra', pickTeamHTML(teams.get(pick.loser)), 'slot-pick-loser');
    inner.append(...(where === 'top' ? [loser, winner] : [winner, loser]));
    return box;
}

// A box with nothing to show: a slot that can't be picked yet, or one somebody left out.
function emptyPickBox(where, label, text = '') {
    const {box, inner} = pickBox(where, label);
    box.classList.add('slot-pick-empty');
    box.tabIndex = -1;
    inner.appendChild(slotPickRow('face', `<span class="slot-pick-name">${escapeHtml(text)}</span>`));
    return box;
}

// The user's box on a slot they can pick: collapsed it shows their winner, or invites a
// pick; expanded, the slot's two teams are buttons. Clicking one picks it to win,
// clicking the picked one again clears the pick.
function choosePickBox(view, node, [a, b], pick, teams) {
    const {box, inner} = pickBox('top', 'Your pick');
    box.classList.add('slot-pick-choose');
    const face = pick
        ? slotPickRow('face', pickTeamHTML(teams.get(pick.winner)), 'slot-pick-winner')
        : slotPickRow('face', '<span class="slot-pick-name">Pick winner</span>', 'slot-pick-invite');
    const choices = [[a, b], [b, a]].map(([team, other]) => {
        const picked = pick?.winner === team;
        const name = teams.get(team)?.name ?? 'Unknown team';
        const btn = makeEl('button', {
            type: 'button',
            className: `slot-pick-row slot-pick-extra${picked ? ' slot-pick-winner' : ''}`,
            title: picked ? `Clear the pick of ${name}` : `Pick ${name} to win`,
        });
        btn.setAttribute('aria-pressed', String(picked));
        btn.innerHTML = pickTeamHTML(teams.get(team), picked ? PICK_MARK_HTML : '');
        btn.addEventListener('click', e => {
            // The tap that opened the box is no pick (see pickBox).
            if (box.tapOpens) return;
            setPick(view, node, picked ? null : {winner: team, loser: other}, e);
        });
        return btn;
    });
    inner.append(...choices, face);
    return box;
}

// ============== The user's picks ==============

// Pick `pick` on `node` (null clears it), then drop every pick of the stage that no
// longer fits: a later one that named a team which doesn't get there any more.
function setPick(view, node, pick, click) {
    const {bracket} = view;
    const picks = new Map(myPicks(bracket));
    if (pick) picks.set(node.node_id, pick);
    else picks.delete(node.node_id);
    // Over all brackets of the stage: fitting one bracket's nodes alone would drop the
    // picks on the stage's other brackets.
    bracketPicks.mine.set(bracket.stage_id, fittingPicks(stageNodes(state.brackets, bracket.stage_id), picks));
    renderBracketPicks(view);
    // The box was rebuilt, and where it now sits under the pointer or holds the focus it
    // would expand again at once: keep it collapsed on the new pick until the pointer has
    // left it or the focus has moved once. Only there, though: a box the pointer is not on
    // (the upper team's line is above the collapsed box) would never see it leave, and
    // would stay shut under the next hover.
    const box = view.cellByNode.get(node.node_id).querySelector('.slot-pick-top');
    if (!box) return;
    // detail is 0 for a click made with the keyboard: the focus then follows the box.
    // Focused first, shut second: the focus arriving is one of the things that lifts it.
    const viaKeyboard = click.detail === 0;
    if (viaKeyboard) box.focus();
    const r = box.getBoundingClientRect();
    const under = click.clientX >= r.left && click.clientX <= r.right && click.clientY >= r.top && click.clientY <= r.bottom;
    if (viaKeyboard || under) box.classList.add('slot-pick-shut');
}

function topPickBox(view, node, picks, byId, teams) {
    const {bracket} = view;
    const pick = picks.get(node.node_id);
    if (!isPickable(bracket)) {
        // Locked (or not drawn): what was picked, as stored, and nothing on the other slots.
        return pick ? shownPickBox('top', 'Your pick', pick, teams) : null;
    }
    const [a, b] = slotTeams(node, picks, byId);
    if (a == null || b == null || a === b) return emptyPickBox('top', 'Your pick');
    return choosePickBox(view, node, [a, b], pick, teams);
}

// ============== The community's or one person's picks ==============
// Under every match of a bracket somebody picked: the community's pick for that slot (see
// communityPicks) with the share of people behind it, or the pick of the person chosen in
// the bar's dropdown, which is the page's one predictor (predictor.js, ?predictor=). A
// person who didn't pick this bracket leaves it on the community's picks, the dropdown
// still naming them.

// The bracket's own spelling of `name`, or null (the community) where they didn't pick it.
function bracketPredictorIn(names, name) {
    if (name == null || names.includes(name)) return name ?? null;
    const key = name.toLowerCase();
    return names.find(n => n.toLowerCase() === key) ?? null;
}

function renderLowerBoxes(view, teams) {
    const {bracket, cellByNode, picker} = view;
    const rows = picksOnBracket(bracket, bracketPicks.all);
    const names = [...new Set(rows.map(p => p.name))];
    const shown = bracketPredictorIn(names, state.predictor);
    const picks = shown == null
        ? communityPicks(bracket.nodes, rows)
        : new Map(rows.filter(p => p.name === shown).map(p => [p.node_id, {winner: p.winner, loser: p.loser}]));
    const label = shown == null ? "The community's pick" : `${shown}'s pick`;
    for (const node of bracket.nodes) {
        const cell = cellByNode.get(node.node_id);
        cell.querySelector('.slot-pick-bottom')?.remove();
        if (!rows.length) continue;
        const pick = picks.get(node.node_id);
        // Under the whole card, so under its predictions toggle and an opened panel.
        cell.append(pick
            ? shownPickBox('bottom', label, pick, teams, shown == null ? pick.share : null)
            : emptyPickBox('bottom', label, shown == null ? '' : '\u2013'));
    }
    picker.render({
        names,
        shown,
        absentText: ' \u00b7 not in this bracket',
        title: state.predictor != null && shown == null
            ? `${state.predictor} didn't pick this bracket: showing the community's picks`
            : 'Whose picks the boxes under the matches show',
    });
}

// ============== The bar and the order ==============

// The bar has no button of its own: picks go out through the page's "Submit Predictions"
// (app.js), which is there while something on the page is unsubmitted and gone once it is
// stored. The bar holds the dropdown alone, at its right end, and goes with it where
// nobody picked the bracket.
function renderBracketBar(view) {
    const {bar} = view;
    bar.replaceChildren(view.picker.el);
    setHidden(bar, view.picker.el.classList.contains('d-none'));
    updateSubmitAll();
}

// The `brackets` of a /api/submit body: every pick of each stage with unsubmitted changes
// in one entry, since an entry replaces the whole stage (a second bracket of the same
// stage keeps its picks that way). Null when nothing may be sent right now, after telling
// the user why.
async function bracketSubmission() {
    const stageIds = pendingBracketStages();
    if (!stageIds.length) return [];
    // Never over stored picks the page hasn't shown (see adoptAccountPicks): they are put
    // on the page first, and the user submits what they then see.
    const account = await adoptAccountPicks(stageIds);
    if (account === 'failed') {
        failSubmission();
        return null;
    }
    if (account === 'adopted') {
        showToast('Your saved picks were loaded. Check them, then submit again.');
        return null;
    }
    return stageIds.map(stage_id => ({
        stage_id,
        picks: [...(bracketPicks.mine.get(stage_id) ?? new Map())]
            .map(([node_id, p]) => ({node_id, winner: p.winner, loser: p.loser})),
    }));
}

// After a submit that carried `entries`: read back what the server now holds, which is
// what "nothing left to submit" is measured against.
async function bracketsSubmitted(entries) {
    // A first submission created the account: the name the stored picks are found by.
    const me = await tryFetch(loadMe);
    if (me) myName = me.name;
    const id = state.activeTournament;
    bracketPicks.all = (await tryFetch(() => loadBracketPredictions(id))) ?? bracketPicks.all;
    await loadPredictorNames(id);
    let kept = true;
    for (const {stage_id} of entries) {
        const stored = picksKey(storedPicks(stageNodes(state.brackets, stage_id)));
        bracketPicks.saved.set(stage_id, stored);
        // The server skips a stage that got its first result in the meantime.
        if (stored !== picksKey(bracketPicks.mine.get(stage_id) ?? new Map())) kept = false;
    }
    showToast(kept ? 'Bracket submitted.' : 'This bracket no longer takes picks.');
    bracketPicks.views.forEach(renderBracketPicks);
    updateSubmitAll();
}

// "Your order": the places the user's picks produce, best first. Once the bracket is
// locked, each team's real place follows as soon as it has left the bracket, green where
// the two match.
function renderBracketOrder(view, picks, teams) {
    const {bracket, order} = view;
    const exits = bracketExits(bracket.nodes);
    const lines = orderOf(exits, picks);
    order.replaceChildren();
    setHidden(order, !lines.length);
    if (!lines.length) return;
    const real = isPickable(bracket)
        ? new Map()
        : new Map(orderOf(exits, realPicks(bracket.nodes)).map(e => [e.team, e.place]));
    order.insertAdjacentHTML('beforeend', `
        <div class="section-title mb-1">Your order</div>
        <ol class="bracket-order-list">${lines.map(e => {
            const team = teams.get(e.team);
            const now = real.get(e.team);
            return `<li class="bracket-order-row">
                <span class="pick-place">${e.place}.</span>
                ${team?.logo ? `<img src="${escapeAttr(proxied(team.logo))}" class="team-logo" alt="">` : ''}
                <span class="text-truncate">${team ? teamLinkHTML(state.activeTournament, team.name) : 'Unknown team'}</span>
                ${now == null ? '' : `<span class="small ${now === e.place ? 'text-success' : 'text-secondary'}">finished ${now}.</span>`}
            </li>`;
        }).join('')}</ol>`);
}

// ============== On a drawn block ==============

// Called by renderBracketBlock once the cells exist: the bar goes above the canvas, "Your
// order" under it, and the boxes onto the cells. `relayout` redraws the block's geometry,
// which the boxes change whenever a bracket gets its first pick.
function decorateBracketBlock(block, bracket, cellByNode, relayout) {
    const view = {
        bracket, block, cellByNode, relayout,
        bar: makeEl('div', {className: 'bracket-bar'}),
        order: makeEl('div', {className: 'bracket-order'}),
        picker: createPredictorPicker({label: 'Picks:'}),
    };
    block.prepend(view.bar);
    block.append(view.order);
    bracketPicks.views.set(bracket, view);
    renderBracketPicks(view);
}

// (Re)draw everything picks put on a block, in place: the match cards, with whatever was
// typed into them and whichever panel is open, are left alone.
function renderBracketPicks(view) {
    const {bracket, cellByNode} = view;
    const pad = bracketPad(bracket);
    const teams = bracketTeams(bracket);
    const picks = myPicks(bracket);
    const byId = new Map(bracket.nodes.map(n => [n.node_id, n]));
    for (const node of bracket.nodes) {
        const cell = cellByNode.get(node.node_id);
        cell.querySelector('.slot-pick-top')?.remove();
        const box = pad.top ? topPickBox(view, node, picks, byId, teams) : null;
        if (box) cell.prepend(box);
    }
    // The lower boxes before the bar: they tell the dropdown whether it has anyone to list.
    renderLowerBoxes(view, teams);
    renderBracketBar(view);
    renderBracketOrder(view, new Map([...picks].filter(([id]) => byId.has(id))), teams);
    view.relayout();
}

// Whose picks the boxes under the matches show follows the page's predictor: redraw them
// on every drawn bracket. Their room is already there, so nothing needs laying out again.
function refreshBracketPredictor() {
    bracketPicks.views.forEach(view => {
        renderLowerBoxes(view, bracketTeams(view.bracket));
        renderBracketBar(view);
    });
}

// ============== From the leaderboard ==============

// One bracket's tab with `name`'s picks under its matches.
const bracketPredictorHref = (tournamentId, bracket, brackets, name) => `${tournamentHref(tournamentId)}`
    + `&view=matches&tab=${encodeURIComponent(bracketTabParam(bracket, brackets))}&predictor=${encodeURIComponent(name)}`;

// Open the matches view on `bracket` with `name`'s picks, in place, as the one history
// entry a link click would make: the view pushes it, the tab and the predictor replace it.
function openBracketPredictor(bracket, name) {
    activateView('matches');
    activateTab(bracketDayKey(bracket.stage, bracket.key), 'replace');
    setPredictor(knownPredictorName(name), 'replace');
}

// A click anywhere else closes the boxes a tap opened.
document.addEventListener('click', e => {
    document.querySelectorAll('.slot-pick-open').forEach(box => {
        if (!box.contains(e.target)) box.classList.remove('slot-pick-open');
    });
});
