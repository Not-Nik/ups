-- A user's pick for one bracket node: who wins it and who loses it. The winners (and, in
-- a double elimination, the losers) of the picks are what fills the later slots, so a
-- whole bracket can be predicted before it starts.
-- NodeId is a bracket_nodes.NodeId, without a foreign key: those rows are rewritten with
-- INSERT OR REPLACE on every refresh, which a cascade would turn into deleting the picks.
-- The loader deletes the picks of a node it deletes.
CREATE TABLE bracket_predictions
(
    Name   TEXT    NOT NULL REFERENCES users (Name) ON DELETE CASCADE,
    NodeId TEXT    NOT NULL,
    Winner INTEGER NOT NULL REFERENCES teams (TeamID),
    Loser  INTEGER NOT NULL REFERENCES teams (TeamID),
    PRIMARY KEY (Name, NodeId),
    CHECK (Winner != Loser)
);
