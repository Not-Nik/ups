// ups (c) Nikolas Wipper 2026

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

use crate::loader::BRACKET_TYPES;
use crate::structures::{
    BracketPick, BracketPrediction, Prediction, StandingPrediction, UserPredictions,
    UserStandingPrediction,
};
use futures_util::TryStreamExt;
use sqlx::{Connection, FromRow, QueryBuilder, SqliteConnection};
use std::collections::HashMap;
use std::ops::DerefMut;
use tokio::sync::MutexGuard;

pub async fn get_predictions(
    conn: &mut MutexGuard<'_, SqliteConnection>,
    ids: Vec<u32>,
) -> sqlx::Result<Vec<Prediction>> {
    let mut qb = QueryBuilder::new(
        "SELECT Name, MatchID, ScoreA, ScoreB FROM predictions WHERE MatchID IN (",
    );
    for (idx, id) in ids.iter().enumerate() {
        if idx > 0 {
            qb.push(", ");
        }
        qb.push_bind(id);
    }
    qb.push(")");
    let mut pred_query = qb.build_query_as::<Prediction>().fetch(conn.deref_mut());

    let mut predictions = Vec::new();

    while let Some(pred) = pred_query.try_next().await? {
        predictions.push(pred);
    }

    Ok(predictions)
}

pub async fn get_user_predictions(
    conn: &mut MutexGuard<'_, SqliteConnection>,
    name: &String,
) -> sqlx::Result<UserPredictions> {
    let mut pred_query = sqlx::query_as::<_, Prediction>(
        "SELECT Name, MatchID, ScoreA, ScoreB FROM predictions WHERE Name = ?",
    )
    .bind(name)
    .fetch(conn.deref_mut());

    let mut matches = Vec::new();

    while let Some(pred) = pred_query.try_next().await? {
        matches.push(pred);
    }
    drop(pred_query);

    let mut standing_query = sqlx::query_as::<_, UserStandingPrediction>(
        "SELECT p.GroupID, p.Position, p.TeamID, t.Name AS Team, t.ShortName, t.Logo,
                tr.TournamentID, tr.Name AS Tournament, s.Name AS StageName,
                g.Name AS GroupName, st.Position AS CurrentPosition,
                s.ForceOpen OR NOT EXISTS (SELECT 1 FROM matches m
                            WHERE m.GroupID = g.GroupID
                              AND (m.ScoreA IS NOT NULL OR m.ScoreB IS NOT NULL)) AS Open
         FROM standing_predictions p
                  JOIN groups g ON g.GroupID = p.GroupID
                  JOIN stages s ON s.StageID = g.StageID
                  JOIN tournaments tr ON tr.TournamentID = s.TournamentID
                  JOIN teams t ON t.TeamID = p.TeamID
                  LEFT JOIN standings st ON st.GroupID = p.GroupID AND st.TeamID = p.TeamID
         WHERE p.Name = ?
         ORDER BY p.GroupID, p.Position",
    )
    .bind(name)
    .fetch(conn.deref_mut());

    let mut standings = Vec::new();

    while let Some(pred) = standing_query.try_next().await? {
        standings.push(pred);
    }

    Ok(UserPredictions { matches, standings })
}

/// Replace a user's prediction for one match.
pub async fn set_prediction(
    conn: &mut SqliteConnection,
    name: &String,
    id: u32,
    score_a: u32,
    score_b: u32,
) -> sqlx::Result<()> {
    let mut tx = conn.begin().await?;

    sqlx::query("DELETE FROM predictions WHERE Name = ? AND MatchID = ?")
        .bind(name)
        .bind(id)
        .execute(&mut *tx)
        .await?;

    sqlx::query("INSERT INTO predictions (Name, MatchID, ScoreA, ScoreB) VALUES (?, ?, ?, ?)")
        .bind(name)
        .bind(id)
        .bind(score_a)
        .bind(score_b)
        .execute(&mut *tx)
        .await?;

    tx.commit().await
}

pub async fn get_standing_predictions(
    conn: &mut MutexGuard<'_, SqliteConnection>,
    tournament_id: u32,
) -> sqlx::Result<Vec<StandingPrediction>> {
    let mut pred_query = sqlx::query_as::<_, StandingPrediction>(
        "SELECT p.Name, p.GroupID, p.Position, p.TeamID
         FROM standing_predictions p
                  JOIN groups g ON g.GroupID = p.GroupID
                  JOIN stages s ON s.StageID = g.StageID
         WHERE s.TournamentID = ?
         ORDER BY p.Name, p.GroupID, p.Position",
    )
    .bind(tournament_id)
    .fetch(conn.deref_mut());

    let mut predictions = Vec::new();

    while let Some(pred) = pred_query.try_next().await? {
        predictions.push(pred);
    }

    Ok(predictions)
}

/// Whether a group still takes standing predictions (none of its matches has a score, or
/// its stage is forced open) and how many places its stage lets users predict. `None` when
/// the group doesn't exist.
pub async fn get_group_picking(
    conn: &mut MutexGuard<'_, SqliteConnection>,
    group_id: u64,
) -> sqlx::Result<Option<(bool, i64)>> {
    sqlx::query_as(
        "SELECT s.ForceOpen OR NOT EXISTS (SELECT 1 FROM matches m
                            WHERE m.GroupID = g.GroupID
                              AND (m.ScoreA IS NOT NULL OR m.ScoreB IS NOT NULL)),
                s.PickCount
         FROM groups g
                  JOIN stages s ON s.StageID = g.StageID
         WHERE g.GroupID = ?",
    )
    .bind(group_id as i64)
    .fetch_optional(conn.deref_mut())
    .await
}

/// How many of `teams` belong to the tournament that `group_id` is part of.
pub async fn count_group_tournament_teams(
    conn: &mut MutexGuard<'_, SqliteConnection>,
    group_id: u64,
    teams: &[u64],
) -> sqlx::Result<i64> {
    let mut qb = QueryBuilder::new(
        "SELECT COUNT(*) FROM teams t
                  JOIN stages s ON s.TournamentID = t.TournamentID
                  JOIN groups g ON g.StageID = s.StageID
         WHERE g.GroupID = ",
    );
    qb.push_bind(group_id as i64);
    qb.push(" AND t.TeamID IN (");
    for (idx, id) in teams.iter().enumerate() {
        if idx > 0 {
            qb.push(", ");
        }
        qb.push_bind(*id as i64);
    }
    qb.push(")");
    qb.build_query_scalar().fetch_one(conn.deref_mut()).await
}

/// Replace a user's prediction for one group; `teams[0]` is position 1.
pub async fn set_standing_prediction(
    conn: &mut SqliteConnection,
    name: &String,
    group_id: u64,
    teams: &[u64],
) -> sqlx::Result<()> {
    let mut tx = conn.begin().await?;

    sqlx::query("DELETE FROM standing_predictions WHERE Name = ? AND GroupID = ?")
        .bind(name)
        .bind(group_id as i64)
        .execute(&mut *tx)
        .await?;

    for (idx, team) in teams.iter().enumerate() {
        sqlx::query(
            "INSERT INTO standing_predictions (Name, GroupID, Position, TeamID) VALUES (?, ?, ?, ?)",
        )
        .bind(name)
        .bind(group_id as i64)
        .bind(idx as i64 + 1)
        .bind(*team as i64)
        .execute(&mut *tx)
        .await?;
    }

    tx.commit().await
}

/// Whether the bracket stage `s` (a `stages` row under that alias) still takes bracket
/// picks: none of its nodes, and none of the matches linked to them, has a score, or the
/// stage is forced open. One result anywhere in the stage locks all of its brackets.
pub const BRACKET_OPEN_SQL: &str = "(s.ForceOpen OR NOT EXISTS (
    SELECT 1 FROM bracket_nodes n
             JOIN groups ng ON ng.GroupID = n.GroupID
             LEFT JOIN matches nm ON nm.MatchID = n.MatchID
    WHERE ng.StageID = s.StageID
      AND (n.ScoreA IS NOT NULL OR n.ScoreB IS NOT NULL
           OR nm.ScoreA IS NOT NULL OR nm.ScoreB IS NOT NULL)))";

/// Everyone's bracket picks for one tournament, by name. A pick whose node is gone is
/// not listed.
pub async fn get_bracket_predictions(
    conn: &mut MutexGuard<'_, SqliteConnection>,
    tournament_id: u32,
) -> sqlx::Result<Vec<BracketPrediction>> {
    sqlx::query_as(
        "SELECT p.Name, g.StageID, p.NodeId, p.Winner, p.Loser
         FROM bracket_predictions p
                  JOIN bracket_nodes b ON b.NodeId = p.NodeId
                  JOIN groups g ON g.GroupID = b.GroupID
         WHERE b.TournamentID = ?
         ORDER BY p.Name, p.NodeId",
    )
    .bind(tournament_id)
    .fetch_all(conn.deref_mut())
    .await
}

/// Whether a bracket stage still takes picks (see BRACKET_OPEN_SQL). `None` when the
/// stage doesn't exist or isn't a bracket.
pub async fn get_bracket_stage(
    conn: &mut MutexGuard<'_, SqliteConnection>,
    stage_id: u64,
) -> sqlx::Result<Option<bool>> {
    let mut qb = QueryBuilder::new(format!(
        "SELECT {BRACKET_OPEN_SQL} FROM stages s WHERE s.StageID = "
    ));
    qb.push_bind(stage_id as i64);
    qb.push(" AND s.Type IN (");
    for (idx, kind) in BRACKET_TYPES.iter().enumerate() {
        if idx > 0 {
            qb.push(", ");
        }
        qb.push_bind(*kind);
    }
    qb.push(")");
    qb.build_query_scalar().fetch_optional(conn.deref_mut()).await
}

/// One node of a bracket stage, as far as checking picks against it goes: the teams it
/// already has, and the nodes its two sides are fed by.
#[derive(Debug, PartialEq, FromRow)]
pub struct StageNode {
    #[sqlx(rename = "NodeId")]
    pub node_id: String,
    #[sqlx(rename = "TeamA")]
    pub team_a: Option<i64>,
    #[sqlx(rename = "TeamB")]
    pub team_b: Option<i64>,
    #[sqlx(rename = "SourceTypeA")]
    pub source_type_a: Option<String>,
    #[sqlx(rename = "SourceA")]
    pub source_a: Option<String>,
    #[sqlx(rename = "SourceTypeB")]
    pub source_type_b: Option<String>,
    #[sqlx(rename = "SourceB")]
    pub source_b: Option<String>,
}

pub async fn get_stage_nodes(
    conn: &mut MutexGuard<'_, SqliteConnection>,
    stage_id: u64,
) -> sqlx::Result<Vec<StageNode>> {
    sqlx::query_as(
        "SELECT b.NodeId, b.TeamA, b.TeamB, b.SourceTypeA, b.SourceA, b.SourceTypeB, b.SourceB
         FROM bracket_nodes b
                  JOIN groups g ON g.GroupID = b.GroupID
         WHERE g.StageID = ?",
    )
    .bind(stage_id as i64)
    .fetch_all(conn.deref_mut())
    .await
}

/// Whether `picks` are a tree the stage's nodes allow: every pick sits on a node of the
/// stage, none twice, and names exactly the two teams of its node. A node's team on a
/// side is the one it really has; failing that, the winner or loser (as the side asks)
/// of the pick on the node feeding that side; failing that, nobody, and such a node
/// can't be picked. A partial tree fits as long as every pick has the picks it rests on.
pub fn bracket_picks_fit(nodes: &[StageNode], picks: &[BracketPick]) -> bool {
    let by_id: HashMap<&str, &StageNode> = nodes.iter().map(|n| (n.node_id.as_str(), n)).collect();
    let mut picked: HashMap<&str, &BracketPick> = HashMap::new();
    for pick in picks {
        let id = pick.node_id.as_str();
        if !by_id.contains_key(id) || picked.insert(id, pick).is_some() {
            return false;
        }
    }
    let side = |team: Option<i64>, kind: &Option<String>, source: &Option<String>| {
        if let Some(team) = team {
            return Some(team as u64);
        }
        // A source outside the stage feeds nothing here.
        let pick = picked.get(source.as_deref()?)?;
        match kind.as_deref() {
            Some("winner") => Some(pick.winner),
            Some("loser") => Some(pick.loser),
            _ => None,
        }
    };
    picks.iter().all(|pick| {
        let node = by_id[pick.node_id.as_str()];
        let a = side(node.team_a, &node.source_type_a, &node.source_a);
        let b = side(node.team_b, &node.source_type_b, &node.source_b);
        let (Some(a), Some(b)) = (a, b) else {
            return false;
        };
        a != b && [(a, b), (b, a)].contains(&(pick.winner, pick.loser))
    })
}

/// Replace a user's picks for one bracket stage.
pub async fn set_bracket_prediction(
    conn: &mut SqliteConnection,
    name: &String,
    stage_id: u64,
    picks: &[BracketPick],
) -> sqlx::Result<()> {
    let mut tx = conn.begin().await?;

    sqlx::query(
        "DELETE FROM bracket_predictions
         WHERE Name = ?
           AND NodeId IN (SELECT b.NodeId FROM bracket_nodes b
                                   JOIN groups g ON g.GroupID = b.GroupID
                          WHERE g.StageID = ?)",
    )
    .bind(name)
    .bind(stage_id as i64)
    .execute(&mut *tx)
    .await?;

    for pick in picks {
        sqlx::query(
            "INSERT INTO bracket_predictions (Name, NodeId, Winner, Loser) VALUES (?, ?, ?, ?)",
        )
        .bind(name)
        .bind(&pick.node_id)
        .bind(pick.winner as i64)
        .bind(pick.loser as i64)
        .execute(&mut *tx)
        .await?;
    }

    tx.commit().await
}

/// A double elimination of four teams for tests: n1 (A vs B) and n2 (C vs D) feed their
/// winners into n3 and their losers into n4. Team E is in the tournament but not in the
/// bracket, and stage 2 is a league.
#[cfg(test)]
pub(crate) const BRACKET_FIXTURE: &str = "INSERT INTO tournaments (TournamentID, Name) VALUES (1, 'T');
    INSERT INTO stages (StageID, TournamentID, Number, Name, Type)
        VALUES (1, 1, 1, 'Playoffs', 'double_elimination'), (2, 1, 2, 'Liga', 'league');
    INSERT INTO groups (GroupID, StageID, Number, Name) VALUES (1, 1, 1, 'Main'), (2, 2, 1, 'A');
    INSERT INTO rounds (RoundID, GroupID, Number, Name) VALUES (1, 1, 1, 'Round 1'), (2, 1, 2, 'Round 2');
    INSERT INTO teams (TeamID, TournamentID, Name)
        VALUES (1, 1, 'A'), (2, 1, 'B'), (3, 1, 'C'), (4, 1, 'D'), (5, 1, 'E');
    INSERT INTO matches (MatchID, TournamentID, GroupID, RoundID, TeamA, TeamB)
        VALUES (1, 1, 1, 1, 1, 2), (2, 1, 1, 1, 3, 4);
    INSERT INTO bracket_nodes (NodeId, TournamentID, GroupID, RoundID, Position, Depth, TeamA, TeamB,
                               SourceTypeA, SourceA, SourceTypeB, SourceB, MatchID)
        VALUES ('n1', 1, 1, 1, 1, 2, 1, 2, NULL, NULL, NULL, NULL, 1),
               ('n2', 1, 1, 1, 2, 2, 3, 4, NULL, NULL, NULL, NULL, 2),
               ('n3', 1, 1, 2, 1, 1, NULL, NULL, 'winner', 'n1', 'winner', 'n2', NULL),
               ('n4', 1, 1, 2, 2, 1, NULL, NULL, 'loser', 'n1', 'loser', 'n2', NULL);";

#[cfg(test)]
mod tests {
    use super::*;
    use crate::matches::get_brackets;
    use tokio::sync::Mutex;

    async fn bracket_db() -> Mutex<SqliteConnection> {
        let mut conn = SqliteConnection::connect("sqlite::memory:").await.unwrap();
        for sql in [include_str!("init.sql"), BRACKET_FIXTURE] {
            sqlx::raw_sql(sql).execute(&mut conn).await.unwrap();
        }
        Mutex::new(conn)
    }

    async fn run(conn: &mut SqliteConnection, sql: &str) {
        sqlx::raw_sql(sql).execute(conn).await.unwrap();
    }

    /// The fixture's four nodes, as get_stage_nodes reads them.
    fn fixture_nodes() -> Vec<StageNode> {
        let node = |id: &str, teams: (Option<i64>, Option<i64>), kind: Option<&str>| StageNode {
            node_id: id.into(),
            team_a: teams.0,
            team_b: teams.1,
            source_type_a: kind.map(Into::into),
            source_a: kind.map(|_| "n1".into()),
            source_type_b: kind.map(Into::into),
            source_b: kind.map(|_| "n2".into()),
        };
        vec![
            node("n1", (Some(1), Some(2)), None),
            node("n2", (Some(3), Some(4)), None),
            node("n3", (None, None), Some("winner")),
            node("n4", (None, None), Some("loser")),
        ]
    }

    fn pick(node: &str, winner: u64, loser: u64) -> BracketPick {
        BracketPick {
            node_id: node.into(),
            winner,
            loser,
        }
    }

    fn valid_picks() -> Vec<BracketPick> {
        vec![
            pick("n1", 1, 2),
            pick("n2", 3, 4),
            pick("n3", 1, 3),
            pick("n4", 4, 2),
        ]
    }

    #[test]
    fn a_full_tree_fits() {
        assert!(bracket_picks_fit(&fixture_nodes(), &valid_picks()));
    }

    #[test]
    fn a_partial_tree_fits() {
        assert!(bracket_picks_fit(&fixture_nodes(), &[pick("n1", 1, 2)]));
        assert!(bracket_picks_fit(&fixture_nodes(), &[]));
    }

    #[test]
    fn a_later_pick_needs_the_picks_before_it() {
        let picks = [pick("n1", 1, 2), pick("n3", 1, 3)];
        assert!(!bracket_picks_fit(&fixture_nodes(), &picks));
    }

    #[test]
    fn a_later_pick_must_use_the_teams_sent_there() {
        // D lost n2, so it can't be in n3; A won n1, so it can't be in n4.
        let winners = [pick("n1", 1, 2), pick("n2", 3, 4), pick("n3", 1, 4)];
        assert!(!bracket_picks_fit(&fixture_nodes(), &winners));
        let losers = [pick("n1", 1, 2), pick("n2", 3, 4), pick("n4", 4, 1)];
        assert!(!bracket_picks_fit(&fixture_nodes(), &losers));
    }

    #[test]
    fn unknown_or_repeated_nodes_do_not_fit() {
        assert!(!bracket_picks_fit(&fixture_nodes(), &[pick("zz", 1, 2)]));
        let twice = [pick("n1", 1, 2), pick("n1", 2, 1)];
        assert!(!bracket_picks_fit(&fixture_nodes(), &twice));
    }

    #[test]
    fn a_team_outside_the_slot_does_not_fit() {
        assert!(!bracket_picks_fit(&fixture_nodes(), &[pick("n1", 1, 5)]));
        assert!(!bracket_picks_fit(&fixture_nodes(), &[pick("n1", 5, 2)]));
        assert!(!bracket_picks_fit(&fixture_nodes(), &[pick("n1", 1, 1)]));
    }

    #[test]
    fn a_real_team_on_a_fed_side_overrides_the_source_pick() {
        // The stage was forced open after n1 was played: B really won it and sits in n3,
        // whatever the user says about n1.
        let mut nodes = fixture_nodes();
        nodes[2].team_a = Some(2);
        let real = [pick("n1", 1, 2), pick("n2", 3, 4), pick("n3", 2, 3)];
        assert!(bracket_picks_fit(&nodes, &real));
        let own = [pick("n1", 1, 2), pick("n2", 3, 4), pick("n3", 1, 3)];
        assert!(!bracket_picks_fit(&nodes, &own));
    }

    #[tokio::test]
    async fn stage_nodes_are_read_as_the_fixture_describes_them() {
        let db = bracket_db().await;
        let mut conn = db.lock().await;

        let mut nodes = get_stage_nodes(&mut conn, 1).await.unwrap();
        nodes.sort_by(|a, b| a.node_id.cmp(&b.node_id));

        assert_eq!(nodes, fixture_nodes());
        assert_eq!(get_bracket_stage(&mut conn, 1).await.unwrap(), Some(true));
        // A league, and a stage that doesn't exist, take no bracket picks at all.
        assert_eq!(get_bracket_stage(&mut conn, 2).await.unwrap(), None);
        assert_eq!(get_bracket_stage(&mut conn, 99).await.unwrap(), None);
    }

    #[tokio::test]
    async fn a_bracket_stage_is_open_until_a_node_or_its_match_has_a_score() {
        let db = bracket_db().await;
        let mut conn = db.lock().await;

        let brackets = get_brackets(&mut conn, 1).await.unwrap();
        assert_eq!(brackets.len(), 1);
        let b = &brackets[0];
        assert_eq!(
            (b.stage.as_str(), b.group.as_str(), b.stage_id, b.open),
            ("Playoffs", "Main", 1, true)
        );

        run(
            &mut conn,
            "UPDATE bracket_nodes SET ScoreA = 3, ScoreB = 0 WHERE NodeId = 'n1'",
        )
        .await;
        assert!(!get_brackets(&mut conn, 1).await.unwrap()[0].open);

        // An admin's score edit reaches the match only.
        run(
            &mut conn,
            "UPDATE bracket_nodes SET ScoreA = NULL, ScoreB = NULL;
             UPDATE matches SET ScoreA = 3, ScoreB = 1 WHERE MatchID = 2",
        )
        .await;
        assert!(!get_brackets(&mut conn, 1).await.unwrap()[0].open);

        run(
            &mut conn,
            "UPDATE stages SET ForceOpen = 1 WHERE StageID = 1",
        )
        .await;
        assert!(get_brackets(&mut conn, 1).await.unwrap()[0].open);
    }

    #[tokio::test]
    async fn bracket_predictions_list_a_tournaments_picks_by_name() {
        let db = bracket_db().await;
        let mut conn = db.lock().await;
        // The pick on 'gone' outlived its node: it is kept, and listed nowhere.
        run(
            &mut conn,
            "INSERT INTO users (Name) VALUES ('zoe'), ('amy');
             INSERT INTO bracket_predictions (Name, NodeId, Winner, Loser)
                 VALUES ('zoe', 'n1', 1, 2), ('amy', 'n1', 2, 1), ('amy', 'gone', 1, 2);",
        )
        .await;

        let picks = get_bracket_predictions(&mut conn, 1).await.unwrap();

        let listed: Vec<_> = picks
            .iter()
            .map(|p| {
                (
                    p.name.as_str(),
                    p.stage_id,
                    p.node_id.as_str(),
                    p.winner,
                    p.loser,
                )
            })
            .collect();
        assert_eq!(listed, [("amy", 1, "n1", 2, 1), ("zoe", 1, "n1", 1, 2)]);
        assert!(get_bracket_predictions(&mut conn, 2)
            .await
            .unwrap()
            .is_empty());
    }

    /// One league stage per rule: a decided match locks its group, unless the stage is
    /// forced open.
    const SCORED_GROUPS: &str = "INSERT INTO tournaments (TournamentID, Name) VALUES (1, 'T');
        INSERT INTO stages (StageID, TournamentID, Number, Name, Type, ForceOpen)
            VALUES (1, 1, 1, 'Locked', 'league', 0), (2, 1, 2, 'Forced', 'league', 1);
        INSERT INTO groups (GroupID, StageID, Number, Name) VALUES (1, 1, 1, 'A'), (2, 2, 1, 'B');
        INSERT INTO teams (TeamID, TournamentID, Name) VALUES (1, 1, 'X'), (2, 1, 'Y');
        INSERT INTO matches (MatchID, TournamentID, GroupID, TeamA, TeamB, ScoreA, ScoreB)
            VALUES (1, 1, 1, 1, 2, 3, 0), (2, 1, 2, 1, 2, 3, 0);";

    async fn scored_groups() -> Mutex<SqliteConnection> {
        let mut conn = SqliteConnection::connect("sqlite::memory:").await.unwrap();
        sqlx::raw_sql(include_str!("init.sql"))
            .execute(&mut conn)
            .await
            .unwrap();
        sqlx::raw_sql(SCORED_GROUPS)
            .execute(&mut conn)
            .await
            .unwrap();
        Mutex::new(conn)
    }

    #[tokio::test]
    async fn only_a_forced_stage_takes_picks_after_a_result() {
        let db = scored_groups().await;
        let mut conn = db.lock().await;

        let locked = get_group_picking(&mut conn, 1).await.unwrap();
        let forced = get_group_picking(&mut conn, 2).await.unwrap();

        assert_eq!((locked.unwrap().0, forced.unwrap().0), (false, true));
    }
}
