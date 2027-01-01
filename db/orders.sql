-- Apply once to the dedicated private orders database, not the Git repository.
CREATE TABLE IF NOT EXISTS tasbeha_orders (
 id text PRIMARY KEY, ref text NOT NULL UNIQUE, items text NOT NULL,
 total_minor integer NOT NULL CHECK(total_minor > 0),
 status text NOT NULL CHECK(status IN ('confirmed','preparing','shipped','delivered','cancelled')),
 created_at text NOT NULL, updated_at text NOT NULL
);
