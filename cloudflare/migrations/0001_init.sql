CREATE TABLE IF NOT EXISTS catalog (
 id INTEGER PRIMARY KEY CHECK(id=1), products TEXT NOT NULL CHECK(json_valid(products)),
 revision TEXT NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS images (
 filename TEXT PRIMARY KEY, mime TEXT NOT NULL CHECK(mime IN ('image/jpeg','image/png','image/webp')),
 content BLOB NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS orders (
 id TEXT PRIMARY KEY, ref TEXT NOT NULL UNIQUE, items TEXT NOT NULL,
 total_minor INTEGER NOT NULL CHECK(total_minor>0),
 status TEXT NOT NULL CHECK(status IN ('confirmed','preparing','shipped','delivered','cancelled')),
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS orders_created ON orders(created_at DESC);
CREATE TABLE IF NOT EXISTS sessions (
 token_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
CREATE TABLE IF NOT EXISTS login_limits (
 key TEXT PRIMARY KEY, attempts INTEGER NOT NULL, expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS limits_expiry ON login_limits(expires_at);
