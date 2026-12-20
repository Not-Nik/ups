// ============== Admin ==============
// Panel for adding tournaments and matches, editing the scores of stored matches, setting how many places of a league users
// predict and how often each tournament is refreshed from toornament. The endpoints require a valid token belonging to an admin account;
// the server answers 404 otherwise.

function toast(msg, ok = false) {
    showToast(msg);
    $('toast').classList.toggle('toast-success', ok);
}

// `write` marks the admin-only POSTs: those routes hide behind not_found, so a
// non-admin gets the HTML 404 page with no { err } body, and the status is the only
// thing that says why nothing was stored. A failed public GET keeps its own message.
function report(e, fallback, write = false) {
    if (e.rateLimited) return;
    const denied = e.code === 'AccessDenied' || (write && !e.code && e.status === 404);
    toast(denied ? 'This account is not an admin.' : e.code || fallback);
}

// The one-liner a card shows in place of its rows: why there are none, or that
// loading them went wrong.
const statusNote = (text, failed = false) => makeEl('p', {
    className: `small mb-0 ${failed ? 'text-danger' : 'text-secondary'}`,
    textContent: text,
});

// A failed load in the place of the list it left empty: why the list is missing and a
// button that asks for it again. The retry can't wait for the tournament select's
// `change`, since re-picking what is already selected never fires it.
const failedNote = (what, retry) => {
    const row = makeEl('div', {
        className: 'd-flex align-items-center justify-content-between gap-3',
    });
    row.append(statusNote(`${what} could not be loaded.`, true));
    if (retry) {
        const btn = makeEl('button', {
            type: 'button',
            className: 'btn btn-sm btn-outline-secondary flex-shrink-0',
            textContent: 'Try again',
        });
        btn.addEventListener('click', async () => {
            btn.disabled = true;
            try {
                await retry();
            } finally {
                btn.disabled = false;
            }
        });
        row.append(btn);
    }
    return row;
};

// A list load that reports instead of throwing, so a broken request is not mistaken for
// an empty database: the reason goes on the toast and, in every container given, into the
// list's place, with a way to ask for it again. A load that works hides those notes again.
// The caller still gets undefined on failure, so it can keep its empty state.
async function loadList(what, load, where = [], retry = null) {
    try {
        const data = await load();
        for (const box of where) setHidden(box, true);
        return data;
    } catch (e) {
        report(e, `${what} could not be loaded.`);
        for (const box of where) {
            box.replaceChildren(failedNote(what, retry));
            setHidden(box, false);
        }
    }
}

// The match form's nullable whole numbers — the server takes them as unsigned integers.
// An empty field is null, meaning "not set", like before. A value the server would
// answer with an error shakes the field, says what it wants, and gives undefined, so
// nothing is sent at all; callers bail out on undefined.
const intOrNull = (el, label) => {
    const want = `${label} must be a whole number from 0 up, or empty.`;
    const reject = msg => {
        toast(msg);
        shakeEl(el);
        el.focus();
        return undefined;
    };
    // A number input reports '' for content it cannot parse ("12abc", "1e", "-"), which
    // must not read as the field being empty.
    if (el.validity.badInput) return reject(want);
    const v = el.value.trim();
    if (!v) return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0) return reject(want);
    // Past this the number stops being exact, and JSON.stringify writes it as an exponent
    // that the server's whole-number field answers with a generic error.
    if (!Number.isSafeInteger(n)) return reject(`${label} must be at most ${Number.MAX_SAFE_INTEGER}.`);
    return n;
};

const textOrNull = id => {
    const v = $(id).value.trim();
    return v || null;
};

// ============== Session ==============

function render() {
    const loggedIn = !!getToken();
    setHidden($('login-card'), loggedIn);
    setHidden($('admin-cards'), !loggedIn);
    setHidden($('who'), !loggedIn);
    setHidden($('logout'), !loggedIn);
    if (loggedIn) {
        loadAccountName();
        reloadTournaments();
    }
}

// The account line of the panel; auth.js's loadCurrentUser shows the same name in the
// header of the main pages.
async function loadAccountName() {
    const me = await tryFetch(loadMe);
    if (me?.name) $('who').textContent = me.name;
}

async function submitLogin(btn) {
    const name = $('login-name').value.trim();
    const password = $('login-password').value;
    if (!name || !password) {
        shakeEl(!name ? $('login-name') : $('login-password'));
        return;
    }
    btn.disabled = true;
    try {
        const data = await api('/api/login', {method: 'POST', body: {name, password}});
        saveToken(data.token);
        $('login-password').value = '';
        render();
    } catch (e) {
        if (e.rateLimited) return;
        toast('Invalid name or password.');
    } finally {
        btn.disabled = false;
    }
}

$('logout').addEventListener('click', () => {
    localStorage.removeItem('ups_token');
    render();
});

$('login-password').addEventListener('keydown', e => {
    if (e.key === 'Enter') submitLogin($('login-submit'));
});

// ============== Tournaments ==============

let tournaments = []; // from /api/tournaments, for the refresh interval card

// Every card whose tournament select is filled from /api/tournaments. One failed load
// leaves all of them empty, so all of them have to say so.
const tournamentStatus = () => [
    $('match-tournaments-status'),
    $('picks-tournaments-status'),
    $('refresh-tournaments-status'),
    $('edit-tournaments-status'),
];

// The list itself plus what is read off the tournament it selects. A retry re-runs this
// whole chain: the selects were empty, so nothing downstream ever loaded.
const reloadTournaments = () => loadTournamentOptions().then(() => {
    loadTournamentData();
    loadPickCounts();
    loadEditMatches();
});

async function loadTournamentOptions() {
    const list = await loadList('Tournaments', () => api('/api/tournaments'),
        tournamentStatus(), reloadTournaments);
    if (!Array.isArray(list)) return;
    tournaments = list;
    for (const id of ['match-tournament', 'picks-tournament', 'refresh-tournament', 'edit-tournament']) {
        const select = $(id);
        select.replaceChildren(...list.slice().sort(byNewestTournament).map(t =>
            makeEl('option', {value: t.tournament_id, textContent: t.name})
        ));
    }
    showRefreshInterval();
}

async function submitTournament(btn) {
    const name = $('tournament-name').value.trim();
    if (!name) {
        shakeEl($('tournament-name'));
        return;
    }
    btn.disabled = true;
    try {
        await api('/api/tournament', {method: 'POST', body: {
            tournament_id: 0,
            name,
            toornament_id: textOrNull('tournament-toornament'),
        }});
        toast('Tournament created.', true);
        $('tournament-name').value = '';
        $('tournament-toornament').value = '';
        await loadTournamentOptions(); // the new tournament lands in the match form,
        switchMatchTournament(); // which must not keep the teams and sections of the old one
        switchEditTournament(); // ... and the edit card's select, whose rows are the old one's
        loadPickCounts(); // ... and the select above the pick counts starts over
    } catch (e) {
        report(e, 'Tournament could not be added', true);
    } finally {
        btn.disabled = false;
    }
}

// ============== League and bracket predictions ==============
// One row per stage that takes predictions of its own. A stage with standings: how many
// places of its groups users predict, and whether its groups keep taking picks after one
// of their matches has been scored. A bracket stage: only that switch, for its bracket
// picks; there is no count to set. Save posts every control whose value changed.

const MAX_PICK_COUNT = 32; // same limit as the server

async function loadPickCounts() {
    const box = $('picks-stages');
    const tid = parseInt($('picks-tournament').value, 10);
    const stages = isNaN(tid) ? [] : await loadList('Leagues and brackets', () => api(`/api/stages/${tid}`),
        [$('picks-stages-status')], loadPickCounts);
    if (stages === undefined) {
        box.replaceChildren(); // the note above says why; drop the previous tournament's rows
        return;
    }
    if (!stages.length) {
        box.replaceChildren(statusNote('No leagues or brackets loaded for this tournament yet.'));
        return;
    }
    box.replaceChildren(...stages.map(stage => {
        const id = `picks-stage-${stage.stage_id}`;
        const bracket = BRACKET_STAGE_TYPES.has(stage.stage_type);
        const row = makeEl('div', {
            className: 'd-flex align-items-center justify-content-between gap-3 mb-2 admin-pick-row',
            dataset: {stage: stage.stage_id, name: stage.name},
        });
        // A bracket is predicted as a whole tree: no pick count, so no input.
        const input = bracket ? null : makeEl('input', {
            id,
            type: 'number',
            min: 1,
            max: MAX_PICK_COUNT,
            className: 'form-control admin-pick-count',
            value: stage.pick_count,
            dataset: {saved: String(stage.pick_count)},
        });
        const switchBox = makeEl('div', {
            className: 'form-check form-switch m-0 flex-shrink-0',
        });
        const toggle = makeEl('input', {
            id: `picks-open-${stage.stage_id}`,
            type: 'checkbox',
            role: 'switch',
            className: 'form-check-input admin-force-open',
            checked: stage.force_open,
            title: bracket
                ? 'Keep taking bracket picks after a match of this bracket has been scored'
                : 'Keep taking predictions after a match of this league has been scored',
            dataset: {saved: String(stage.force_open)},
        });
        switchBox.append(
            toggle,
            makeEl('label', {
                htmlFor: toggle.id, className: 'form-check-label small text-secondary',
                textContent: 'Open',
            }),
        );
        row.append(
            makeEl('label', {htmlFor: input ? id : toggle.id, className: 'text-truncate', textContent: stage.name}),
            switchBox,
            ...(input ? [input] : []),
        );
        return row;
    }));
}

async function submitPickCounts(btn) {
    const changed = [];
    for (const row of $('picks-stages').querySelectorAll('.admin-pick-row')) {
        const stage_id = Number(row.dataset.stage);
        // A bracket's row has no pick count.
        const input = row.querySelector('.admin-pick-count');
        if (input) {
            const pick_count = Number(input.value.trim());
            if (!Number.isInteger(pick_count) || pick_count < 1 || pick_count > MAX_PICK_COUNT) {
                toast(`${row.dataset.name}: pick count must be a whole number from 1 to ${MAX_PICK_COUNT}.`);
                shakeEl(input);
                input.focus();
                return;
            }
            if (input.dataset.saved !== String(pick_count)) {
                changed.push({input, saved: pick_count, url: '/api/stage/picks', body: {stage_id, pick_count}});
            }
        }
        const toggle = row.querySelector('.admin-force-open');
        if (toggle.dataset.saved !== String(toggle.checked)) {
            changed.push({input: toggle, saved: toggle.checked, url: '/api/stage/open', body: {stage_id, force_open: toggle.checked}});
        }
    }
    if (!changed.length) {
        toast('Nothing changed.');
        return;
    }
    btn.disabled = true;
    try {
        for (const {input, saved, url, body} of changed) {
            await api(url, {method: 'POST', body});
            input.dataset.saved = String(saved);
        }
        toast('Saved.', true);
    } catch (e) {
        report(e, 'Could not be saved', true);
    } finally {
        btn.disabled = false;
    }
}

// ============== Refresh interval ==============
// How long the server waits between two toornament refreshes of a tournament. Stored
// in seconds, edited in minutes.

const MAX_REFRESH_MINUTES = 7 * 24 * 60; // same limit as the server, a week

const selectedTournament = () =>
    tournaments.find(t => String(t.tournament_id) === $('refresh-tournament').value);

function showRefreshInterval() {
    const t = selectedTournament();
    $('refresh-minutes').value = t ? Math.round(t.refresh_interval / 60) : '';
}

async function submitRefreshInterval(btn) {
    const t = selectedTournament();
    if (!t) {
        toast('Pick a tournament first.');
        shakeEl($('refresh-tournament'));
        return;
    }
    const minutes = Number($('refresh-minutes').value.trim());
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_REFRESH_MINUTES) {
        toast(`Interval must be a whole number of minutes from 1 to ${MAX_REFRESH_MINUTES}.`);
        shakeEl($('refresh-minutes'));
        $('refresh-minutes').focus();
        return;
    }
    btn.disabled = true;
    try {
        const refresh_interval = minutes * 60;
        await api(`/api/tournament/${t.tournament_id}/refresh`, {method: 'POST', body: refresh_interval});
        t.refresh_interval = refresh_interval;
        toast('Saved.', true);
    } catch (e) {
        report(e, 'Could not be saved', true);
    } finally {
        btn.disabled = false;
    }
}

// ============== Release account ==============
// Ends a passwordless account's seven-day claim window right away, so its name can be
// claimed again. The server answers BadRequest for unknown names and for accounts with
// a password.

async function submitRelease(btn) {
    const name = $('release-name').value.trim();
    if (!name) {
        shakeEl($('release-name'));
        return;
    }
    btn.disabled = true;
    try {
        const me = await api('/api/account/release', {method: 'POST', body: {name}});
        toast(`${me.name ?? name} is now claimable.`, true);
        $('release-name').value = '';
    } catch (e) {
        report(e, 'Account could not be released', true);
    } finally {
        btn.disabled = false;
    }
}

// ============== Pickers ==============
// <option> can't render images, so every pick is a custom listbox: a button showing the
// current value, and a panel holding a search box over the entries. Typing narrows them.
// Team entries carry logos and are the tournament's own; stage/group/round entries come
// from existing matches, and a typed name that isn't among them can be used as it is.

const allPickers = new Set();
let teamLogos = new Map();
let teamNames = [];
let teamsEmpty = null; // what a team list says while it is empty, see loadTournamentData
let sectionCombos = new Map(); // "stage\0group\0round" -> {stage_number, stage_type}

// render(value) -> the nodes of one entry (or of the button). `custom` lets a typed name
// that is no entry be taken as the value; `emptyLabel` adds an entry that sets no value.
function makePicker({id, ariaLabel, render, onSelect, custom = false, emptyLabel = null}) {
    const btn = makeEl('button', {type: 'button', className: 'admin-team-btn'});
    if (id) btn.id = id;
    btn.setAttribute('aria-haspopup', 'listbox');
    btn.setAttribute('aria-expanded', 'false');
    const search = makeEl('input', {
        type: 'text',
        className: 'form-control form-control-sm admin-team-search',
        placeholder: custom ? 'Search or type a new name…' : 'Search…',
        autocomplete: 'off',
    });
    search.setAttribute('aria-label', 'Search');
    const rows = makeEl('div', {className: 'admin-team-rows', role: 'listbox'});
    const panel = makeEl('div', {className: 'admin-team-list d-none'});
    panel.append(search, rows);
    const el = makeEl('div', {className: 'admin-team-picker'});
    el.append(btn, panel);

    const picker = {el, btn, value: ''};
    let names = [];
    let emptyNote = null;
    allPickers.add(picker);

    // A button named by aria-label alone would hide what is picked from a screen reader.
    const renderBtn = () => {
        btn.replaceChildren(...render(picker.value));
        if (ariaLabel) btn.setAttribute('aria-label', picker.value ? `${ariaLabel}: ${picker.value}` : ariaLabel);
    };

    const isOpen = () => !panel.classList.contains('d-none');

    picker.close = () => {
        panel.classList.add('d-none');
        btn.setAttribute('aria-expanded', 'false');
    };

    picker.set = (name, {notify = true} = {}) => {
        picker.value = name;
        renderBtn();
        if (isOpen()) {
            picker.close();
            btn.focus();
        }
        if (notify && onSelect) onSelect(name);
    };

    // The entries are reached with the arrow keys, so Tab leaves the picker in one step.
    const entry = (nodes, value, cls = '') => {
        const item = makeEl('button', {
            type: 'button',
            className: `admin-team-item ${cls}`.trim(),
            role: 'option',
            tabIndex: -1,
        });
        item.append(...nodes);
        item.addEventListener('click', () => picker.set(value));
        return item;
    };

    const sameName = (a, b) => searchKey(a) === searchKey(b);

    // The entries left by what is typed: those containing every typed word.
    const renderRows = () => {
        const text = search.value.trim();
        const terms = searchKey(text).split(/\s+/).filter(Boolean);
        const hits = names.filter(name => {
            const key = searchKey(name);
            return terms.every(t => key.includes(t));
        });
        const items = [];
        if (emptyLabel && !terms.length) items.push(entry([label('', emptyLabel)], ''));
        items.push(...hits.map(name => entry(render(name), name)));
        // A name that only differs from an entry by case or accents is that entry, not a
        // second one next to it.
        if (custom && text && !names.some(name => sameName(name, text))) {
            items.push(entry([label(`Use "${text}"`)], text, 'admin-team-custom'));
        }
        let note = null;
        if (!names.length && !text) {
            note = emptyNote ?? (custom ? 'No entries yet. Type a name to add one.' : 'No entries yet.');
        } else if (!hits.length && !custom) {
            note = 'No match.';
        }
        if (note) items.push(makeEl('div', {className: 'admin-team-empty', textContent: note}));
        rows.replaceChildren(...items);
    };

    picker.open = (text = '') => {
        closeAllPickers(picker);
        search.value = text;
        renderRows();
        panel.classList.remove('d-none');
        btn.setAttribute('aria-expanded', 'true');
        search.focus();
    };

    // fill(names, empty) swaps the entries. `empty` stands in for the "nothing here yet"
    // line where the list is empty because loading it went wrong. A value the new entries
    // no longer hold is dropped, unless any name is a value here anyway.
    picker.fill = (list, empty = null) => {
        names = list;
        emptyNote = empty;
        if (!custom && picker.value && !names.includes(picker.value)) picker.value = '';
        renderBtn();
        if (isOpen()) renderRows();
    };

    picker.clear = () => {
        picker.value = '';
        renderBtn();
    };

    picker.destroy = () => {
        allPickers.delete(picker);
        el.remove();
    };

    const items = () => [...rows.querySelectorAll('.admin-team-item')];

    btn.addEventListener('click', e => {
        e.stopPropagation();
        if (isOpen()) picker.close();
        else picker.open();
    });
    // Typing on the closed picker starts the search with that character.
    btn.addEventListener('keydown', e => {
        if (isOpen() || e.ctrlKey || e.metaKey || e.altKey) return;
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            picker.open();
        } else if (e.key.length === 1 && e.key !== ' ') {
            e.preventDefault();
            picker.open(e.key);
        }
    });
    search.addEventListener('input', renderRows);
    search.addEventListener('keydown', e => {
        if (e.key === 'Enter') {
            e.preventDefault();
            // The entry that is what was typed, else the first one left.
            const text = search.value.trim();
            const exact = text && names.find(name => sameName(name, text));
            if (exact) picker.set(exact);
            else items()[0]?.click();
        } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            items()[0]?.focus();
        }
    });
    rows.addEventListener('keydown', e => {
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        e.preventDefault();
        const all = items();
        const at = all.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1);
        if (at < 0) search.focus();
        else all[Math.min(at, all.length - 1)]?.focus();
    });
    panel.addEventListener('keydown', e => {
        if (e.key === 'Escape') {
            e.preventDefault();
            picker.close();
            btn.focus();
        } else if (e.key === 'Tab') {
            // Back on the button before the panel hides, so Tab moves on from the picker.
            btn.focus();
            picker.close();
        }
    });
    panel.addEventListener('click', e => e.stopPropagation());

    renderBtn();
    return picker;
}

const closeAllPickers = except => {
    for (const p of allPickers) {
        if (p !== except) p.close();
    }
};

document.addEventListener('click', () => closeAllPickers());

const label = (name, placeholder) => makeEl('span', {
    className: 'admin-team-choice' + (name ? '' : ' text-secondary'),
    textContent: name || placeholder,
});

const teamRender = placeholder => name => {
    const nodes = [];
    const logo = name ? teamLogos.get(name) : '';
    if (logo) nodes.push(makeEl('img', {className: 'admin-team-logo', src: proxied(logo), alt: ''}));
    nodes.push(label(name, placeholder));
    return nodes;
};

// The stage, group and round every match of the form shares. Picking a combination an
// existing match uses fills the stage number and type from that match.
const sectionPicker = (key, placeholder, emptyLabel = null) => {
    const picker = makePicker({
        id: `section-btn-${key}`,
        render: name => [label(name, placeholder)],
        onSelect: syncSection,
        custom: true,
        emptyLabel,
    });
    $(`section-${key}`).append(picker.el);
    return picker;
};

// A match needs no group: a seeding week's has a stage and a round only.
const sectionPickers = {
    stage: sectionPicker('stage', 'Select stage…'),
    group: sectionPicker('group', 'No group', 'No group'),
    round: sectionPicker('round', 'Select round…'),
};

function syncSection() {
    const {stage, group, round} = sectionPickers;
    const combo = sectionCombos.get([stage.value, group.value, round.value].join('\u0000'));
    if (!combo) return;
    $('match-stage-number').value = combo.stage_number ?? '';
    $('match-stage-type').value = combo.stage_type ?? '';
}

function clearSection() {
    for (const picker of Object.values(sectionPickers)) picker.clear();
    for (const id of ['match-stage-number', 'match-stage-type']) $(id).value = '';
}

// The tournament the match form is filled for: its id, or null while the select holds
// nothing usable (no tournaments created yet). The one rule every part of the match
// card asks the same question about.
const matchTournamentId = () => {
    const tid = parseInt($('match-tournament').value, 10);
    return isNaN(tid) ? null : tid;
};

// What the match form offers, read off a tournament's matches: its teams with their
// logos, and the stages, groups and rounds in use. `failed` marks lists that are empty
// because the matches could not be loaded.
function showTournamentData(matches, failed = false) {
    teamLogos = new Map();
    sectionCombos = new Map();
    const stages = new Set(), groups = new Set(), rounds = new Set();
    for (const m of matches) {
        for (const side of ['a', 'b']) {
            const team = m[`team_${side}`];
            if (team && !teamLogos.has(team)) teamLogos.set(team, m[`logo_${side}`] || '');
        }
        if (m.stage_name) stages.add(m.stage_name);
        if (m.group_name) groups.add(m.group_name);
        if (m.round_name) rounds.add(m.round_name);
        const key = [m.stage_name, m.group_name, m.round_name].join('\u0000');
        if (!sectionCombos.has(key)) {
            sectionCombos.set(key, {stage_number: m.stage_number, stage_type: m.stage_type});
        }
    }
    const sortByName = (a, b) => a.localeCompare(b);
    teamNames = [...teamLogos.keys()].sort(sortByName);
    // An empty list that came off a failed request must not read as a tournament nobody
    // has made a match in yet.
    const empty = failed ? 'Matches could not be loaded.' : null;
    teamsEmpty = empty;
    for (const row of matchRows) {
        row.a.fill(teamNames, empty);
        row.b.fill(teamNames, empty);
    }
    sectionPickers.stage.fill([...stages].sort(sortByName), empty);
    sectionPickers.group.fill([...groups].sort(sortByName), empty);
    sectionPickers.round.fill([...rounds].sort(compareDays), empty);
}

// Only the newest load may fill the form: an answer for a tournament the select has
// since left would offer that tournament's teams, and a team picked from them is created
// in the one being filled.
let tournamentLoads = 0;

async function loadTournamentData() {
    const load = ++tournamentLoads;
    const tid = matchTournamentId();
    let matches = [];
    let failed = false;
    if (tid !== null) {
        const list = await loadList('Matches', () => api(`/api/matches/${tid}`),
            [$('match-entries-status')], loadTournamentData);
        if (load !== tournamentLoads) return;
        if (Array.isArray(list)) matches = list;
        else failed = true;
    }
    showTournamentData(matches, failed);
}

// ============== Matches ==============
// The form holds one row per match, all of them stored by one submit into the stage,
// group and round picked below the rows.

const matchRows = [];

function addMatchRow({focus = false} = {}) {
    const team = side => {
        const picker = makePicker({ariaLabel: `Team ${side}`, render: teamRender(`Team ${side}`)});
        picker.el.classList.add(`admin-match-${side.toLowerCase()}`);
        picker.fill(teamNames, teamsEmpty);
        return picker;
    };
    const row = {
        el: makeEl('div', {className: 'admin-match-row'}),
        a: team('A'),
        b: team('B'),
        scores: makeScoreControls(),
        toornament: makeEl('input', {
            type: 'text',
            className: 'form-control form-control-sm admin-match-toornament',
            placeholder: 'Toornament id (optional)',
        }),
        remove: makeEl('button', {type: 'button', className: 'btn-close admin-match-remove'}),
    };
    row.toornament.setAttribute('aria-label', 'Toornament id');
    row.remove.setAttribute('aria-label', 'Remove match');
    row.remove.addEventListener('click', () => removeMatchRow(row));
    const {scoreA, scoreB, ffA, ffB} = row.scores;
    row.el.append(
        row.a.el, scoreA,
        makeEl('span', {className: 'admin-match-sep', textContent: ':'}),
        scoreB, row.b.el, row.toornament, ffA, ffB, row.remove,
    );
    $('match-rows').append(row.el);
    matchRows.push(row);
    updateMatchRows();
    if (focus) row.a.btn.focus();
}

// The two score boxes of a match and, for under each, the toggle that marks that side's
// forfeit: what a row of the add form and a row of the edit card share. `forfeit` is
// 'a' or 'b', the side that forfeited (see setForfeit), `typed` what the boxes held before
// a forfeit emptied them, and `onChange` hears every edit, typed or toggled.
function makeScoreControls({onChange} = {}) {
    const controls = {forfeit: null};
    for (const key of SIDES) {
        const side = key.toUpperCase();
        const input = makeEl('input', {
            type: 'number',
            min: '0',
            className: `form-control admin-match-score admin-match-score-${key}`,
        });
        input.setAttribute('aria-label', `Score ${side} (final)`);
        input.addEventListener('input', () => onChange?.());
        const btn = makeEl('button', {
            type: 'button',
            className: `btn btn-sm btn-outline-secondary admin-match-ff admin-match-ff-${key}`,
            textContent: 'FF',
            title: `Team ${side} forfeited`,
        });
        btn.setAttribute('aria-label', `Team ${side} forfeited`);
        btn.setAttribute('aria-pressed', 'false');
        btn.addEventListener('click', () => {
            const next = controls.forfeit === key ? null : key;
            // What the boxes held comes back once the forfeit is taken off again: a
            // toggle pressed by mistake must not cost the score it stood in for.
            if (controls.forfeit === null) controls.typed = [controls.scoreA.value, controls.scoreB.value];
            setForfeit(controls, next);
            if (next === null && controls.typed) [controls.scoreA.value, controls.scoreB.value] = controls.typed;
            onChange?.();
        });
        controls[`score${side}`] = input;
        controls[`ff${side}`] = btn;
    }
    return controls;
}

// A forfeit is a result without a map score: the server stores -1 for the side that
// forfeited and 0 for the other, and the site shows it as FF:W. The controls show the
// same in place of their scores, which can't be typed while one side has forfeited.
function setForfeit(controls, side) {
    controls.forfeit = side;
    for (const key of SIDES) {
        const input = controls[`score${key.toUpperCase()}`];
        controls[`ff${key.toUpperCase()}`].setAttribute('aria-pressed', String(side === key)); // also what styles it
        input.disabled = side !== null;
        input.placeholder = side === null ? '' : side === key ? 'FF' : 'W';
        if (side !== null) input.value = '';
    }
}

// What the controls stand for, as the server stores it: {score_a, score_b}, or undefined
// (the box at fault shaken, nothing to send) for a score that is no whole number.
function readScores(controls) {
    if (controls.forfeit) {
        return {score_a: controls.forfeit === 'a' ? -1 : 0, score_b: controls.forfeit === 'b' ? -1 : 0};
    }
    const score_a = intOrNull(controls.scoreA, 'Score A');
    if (score_a === undefined) return undefined;
    const score_b = intOrNull(controls.scoreB, 'Score B');
    if (score_b === undefined) return undefined;
    return {score_a, score_b};
}

function dropMatchRow(row) {
    row.a.destroy();
    row.b.destroy();
    row.el.remove();
    matchRows.splice(matchRows.indexOf(row), 1);
}

function removeMatchRow(row) {
    const at = matchRows.indexOf(row);
    dropMatchRow(row);
    updateMatchRows();
    (matchRows[at] ?? matchRows.at(-1)).a.btn.focus();
}

// The last row stays: a lone row has no remove button (and no column for it, see
// .admin-match-rows-single), and the submit button says how many matches it is about
// to store.
function updateMatchRows() {
    const n = matchRows.length;
    $('match-rows').classList.toggle('admin-match-rows-single', n === 1);
    $('match-submit').textContent = n === 1 ? 'Add match' : `Add ${n} matches`;
}

function resetMatchForm() {
    while (matchRows.length) dropMatchRow(matchRows[0]);
    addMatchRow();
    clearSection();
}

// The body of the submit, one entry per row, or null when something is missing: the
// first field at fault is shaken and focused, and nothing is sent.
function matchBodies() {
    const reject = (el, msg) => {
        if (msg) toast(msg);
        shakeEl(el);
        el.focus();
        return null;
    };
    const tournament_id = matchTournamentId();
    if (tournament_id === null) return reject($('match-tournament'), 'Pick a tournament for these matches.');
    const rows = [];
    for (const row of matchRows) {
        for (const picker of [row.a, row.b]) {
            if (!picker.value) return reject(picker.btn);
        }
        if (row.a.value === row.b.value) return reject(row.b.btn, 'Team A and Team B must differ.');
        const scores = readScores(row.scores);
        if (!scores) return null;
        rows.push({
            team_a: row.a.value,
            team_b: row.b.value,
            logo_a: teamLogos.get(row.a.value) || '',
            logo_b: teamLogos.get(row.b.value) || '',
            ...scores,
            toornament_id: row.toornament.value.trim() || null,
        });
    }
    // The group may stay empty, see sectionPickers.
    for (const key of ['stage', 'round']) {
        if (!sectionPickers[key].value) return reject(sectionPickers[key].btn);
    }
    const stage_number = intOrNull($('match-stage-number'), 'Stage number');
    if (stage_number === undefined) return null;
    const section = {
        stage_type: textOrNull('match-stage-type'),
        stage_number,
        stage_name: sectionPickers.stage.value,
        group_name: sectionPickers.group.value,
        round_name: sectionPickers.round.value,
    };
    return rows.map(row => ({id: 0, tournament_id, ...row, ...section}));
}

// The server stores the rows all or nothing, so a failed submit leaves the form as it
// was filled, to be sent again.
async function submitMatches(btn) {
    const body = matchBodies();
    if (!body) return;
    const one = body.length === 1;
    btn.disabled = true;
    try {
        await api('/api/match', {method: 'POST', body});
    } catch (e) {
        report(e, one ? 'Match could not be added' : 'Matches could not be added', true);
        btn.disabled = false;
        return;
    }
    resetMatchForm();
    // A stage, group or round these matches created joins the lists. The reload goes
    // before the confirmation: a server that is refreshing answers it with a toast of
    // its own, which must not take the confirmation's place.
    try {
        // The edit card lists these matches too, where it shows their tournament.
        const shown = $('edit-tournament').value === $('match-tournament').value;
        await Promise.all([loadTournamentData(), shown ? loadEditMatches() : null]);
    } finally {
        btn.disabled = false;
    }
    toast(one ? 'Match added.' : `${body.length} matches added.`, true);
    matchRows[0].a.btn.focus();
}

// Teams and sections are a tournament's own, so nothing picked survives a switch.
function switchMatchTournament() {
    for (const row of matchRows) {
        row.a.clear();
        row.b.clear();
    }
    clearSection();
    showTournamentData([]); // the old tournament's lists go now, not when the new ones arrive
    loadTournamentData();
}

// ============== Edit scores ==============
// One tournament's stored matches, a day at a time, each with its score in the boxes the
// add form uses. Only the score of a match can be changed here, and one save stores
// every row that was.

let editMatches = []; // the matches of the card's tournament, as last loaded
const editRows = []; // the rows of the open day: {match, controls, el, stored}

// A day the way its tab on the site reads: the round, led by the stage where the stage
// keeps its days to itself.
const dayTitle = day => {
    const [stage, round] = dayParts(day);
    return stage ? `${stage} / ${round}` : round;
};

const editDayPicker = makePicker({
    id: 'edit-day-btn',
    render: day => [label(dayTitle(day), 'Select day…')],
    onSelect: showEditDay,
});
$('edit-day').append(editDayPicker.el);

// What the controls hold, in a form two states can be compared in. A box holding
// something that is no number reports an empty value, which must not read as empty.
const scoreState = controls => controls.forfeit ? `ff:${controls.forfeit}`
    : [controls.scoreA, controls.scoreB].map(el => el.validity.badInput ? '?' : el.value.trim()).join(':');

// Fill the controls from a stored score. -1 is the side that forfeited, see setForfeit.
function showScores(controls, scoreA, scoreB) {
    const forfeit = scoreA === -1 ? 'a' : scoreB === -1 ? 'b' : null;
    setForfeit(controls, forfeit);
    if (forfeit) return;
    controls.scoreA.value = scoreA ?? '';
    controls.scoreB.value = scoreB ?? '';
}

function editRow(match) {
    const controls = makeScoreControls({onChange: updateEditSubmit});
    showScores(controls, match.score_a, match.score_b);
    const team = side => {
        const name = match[`team_${side}`];
        const logo = match[`logo_${side}`];
        const upper = side.toUpperCase();
        // The add form's "Score A" says nothing in a list of matches.
        controls[`score${upper}`].setAttribute('aria-label', `Score of ${name}`);
        controls[`ff${upper}`].setAttribute('aria-label', `${name} forfeited`);
        controls[`ff${upper}`].title = `${name} forfeited`;
        const el = makeEl('div', {className: `admin-edit-team admin-match-${side}`});
        if (logo) el.append(makeEl('img', {className: 'admin-team-logo', src: proxied(logo), alt: ''}));
        // The whole name on hover: the row cuts a long one.
        el.append(makeEl('span', {className: 'admin-team-choice', textContent: name, title: name}));
        return el;
    };
    const el = makeEl('div', {className: 'admin-match-row admin-edit-row'});
    el.append(
        team('a'), controls.scoreA,
        makeEl('span', {className: 'admin-match-sep', textContent: ':'}),
        controls.scoreB, team('b'), controls.ffA, controls.ffB,
    );
    // `stored` is what the row shows untouched, which is what an edit is told apart by.
    return {match, controls, el, stored: scoreState(controls)};
}

const isChanged = row => scoreState(row.controls) !== row.stored;

// Marks the rows whose score is no longer the stored one, and has the button say how
// many of them it is about to save.
let editSaving = false;

function updateEditSubmit() {
    let n = 0;
    for (const row of editRows) {
        const changed = isChanged(row);
        row.el.classList.toggle('admin-edit-changed', changed);
        if (changed) n++;
    }
    const btn = $('edit-submit');
    btn.disabled = editSaving || n === 0;
    btn.textContent = n === 0 ? 'Save changes' : n === 1 ? 'Save 1 change' : `Save ${n} changes`;
}

// The matches of the picked day, under a heading per stage and group. An edit not saved
// yet stays on its match when the day it was made on is shown again (after a save, or
// when the add form stored a match), and goes with its row when another day is.
function showEditDay() {
    const day = editDayPicker.value;
    const sections = new Map();
    for (const m of editMatches) {
        if (day && dayKey(m) === day) pushTo(sections, sectionKey(m), m);
    }
    const unsaved = new Map(editRows.filter(isChanged).map(row => [row.match.id, row.controls]));
    editRows.length = 0;
    const nodes = [];
    for (const key of [...sections.keys()].sort(sectionOrder)) {
        const [stage, group] = sectionParts(key);
        const title = [stage, group].filter(Boolean).join(' / ');
        if (title) nodes.push(makeEl('h3', {className: 'admin-edit-section', textContent: title}));
        for (const match of sections.get(key)) {
            const row = editRow(match);
            const edit = unsaved.get(match.id);
            if (edit) {
                row.controls.typed = edit.typed;
                setForfeit(row.controls, edit.forfeit);
                row.controls.scoreA.value = edit.scoreA.value;
                row.controls.scoreB.value = edit.scoreB.value;
            }
            editRows.push(row);
            nodes.push(row.el);
        }
    }
    $('edit-rows').replaceChildren(...nodes);
    updateEditSubmit();
}

const editTournamentId = () => {
    const tid = parseInt($('edit-tournament').value, 10);
    return isNaN(tid) ? null : tid;
};

// `failed` marks a list that is empty because the matches could not be loaded.
function showEditMatches(matches, failed = false) {
    editMatches = matches;
    // A match without a round has no day on the site either.
    const days = [...new Set(matches.map(dayKey))].filter(Boolean).sort(compareDays);
    editDayPicker.fill(days, failed ? 'Matches could not be loaded.' : null);
    // A reload keeps the open day. A tournament opens on the first day that still has a
    // match to score, like the site, else on its last.
    if (!editDayPicker.value && days.length) {
        const unscored = m => m.score_a == null || m.score_b == null;
        const open = days.find(day => matches.some(m => dayKey(m) === day && unscored(m))) ?? days.at(-1);
        editDayPicker.set(open, {notify: false});
    }
    showEditDay();
}

// Only the newest load may fill the card, see loadTournamentData.
let editLoads = 0;

async function loadEditMatches() {
    const load = ++editLoads;
    const tid = editTournamentId();
    const status = $('edit-matches-status');
    let matches = [];
    let failed = false;
    if (tid === null) {
        setHidden(status, true);
    } else {
        const list = await loadList('Matches', () => api(`/api/matches/${tid}`), [status], loadEditMatches);
        if (load !== editLoads) return;
        if (Array.isArray(list)) matches = list;
        else failed = true;
        if (!failed && !matches.length) {
            status.replaceChildren(statusNote('No matches yet.'));
            setHidden(status, false);
        }
    }
    showEditMatches(matches, failed);
}

// The body of the save, one entry per changed row, or null when a row can't be sent: its
// box at fault is shaken and focused, and nothing is sent.
function scoreBodies() {
    const body = [];
    for (const row of editRows.filter(isChanged)) {
        const scores = readScores(row.controls);
        if (!scores) return null;
        // Half a score is no result, and the server refuses it.
        if ((scores.score_a === null) !== (scores.score_b === null)) {
            const empty = scores.score_a === null ? row.controls.scoreA : row.controls.scoreB;
            toast('Enter both scores, or neither.');
            shakeEl(empty);
            empty.focus();
            return null;
        }
        body.push({id: row.match.id, ...scores});
    }
    return body;
}

// Only the changed rows are sent, so a score a refresh has changed since the card loaded
// is not written back by a save that never touched it. The server stores them all or
// nothing, so a failed save leaves the rows as they were filled.
async function submitScores() {
    const body = scoreBodies();
    if (!body?.length) return;
    editSaving = true;
    updateEditSubmit();
    try {
        await api('/api/match/score', {method: 'POST', body});
    } catch (e) {
        report(e, 'Scores could not be saved', true);
        editSaving = false;
        updateEditSubmit();
        return;
    }
    // The reload goes before the confirmation, see submitMatches.
    try {
        await loadEditMatches();
    } finally {
        editSaving = false;
        updateEditSubmit();
    }
    toast(body.length === 1 ? 'Score saved.' : `${body.length} scores saved.`, true);
}

// Days are a tournament's own: the old one's go now, not when the new ones arrive.
function switchEditTournament() {
    editDayPicker.clear();
    showEditMatches([]);
    loadEditMatches();
}

// ============== Init ==============

$('tournament-submit').addEventListener('click', () => submitTournament($('tournament-submit')));
$('match-submit').addEventListener('click', () => submitMatches($('match-submit')));
$('match-add-row').addEventListener('click', () => addMatchRow({focus: true}));
$('login-submit').addEventListener('click', () => submitLogin($('login-submit')));
$('match-tournament').addEventListener('change', switchMatchTournament);
$('edit-tournament').addEventListener('change', switchEditTournament);
$('edit-submit').addEventListener('click', submitScores);
$('picks-tournament').addEventListener('change', loadPickCounts);
$('picks-submit').addEventListener('click', () => submitPickCounts($('picks-submit')));
$('refresh-tournament').addEventListener('change', showRefreshInterval);
$('refresh-submit').addEventListener('click', () => submitRefreshInterval($('refresh-submit')));
$('release-submit').addEventListener('click', () => submitRelease($('release-submit')));
$('release-name').addEventListener('keydown', e => {
    if (e.key === 'Enter') submitRelease($('release-submit'));
});

addMatchRow();
render();
