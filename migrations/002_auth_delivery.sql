ALTER TABLE movie_requests ADD COLUMN ip_hash TEXT;
ALTER TABLE movie_requests ADD COLUMN next_mail_attempt_at TEXT;
ALTER TABLE movie_requests ADD COLUMN mail_last_attempt_at TEXT;

CREATE INDEX idx_movie_requests_ip_created ON movie_requests(ip_hash, created_at);

CREATE TABLE auth_attempts (
  id INTEGER PRIMARY KEY,
  identifier_hash TEXT NOT NULL,
  succeeded INTEGER NOT NULL CHECK (succeeded IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE INDEX idx_auth_attempts_identifier_created
ON auth_attempts(identifier_hash, created_at);

CREATE INDEX idx_auth_attempts_created
ON auth_attempts(created_at);
