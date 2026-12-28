-- Keep all v1 scores, attempts, indexes, first-acceptance sequences and PKs.
-- v1 admits only positive GitHub IDs. Negative keys are exclusively guest
-- principals; the internal integer never crosses the API boundary.
CREATE TABLE guest_profiles (
  id INTEGER PRIMARY KEY AUTOINCREMENT CHECK(id > 0),
  public_id TEXT NOT NULL UNIQUE,
  login TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  recovery_hash TEXT UNIQUE
);
CREATE INDEX guests_exp ON guest_profiles(expires_at) WHERE recovery_hash IS NULL;
CREATE TRIGGER guest_create AFTER INSERT ON guest_profiles BEGIN
  INSERT INTO sessions(token_hash,github_id,login,expires_at)
    VALUES(NEW.token_hash,-NEW.id,NEW.login,NEW.expires_at);
END;
CREATE TRIGGER guest_restore AFTER UPDATE OF token_hash ON guest_profiles BEGIN
  DELETE FROM sessions WHERE token_hash=OLD.token_hash;
  INSERT INTO sessions(token_hash,github_id,login,expires_at)
    VALUES(NEW.token_hash,-NEW.id,NEW.login,NEW.expires_at);
END;
CREATE TRIGGER guest_rename AFTER UPDATE OF login ON guest_profiles BEGIN
  UPDATE sessions SET login=NEW.login WHERE token_hash=NEW.token_hash;
  UPDATE players SET login=NEW.login WHERE github_id=-NEW.id;
END;
