CREATE TABLE IF NOT EXISTS votes (
  game  TEXT NOT NULL,
  voter TEXT NOT NULL,
  ts    INTEGER NOT NULL,
  PRIMARY KEY (game, voter)
);
