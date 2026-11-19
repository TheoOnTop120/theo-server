CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL COLLATE NOCASE,
  display_name TEXT NOT NULL,
  password_hash TEXT,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  email_verified INTEGER NOT NULL DEFAULT 0 CHECK (email_verified IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_login_at TEXT
);

CREATE UNIQUE INDEX idx_users_email ON users(email);
CREATE INDEX idx_users_active_role ON users(active, role);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  csrf_token_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  ip_address TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX idx_sessions_user ON sessions(user_id);
CREATE INDEX idx_sessions_expiration ON sessions(expires_at);

CREATE TABLE services (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT,
  icon TEXT,
  color TEXT,
  short_description TEXT,
  description TEXT,
  public_url TEXT,
  health_url TEXT,
  action_label TEXT,
  action_href TEXT,
  maintenance INTEGER NOT NULL DEFAULT 0 CHECK (maintenance IN (0, 1)),
  visible INTEGER NOT NULL DEFAULT 1 CHECK (visible IN (0, 1)),
  is_public INTEGER NOT NULL DEFAULT 1 CHECK (is_public IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_services_visible_order ON services(visible, sort_order);
CREATE INDEX idx_services_category ON services(category);

CREATE TABLE service_permissions (
  user_id INTEGER NOT NULL,
  service_id TEXT NOT NULL,
  permission TEXT NOT NULL CHECK (permission IN ('read', 'access', 'manage')),
  granted_at TEXT NOT NULL,
  PRIMARY KEY (user_id, service_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (service_id) REFERENCES services(id) ON DELETE CASCADE
);

CREATE TABLE activity_logs (
  id INTEGER PRIMARY KEY,
  user_id INTEGER,
  actor_ip TEXT,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  details TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX idx_activity_logs_created ON activity_logs(created_at);
CREATE INDEX idx_activity_logs_user_created ON activity_logs(user_id, created_at);

CREATE TABLE uptime_checks (
  id INTEGER PRIMARY KEY,
  service_id TEXT NOT NULL,
  online INTEGER NOT NULL CHECK (online IN (0, 1)),
  http_code INTEGER,
  response_ms INTEGER,
  error TEXT,
  checked_at TEXT NOT NULL,
  FOREIGN KEY (service_id) REFERENCES services(id) ON DELETE CASCADE
);

CREATE INDEX idx_uptime_service_checked ON uptime_checks(service_id, checked_at);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'string' CHECK (type IN ('string', 'integer', 'boolean', 'json')),
  updated_at TEXT NOT NULL
);

CREATE TABLE movie_requests (
  id INTEGER PRIMARY KEY,
  requester_user_id INTEGER,
  requester_email TEXT,
  requester_name TEXT,
  title TEXT NOT NULL,
  year INTEGER,
  note TEXT,
  ip_address TEXT,
  request_status TEXT NOT NULL DEFAULT 'pending' CHECK (request_status IN ('pending', 'approved', 'rejected', 'added')),
  mail_status TEXT NOT NULL DEFAULT 'pending' CHECK (mail_status IN ('pending', 'sending', 'sent', 'failed', 'cancelled')),
  mail_error TEXT,
  mail_attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (mail_attempt_count >= 0),
  mail_sent_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (requester_user_id) REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX idx_movie_requests_status_created ON movie_requests(request_status, created_at);
CREATE INDEX idx_movie_requests_mail_status_created ON movie_requests(mail_status, created_at);
CREATE INDEX idx_movie_requests_requester ON movie_requests(requester_user_id, created_at);
CREATE INDEX idx_movie_requests_email ON movie_requests(requester_email, created_at);
CREATE INDEX idx_movie_requests_title ON movie_requests(title COLLATE NOCASE, year);
