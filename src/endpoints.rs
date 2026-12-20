// ups (c) Nikolas Wipper 2026

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
use crate::account::{
    create_account, create_session, delete_account, delete_session, exists_account, is_admin,
    login_account, release_account, set_password, take_over_account, touch_account, verify_session,
};
use crate::error::{AccessDenied, AccountExists, BadRequest, InternalError, NotAdmin};
use crate::image_cache::{Image, SharedImageCache};
use crate::loader::{Refresher, BRACKET_TYPES};
use crate::matches::{
    add_group, add_round, add_stage, add_team, add_tournament, get_bracket_nodes, get_brackets,
    get_group_id, get_matches, get_matches_filter, get_players, get_round_id, get_stage_id,
    get_stages, get_standings, get_team_id, get_teams, get_tournaments, set_refresh_interval,
    set_stage_force_open, set_stage_pick_count,
};
use crate::predictions::{
    bracket_picks_fit, count_group_tournament_teams, get_bracket_predictions, get_bracket_stage,
    get_group_picking, get_predictions, get_stage_nodes, get_standing_predictions,
    get_user_predictions, set_bracket_prediction, set_prediction, set_standing_prediction,
};
use crate::structures::*;

use crate::matches;
use log::debug;
use sqlx::{Connection, SqliteConnection};
use std::collections::HashSet;
use std::sync::Arc;
use tokio::sync::{Mutex, MutexGuard};

async fn verify_admin(
    conn: &mut MutexGuard<'_, SqliteConnection>,
    auth: String,
) -> Result<(), warp::Rejection> {
    let name = verify_session(conn, auth.strip_prefix("Bearer ").ok_or(BadRequest)?)
        .await
        .map_err(|_| warp::reject::custom(NotAdmin))?;

    let Some(name) = name else {
        Err(warp::reject::custom(NotAdmin))?
    };

    if !is_admin(conn, &name)
        .await
        .map_err(|_| warp::reject::custom(NotAdmin))?
    {
        Err(warp::reject::custom(NotAdmin))?
    } else {
        Ok(())
    }
}

pub async fn me(
    auth: String,
    conn: Arc<Mutex<SqliteConnection>>,
) -> Result<impl warp::Reply, warp::Rejection> {
    let mut conn_lock = conn.lock().await;

    let name = verify_session(
        &mut conn_lock,
        auth.strip_prefix("Bearer ").ok_or(BadRequest)?,
    )
    .await
    .map_err(|_| warp::reject::custom(InternalError))?;
    let Some(name) = name else {
        Err(warp::reject::custom(AccessDenied))?
    };

    Ok(warp::reply::json(&User { name }))
}

pub async fn tournaments(
    conn: Arc<Mutex<SqliteConnection>>,
) -> Result<impl warp::Reply, warp::Rejection> {
    let mut conn_lock = conn.lock().await;

    let matches = get_tournaments(&mut conn_lock)
        .await
        .map_err(|_| warp::reject::custom(InternalError))?;

    Ok(warp::reply::json(&matches))
}

pub async fn tournament(
    conn: Arc<Mutex<SqliteConnection>>,
    auth: String,
    tournament: Tournament,
) -> Result<impl warp::Reply, warp::Rejection> {
    let mut conn_lock = conn.lock().await;

    verify_admin(&mut conn_lock, auth.clone()).await?;

    add_tournament(&mut conn_lock, tournament)
        .await
        .map_err(|_| warp::reject::custom(InternalError))?;

    Ok(warp::reply())
}

pub async fn stages(
    tournament_id: u32,
    conn: Arc<Mutex<SqliteConnection>>,
) -> Result<impl warp::Reply, warp::Rejection> {
    let mut conn_lock = conn.lock().await;

    let stages = get_stages(&mut conn_lock, tournament_id)
        .await
        .map_err(|_| warp::reject::custom(InternalError))?;

    Ok(warp::reply::json(&stages))
}

/// The most places a stage can ask users to predict.
const MAX_PICK_COUNT: u64 = 32;

pub async fn stage_pick_count(
    conn: Arc<Mutex<SqliteConnection>>,
    auth: String,
    update: StagePickCount,
) -> Result<impl warp::Reply, warp::Rejection> {
    let mut conn_lock = conn.lock().await;

    verify_admin(&mut conn_lock, auth.clone()).await?;

    if update.pick_count < 1 || update.pick_count > MAX_PICK_COUNT {
        Err(warp::reject::custom(BadRequest))?
    }

    if !set_stage_pick_count(&mut conn_lock, update.stage_id, update.pick_count)
        .await
        .map_err(|_| warp::reject::custom(InternalError))?
    {
        Err(warp::reject::custom(BadRequest))?
    }

    Ok(warp::reply())
}

/// Keeps a stage's groups taking standing predictions even after one of their matches has
/// been scored. Locking them again is left to the auto rule once this is turned off.
pub async fn stage_force_open(
    conn: Arc<Mutex<SqliteConnection>>,
    auth: String,
    update: StageForceOpen,
) -> Result<impl warp::Reply, warp::Rejection> {
    let mut conn_lock = conn.lock().await;

    verify_admin(&mut conn_lock, auth.clone()).await?;

    if !set_stage_force_open(&mut conn_lock, update.stage_id, update.force_open)
        .await
        .map_err(|_| warp::reject::custom(InternalError))?
    {
        Err(warp::reject::custom(BadRequest))?
    }

    Ok(warp::reply())
}

pub async fn matches(
    tournament_id: u32,
    conn: Arc<Mutex<SqliteConnection>>,
    refresher: Arc<Refresher>,
) -> Result<impl warp::Reply, warp::Rejection> {
    let refreshing = refresher.refresh(tournament_id).await;

    let mut conn_lock = conn.lock().await;

    let mut matches = get_matches(&mut conn_lock, tournament_id)
        .await
        .map_err(|_| warp::reject::custom(InternalError))?;
    matches.iter_mut().for_each(show_day_names);

    Ok(warp::reply::with_header(
        warp::reply::json(&matches),
        "X-Refreshing",
        if refreshing { "1" } else { "0" },
    ))
}

pub async fn match_(
    conn: Arc<Mutex<SqliteConnection>>,
    matches: Matches,
) -> Result<impl warp::Reply, warp::Rejection> {
    let mut conn_lock = conn.lock().await;

    let mut matches = get_matches_filter(&mut conn_lock, matches.get_ids()?)
        .await
        .map_err(|_| warp::reject::custom(InternalError))?;
    matches.iter_mut().for_each(show_day_names);

    Ok(warp::reply::json(&matches))
}

/// League/swiss matchdays read nicer as "Day N"; leave bracket round names ("Round 1",
/// "WB Round 1", …) alone so a bracket match never collides with a league day tab.
fn show_day_names(match_: &mut Match) {
    if match_
        .stage_type
        .as_deref()
        .is_some_and(|kind| BRACKET_TYPES.contains(&kind))
    {
        return;
    }
    if let Some(rest) = match_.round_name.strip_prefix("Round") {
        match_.round_name = format!("Day{rest}");
    }
}

/// Store a manual match. Teams, stage, group and round are referenced by name and
/// created (without a ToornamentId) when the tournament doesn't have them yet. Runs on
/// the caller's transaction, see `store_matches`.
async fn store_match(tx: &mut SqliteConnection, match_: Match) -> sqlx::Result<()> {
    let tournament_id = match_.tournament_id as i64;

    let (name_a, name_b) = (match_.team_a.trim(), match_.team_b.trim());
    let team_a = match get_team_id(&mut *tx, tournament_id, name_a).await? {
        Some(id) => id,
        None => add_team(&mut *tx, tournament_id, name_a, &match_.logo_a).await?,
    };
    let team_b = match get_team_id(&mut *tx, tournament_id, name_b).await? {
        Some(id) => id,
        None => add_team(&mut *tx, tournament_id, name_b, &match_.logo_b).await?,
    };

    let (mut group_id, mut round_id) = (None, None);
    if !match_.stage_name.is_empty() {
        let stage_id = match get_stage_id(&mut *tx, tournament_id, &match_.stage_name).await? {
            Some(id) => id,
            None => {
                let kind = match_.stage_type.as_deref().unwrap_or("custom");
                add_stage(&mut *tx, tournament_id, &match_.stage_name, kind).await?
            }
        };
        let group = match get_group_id(&mut *tx, stage_id, &match_.group_name).await? {
            Some(id) => id,
            None => add_group(&mut *tx, stage_id, &match_.group_name).await?,
        };
        group_id = Some(group);

        if !match_.round_name.is_empty() {
            // The site shows league/swiss "Round N" as "Day N"; accept either spelling.
            let mut round = get_round_id(&mut *tx, group, &match_.round_name).await?;
            if let (None, Some(rest)) = (round, match_.round_name.strip_prefix("Day")) {
                round = get_round_id(&mut *tx, group, &format!("Round{rest}")).await?;
            }
            round_id = Some(match round {
                Some(id) => id,
                None => add_round(&mut *tx, group, &match_.round_name).await?,
            });
        }
    }

    matches::add_match(
        &mut *tx,
        tournament_id,
        group_id,
        round_id,
        team_a,
        team_b,
        match_,
    )
    .await
}

/// Store the manual matches of one admin submit, all of them or none: a matchday entered
/// in one go must not end up half stored when one of its matches is refused.
async fn store_matches(conn: &mut SqliteConnection, matches: Vec<Match>) -> sqlx::Result<()> {
    let mut tx = conn.begin().await?;
    for match_ in matches {
        store_match(&mut tx, match_).await?;
    }
    tx.commit().await
}

pub async fn add_match(
    conn: Arc<Mutex<SqliteConnection>>,
    auth: String,
    matches: Vec<Match>,
) -> Result<impl warp::Reply, warp::Rejection> {
    let mut conn_lock = conn.lock().await;

    verify_admin(&mut conn_lock, auth.clone()).await?;

    if matches.is_empty() {
        return Err(warp::reject::custom(BadRequest));
    }

    store_matches(&mut conn_lock, matches)
        .await
        .map_err(|_| warp::reject::custom(InternalError))?;

    Ok(warp::reply())
}

/// What a match's score may be set to: nothing (not played yet), a result, or a forfeit,
/// which is -1 for the side that forfeited and 0 for the other (see `loader::scores`).
fn valid_score(a: Option<i64>, b: Option<i64>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(a), Some(b)) => (a >= 0 && b >= 0) || matches!((a, b), (-1, 0) | (0, -1)),
        _ => false,
    }
}

/// Set the scores of one admin submit, all of them or none. False, with nothing stored,
/// when one of them names a match that does not exist.
async fn store_scores(conn: &mut SqliteConnection, scores: Vec<MatchScore>) -> sqlx::Result<bool> {
    let mut tx = conn.begin().await?;
    for score in scores {
        let known =
            matches::set_match_score(&mut tx, score.id as i64, score.score_a, score.score_b)
                .await?;
        if !known {
            tx.rollback().await?;
            return Ok(false);
        }
    }
    tx.commit().await?;
    Ok(true)
}

pub async fn set_match_scores(
    conn: Arc<Mutex<SqliteConnection>>,
    auth: String,
    scores: Vec<MatchScore>,
) -> Result<impl warp::Reply, warp::Rejection> {
    let mut conn_lock = conn.lock().await;

    verify_admin(&mut conn_lock, auth).await?;

    if scores.is_empty() || !scores.iter().all(|s| valid_score(s.score_a, s.score_b)) {
        return Err(warp::reject::custom(BadRequest));
    }

    if !store_scores(&mut conn_lock, scores)
        .await
        .map_err(|_| warp::reject::custom(InternalError))?
    {
        return Err(warp::reject::custom(BadRequest));
    }

    Ok(warp::reply())
}

pub async fn bracket(
    conn: Arc<Mutex<SqliteConnection>>,
    query: Bracket,
) -> Result<impl warp::Reply, warp::Rejection> {
    let mut conn_lock = conn.lock().await;

    let matches = get_bracket_nodes(
        &mut conn_lock,
        query.tournament_id as u32,
        query.stage,
        query.group,
    )
    .await
    .map_err(|_| warp::reject::custom(InternalError))?;

    Ok(warp::reply::json(&matches))
}

pub async fn brackets(
    tournament_id: u32,
    conn: Arc<Mutex<SqliteConnection>>,
) -> Result<impl warp::Reply, warp::Rejection> {
    let mut conn_lock = conn.lock().await;

    let matches = get_brackets(&mut conn_lock, tournament_id)
        .await
        .map_err(|_| warp::reject::custom(InternalError))?;

    Ok(warp::reply::json(&matches))
}

pub async fn standings(
    tournament_id: u32,
    conn: Arc<Mutex<SqliteConnection>>,
    refresher: Arc<Refresher>,
) -> Result<impl warp::Reply, warp::Rejection> {
    let refreshing = refresher.refresh(tournament_id).await;

    let mut conn_lock = conn.lock().await;

    let standings = get_standings(&mut conn_lock, tournament_id)
        .await
        .map_err(|_| warp::reject::custom(InternalError))?;

    Ok(warp::reply::with_header(
        warp::reply::json(&standings),
        "X-Refreshing",
        if refreshing { "1" } else { "0" },
    ))
}

pub async fn teams(
    tournament_id: u32,
    conn: Arc<Mutex<SqliteConnection>>,
    refresher: Arc<Refresher>,
) -> Result<impl warp::Reply, warp::Rejection> {
    let refreshing = refresher.refresh(tournament_id).await;

    let mut conn_lock = conn.lock().await;

    let teams = get_teams(&mut conn_lock, tournament_id)
        .await
        .map_err(|_| warp::reject::custom(InternalError))?;

    Ok(warp::reply::with_header(
        warp::reply::json(&teams),
        "X-Refreshing",
        if refreshing { "1" } else { "0" },
    ))
}

pub async fn players(
    tournament_id: u32,
    conn: Arc<Mutex<SqliteConnection>>,
    refresher: Arc<Refresher>,
) -> Result<impl warp::Reply, warp::Rejection> {
    let refreshing = refresher.refresh(tournament_id).await;

    let mut conn_lock = conn.lock().await;

    let players = get_players(&mut conn_lock, tournament_id)
        .await
        .map_err(|_| warp::reject::custom(InternalError))?;

    Ok(warp::reply::with_header(
        warp::reply::json(&players),
        "X-Refreshing",
        if refreshing { "1" } else { "0" },
    ))
}

pub async fn prediction(
    id: u32,
    conn: Arc<Mutex<SqliteConnection>>,
) -> Result<impl warp::Reply, warp::Rejection> {
    let mut conn_lock = conn.lock().await;

    let predictions = get_predictions(&mut conn_lock, vec![id])
        .await
        .map_err(|_| warp::reject::custom(InternalError))?;

    Ok(warp::reply::json(&predictions))
}

pub async fn predictions(
    ids: Vec<u32>,
    conn: Arc<Mutex<SqliteConnection>>,
) -> Result<impl warp::Reply, warp::Rejection> {
    let mut conn_lock = conn.lock().await;

    let predictions = get_predictions(&mut conn_lock, ids)
        .await
        .map_err(|_| warp::reject::custom(InternalError))?;

    Ok(warp::reply::json(&predictions))
}

pub async fn user_predictions(
    auth: String,
    conn: Arc<Mutex<SqliteConnection>>,
) -> Result<impl warp::Reply, warp::Rejection> {
    let mut conn_lock = conn.lock().await;

    let name = verify_session(
        &mut conn_lock,
        auth.strip_prefix("Bearer ").ok_or(BadRequest)?,
    )
    .await
    .map_err(|_| warp::reject::custom(InternalError))?;
    let Some(name) = name else {
        Err(warp::reject::custom(AccessDenied))?
    };

    let predictions = get_user_predictions(&mut conn_lock, &name)
        .await
        .map_err(|_| warp::reject::custom(InternalError))?;

    Ok(warp::reply::json(&predictions))
}

pub async fn submit(
    submission: Submission,
    auth: Option<String>,
    conn: Arc<Mutex<SqliteConnection>>,
) -> Result<impl warp::Reply, warp::Rejection> {
    debug!("Submission: {:#?}", submission);
    let mut conn_lock = conn.lock().await;

    // Checked before the account is created, so a bad request doesn't leave one behind.
    let mut open_standings = Vec::new();
    for standing in &submission.standings {
        if check_standing_prediction(&mut conn_lock, standing).await? {
            open_standings.push(standing);
        }
    }
    let mut open_brackets = Vec::new();
    for bracket in &submission.brackets {
        if check_bracket_prediction(&mut conn_lock, bracket).await? {
            open_brackets.push(bracket);
        }
    }

    let (name, token) = if let Some(auth) = auth {
        let token = auth.strip_prefix("Bearer ").ok_or(BadRequest)?;
        let name = verify_session(&mut conn_lock, token)
            .await
            .map_err(|_| warp::reject::custom(InternalError))?;
        let Some(name) = name else {
            Err(warp::reject::custom(AccessDenied))?
        };

        (name, token.to_string())
    } else if let Some(name) = submission.name {
        // An unknown name creates the account below; a claimable one (expired and
        // passwordless) is handed over instead: its old sessions went with the take-over,
        // its predictions stay, so the claimer only needs a session of their own.
        match take_over_account(&mut conn_lock, &name)
            .await
            .map_err(|_| warp::reject::custom(InternalError))?
        {
            Some(stored) => {
                let token = create_session(&mut conn_lock, &stored)
                    .await
                    .map_err(|_| warp::reject::custom(InternalError))?;

                (stored, token)
            }
            None => {
                if exists_account(&mut conn_lock, &name)
                    .await
                    .map_err(|_| warp::reject::custom(InternalError))?
                {
                    Err(warp::reject::custom(AccountExists))?;
                }
                let Some(token) = create_account(&mut conn_lock, &name)
                    .await
                    .map_err(|_| warp::reject::custom(InternalError))?
                else {
                    return Err(warp::reject::custom(BadRequest))?;
                };

                (name, token)
            }
        }
    } else {
        Err(warp::reject::custom(BadRequest))?
    };

    let matches = get_matches_filter(
        &mut conn_lock,
        submission
            .predictions
            .iter()
            .map(|pred| pred.id as u32)
            .collect(),
    )
    .await
    .map_err(|_| warp::reject::custom(InternalError))?;

    let mut wrote = false;
    for (pred, mat) in submission.predictions.iter().zip(matches) {
        if mat.score_a.is_some() || mat.score_b.is_some() {
            continue;
        }
        set_prediction(
            &mut conn_lock,
            &name,
            pred.id as u32,
            pred.score_a as u32,
            pred.score_b as u32,
        )
        .await
        .map_err(|_| warp::reject::custom(InternalError))?;
        wrote = true;
    }

    for standing in open_standings {
        set_standing_prediction(&mut conn_lock, &name, standing.group_id, &standing.teams)
            .await
            .map_err(|_| warp::reject::custom(InternalError))?;
        wrote = true;
    }

    for bracket in open_brackets {
        set_bracket_prediction(&mut conn_lock, &name, bracket.stage_id, &bracket.picks)
            .await
            .map_err(|_| warp::reject::custom(InternalError))?;
        wrote = true;
    }

    // A prediction made with the account restarts its claim window.
    if wrote {
        touch_account(&mut conn_lock, &name)
            .await
            .map_err(|_| warp::reject::custom(InternalError))?;
    }

    Ok(warp::reply::json(&Token { token }))
}

pub async fn standing_predictions(
    tournament_id: u32,
    conn: Arc<Mutex<SqliteConnection>>,
) -> Result<impl warp::Reply, warp::Rejection> {
    let mut conn_lock = conn.lock().await;

    let predictions = get_standing_predictions(&mut conn_lock, tournament_id)
        .await
        .map_err(|_| warp::reject::custom(InternalError))?;

    Ok(warp::reply::json(&predictions))
}

/// Reject a bracket prediction for a stage that isn't a bracket, or whose picks don't
/// make a tree its nodes allow; `Ok(false)` when the stage no longer takes picks, so the
/// entry is skipped like a prediction for a scored match would be. A locked stage is
/// skipped before its picks are looked at: the results that locked it also changed the
/// teams its slots hold, and picks made before them are late, not malformed.
async fn check_bracket_prediction(
    conn: &mut MutexGuard<'_, SqliteConnection>,
    submission: &BracketSubmission,
) -> Result<bool, warp::Rejection> {
    let Some(open) = get_bracket_stage(conn, submission.stage_id)
        .await
        .map_err(|_| warp::reject::custom(InternalError))?
    else {
        Err(warp::reject::custom(BadRequest))?
    };
    if !open {
        return Ok(false);
    }

    let nodes = get_stage_nodes(conn, submission.stage_id)
        .await
        .map_err(|_| warp::reject::custom(InternalError))?;
    if !bracket_picks_fit(&nodes, &submission.picks) {
        Err(warp::reject::custom(BadRequest))?
    }

    Ok(true)
}

pub async fn bracket_predictions(
    tournament_id: u32,
    conn: Arc<Mutex<SqliteConnection>>,
) -> Result<impl warp::Reply, warp::Rejection> {
    let mut conn_lock = conn.lock().await;

    let predictions = get_bracket_predictions(&mut conn_lock, tournament_id)
        .await
        .map_err(|_| warp::reject::custom(InternalError))?;

    Ok(warp::reply::json(&predictions))
}

/// Reject a malformed standing prediction; `Ok(false)` when it's fine but a match of its
/// group already has a score, so it's skipped like a prediction for that match would be.
async fn check_standing_prediction(
    conn: &mut MutexGuard<'_, SqliteConnection>,
    submission: &StandingPredictionSubmission,
) -> Result<bool, warp::Rejection> {
    let teams = &submission.teams;
    let distinct: HashSet<_> = teams.iter().collect();
    if distinct.len() != teams.len() {
        Err(warp::reject::custom(BadRequest))?
    }

    let Some((open, pick_count)) = get_group_picking(conn, submission.group_id)
        .await
        .map_err(|_| warp::reject::custom(InternalError))?
    else {
        Err(warp::reject::custom(BadRequest))?
    };

    if teams.len() as i64 > pick_count {
        Err(warp::reject::custom(BadRequest))?
    }

    if !teams.is_empty()
        && count_group_tournament_teams(conn, submission.group_id, teams)
            .await
            .map_err(|_| warp::reject::custom(InternalError))?
            != teams.len() as i64
    {
        Err(warp::reject::custom(BadRequest))?
    }

    Ok(open)
}

pub async fn delete(
    auth: String,
    conn: Arc<Mutex<SqliteConnection>>,
) -> Result<impl warp::Reply, warp::Rejection> {
    let mut conn_lock = conn.lock().await;

    let name = verify_session(
        &mut conn_lock,
        auth.strip_prefix("Bearer ").ok_or(BadRequest)?,
    )
    .await
    .map_err(|_| warp::reject::custom(InternalError))?;
    let Some(name) = name else {
        Err(warp::reject::custom(AccessDenied))?
    };

    delete_account(&mut conn_lock, &name)
        .await
        .map_err(|_| warp::reject::custom(InternalError))?;

    Ok(warp::reply::reply())
}

pub async fn login(
    login: Login,
    conn: Arc<Mutex<SqliteConnection>>,
) -> Result<impl warp::Reply, warp::Rejection> {
    let mut conn_lock = conn.lock().await;

    let Some(token) = login_account(&mut conn_lock, &login.name, &login.password)
        .await
        .map_err(|_| warp::reject::custom(InternalError))?
    else {
        Err(warp::reject::custom(AccessDenied))?
    };

    Ok(warp::reply::json(&Token { token }))
}

pub async fn logout(
    auth: String,
    conn: Arc<Mutex<SqliteConnection>>,
) -> Result<impl warp::Reply, warp::Rejection> {
    let mut conn_lock = conn.lock().await;

    let token = auth.strip_prefix("Bearer ").ok_or(BadRequest)?;

    let name = verify_session(&mut conn_lock, token)
        .await
        .map_err(|_| warp::reject::custom(InternalError))?;
    let Some(_) = name else {
        Err(warp::reject::custom(AccessDenied))?
    };

    delete_session(&mut conn_lock, token)
        .await
        .map_err(|_| warp::reject::custom(InternalError))?;

    Ok(warp::reply::reply())
}

pub async fn password(
    auth: String,
    password: Password,
    conn: Arc<Mutex<SqliteConnection>>,
) -> Result<impl warp::Reply, warp::Rejection> {
    let mut conn_lock = conn.lock().await;

    let name = verify_session(
        &mut conn_lock,
        auth.strip_prefix("Bearer ").ok_or(BadRequest)?,
    )
    .await
    .map_err(|_| warp::reject::custom(InternalError))?;
    let Some(name) = name else {
        Err(warp::reject::custom(AccessDenied))?
    };

    set_password(&mut conn_lock, &name, &password.password)
        .await
        .map_err(|_| warp::reject::custom(InternalError))?;

    Ok(warp::reply::reply())
}

/// Bounds of a tournament's refresh interval, in seconds: a minute to a week.
const MIN_REFRESH_INTERVAL: u64 = 60;
const MAX_REFRESH_INTERVAL: u64 = 7 * 24 * 60 * 60;

pub async fn account_release(
    auth: String,
    login: Name,
    conn: Arc<Mutex<SqliteConnection>>,
) -> Result<impl warp::Reply, warp::Rejection> {
    let mut conn_lock = conn.lock().await;

    verify_admin(&mut conn_lock, auth).await?;

    let Some(name) = release_account(&mut conn_lock, &login.name)
        .await
        .map_err(|_| warp::reject::custom(InternalError))?
    else {
        Err(warp::reject::custom(BadRequest))?
    };

    Ok(warp::reply::json(&User { name }))
}

pub async fn refresh_interval(
    tournament_id: u64,
    conn: Arc<Mutex<SqliteConnection>>,
    auth: String,
    secs: u64,
) -> Result<impl warp::Reply, warp::Rejection> {
    let mut conn_lock = conn.lock().await;

    verify_admin(&mut conn_lock, auth.clone()).await?;

    if !(MIN_REFRESH_INTERVAL..=MAX_REFRESH_INTERVAL).contains(&secs) {
        Err(warp::reject::custom(BadRequest))?
    }

    if !set_refresh_interval(&mut conn_lock, tournament_id, secs)
        .await
        .map_err(|_| warp::reject::custom(InternalError))?
    {
        Err(warp::reject::custom(BadRequest))?
    }

    Ok(warp::reply())
}

pub async fn proxy(
    query: ProxyQuery,
    cache: SharedImageCache,
) -> Result<impl warp::Reply, warp::Rejection> {
    // Checked on the parsed URL, so `..` segments or a look-alike host can't get past it.
    let url = reqwest::Url::parse(&query.url).map_err(|_| warp::reject::custom(BadRequest))?;
    if url.scheme() != "https"
        || url.host_str() != Some(PROXY_HOST)
        || url.port().is_some()
        || !url.path().starts_with(PROXY_PATH)
    {
        return Err(warp::reject::custom(AccessDenied))?;
    }

    // The lock is never held across an await. Two requests for an image that isn't
    // cached yet both fetch it; the second one's copy simply replaces the first.
    let cached = cache.lock().unwrap().get(url.as_str());
    if let Some(image) = cached {
        return Ok(proxy_reply(image));
    }
    let key = url.to_string();

    // No redirects: one could lead away from the host checked above.
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| warp::reject::custom(InternalError))?;
    let response = client
        .get(url)
        .send()
        .await
        .map_err(|_| warp::reject::custom(InternalError))?;

    // The body is served from our own origin, so only pass on images that can't carry
    // script (no SVG, no HTML), under the type from this list rather than upstream's.
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|v| {
            v.split(';')
                .next()
                .unwrap_or("")
                .trim()
                .to_ascii_lowercase()
        })
        .and_then(|v| PROXY_TYPES.iter().copied().find(|t| *t == v));
    let Some(content_type) = content_type else {
        return Err(warp::reject::custom(AccessDenied))?;
    };
    if !response.status().is_success() {
        return Err(warp::reject::custom(AccessDenied))?;
    }
    let body = response.bytes().await.map_err(|_| warp::reject::reject())?;

    let image = Image { content_type, body };
    cache.lock().unwrap().insert(&key, image.clone());
    Ok(proxy_reply(image))
}

fn proxy_reply(image: Image) -> warp::reply::Response {
    let mut reply = warp::reply::Response::new(image.body.into());
    let headers = reply.headers_mut();
    headers.insert(
        warp::http::header::CONTENT_TYPE,
        warp::http::HeaderValue::from_static(image.content_type),
    );
    headers.insert(
        warp::http::header::X_CONTENT_TYPE_OPTIONS,
        warp::http::HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        warp::http::header::CONTENT_SECURITY_POLICY,
        warp::http::HeaderValue::from_static("default-src 'none'; sandbox"),
    );
    // Every page loads its team logos through here; let the browser keep them for a
    // day. A changed logo comes with a new `?v=` in its URL, so it is fetched anew.
    headers.insert(
        warp::http::header::CACHE_CONTROL,
        warp::http::HeaderValue::from_static("public, max-age=86400"),
    );

    reply
}

const PROXY_HOST: &str = "play.toornament.com";
const PROXY_PATH: &str = "/media/file/";
const PROXY_TYPES: &[&str] = &["image/png", "image/jpeg", "image/gif", "image/webp"];

#[cfg(test)]
mod tests {
    use super::*;
    use crate::account::CLAIM_WINDOW_SECS;
    use warp::reply::Reply as _;

    async fn db() -> Arc<Mutex<SqliteConnection>> {
        let mut conn = SqliteConnection::connect("sqlite::memory:").await.unwrap();
        sqlx::raw_sql(include_str!("init.sql"))
            .execute(&mut conn)
            .await
            .unwrap();
        Arc::new(Mutex::new(conn))
    }

    async fn bracket_db() -> Arc<Mutex<SqliteConnection>> {
        let db = db().await;
        sqlx::raw_sql(crate::predictions::BRACKET_FIXTURE)
            .execute(&mut *db.lock().await)
            .await
            .unwrap();
        db
    }

    fn pick(node: &str, winner: u64, loser: u64) -> BracketPick {
        BracketPick {
            node_id: node.into(),
            winner,
            loser,
        }
    }

    /// A whole tree on the fixture: A and C win the first round, A the final.
    fn valid_picks() -> Vec<BracketPick> {
        vec![
            pick("n1", 1, 2),
            pick("n2", 3, 4),
            pick("n3", 1, 3),
            pick("n4", 4, 2),
        ]
    }

    /// Submits `picks` for one stage, as `name` (creating the account) or with a token.
    async fn submit_brackets(
        db: &Arc<Mutex<SqliteConnection>>,
        name: Option<&str>,
        token: Option<&str>,
        stage_id: u64,
        picks: Vec<BracketPick>,
    ) -> Result<(), warp::Rejection> {
        let submission = Submission {
            name: name.map(Into::into),
            predictions: Vec::new(),
            standings: Vec::new(),
            brackets: vec![BracketSubmission { stage_id, picks }],
        };
        let auth = token.map(|token| format!("Bearer {token}"));
        submit(submission, auth, db.clone()).await.map(|_| ())
    }

    async fn stored_picks(db: &Arc<Mutex<SqliteConnection>>, name: &str) -> Vec<(String, i64, i64)> {
        let mut conn = db.lock().await;
        sqlx::query_as(
            "SELECT NodeId, Winner, Loser FROM bracket_predictions WHERE Name = ? ORDER BY NodeId",
        )
        .bind(name)
        .fetch_all(&mut *conn)
        .await
        .unwrap()
    }

    async fn run(db: &Arc<Mutex<SqliteConnection>>, sql: &str) {
        sqlx::raw_sql(sql)
            .execute(&mut *db.lock().await)
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn a_bracket_submission_replaces_the_stages_picks() {
        let db = bracket_db().await;
        let token = sign_up(&db, "Ann").await;

        submit_brackets(&db, None, Some(&token), 1, valid_picks())
            .await
            .unwrap();
        assert_eq!(
            stored_picks(&db, "Ann").await,
            [
                ("n1".to_string(), 1, 2),
                ("n2".to_string(), 3, 4),
                ("n3".to_string(), 1, 3),
                ("n4".to_string(), 4, 2)
            ]
        );

        submit_brackets(&db, None, Some(&token), 1, vec![pick("n1", 2, 1)])
            .await
            .unwrap();
        assert_eq!(stored_picks(&db, "Ann").await, [("n1".to_string(), 2, 1)]);

        submit_brackets(&db, None, Some(&token), 1, Vec::new())
            .await
            .unwrap();
        assert!(stored_picks(&db, "Ann").await.is_empty());
    }

    #[tokio::test]
    async fn a_bracket_submission_restarts_the_claim_window() {
        let db = bracket_db().await;
        let token = sign_up(&db, "Ann").await;
        expire(&db, "Ann").await;

        submit_brackets(&db, None, Some(&token), 1, valid_picks())
            .await
            .unwrap();

        // The name is in use again, so nobody else gets it.
        assert!(!submit_name(&db, "ann").await);
    }

    #[tokio::test]
    async fn a_locked_bracket_is_skipped() {
        let db = bracket_db().await;
        let token = sign_up(&db, "Ann").await;
        run(&db, "UPDATE bracket_nodes SET ScoreA = 3, ScoreB = 0 WHERE NodeId = 'n1'").await;

        submit_brackets(&db, None, Some(&token), 1, valid_picks())
            .await
            .unwrap();
        assert!(stored_picks(&db, "Ann").await.is_empty());

        run(&db, "UPDATE stages SET ForceOpen = 1 WHERE StageID = 1").await;
        submit_brackets(&db, None, Some(&token), 1, valid_picks())
            .await
            .unwrap();
        assert_eq!(stored_picks(&db, "Ann").await.len(), 4);
    }

    #[tokio::test]
    async fn a_bad_bracket_is_refused_before_an_account_exists() {
        let db = bracket_db().await;
        let unfit = vec![pick("n1", 1, 2), pick("n2", 3, 4), pick("n3", 1, 4)];

        for (stage, picks) in [(99, valid_picks()), (2, valid_picks()), (1, unfit)] {
            let refused = submit_brackets(&db, Some("new"), None, stage, picks)
                .await
                .unwrap_err();
            assert!(refused.find::<BadRequest>().is_some(), "stage {stage}: {refused:?}");
        }

        assert!(stored_picks(&db, "new").await.is_empty());
        assert_eq!(rows(&db, "users", "new").await, 0);
    }

    #[tokio::test]
    async fn a_first_bracket_submission_creates_the_account() {
        let db = bracket_db().await;

        submit_brackets(&db, Some("new"), None, 1, valid_picks())
            .await
            .unwrap();

        assert_eq!(stored_picks(&db, "new").await.len(), 4);
        assert_eq!(rows(&db, "users", "new").await, 1);
    }

    #[tokio::test]
    async fn deleting_an_account_drops_its_bracket_picks() {
        let db = bracket_db().await;
        run(&db, "PRAGMA foreign_keys = ON").await;
        let token = sign_up(&db, "Ann").await;
        submit_brackets(&db, None, Some(&token), 1, valid_picks())
            .await
            .unwrap();

        delete_account(&mut db.lock().await, &"Ann".into())
            .await
            .unwrap();

        assert!(stored_picks(&db, "Ann").await.is_empty());
    }

    #[tokio::test]
    async fn bracket_nodes_carry_team_ids() {
        let db = bracket_db().await;
        let mut conn = db.lock().await;

        let nodes = get_bracket_nodes(&mut conn, 1, "Playoffs".into(), "Main".into())
            .await
            .unwrap();

        let ids = |id: &str| {
            let n = nodes.iter().find(|n| n.node_id == id).unwrap();
            (n.team_a_id, n.team_b_id)
        };
        assert_eq!(ids("n1"), (Some(1), Some(2)));
        assert_eq!(ids("n3"), (None, None));
    }

    #[tokio::test]
    async fn stages_list_includes_bracket_stages() {
        let db = bracket_db().await;
        let mut conn = db.lock().await;

        let stages = get_stages(&mut conn, 1).await.unwrap();

        let names: Vec<&str> = stages.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, ["Playoffs", "Liga"]);
    }

    /// Submits nothing for `name`. Whether the account behind the name is created, handed
    /// over or refused is what the three outcomes here are about; what is predicted is not.
    async fn submit_name(db: &Arc<Mutex<SqliteConnection>>, name: &str) -> bool {
        let submission = Submission {
            name: Some(name.into()),
            predictions: Vec::new(),
            standings: Vec::new(),
            brackets: Vec::new(),
        };
        match submit(submission, None, db.clone()).await {
            Ok(reply) => {
                assert_eq!(reply.into_response().status(), warp::http::StatusCode::OK);
                true
            }
            Err(rejection) => {
                assert!(rejection.find::<AccountExists>().is_some(), "{rejection:?}");
                false
            }
        }
    }

    async fn sign_up(db: &Arc<Mutex<SqliteConnection>>, name: &str) -> String {
        let mut conn = db.lock().await;
        create_account(&mut conn, &name.into())
            .await
            .unwrap()
            .unwrap()
    }

    /// Lets `name`'s claim window run out.
    async fn expire(db: &Arc<Mutex<SqliteConnection>>, name: &str) {
        let mut conn = db.lock().await;
        sqlx::query("UPDATE users SET LastActivity = datetime('now', '-' || ? || ' seconds') WHERE Name = ?")
            .bind(CLAIM_WINDOW_SECS + 1)
            .bind(name)
            .execute(&mut *conn)
            .await
            .unwrap();
    }

    async fn predict(db: &Arc<Mutex<SqliteConnection>>, name: &str) {
        let mut conn = db.lock().await;
        sqlx::query("INSERT INTO predictions (Name, MatchID, ScoreA, ScoreB) VALUES (?, 1, 3, 1)")
            .bind(name)
            .execute(&mut *conn)
            .await
            .unwrap();
    }

    async fn rows(db: &Arc<Mutex<SqliteConnection>>, table: &str, name: &str) -> i64 {
        let mut conn = db.lock().await;
        sqlx::query_scalar(&format!("SELECT COUNT(*) FROM {table} WHERE Name = ?"))
            .bind(name)
            .fetch_one(&mut *conn)
            .await
            .unwrap()
    }

    async fn token_of(db: &Arc<Mutex<SqliteConnection>>, name: &str) -> String {
        let mut conn = db.lock().await;
        sqlx::query_scalar("SELECT Token FROM sessions WHERE Name = ?")
            .bind(name)
            .fetch_one(&mut *conn)
            .await
            .unwrap()
    }

    async fn signed_in(db: &Arc<Mutex<SqliteConnection>>, token: &str) -> bool {
        let mut conn = db.lock().await;
        verify_session(&mut conn, token).await.unwrap().is_some()
    }

    #[tokio::test]
    async fn an_expired_passwordless_account_is_handed_to_whoever_submits_its_name() {
        let db = db().await;
        let old = sign_up(&db, "Alice").await;
        predict(&db, "Alice").await;
        expire(&db, "Alice").await;

        assert!(submit_name(&db, "alice").await);

        // The old owner is signed out, the new one holds the only session, and the
        // predictions came with the name.
        assert!(!signed_in(&db, &old).await);
        assert_eq!(rows(&db, "sessions", "Alice").await, 1);
        let fresh = token_of(&db, "Alice").await;
        assert_ne!(fresh, old);
        assert!(signed_in(&db, &fresh).await);
        assert_eq!(rows(&db, "predictions", "Alice").await, 1);
        // The name keeps its new owner: the take-over restarted its claim window.
        assert!(!submit_name(&db, "alice").await);
        assert_eq!(rows(&db, "users", "Alice").await, 1);
    }

    #[tokio::test]
    async fn an_account_that_is_still_in_use_cannot_be_claimed() {
        let db = db().await;
        let token = sign_up(&db, "alice").await;

        assert!(!submit_name(&db, "alice").await);

        // Being refused a name must not disturb whoever owns it.
        assert!(signed_in(&db, &token).await);
        assert_eq!(rows(&db, "sessions", "alice").await, 1);
    }

    #[tokio::test]
    async fn an_unknown_name_gets_its_account_and_a_second_submission_does_not() {
        let db = db().await;

        assert!(submit_name(&db, "bob").await);
        assert_eq!(rows(&db, "sessions", "bob").await, 1);
        assert!(!submit_name(&db, "bob").await);
        assert_eq!(rows(&db, "users", "bob").await, 1);
    }

    /// A database holding tournament 1 and nothing else.
    async fn tournament_db() -> Arc<Mutex<SqliteConnection>> {
        let db = db().await;
        sqlx::query("INSERT INTO tournaments (TournamentID, Name) VALUES (1, 'Winter')")
            .execute(&mut *db.lock().await)
            .await
            .unwrap();
        db
    }

    /// A match the way the admin panel sends a seeding week's: a stage and a round, no group.
    fn seeding(tournament_id: u64, team_a: &str, team_b: &str) -> Match {
        Match {
            id: 0,
            tournament_id,
            team_a: team_a.into(),
            team_b: team_b.into(),
            logo_a: String::new(),
            logo_b: String::new(),
            score_a: Some(3),
            score_b: Some(1),
            toornament_id: None,
            stage_type: None,
            stage_number: None,
            stage_name: "Zweite Liga".into(),
            group_name: String::new(),
            round_name: "Seedingwoche".into(),
        }
    }

    async fn count(db: &Arc<Mutex<SqliteConnection>>, table: &str) -> i64 {
        sqlx::query_scalar(&format!("SELECT COUNT(*) FROM {table}"))
            .fetch_one(&mut *db.lock().await)
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn a_batch_shares_one_stage_group_and_round() {
        let db = tournament_db().await;

        store_matches(
            &mut *db.lock().await,
            vec![seeding(1, "A", "B"), seeding(1, "C", "D")],
        )
        .await
        .unwrap();

        assert_eq!(count(&db, "matches").await, 2);
        assert_eq!(count(&db, "teams").await, 4);
        assert_eq!(count(&db, "stages").await, 1);
        assert_eq!(count(&db, "rounds").await, 1);
        // The one group is the nameless one a match without a group sits in.
        let groups: Vec<String> = sqlx::query_scalar("SELECT Name FROM groups")
            .fetch_all(&mut *db.lock().await)
            .await
            .unwrap();
        assert_eq!(groups, vec![String::new()]);
    }

    #[tokio::test]
    async fn a_failing_match_stores_nothing_of_its_batch() {
        let db = tournament_db().await;

        // Tournament 999 does not exist, so its teams break the foreign key.
        let stored = store_matches(
            &mut *db.lock().await,
            vec![seeding(1, "A", "B"), seeding(999, "C", "D")],
        )
        .await;

        assert!(stored.is_err());
        assert_eq!(count(&db, "matches").await, 0);
        assert_eq!(count(&db, "teams").await, 0);
        assert_eq!(count(&db, "stages").await, 0);
    }

    #[tokio::test]
    async fn an_empty_batch_is_a_bad_request() {
        let db = tournament_db().await;
        let token = sign_up(&db, "admin").await;
        sqlx::query("UPDATE users SET Admin = 1 WHERE Name = 'admin'")
            .execute(&mut *db.lock().await)
            .await
            .unwrap();

        let rejection = add_match(db.clone(), format!("Bearer {token}"), Vec::new())
            .await
            .err()
            .expect("an empty batch must be rejected");

        assert!(rejection.find::<BadRequest>().is_some(), "{rejection:?}");
    }

    /// A database holding tournament 1 and two matches of it, ids 1 and 2, both 3:1.
    async fn scored_db() -> Arc<Mutex<SqliteConnection>> {
        let db = tournament_db().await;
        store_matches(
            &mut *db.lock().await,
            vec![seeding(1, "A", "B"), seeding(1, "C", "D")],
        )
        .await
        .unwrap();
        db
    }

    fn score(id: u64, score_a: Option<i64>, score_b: Option<i64>) -> MatchScore {
        MatchScore {
            id,
            score_a,
            score_b,
        }
    }

    async fn score_of(
        db: &Arc<Mutex<SqliteConnection>>,
        match_id: i64,
    ) -> (Option<i64>, Option<i64>) {
        sqlx::query_as("SELECT ScoreA, ScoreB FROM matches WHERE MatchID = ?")
            .bind(match_id)
            .fetch_one(&mut *db.lock().await)
            .await
            .unwrap()
    }

    #[test]
    fn a_score_is_both_sides_or_neither_and_negative_only_as_a_forfeit() {
        assert!(valid_score(None, None));
        assert!(valid_score(Some(0), Some(0)));
        assert!(valid_score(Some(3), Some(2)));
        assert!(valid_score(Some(-1), Some(0)));
        assert!(valid_score(Some(0), Some(-1)));
        assert!(!valid_score(Some(3), None));
        assert!(!valid_score(None, Some(0)));
        assert!(!valid_score(Some(-1), Some(-1)));
        assert!(!valid_score(Some(-1), Some(2)));
        assert!(!valid_score(Some(-2), Some(0)));
    }

    #[tokio::test]
    async fn scores_are_set_changed_and_cleared() {
        let db = scored_db().await;

        let stored = store_scores(
            &mut *db.lock().await,
            vec![score(1, Some(0), Some(-1)), score(2, None, None)],
        )
        .await
        .unwrap();

        assert!(stored);
        assert_eq!(score_of(&db, 1).await, (Some(0), Some(-1)));
        assert_eq!(score_of(&db, 2).await, (None, None));
    }

    #[tokio::test]
    async fn an_unknown_match_stores_nothing_of_its_batch() {
        let db = scored_db().await;

        let stored = store_scores(
            &mut *db.lock().await,
            vec![score(1, Some(2), Some(0)), score(999, Some(1), Some(0))],
        )
        .await
        .unwrap();

        assert!(!stored);
        assert_eq!(score_of(&db, 1).await, (Some(3), Some(1)));
    }

    #[tokio::test]
    async fn a_score_change_keeps_the_match_and_its_predictions() {
        let db = scored_db().await;
        sign_up(&db, "Alice").await;
        predict(&db, "Alice").await;

        let stored = store_scores(&mut *db.lock().await, vec![score(1, Some(2), Some(3))])
            .await
            .unwrap();

        assert!(stored);
        assert_eq!(score_of(&db, 1).await, (Some(2), Some(3)));
        assert_eq!(count(&db, "matches").await, 2);
        assert_eq!(count(&db, "predictions").await, 1);
    }

    #[tokio::test]
    async fn score_batches_that_are_empty_invalid_or_unknown_are_bad_requests() {
        let db = scored_db().await;
        let token = sign_up(&db, "admin").await;
        sqlx::query("UPDATE users SET Admin = 1 WHERE Name = 'admin'")
            .execute(&mut *db.lock().await)
            .await
            .unwrap();

        let batches = [
            Vec::new(),
            vec![score(1, Some(2), Some(0)), score(2, Some(1), None)],
            vec![score(1, Some(2), Some(0)), score(999, Some(1), Some(0))],
        ];
        for batch in batches {
            let rejection = set_match_scores(db.clone(), format!("Bearer {token}"), batch)
                .await
                .err()
                .expect("the batch must be rejected");
            assert!(rejection.find::<BadRequest>().is_some(), "{rejection:?}");
        }
        // Nothing of a refused batch was stored.
        assert_eq!(score_of(&db, 1).await, (Some(3), Some(1)));
    }

    #[tokio::test]
    async fn an_admin_sets_scores_and_nobody_else_does() {
        let db = scored_db().await;
        let user = sign_up(&db, "user").await;
        let admin = sign_up(&db, "admin").await;
        sqlx::query("UPDATE users SET Admin = 1 WHERE Name = 'admin'")
            .execute(&mut *db.lock().await)
            .await
            .unwrap();
        let batch = || vec![score(1, Some(0), Some(2))];

        let refused = set_match_scores(db.clone(), format!("Bearer {user}"), batch())
            .await
            .err()
            .expect("a non-admin must be rejected");
        assert!(refused.find::<NotAdmin>().is_some(), "{refused:?}");
        assert_eq!(score_of(&db, 1).await, (Some(3), Some(1)));

        assert!(set_match_scores(db.clone(), format!("Bearer {admin}"), batch())
            .await
            .is_ok());
        assert_eq!(score_of(&db, 1).await, (Some(0), Some(2)));
    }
}
