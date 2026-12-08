// ============== Admin ==============
// Panel for adding tournaments and matches, setting how many places of a league users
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
// leaves all three of them empty, so all three have to say so.
const tournamentStatus = () => [
    $('match-tournaments-status'),
    $('picks-tournaments-status'),
    $('refresh-tournaments-status'),
];

// The list itself plus what is read off the tournament it selects. A retry re-runs this
// whole chain: the selects were empty, so nothing downstream ever loaded.
const reloadTournaments = () => loadTournamentOptions().then(() => {
    loadTournamentData();
    loadPickCounts();
});

async function loadTournamentOptions() {
    const list = await loadList('Tournaments', () => api('/api/tournaments'),
        tournamentStatus(), reloadTournaments);
    if (!Array.isArray(list)) return;
    tournaments = list;
    for (const select of [$('match-tournament'), $('picks-tournament'), $('refresh-tournament')]) {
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
        loadPickCounts(); // ... and the select above the pick counts starts over
    } catch (e) {
        report(e, 'Tournament could not be added', true);
    } finally {
        btn.disabled = false;
    }
}

// ============== League predictions ==============
// One row per stage that has standings: how many places of its groups users predict, and
// whether its groups keep taking picks after one of their matches has been scored. Save
// posts every control whose value changed.

const MAX_PICK_COUNT = 32; // same limit as the server

async function loadPickCounts() {
    const box = $('picks-stages');
    const tid = parseInt($('picks-tournament').value, 10);
    const stages = isNaN(tid) ? [] : await loadList('Leagues', () => api(`/api/stages/${tid}`),
        [$('picks-stages-status')], loadPickCounts);
    if (stages === undefined) {
        box.replaceChildren(); // the note above says why; drop the previous tournament's rows
        return;
    }
    if (!stages.length) {
        box.replaceChildren(statusNote('No leagues loaded for this tournament yet.'));
        return;
    }
    box.replaceChildren(...stages.map(stage => {
        const id = `picks-stage-${stage.stage_id}`;
        const row = makeEl('div', {
            className: 'd-flex align-items-center justify-content-between gap-3 mb-2 admin-pick-row',
            dataset: {stage: stage.stage_id, name: stage.name},
        });
        const input = makeEl('input', {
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
            title: 'Keep taking predictions after a match of this league has been scored',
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
            makeEl('label', {htmlFor: id, className: 'text-truncate', textContent: stage.name}),
            switchBox,
            input,
        );
        return row;
    }));
}

async function submitPickCounts(btn) {
    const changed = [];
    for (const row of $('picks-stages').querySelectorAll('.admin-pick-row')) {
        const stage_id = Number(row.dataset.stage);
        const input = row.querySelector('.admin-pick-count');
        const pick_count = Number(input.value.trim());
        if (!Number.isInteger(pick_count) || pick_count < 1 || pick_count > MAX_PICK_COUNT) {
            toast(`${row.dataset.name}: pick count must be a whole number from 1 to ${MAX_PICK_COUNT}.`);
            shakeEl(input);
            input.focus();
            return;
        }
        const toggle = row.querySelector('.admin-force-open');
        if (input.dataset.saved !== String(pick_count)) {
            changed.push({input, saved: pick_count, url: '/api/stage/picks', body: {stage_id, pick_count}});
        }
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
    const score = side => {
        const input = makeEl('input', {
            type: 'number',
            min: '0',
            className: `form-control admin-match-score admin-match-score-${side.toLowerCase()}`,
        });
        input.setAttribute('aria-label', `Score ${side} (final)`);
        return input;
    };
    const forfeit = side => {
        const btn = makeEl('button', {
            type: 'button',
            className: `btn btn-sm btn-outline-secondary admin-match-ff admin-match-ff-${side.toLowerCase()}`,
            textContent: 'FF',
            title: `Team ${side} forfeited`,
        });
        btn.setAttribute('aria-label', `Team ${side} forfeited`);
        btn.setAttribute('aria-pressed', 'false');
        btn.addEventListener('click', () => {
            const key = side.toLowerCase();
            setForfeit(row, row.forfeit === key ? null : key);
        });
        return btn;
    };
    const row = {
        el: makeEl('div', {className: 'admin-match-row'}),
        a: team('A'),
        b: team('B'),
        scoreA: score('A'),
        scoreB: score('B'),
        ffA: forfeit('A'),
        ffB: forfeit('B'),
        forfeit: null, // 'a' or 'b': the side that forfeited, see setForfeit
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
    row.el.append(
        row.a.el, row.scoreA,
        makeEl('span', {className: 'admin-match-sep', textContent: ':'}),
        row.scoreB, row.b.el, row.toornament, row.ffA, row.ffB, row.remove,
    );
    $('match-rows').append(row.el);
    matchRows.push(row);
    updateMatchRows();
    if (focus) row.a.btn.focus();
}

// A forfeit is a result without a map score: the server stores -1 for the side that
// forfeited and 0 for the other, and the site shows it as FF:W. The row shows the same
// in place of its scores, which can't be typed while one side has forfeited.
function setForfeit(row, side) {
    row.forfeit = side;
    for (const [key, input, btn] of [['a', row.scoreA, row.ffA], ['b', row.scoreB, row.ffB]]) {
        btn.setAttribute('aria-pressed', String(side === key)); // also what styles it
        input.disabled = side !== null;
        input.placeholder = side === null ? '' : side === key ? 'FF' : 'W';
        if (side !== null) input.value = '';
    }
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
        let score_a, score_b;
        if (row.forfeit) {
            score_a = row.forfeit === 'a' ? -1 : 0;
            score_b = row.forfeit === 'b' ? -1 : 0;
        } else {
            score_a = intOrNull(row.scoreA, 'Score A');
            if (score_a === undefined) return null;
            score_b = intOrNull(row.scoreB, 'Score B');
            if (score_b === undefined) return null;
        }
        rows.push({
            team_a: row.a.value,
            team_b: row.b.value,
            logo_a: teamLogos.get(row.a.value) || '',
            logo_b: teamLogos.get(row.b.value) || '',
            score_a,
            score_b,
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
        await loadTournamentData();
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

// ============== Init ==============

$('tournament-submit').addEventListener('click', () => submitTournament($('tournament-submit')));
$('match-submit').addEventListener('click', () => submitMatches($('match-submit')));
$('match-add-row').addEventListener('click', () => addMatchRow({focus: true}));
$('login-submit').addEventListener('click', () => submitLogin($('login-submit')));
$('match-tournament').addEventListener('change', switchMatchTournament);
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
