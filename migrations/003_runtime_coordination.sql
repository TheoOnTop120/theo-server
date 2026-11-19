CREATE TABLE runtime_instances (
  id TEXT PRIMARY KEY,
  started_at TEXT NOT NULL,
  heartbeat_at TEXT NOT NULL
);

INSERT INTO settings (key, value, type, updated_at)
VALUES ('maintenance_lock', '0', 'boolean', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
ON CONFLICT(key) DO NOTHING;
