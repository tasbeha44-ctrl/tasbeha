-- Run once in the private PostgreSQL database before enabling cloud catalog editing.
CREATE TABLE IF NOT EXISTS tasbeha_catalog (
  id smallint PRIMARY KEY CHECK (id = 1),
  products jsonb NOT NULL CHECK (jsonb_typeof(products) = 'array'),
  revision text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS tasbeha_catalog_images (
  filename text PRIMARY KEY,
  mime text NOT NULL CHECK (mime IN ('image/jpeg', 'image/png', 'image/webp')),
  content bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
