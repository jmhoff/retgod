-- Login attempts live in D1, not KV: counting wrong codes and using up a code must be
-- atomic (UPDATE … RETURNING / DELETE … RETURNING), which KV cannot do.
-- Only hashes are stored: of the code (bound to the attempt id) and of the invite token.
CREATE TABLE login_attempts (
  id          TEXT PRIMARY KEY,
  email       TEXT NOT NULL COLLATE NOCASE,
  code_hash   TEXT NOT NULL,
  invite_hash TEXT,
  attempts    INTEGER NOT NULL DEFAULT 0,
  expires_at  TEXT NOT NULL
);
CREATE INDEX idx_login_attempts_expires ON login_attempts(expires_at);
