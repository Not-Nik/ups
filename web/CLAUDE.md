# PULOW (web/)

**Predictions für die Uniliga Overwatch** — prediction site for Uniliga (German university) Overwatch matches.
Production at https://pulow.cc. Currently labelled BETA in the header.

The Rust backend lives one directory up (`../src/main.rs`, warp + sqlx/sqlite). Match data, brackets and league
standings are pulled from toornament by `../src/loader.rs`, on demand whenever `/api/matches/:id`,
`/api/standings/:id`, `/api/teams/:id` or `/api/players/:id` is hit.

## Stack & layout

Vanilla HTML/CSS/JS, **no build step**. Files are served as-is.

- `index.html` / `index.js` — landing page: every tournament as a tiled grid
- `tournament.html` — one tournament: Matches (the predictions grid and the brackets), Standings, Teams, Players and Leaderboard views
- `404.html` — error page
- `me.html` / `me.js` — the user's profile: league (top-N) predictions, newest league first, each pick
  with the team's current place once the league has started (green where it matches) or an Edit link to
  the Standings view while it's open; then match predictions with ✓/✗ on finished matches
- `privacy.html` / `privacy.js` — privacy policy and its two buttons: "Clear local data" (`/api/logout`, this
  browser's keys, theme aside) and "Clear server data" (`/api/delete`)
- `incidents.html` / `incidents.js` — incident write-ups hardcoded in `INCIDENTS` (no endpoint — publishing means
  prepending an entry); the same script also runs on tournament.html and toasts the newest one once per change of
  the list (content fingerprint under `ups_incidents_seen`)
- `admin.html` / `admin.js` — admin panel: add tournaments and matches (one row per match, any number of them
  stored by one submit into the stage, optional group and round picked under the rows; a row's FF toggle under a
  score stores that side's forfeit, -1 for it and 0 for the other, in place of the scores; every picker is a button
  over a search box that narrows its entries as you type, and stage, group and round also take a typed name that
  is no entry yet), edit the scores of stored matches (the Edit scores card: one tournament's matches a day at a
  time under a heading per stage and group, the add form's score boxes and FF toggles filled from the stored score;
  one Save posts only the changed rows to `/api/match/score`, both scores or neither, emptying both clears the
  score; switching day or tournament drops unsaved edits, a reload of the open day keeps them), set each league stage's pick count
  and whether its groups stay predictable after their first result (bracket stages are listed there too, with that
  switch alone: it keeps their brackets taking bracket picks), each tournament's refresh interval,
  and release a passwordless account so its name can be claimed again
  (login-gated, admin-only)
- `app.js` — all tournament-page logic except the standings and the brackets
- `predictor.js` — whose predictions are shown next to the real thing: the page-wide `state.predictor` behind
  `?predictor=`, the names it accepts, and the dropdown (`createPredictorPicker`) the standings and the brackets each
  hold one of; loaded after app.js
- `bracket-order.js` — what follows from bracket picks, as plain data with no DOM and no other file's names (so it
  can be loaded alone and checked from Node): the final order a bracket's shape defines, who picks or results put
  on which place, the community's bracket, the score
- `bracket.js` — the bracket sections of the matches view; loaded after app.js and shares its globals
- `bracket-picks.js` — predicting a whole bracket: the pick boxes above and below a bracket's matches, the bar over
  its canvas (whose picks) and "Your order" under it; loaded after bracket.js, which calls into it
- `standings.js` — the Standings view (tables from `/api/standings/:id`)
- `roster.js` — the searchable Teams and Players views
- `leaderboard.js` — the Leaderboard view (ranked from matches + predictions on the client)
- `overlay.html` / `overlay.js` and `control.html` / `control.js` — the stream pair: a transparent OBS browser source
  (two team banners with logo, name, score and hero-ban badge, tinted from the logo's average colour, plus a
  full-screen "big" scene, a map-timeline scene and one lineup scene per team — big logo and name on the team's banner
  side, its five players as slanted banners with role icons on the other, tank, DPS, DPS, support, support) and the
  control room that drives it — pick the live match, score it, set the best-of, the map sequence and the bans, switch
  scene, swap sides, move the logo, and set each team's lineup. A team's View button opens its lineup dialog
  (`openLineupPicker`: per spot, the team's `/api/players/:id` names as chips or a custom name, nobody in two spots)
  until its five are saved, then just switches to its scene; Edit reopens the dialog and only saves, Clear forgets the
  lineup. A lineup scene whose team has no complete lineup shows big view instead (`effectiveScene`), and Clear on the
  team on air or a match switch stores big view outright
- `overlay-common.js` — what they share: the `ups_overlay_*` localStorage keys that are their whole contract (current
  match and tournament, per-match score, maps, best-of and lineups, global scene and logo position), the series
  derivations read off them, the `/heroes/` and `/maps/` manifest loads and the lineup dialog's `/api/players/:id`. They talk through `storage` events only — no
  BroadcastChannel, no polling, no URL params — and fetch with plain `fetch`, not `api()`: a broadcast surface has no
  token and wants no refresh toast
- `auth.js` — header Log in button / user menu (profile, change password, log out), the `#name-modal` dialog and the
  log-out confirmation; loaded by index.html and tournament.html (both carry that markup), before app.js
- `theme-head.js` — the blocking `<head>` script that puts the stored colour scheme on the document before its first
  paint
- `common.js` — the shared helpers and the theme toggle (loaded by every page)
- `style.css` — all styles, including Bootstrap overrides; `overlay.css` — the overlay and control room's alone,
  without Bootstrap. Both end in a `prefers-reduced-motion` block, dropping the motion that carries no information
- `vendor/bootstrap.min.css` (5.3.3) and `vendor/html2canvas.min.js` (1.4.1) — vendored, do not load from CDN
- `pulow.png` — watermark for saved images; `favicon.ico`, `favicon-32.png` and `apple-touch-icon.png` are in every
  page's head, `og.png` is the shareable pages' link preview
- `heroes/`, `maps/` and `roles/` — the overlay's hero portraits, map screenshots and role icons (SVGs, drawn as CSS
  masks by `.role-icon`); only the `heroes.json` / `maps.json` / `roles.json` manifests are committed,
  `../fetch-assets.py` (OverFast API) downloads the gitignored images
- The document root is exactly `web/` (`warp::fs::dir("web")` in `../src/main.rs`): `../docs/superpowers/` (design
  specs and plans, git-ignored) and `../fetch-assets.py` sit one directory up and are never served

## API surface

All JSON. Auth via `Authorization: Bearer <token>`.

| Method | Path                   | Auth | Notes                                                                                       |
|--------|------------------------|------|---------------------------------------------------------------------------------------------|
| GET    | `/api/tournaments`     | -    | Array of `{tournament_id, name, toornament_id, refresh_interval}` — drives the landing grid. `refresh_interval` is in seconds |
| GET    | `/api/matches/:id`     | -    | Matches for one tournament; each has `id`, `team_a/b`, `logo_a/b`, `score_a/b` (nullable). Also triggers a toornament refresh (max once per the tournament's `refresh_interval`, 6 h by default) and answers `X-Refreshing: 1` while one runs |
| GET    | `/api/match?ids=1,2,3` | -    | Matches by comma-separated id list; used by me.html for the user's prediction history       |
| GET    | `/api/brackets/:id`    | -    | `{tournament_id, stage, group, stage_id, open}` pairs of one tournament's bracket stages. `stage_id` is what a `/api/submit` brackets entry takes; `open` says the stage still takes bracket picks: none of its nodes, and none of the matches linked to them, has a score, or the stage is forced open. One result anywhere in a stage locks all of its brackets |
| GET    | `/api/bracket`         | -    | `?tournament_id=&stage=&group=` — one bracket's nodes: `{node_id, stage_number, stage_type, group_name, branch, round_number, position, depth, team_a/b?, team_a_id/team_b_id?, logo_a/b?, score_a/b?, match_id?}` (the ids are `/api/teams/:id`'s, what bracket picks name teams by) plus `source_a/b`, the feeding nodes, each with a `source_type_a/b` of `"winner"` or `"loser"` — that pair is what draws the edges, and `match_id` is null for a slot with no predictable match |
| GET    | `/api/standings/:id`   | -    | Current table of every league/swiss/pools group of one tournament, sorted by stage, group, then `position`. Triggers the same refresh as `/api/matches/:id` and answers `X-Refreshing` the same way. Every row carries its group's `group_id`, `open` (no match of the group has a score yet, or its stage is forced open, so it still takes predictions) and `pick_count` (how many places users predict, from its stage) |
| GET    | `/api/stages/:id`      | -    | The stages of one tournament that take predictions of their own, those with standings (league/swiss/pools) and the brackets, as `{stage_id, number, name, stage_type, pick_count, force_open}`, sorted by `number`. `pick_count` means nothing for a bracket. Empty until the tournament's first refresh |
| POST   | `/api/stage/picks`     | admin| `{stage_id, pick_count}` — sets how many places of the stage's groups users predict, 1 to 32 (4 by default). `BadRequest` outside that range or for an unknown stage. Predictions already stored are left alone |
| POST   | `/api/stage/open`      | admin| `{stage_id, force_open}` — while on, the stage's groups keep taking standing picks even after one of their matches has a score (off by default, so a result locks the group like before); for a bracket stage, its brackets keep taking bracket picks the same way. Only ever opens: turning it off hands the decision back to the score rule. `BadRequest` for an unknown stage |
| GET    | `/api/teams/:id`       | -    | Every team of one tournament as `{id, name, short_name, logo, toornament_id}`, sorted by name. Names aren't unique, so `id` is the key to tell two teams apart; `toornament_id` is `null` for teams added by hand. Same refresh and `X-Refreshing` as `/api/matches/:id` |
| GET    | `/api/players/:id`     | -    | Every team's lineup for one tournament as a flat list of `{team_id, team, short_name, logo, position, name, battle_tag, toornament_user_id}`, sorted by player name, then team name and lineup `position`. Same refresh and `X-Refreshing` as `/api/matches/:id`. Player names aren't unique, not even within a tournament, and there's no player id: lineups are rewritten on every refresh |
| GET    | `/api/predictions/:id` | -    | All users' predictions for a match                                                          |
| POST   | `/api/predictions`     | -    | A bare JSON array of match ids → the same rows for all of them at once; used by "expand all" (app.js) and the Leaderboard instead of one `GET` per match |
| GET    | `/api/predictions/me`  | yes  | Current user's past predictions as `{matches, standings}`: `matches` in the `/api/predictions/:id` shape, `standings` as `{group_id, position, team_id, team, short_name, logo, tournament_id, tournament, stage_name, group_name, current_position, open}` across every tournament, sorted by group then `position`. `current_position` is the team's place in the group's standings now (`null` without a standings row); `open` is the same as on a standings row |
| GET    | `/api/standings/predictions/:id` | - | All users' top-N predictions for one tournament as a flat list of `{name, group_id, position, team_id}`, sorted by name, group, then `position` (1 to the stage's `pick_count`). The server only stores them; any scoring happens on the client |
| GET    | `/api/bracket/predictions/:id` | - | All users' bracket picks for one tournament as a flat list of `{name, stage_id, node_id, winner, loser}` (team ids), sorted by name, then node. A pick whose node toornament has dropped is not listed. The server only stores them; the community's bracket, the final order and the scoring happen on the client |
| GET    | `/api/me`              | yes  | `{name}`                                                                                    |
| POST   | `/api/submit`          | opt  | `{predictions?, standings?, brackets?, name?}` — name only when no token; returns `{token}` for new accounts. `standings` is a list of `{group_id, teams}`, `teams` being up to `pick_count` distinct team ids, 1st place first; each replaces the user's prediction for that group (`[]` clears it). Groups where a match already has a score are skipped, like matches with a score, unless their stage is forced open. `BadRequest` (and nothing stored) for an unknown group, duplicates, more teams than the stage's `pick_count` or a team from another tournament. `brackets` is a list of `{stage_id, picks}`, `picks` being `{node_id, winner, loser}` in team ids; each replaces all of the user's picks on that bracket stage (`[]` clears them). A stage that no longer takes picks (`open` on `/api/brackets/:id`) is skipped. `BadRequest` (and nothing stored) for a stage that is unknown or no bracket, a node outside the stage or listed twice, or a pick whose two teams aren't the two teams of its node — a node's team on a side being its real one where it has one, else the winner or loser of the pick, in the same entry, on the node feeding that side. So a partial tree is fine as long as every pick has the picks it rests on |
| POST   | `/api/login`           | -    | `{name, password}` → `{token}`                                                              |
| POST   | `/api/logout`          | yes  | Drops this session only — the account, its other sessions and its predictions stay. The header's log-out then removes the token and reloads |
| POST   | `/api/delete`          | yes  | No body — ends the account: sessions, match predictions, league predictions and bracket picks all go with it (FK cascade from `users`). privacy.html's "Clear server data" button |
| POST   | `/api/password`        | yes  | `{password}` — sets/updates account password                                                |
| POST   | `/api/account/release` | admin| `{name}` — ends a passwordless account's seven-day claim window right away, so its name can be claimed again (a takeover drops the old owner's sessions and keeps the predictions; the claimer gets a fresh token from `/api/submit`). Returns `{name}` (the stored casing). `BadRequest` for unknown names and for accounts with a password, which are never claimable |
| POST   | `/api/tournament`      | admin| `{name, toornament_id?}` (+ a dummy `tournament_id`) — creates a tournament; the id is auto-assigned and returned on `/api/tournaments` |
| POST   | `/api/tournament/:id/refresh` | admin| The interval as a bare JSON number (e.g. `21600`) — sets the shortest gap between two toornament refreshes of the tournament, in seconds, 60 to 604800 (a week). `BadRequest` outside that range or for an unknown tournament. Applies to the next request at once; the admin panel edits it in minutes |
| POST   | `/api/match`           | admin| A JSON array of full `Match` bodies, stored all or nothing (one transaction): `tournament_id`, `team_a/b`, `logo_a/b`, `score_a/b?`, `stage_name`, `group_name` (`""` for a match without a group), `round_name`, plus optional `stage_type`, `stage_number`, `toornament_id` (+ dummy `id`). Teams, stage, group and round are looked up by name and created where the tournament has none. `BadRequest` for an empty array |
| POST   | `/api/match/score`     | admin| A JSON array of `{id, score_a, score_b}`, stored all or nothing — sets the score of each stored match, `null` on both sides clearing it (which reopens the match for predictions). A forfeit is -1 for the side that forfeited and 0 for the other (the loader stores a toornament win entered by hand, without a score, the same way: 0 for the winner, -1 for the other). `BadRequest` (and nothing stored) for an empty array, an unknown id, a row with one score only or a negative score that is not the forfeit pair. Predictions are left alone, and a toornament refresh overwrites the score of a synced match once the feed has one |
| -      | `/api/proxy`           | -    | Image proxy for team logos; every `<img>` goes through it (`proxied(url)` in common.js)      |

A standings row carries `stage_name`, `stage_number`, `stage_type`, `group_id` (what a `/api/submit` standings entry takes), `group_name`, `group_number`, `position`, `rank`
(ties share a rank, `position` breaks them), `team_id` (the `id` from `/api/teams/:id`), `team`, `short_name`, `logo`, `points`, `played`, `wins`, `draws`,
`losses`, `forfeits`, `score_for`, `score_against`, `score_difference`, `dropped` and `open` (true while none of the
group's matches has a score, or its stage is forced open — the same rule `/api/submit` uses to accept or skip a standings entry). Swiss groups have no map scores:
the three score fields are `null` there, and `points` is toornament's tiebreaker-weighted value (925, 818, …), so show
W/L for swiss rather than points.

Server returns `{err: 'Code'}` on failures, every route but `/api/proxy` behind an IP rate limiter (100 a minute, burst
50). Two codes are the client's business: `RateLimited`, which `api()` toasts and rethrows as `err.rateLimited` so
callers can stay quiet, and `AccountExists` (401), which makes `submitWithName` ask for another name.

"admin" auth means a token whose account has the `Admin` flag (`is_admin` in `../src/account.rs`). Non-admins
get a plain 404: `verify_admin` rejects with `NotAdmin`, and `handle_rejection` answers that with `web/404.html`,
so there is no `{err}` body to read. `api()` therefore throws with `status: 404` and no `code`, and `admin.js`'s
writes map a bodiless 404 to "This account is not an admin."

## Auth

- Token stored in `localStorage` under `ups_token`.
- `api()` helper auto-attaches the bearer header when a token exists. Don't call `fetch` directly for `/api/*`
  (the overlay pages excepted, by design).
- Theme preference under `ups_theme` (`dark`/`light`/`system`), applied before the first paint by `theme-head.js`.
- Beyond those two, localStorage holds only the incident toast's read marker (`ups_incidents_seen`) and the
  overlay's live-match keys (`ups_overlay_*`) — never the user's name, never where the user is. (The overlay's
  lineups do hold names: the toornament or typed names of the players shown on stream.)

## Location state

Where you are lives in the **query string**, never in `localStorage` — a link reproduces the exact view and
Back walks through it. What localStorage does hold is listed under Auth.

- `?tournament=<id>` — which tournament tournament.html shows. It is fixed for the page's lifetime;
  unknown or missing redirects to `/`. `TOURNAMENT_PARAM` / `tournamentHref(id)` in common.js are the
  one place that spells this param, so the landing grid links in without knowing how app.js reads it.
  `index.js` forwards the old `/?tournament=` links to tournament.html.
- `?view=matches|standings|teams|players|leaderboard` — which view tab is open (`VIEWS`, `activateView`). Unknown or missing
  falls back to `matches`.
- `?table=<stage>[:<group>]` — which standings table is open; the group is appended only where the
  stage holds several (`standingsParam` in standings.js). Unknown or missing falls back to the first.
- `?predictor=<name>` — whose predictions are shown next to the real thing, page-wide (`state.predictor`,
  predictor.js): the standings' C column and the boxes under a bracket's matches both follow it, so choosing a person
  in one selects them in the other. Left out for the community, the default, so a plain link stays clean. Matched
  case-insensitively (`knownPredictorName`) and rewritten to the stored spelling; a name that predicted neither a
  league group nor a bracket of the tournament (`loadPredictorNames`, from both pick lists) is dropped. Until those
  names have loaded the param is kept as written (`wantedPredictor`), so a view that renders first and syncs the URL
  can't lose it; `settlePredictor` runs before the matches' first render. Switching tables or brackets keeps it: one
  the person didn't predict shows the community's, the dropdown still naming them ("· not in this group" /
  "· not in this bracket") and the param staying, until one they did predict brings their picks back.
- `?tab=<tab>` — which day/bracket tab of the matches view is open. `renderTabs` assigns each tab its `param`: a league day is its own
  name (`tab=Day+5`), a day of a wildcard stage is `<stage>:<round>` (`tab=Wildcard+Liga+3:Day+1`), a bracket is `bracket:<stage>` — its merged group key is appended only where one stage holds
  more than one bracket tab, since `mergeConnected` usually leaves a stage with exactly one (`bracketTabParam` in
  bracket.js, which the bracket leaderboard's links use too). A bracket's
  internal day key (`bracketDayKey`) joins its parts on NUL and never goes in the URL. `tabParam(day)`
  just looks the param up; params are only compared against the rendered tabs, so they must be stable,
  not reversible.
- `?search=<text>` — the Players view's search box, only while that view is open. Typing replaces it; a team link
  (`teamLinkHTML` / `teamPlayersHref` in common.js) pushes `view=players&search=<team name>`. Every team name on the
  tournament page links there (match cards, bracket slots, standings rows, "Your top N" picks, Teams-view tiles), as
  do the teams on me.html. On tournament.html a plain left click is caught and handled in place (`openTeamPlayers`);
  a modified or middle click follows the href.
- `syncUrl(replace)` writes all six from `state.activeTournament` / `state.activeView` /
  `state.activeTab` / `activeStandingsTable()` / `state.predictor` / `#players-search`, keeping any other params. A user's click **pushes** a history entry; settling on a
  default **replaces**, so the URL is always complete without cluttering history.
- `applyLocation()` is the `popstate` handler: it re-picks the players search, the view, the standings table and
  predictor, then the tab — in that order, since `activateWantedTab` replaces the URL from the state.
  First load picks the view in the init handler, `renderGrid` → `activateWantedTab()` picks the tab,
  and `renderStandings` → `activateWantedStandingsTable()` the table once the standings have loaded.
- Unknown tab values are dropped silently — `activateWantedTab()` falls back to the default and rewrites
  the URL, so a stale link still lands somewhere sensible.

## Landing page & tournament page

Tournaments are ordered newest first (`byNewestTournament` in common.js — descending `tournament_id`).
`index.html` lists them in a grid, newest in the top left, oldest in the bottom right (plain row-major
CSS grid over the sorted list). Cards link to tournament.html via `tournamentHref`.

tournament.html's second header line (`#back-bar`) holds a "← Back to tournaments" `.bar-link` to `/`, its footer links
privacy.html and incidents.html. The `.view-btn` tabs — Matches, Standings, Teams, Players and Leaderboard — sit in
`#view-bar` in main, between the tournament name and the matches' day tabs. Each view shows the main-area elements
marked `data-view-panel="<view>"` and hides the rest. The matches load on page load whatever the view; every other view
loads once, the first time it opens, through its entry in `VIEW_LOADERS` (app.js). The row above the grid also holds the
stream-overlay dialog (links to overlay.html and control.html), "expand all" (one batched `POST /api/predictions` for
the panels it opens) and "Save as image".

A stage of a bracket format (`BRACKET_STAGE_TYPES`) is drawn as a bracket instead of a day grid (bracket.js), inside the
matches view — there is no sixth tab. Its matches never enter the section grid, and its nodes come from
`/api/brackets/:id` plus one `/api/bracket` per pair, so an all-TBD bracket still gets a tab. `mergeConnected` unions a
stage's groups whose nodes feed each other (a double-elim's Winners and Losers Bracket) into one tab labelled `Bracket`;
a group nobody crosses into keeps its own name (WB/LB/Main abbreviated), and only a stage holding several brackets
appends that key to its `?tab=bracket:<stage>`. `bracketLayout` places everything in plain data (graph, a column per
round, rows, edge routing, edge slots, winners above losers), drawn as absolutely positioned `.bracket-cell`s over one
SVG layer of elbow paths; a `ResizeObserver` relayouts when a predictions panel opens, which `bracketReflowPaused`
suspends during an image export. A node with a `match_id` is app.js's own `createCard` — predictions and Players links
and all; the rest are dimmed `TBD` boxes. Nothing in the layout animates — the edges are all that shows who advanced.

**Bracket picks** (bracket-picks.js, the data side in bracket-order.js). A bracket is predicted once, as a whole, like a
league's top N: for every slot, who wins it. A pick is `{winner, loser}` in team ids and never a score; it is no match
prediction and the two never write to each other. The winner and, where a node's loser is taken on, the loser of a pick
fill the slots they feed (`slotTeams`: a side's real team where the node has one, else what the pick on its source sends
there), so the whole tree can be picked before a match is played. Picks are stored and replaced per **stage**
(`/api/submit`'s `brackets`), and a stage takes them while `open` on its `/api/brackets/:id` entries says so: until one
of its nodes or their matches has a score, or while the admin panel forces it open. A bracket is `isPickable` when its
stage is open and it is drawn (some node has both teams); an undrawn one shows nothing.

Every slot of a bracket stacks up to three parts: the user's pick above the match, the match itself (today's card or TBD
box, untouched), and the community's or one person's pick below it. A pick box (`.slot-pick`, `-top` / `-bottom`) is
inset 8px from the card, grey (`--pick-bg`) and rounded on the side away from the match; collapsed it names the predicted
winner only (the lower one also the community's share), and it expands to show the loser on hover, on keyboard focus and
on a tap (`.slot-pick-open`). Its lines slide open and shut (height and opacity over .16s, at once under
`prefers-reduced-motion`): a collapsed line is still laid out, at no height and `visibility: hidden`, so it holds nothing
to focus or tap, and `isPickBoxExpanded` reads `offsetHeight`. Only its `.slot-pick-inner` grows, away from the match and over its neighbours, so nothing
in the bracket moves: the box keeps `PICK_BOX_H` (28px), which is what `bracketPad` asks `bracketLayout` to make room for
(`pad.top` where the bracket is pickable or the user has picks on it, `pad.bottom` where anybody picked it). With
`pad.top` comes `pad.head`, one more line above the first row for its upper boxes to expand into: the block scrolls
sideways and so cuts off what reaches above it, a one-branch bracket has no label there, and the bar is hidden while
nobody has picked. A bracket with neither is drawn exactly as before. The top box is positioned above the cell, the bottom one flows under the card,
so under its predictions toggle and an opened panel.

- **Your pick** (top). On a pickable bracket every slot has one: "Pick winner" where both teams are there, an empty
  box where one is missing. Expanded, the two teams are buttons in slot order, the picked one marked; clicking a team
  picks it, clicking the picked one clears it. A collapsed box holds no button, and a finger on a collapsed box only
  ever opens it (`tapOpens`, set on a touch `pointerdown`): a tap brings hover and focus with it, which expand the box
  before its click lands, on whichever team has come up under the finger. After a
  pick the rebuilt box stays collapsed under the pointer (`.slot-pick-shut`) until the pointer leaves or the focus moves;
  only where the click was inside the rebuilt box or made with the keyboard, since a box the pointer is not on (the upper
  team's line is above the collapsed box) would never see it leave and would stay shut under the next hover.
  `setPick` runs the stage's picks through `fittingPicks` over the nodes of **all** brackets of the stage, which drops
  every later pick naming a team that no longer gets there (one bracket's nodes alone would drop the other brackets'
  picks). Everything is redrawn in place (`renderBracketPicks`), never through `renderGrid`: typed scores and open
  panels survive. Locked, the box is read-only and shows the stored pick alone; real results never replace a predicted
  team in it.
- **Submitting** goes through the page's own "Submit Predictions (N)" bar (`#submit-all-container`, app.js); a bracket
  has no button of its own, and the bar over its canvas (`.bracket-bar`, sticky at the left edge like "Your order")
  holds the dropdown only and is hidden where nobody picked the bracket. `updateSubmitAll` counts the unsubmitted match scores plus one per bracket stage
  whose picks differ from what the server holds (`pendingBracketStages`, against `bracketPicks.saved`), so the bar
  comes up with the first changed pick, clearing one included, and is gone once everything is stored or taken back;
  there is no "Submitted" state to show. `doSubmit` sends the scores and every such stage's picks in one `/api/submit`
  (`bracketSubmission`), then `bracketsSubmitted` reads back what the server holds and toasts "Bracket submitted.".
  Because an entry replaces everything the account has stored on the
  stage, a submit never goes over stored picks the page hasn't shown: a login from the header changes the account
  without a reload, so `adoptAccountPicks` first puts that account's stored picks under the ones made on the page and,
  where a stage about to be sent had any, stops (match scores included) with "Your saved picks were loaded. Check them, then submit again."; and a stage a
  group of which failed to load is not `open` on this page at all (`fetchBrackets`). Unsubmitted picks live in memory
  (`bracketPicks.mine`) and are gone after a reload. Saved picks load with the page (`loadBracketPicks`, after `myName`, before `renderGrid`); on an open
  stage those that no longer fit (toornament changed a seed) are dropped on the client with what rested on them, the
  server keeping the stale rows until the next submit.
- **Community or one person** (bottom), on a bracket at least one person picked. The bar's dropdown (a
  `createPredictorPicker`, "Picks: Community") sets the page's `?predictor=`; for the community a box shows
  `communityPicks`' winner and its share, for a person their stored pick or a dash. A chosen person who didn't pick this
  bracket leaves the community's picks, the dropdown naming them "· not in this bracket". The community's bracket is
  built forward from the seeds: a node's two teams are the ones its own picks send there, the winner the one more people
  named as that node's winner (a tie to the first side), the share that count over all picks on the node; no pick where
  the tree can't fill the node or nobody named either team.
- **Your order** under the canvas (`.bracket-order`): the places the user's picks produce (`orderOf(bracketExits(…))`),
  following every click; locked, each line adds the team's real place once it has left the bracket ("finished 3."),
  green where the two match.

**The final order** (bracket-order.js) is what bracket picks are scored on, and toornament has none for brackets, so it
comes from the bracket's shape: an *exit* is the winner or loser side of a node that no node of the bracket takes on, and
every team leaves through exactly one. Exits rank winner exits first, those with fewer losses on the way ahead (a
Winners Bracket survivor above a Losers Bracket one), then loser exits, the latest elimination (the highest column)
first; equal exits share a place and the next skips ahead (1, 2, 3, 3, 5). An exit's place never depends on who is in it:
a pick (someone's order) or a decided node (`realPicks`: both teams, two different scores, the higher wins, a forfeit
being -1 against 0) only says who sits there. A third-place match would rank its winner above the losing finalist; no
bracket here has one.

The Standings view shows one group's table at a time. Its tab bar (`#standings-tabs`) works like the
matches one: a `.category-btn` per stage on top, and the open stage's group tabs below — left out when
the stage has a single group. League and
pools tables show P/W/L, maps, map difference and points; swiss tables show P/W/L only. A D column
appears only where a group has draws. Dropped teams are dimmed and struck through. The tables are
`sortableTable`s (`standingsTable`), so every header sorts: they open in the server's `position` order (the `#` column
sorts by `position` but shows `rank`), and the count columns sort best-first on the first click. All tables share
one sort (`standings.sort`, handed to `sortableTable` as its `sort` option), so the column and direction hold when
switching tables or predictors; a table without that column (a swiss group has no Pts) opens by `#` until one that has
it comes up. Not kept in the URL.

Between the `#` and the team sits **C**, the community prediction (`crowdAverages` / `crowdColumn`): each team's place in
the crowd's own order, computed client-side from `/api/standings/predictions/:id` (`loadStandingPredictions`, fetched
alongside the standings through `tryFetch`, so a failed load just drops the column). Each user's top N of the group
becomes points: their first pick scores the group's pick slots (its `pick_count`, cut to the group's size), their second
one less, down to 1; a team they left out scores nothing, and a pick of a team no longer in the standings is ignored —
including for the predictor count. Averaged over its predictors and ranked from there, equal averages sharing a place (so
the teams nobody picked share the last one, in standings order), the cell shows that place over the exact average in the
same hover bubble the league leaderboard's scores use (`exactCell`), green when the crowd rated the team above its rank
and red when below it. Clicking the header sorts by place, 1 first. A group nobody predicted gets no C column at all.

A dropdown at the right end of the open table's title line (`standingsPicker`, a `createPredictorPicker` from
predictor.js; "C: Community", a bare button in the
title's size so the line keeps its height; one element, moved into whichever card is open and along with a rebuilt one)
swaps the C column for one person's picks: it lists
Community and everyone who predicted the open group (`predictorPlaces`, the same picks the crowd counts), A to Z, the
logged-in user marked "You", behind a search box (`searchKey` from common.js, every typed word; Enter takes the first
name left, arrow keys walk the list, Escape closes). A person's column (`predictorColumn`) shows their predicted place,
coloured the same way, and a dash for the teams they left out, which sort last; no hover bubble, the place being exact.
Switching rebuilds only the table (`showPredictor`, through `setPredictor` → `refreshStandingsPredictor`), moving the
"Your top N" box below it over as it stands. The choice
is `?predictor=` (see Location state), and the dropdown hides where the group has no C column.

Under each table sits the user's top-N prediction ("Your top N", `standingsPrediction` in standings.js). N is the
row's `pick_count`: 4 by default, set per stage in the admin panel (last season: 6 for Erste Liga, 8 for Vierte Liga). The
user's saved picks come from `/api/predictions/me` (`loadStandingPicks`, fetched alongside the standings; empty
when logged out). While the group is `open`, every team is listed — saved picks first, then the rest in table
order — and dragged into order by its `.pick-handle`, or moved with the arrow keys on a focused handle
(`makePickable`). A dragged row sits in the slot under the pointer, kept there by `translateY` and inside the list's top
and bottom edges.
The rows it displaces slide into their new slots (`slideRows`, a FLIP animation through the Web Animations API, also
used for arrow-key moves; skipped under `prefers-reduced-motion`). Slots are picked by `offsetTop`, which ignores
the slide transforms, so a row mid-slide can't flip the order back. Dragging uses document pointer events, not HTML5
drag and drop, so it works on touch; the handle sets `touch-action: none` and the row still scrolls the page. A dashed line under the Nth
row marks the cut (`.pick-cut`, set by `numberPicks`), only where a row exists below it (in a group of N or fewer, every team is saved). "Submit Prediction" (worded like the matches' "Submit Predictions", "Submitted" once stored) posts the first N as a `standings` entry through `submitWithName`
(app.js), the same name prompt / taken-name retry / password prompt as match predictions. Once the group is
locked, only the saved picks are shown, without handles; a locked group without picks shows nothing. An admin can
force a whole stage open (`force_open`, a switch in the admin panel), which keeps its groups predictable after their
first result; the standings view shows no hint of it — an open group simply reads as open.

The Teams view is a tile per team (`/api/teams/:id`); the Players view one `.data-table` row per lineup
entry (`/api/players/:id`). Both live in roster.js and share `bindSearch`: a search box filtering the
loaded list on the client, case- and accent-insensitive, keeping items that contain every typed word.
Players match on name, BattleTag, team and short name. The Teams search is not kept in the URL; the Players
search is (`?search=`, filled from outside through `setRosterSearch`). A team tile is an `<a class="team-link">`
to that team's players.
The players table is a `sortableTable` (`PLAYER_COLUMNS`): sorted by player name at first, a click on
Team groups the lineups again (team name, then lineup position), BattleTag sorts too.

The Leaderboard view (leaderboard.js) is computed on the client, no endpoint of its own: it takes the page's cached
matches and standings (`loadMatches`, `loadStandingsRows`, `loadStandingPredictions`, so opening it after the other views
costs nothing), keeps the matches with a final score, and posts their ids to `POST /api/predictions`.
An exact score earns `EXACT_POINTS` (2), any other correct winner `WINNER_POINTS` (1) — the winner
check is `sameOutcome` in common.js, shared with me.js's ✓/✗: sign of the score difference, so a draw
only counts on an actual draw. A prediction whose two numbers add up to 100 is a percentage
prediction (`isPercentPrediction` in common.js, e.g. 60:40): shown with % signs (`predictionText`),
earning no leaderboard points (it still counts under Predicted, Winners, Exact and %), and listed after
the score predictions in a match's predictions panel, under a "Win chance" heading, each row
its own bar (`percentRowHTML`, `.chance-row`: the row's background is split at team A's share, team A on
the left, the bigger share tinted in the accent color; team B's chance at the right end, team A's at the
end of its part of the bar or, where the name needs the room, right after the name). Ranked by points, then exact scores; users tied on both share a rank.
Columns are headed by whole words: Rank, Name, Predicted (predictions on finished matches), Winners
(correct winners, exact included), Exact, % (accuracy: Winners / Predicted), Points. Each
header has a `sort-col-<key>` class; the tables are built by `sortableTable` in app.js, shared with the Players view; the count columns share one width (`th:nth-child(n+3)`) so the match and league tables line up; together
they're wider than the standings' columns, so on narrow screens the table scrolls sideways (`.leaderboard-scroll`). The logged-in user's name is followed by a "You" in the accent color (`.leaderboard-you`), in both tables.
Every header is a `.sort-btn` (`LEADERBOARD_COLUMNS`): the first click sorts in the column's `asc`
direction (rank and name ascending, counts descending), a second flips it; `aria-sort` on the `th`
drives the arrow. Ties keep rank order, the Rank cell always shows the points rank, and the sort is not
kept in the URL (like the Teams search).

The view has three panels (not kept in the URL): League predictions, open first, Bracket predictions (left out for a
tournament without brackets) and Match predictions (the table above). Each holds `leaderboardTabs`' two tab lines — a category per stage and, under it, a tab per group of that
stage plus an `All` ahead of them holding the stage's groups together, exactly like the matches and standings bars
(`d-flex flex-wrap` lines of `.category-btn` inside a `d-flex flex-column mb-3` wrapper; the second line stays hidden
while the open stage has a single group, and clicking a stage opens its first group tab). The first category is the
panel-wide `All`, everyone with no group tabs below it; every other tab re-ranks on its own subset, so each is a race
of its own, scored with `groupWeights(all standing rows)` — each group's share of its stage's `STAGE_POINTS` — so a
group's table tops out at that share (20 in a two-group league) and the tables add up to the combined total.
`stageCategories(items, keyOf, tabOf)` does the grouping: league groups come
from the standings rows (`groupSubgroupKey`), match groups from each match's stage and group
(`matchSubgroupKey` — a section key without its round, or with its round where a stage has no groups, like a seeding
week), both ordered by `sectionOrder` on the stage/group pair; `tabOf` returns null to leave a group out, so a group
nobody predicted gets no tab. A panel or tab without rows shows a short status line,
and each tab's table is built the first time it opens, so a leaderboard with a tab per group builds nothing nobody
looks at. League predictions (`LEAGUE_COLUMNS`,
league tabs `leagueGroupColumns(max)` — the same without the Leagues column) are scored on the
client from `/api/standings/:id` and `/api/standings/predictions/:id`. Every group with standings rows is scored,
started or not — toornament already lists its teams, so a league before its first match ranks its predictors against
that seeding (`open` on a standings row is *not* a gate here); each predicted team is compared with its current `position`
(`diff` = predicted minus current place, absolute). Columns: Leagues (scored groups), In top (predicted teams
currently inside the predicted range, the top `pick_count` of their group), Exact (`diff` 0), Points (per team
`(teams in group - 1) - diff`, so 0 for a pick as far off as it can be; a group's sum
÷ ((teams in group - 1) × the group's pick slots, `min(pick_count, teams in group)`) × `STAGE_POINTS` (40) ÷ groups in its
stage — the slot count, not the number of picks stored, so leaving a place empty costs what a correct pick there
would have added, and the ratio capped at 1 because picks stored under a higher pick count outlive it; the total is rounded to quarters by
`roundQuarter`, shown with two decimals and its exact value in a hover bubble over the score (`.exact-score` in style.css, fed
by `exactCell`), so a perfect league is worth 40, or 20 each when the stage has two groups). Ranked by the exact points (not the rounded ones shown, so equal-looking scores still read in order; the Points header sorts by them too), then exact, then In top; ties share a rank. Points, the main score, is higher-is-better like every other count.
Every name in a league table is a `.predictor-link` (`predictorLink`) to that person's picks in the Standings view
(`standingsPredictorHref`: `view=standings&table=…&predictor=…`): the tab's group, or on an All tab the first of its
groups they predicted, in standings order (`predictorTables` in standings.js, counting the picks the C column does). A
plain left click opens it in place as one history entry (`openStandingsPredictor`), so Back returns to the leaderboard;
a modified or middle click follows the href. The match tables' names stay plain.

Bracket predictions (`bracketLeaderboard`, `BRACKET_COLUMNS`, a single bracket's tab `bracketTabColumns(max)` — the same
without the Brackets column) rank everyone with a pick on a bracket, from `loadBrackets` (cached, the matches view's own
load) and `/api/bracket/predictions/:id`. The tabs are `All`, then a category per bracket stage with a tab per bracket
somebody picked, and an `All` ahead of them where a stage holds several. The scoring is the league one with a bracket in
a group's place and its final order in the table's (`scoreBracket`, `rankBracketPredictions` and `bracketWeights` in
bracket-order.js): with `max` the last place - 1 and `n` the exits, every team that has left the bracket earns
`max - |predicted place - real place|` where the person's picks gave it a place, the bracket's sum ÷ (`max` × `n`) ×
`STAGE_POINTS` ÷ the brackets of its stage, so a perfect bracket of a stage on its own is worth 40 and two brackets in a
stage 20 each. The one difference from a league: a team still playing has no place yet and earns nothing until it is
out, so everyone with a pick is listed from their submit on, with 0.00 until a team has left. Columns: Brackets (the
brackets picked), Exact (teams on exactly their real place), Points (rounded to quarters, exact on hover); ranked by the
exact points, then Exact, ties sharing a rank. Every name is a `.predictor-link` (`bracketPredictorLink`) to that
person's picks under the bracket's matches (`bracketPredictorHref`: `view=matches&tab=bracket:…&predictor=…`): the tab's
bracket, or on an All tab the first of its brackets they picked; a plain left click opens it in place as one history
entry (`openBracketPredictor`).

## Section / day model

A match has three name fields: `stage_name` ("Erste Liga"), `group_name` ("Division 1", or `""` for a match with no
group, like Seedingwoche) and `round_name` ("Day 5"). The round is the **day** and drives the tab bar. The backend
turns toornament's "Round N" into "Day N" for league/swiss/pools matches and leaves bracket rounds alone, so
`round_name` is always the display name.

`sectionKey(m)` in common.js joins the three with `SECTION_SEP` (`$`) into one key per grid section;
`sectionParts`/`sectionTitle`/`dayOf` split it back. Bracket tabs use their own key, `bracketDayKey(stage, group)`
in bracket.js, which starts with NUL so it can never collide with a round name.

Wildcard stages (`hasOwnDays` in common.js: the stage name contains "wildcard", hardcoded) keep their days to
themselves. Their day key is `<stage>$<round>` (`dayKey(m)` for a match, `dayOf` for a section key, `dayParts`
splits it), so a wildcard round robin's "Day 1" is its own tab, under a category named after the stage, instead of
sharing the leagues' "Day 1". Compare a match against a tab with `dayKey(m)`, never `round_name`.

The tab bar is two lines: one button per category (a league day prefix, a wildcard
stage or a bracket stage) on top, and below it the tabs of the category that holds the open tab — groups
without a label (a lone day like "Seedingwoche") sit in the top line as plain tabs,
and a category holding a single bracket tab shows no lower line at all, since its
button already carries the selection.
Clicking a category opens its first tab; `selectCategory`/`renderCategoryTabs` in
app.js own the switching, and `refreshTabStates` re-applies `.active`/`.invalid-day`
across both lines after any re-render.
Sorting:

- **Sections** (`sectionOrder` in common.js): round number desc (newest day first), then by day key (so a day's
  sections sit together), then league rank (`ligaRank`: `Erste < Zweite < Dritte < Vierte`, or the leading number
  of `1. Liga`, `2. Liga`, ...), then stage name, then group name (numbers compared numerically).
- **Days** (`compareDays`): shared days before wildcard ones (by stage name), then alphabetical on the non-digit
  prefix, then numeric ascending. So `Day 1`, `Day 2`, `Day 10` sort naturally; different prefixes group together.
- **Default tab** (when the URL names none, or names one this tournament doesn't have): the lowest-ranked
  day still containing matches without final scores, else the last tab.

## app.js conventions

- 4-space indent (the local formatter will reformat anything else).
- Helpers — prefer these to raw DOM calls. Almost all of them live in common.js, which loads first on every page;
  `loadImage`, `groupBy`, `sortableTable`, `findCard` and `percentRowHTML` are the ones app.js still owns:
    - `$(id)` — `getElementById`
    - `show`/`hide`/`setHidden(el, hidden)` — `d-none` toggling
    - `onClick(id, fn)` / `onEnter(id, fn)` — listener binding by id
    - `makeEl(tag, {dataset, ...props})` — element construction
    - `shakeEl(el)` — restart the shake animation across a forced reflow
    - `escapeHtml` / `escapeAttr` — for any user-provided string in templates; `proxied(url)` for every logo `src`
    - `exactCell(shown, exact, cls)` — a table cell around a rounded number with its exact value in a hover bubble
      (`.exact-score`) and `cls` colouring the number: the league leaderboard's points and the standings' community place
    - `statusLine({cls, text})` / `renderStatus(el, {cls, text})` — the centred line a view shows loading, empty and
      failed (app.js's `statusMsg` is the string form a predictions panel uses)
    - `loadImage(src)` — Promise wrapper around `new Image()`
    - `firstInt(s)` — first `\d+` match as integer or `NaN`
    - `searchKey(s)` — what a search compares: lowercased, accents stripped. Shared by the roster searches, the
      standings' predictor dropdown and the admin panel's pickers
    - `groupBy(items, key)` — returns `Map<key, [[item, index], ...]>`
    - `sortableTable(rows, columns, {sortKey, tableClass, bodyClass})` (app.js) — a card with a `.data-table`
      sorted by clicking its headers; returns `{card, trs}`
    - `predictionRowHTML(p, sep, current, {match, you, own, heading})` — one prediction as a row, shared by a match
      card's panel and me.html so the two can't drift
    - `DEFAULT_PICK_COUNT` (4) — the pick slots a standings row arriving without a `pick_count` falls back to
    - `api(url, {method, body})` — auth + JSON; throws with `.code` and `.rateLimited` from `{err}` on `!ok`, owns the
      `X-Refreshing` toast, drops the cached `/api/me` and `/api/predictions/me` after a `POST /api/submit` or
      `/api/login`, and every cached `standings-predictions:` key after a `POST /api/submit`
    - the load cache — `cachedLoad(key, load)` / `invalidateLoad(key)` behind `loadMatches`, `loadStandingsRows`,
      `loadMyPredictions`, `loadStandingPredictions` and `loadMe`: several views of one page ask an endpoint once, whoever
      gets there first, and a rejected load is dropped so the next call retries. `loadRoster` and the overlay pages key
      their own data in the same cache
    - `tryFetch(fn)` — swallows errors, returns `undefined` (use for non-critical loads)
    - `withDisabled(ids, fn)` — disables buttons around an async op, re-enables in `finally`
    - `findCard(index)` — `.card[data-index="..."]` lookup
    - `ifLogin(yes, no)` — branches by current modal mode
- Iterate teams with `SIDES = ['a','b']` and `OTHER_SIDE = {a:'b', b:'a'}` rather than hard-coding the two sides.
  `predictionRowHTML` and `REFRESH_MSG` are shared from common.js the same way: every `web/*.js` is a classic script in
  one global scope, so a name two of a page's scripts declare is a SyntaxError that kills both, and common.js is what
  loads before all of them.
- Templates use `insertAdjacentHTML` / template literals. Always run user-controlled strings through `escapeHtml` (text
  content) or `escapeAttr` (attribute values).

## Modal

Lives in auth.js. One `#name-modal` dialog re-used for four flows via `MODAL_MODES`:

- `'name'` — first-submit name prompt (with optional error + shake)
- `'login'` — login form, plus a "Create account" button (an empty `POST /api/submit`, then `/api/password`)
- `'password'` — post-submit "set a password?" prompt, name field disabled
- `'changePassword'` — the user menu's, same shape as `'password'`

`nameModal.open(mode, opts)` is the single entry point; `prompt`/`promptLogin`/`promptPassword`/`promptChangePassword`
are thin wrappers returning a Promise resolved by user action. `nameModal.mode` is the source of truth for `ifLogin`
branching; only the pending prompt is ever resolved (`_settle`), so a second close is harmless. Its one password field
is `current-password` in `'login'` and `new-password` everywhere else.

`openDialog`/`closeDialog` live in common.js, above the pages that need them, and are how every dialog opens and
shuts: the keyboard stays inside it (Tab cycles its visible controls, Escape is its Cancel — or Skip, whichever the
mode shows; focus that had escaped the dialog re-enters at its top), the page behind goes `aria-hidden`, and focus
lands on `focusId` or the first control, then back on whatever opened it (the user button, not the menu item that
hid with the menu, for the log-out confirmation). Dialogs stack: the top one holds the trap and the hidden page, an
overlap hands them over, and closing the top gives them back to the one underneath. Driven through them: the image
dialog, `#logout-modal` and `#overlay-info-modal` (static markup), and the control room's three pickers, whose box
is built per open — `openModal` passes the backdrop, the dialog's only body-level ancestor, so hiding the page
leaves the dialog visible.

## Save-as-image

`saveImage()` runs from the image dialog (`imageDialog`): a checkbox per section of the open day (pre-checked to those
with the user's own predictions, or all of them where they have none) or per bracket branch (Winners / Losers), plus an
"Include my predictions" switch. `collectImageHides()` walks `#grid` in order, dropping unchecked sections and trimming
any leading `section-divider` from the first kept one; `collectBracketHides()` drops the cells, labels and edges of
unchecked branches (an edge goes when either endpoint does, so none dangles). Submitted badges and edit overlays never
belong in an image, and an expanded predictions panel — every user's picks — is stripped from every export whatever the
switches say; score inputs and outcome signs go only when the user excludes their predictions, in which case the inputs
of submitted scores are re-enabled for the render so they show ungreyed. `renderGridCanvas()` runs html2canvas over the
bracket's own canvas on a bracket tab, else over `#grid`, with the body background at device-pixel scale, then pads it
and draws the `pulow.png` watermark (a watermark that fails to load is no failure; any other one is caught by the caller
as "Failed to create the image"). `saveImage`'s `finally` restores everything either way.

## Working with the user

- **Do not run `git commit` during implementation.** The user commits themselves. (Mirrors the persisted memory.)
- Don't add emojis to code or files unless explicitly requested.
- **Keep the checking in proportion to the change.** (Mirrors the persisted memory; it overrides a skill's "always
  write a failing test first".)
    - Text, copy, a comment, a doc line, a removed element, a colour or spacing tweak: make the edit, run `node --check`
      (or `cargo check`) at most. No browser check, no new check script.
    - A small behaviour or layout fix: one targeted check that shows the bug and then the fix, or none where the cause
      is plain from the code. Do not rerun the whole browser suite for it.
    - The full suite, new check scripts and `cargo test` are for new features, for changes to shared logic (layout
      phases, scoring, the submit path, the server) and for when the user asks.
    - When unsure which of these a change is, take the smaller one and say what was not checked.
