-- No GitHub access token, OAuth authorization code, plain session token,
-- plaintext IP, replay content, or private profile data is stored here.
CREATE TABLE oauth_states (
  state_hash TEXT PRIMARY KEY,
  browser_challenge TEXT NOT NULL,
  provider_verifier TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX oauth_states_exp ON oauth_states(expires_at);
CREATE TABLE signin_tickets (
  ticket_hash TEXT PRIMARY KEY,
  browser_challenge TEXT NOT NULL,
  github_id INTEGER NOT NULL,
  login TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX signin_tickets_exp ON signin_tickets(expires_at);
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  github_id INTEGER NOT NULL,
  login TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_exp ON sessions(expires_at);
CREATE TABLE rate_limits (
  bucket TEXT NOT NULL,
  subject TEXT NOT NULL,
  window_at INTEGER NOT NULL,
  hits INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY(bucket, subject, window_at)
);
CREATE INDEX rate_limits_exp ON rate_limits(expires_at);

CREATE TABLE players (
  github_id INTEGER PRIMARY KEY,
  login TEXT NOT NULL
);
CREATE TABLE attempts (
  attempt_hash TEXT PRIMARY KEY,
  github_id INTEGER NOT NULL,
  level_id TEXT NOT NULL,
  revision TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  completed_at INTEGER,
  sequence_hash TEXT,
  login TEXT,
  moves INTEGER,
  pushes INTEGER,
  elapsed_ms INTEGER,
  improved INTEGER,
  best_moves INTEGER,
  best_pushes INTEGER,
  best_elapsed_ms INTEGER,
  best_completed_at INTEGER
);
CREATE INDEX attempts_exp ON attempts(expires_at);
CREATE INDEX attempts_owner ON attempts(github_id);
CREATE TABLE best_scores (
  level_id TEXT NOT NULL,
  revision TEXT NOT NULL,
  category TEXT NOT NULL CHECK(category IN ('moves', 'pushes', 'time')),
  github_id INTEGER NOT NULL,
  moves INTEGER NOT NULL CHECK(moves BETWEEN 1 AND 4096),
  pushes INTEGER NOT NULL CHECK(pushes BETWEEN 1 AND moves),
  elapsed_ms INTEGER NOT NULL CHECK(elapsed_ms >= 0),
  completed_at INTEGER NOT NULL,
  PRIMARY KEY(level_id, revision, category, github_id),
  FOREIGN KEY(github_id) REFERENCES players(github_id)
);
CREATE INDEX best_moves ON best_scores(level_id,revision,category,moves,pushes,elapsed_ms,completed_at,github_id);
CREATE INDEX best_pushes ON best_scores(level_id,revision,category,pushes,moves,elapsed_ms,completed_at,github_id);
CREATE INDEX best_time ON best_scores(level_id,revision,category,elapsed_ms,moves,pushes,completed_at,github_id);
CREATE INDEX best_owner ON best_scores(github_id);
CREATE TABLE first_scores (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  level_id TEXT NOT NULL,
  revision TEXT NOT NULL,
  github_id INTEGER NOT NULL,
  moves INTEGER NOT NULL,
  pushes INTEGER NOT NULL,
  elapsed_ms INTEGER NOT NULL,
  completed_at INTEGER NOT NULL,
  UNIQUE(level_id,revision,github_id),
  FOREIGN KEY(github_id) REFERENCES players(github_id)
);
CREATE INDEX first_order ON first_scores(level_id,revision,seq);
CREATE INDEX first_owner ON first_scores(github_id);

-- Trigger shares the transaction of one conditional completion. All ranked
-- categories, first solver, and this attempt's retry result commit together.
CREATE TRIGGER accept_attempt AFTER UPDATE OF completed_at ON attempts
WHEN OLD.completed_at IS NULL AND NEW.completed_at IS NOT NULL
BEGIN
  INSERT INTO players(github_id,login) VALUES(NEW.github_id,NEW.login)
    ON CONFLICT(github_id) DO UPDATE SET login=excluded.login;
  INSERT INTO best_scores(level_id,revision,category,github_id,moves,pushes,elapsed_ms,completed_at)
    VALUES(NEW.level_id,NEW.revision,'moves',NEW.github_id,NEW.moves,NEW.pushes,NEW.elapsed_ms,NEW.completed_at)
    ON CONFLICT(level_id,revision,category,github_id) DO UPDATE SET
      moves=excluded.moves,pushes=excluded.pushes,elapsed_ms=excluded.elapsed_ms,completed_at=excluded.completed_at
    WHERE (excluded.moves,excluded.pushes,excluded.elapsed_ms,excluded.completed_at)
       < (best_scores.moves,best_scores.pushes,best_scores.elapsed_ms,best_scores.completed_at);
  UPDATE attempts SET improved=changes(),
      (best_moves,best_pushes,best_elapsed_ms,best_completed_at)=(
        SELECT moves,pushes,elapsed_ms,completed_at FROM best_scores
          WHERE level_id=NEW.level_id AND revision=NEW.revision AND category='moves' AND github_id=NEW.github_id)
    WHERE attempt_hash=NEW.attempt_hash;
  INSERT INTO best_scores(level_id,revision,category,github_id,moves,pushes,elapsed_ms,completed_at)
    VALUES(NEW.level_id,NEW.revision,'pushes',NEW.github_id,NEW.moves,NEW.pushes,NEW.elapsed_ms,NEW.completed_at)
    ON CONFLICT(level_id,revision,category,github_id) DO UPDATE SET
      moves=excluded.moves,pushes=excluded.pushes,elapsed_ms=excluded.elapsed_ms,completed_at=excluded.completed_at
    WHERE (excluded.pushes,excluded.moves,excluded.elapsed_ms,excluded.completed_at)
       < (best_scores.pushes,best_scores.moves,best_scores.elapsed_ms,best_scores.completed_at);
  INSERT INTO best_scores(level_id,revision,category,github_id,moves,pushes,elapsed_ms,completed_at)
    VALUES(NEW.level_id,NEW.revision,'time',NEW.github_id,NEW.moves,NEW.pushes,NEW.elapsed_ms,NEW.completed_at)
    ON CONFLICT(level_id,revision,category,github_id) DO UPDATE SET
      moves=excluded.moves,pushes=excluded.pushes,elapsed_ms=excluded.elapsed_ms,completed_at=excluded.completed_at
    WHERE (excluded.elapsed_ms,excluded.moves,excluded.pushes,excluded.completed_at)
       < (best_scores.elapsed_ms,best_scores.moves,best_scores.pushes,best_scores.completed_at);
  INSERT INTO first_scores(level_id,revision,github_id,moves,pushes,elapsed_ms,completed_at)
    VALUES(NEW.level_id,NEW.revision,NEW.github_id,NEW.moves,NEW.pushes,NEW.elapsed_ms,NEW.completed_at)
    ON CONFLICT(level_id,revision,github_id) DO NOTHING;
END;
