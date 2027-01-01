// Private, durable catalog storage. No customer data or draft images are committed to GitHub.
const crypto = require('node:crypto');

let pool;
function unavailable() {
  return Object.assign(new Error('قاعدة بيانات الكتالوج غير مهيأة في هذه البيئة'), { statusCode: 503 });
}
function databaseQuery(sql, params = []) {
  const preview = Boolean(process.env.VERCEL && process.env.VERCEL_ENV !== 'production');
  const url = preview
    ? (process.env.STORE_ALLOW_PREVIEW === '1' && process.env.STORE_DATABASE_URL)
    : (process.env.STORE_DATABASE_URL || process.env.ORDERS_DATABASE_URL);
  if (!url) throw unavailable();
  if (!pool) { const { Pool } = require('pg'); pool = new Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 4000, idleTimeoutMillis: 10000 }); pool.on('error', () => console.error('Catalog database idle connection failed')); }
  return pool.query(sql, params).then(result => result.rows);
}
function revision(products) {
  return crypto.createHash('sha256').update(JSON.stringify(products)).digest('hex');
}
function createCatalogStore(query) {
  return {
    async read() {
      const rows = await query('SELECT products, revision FROM tasbeha_catalog WHERE id = 1');
      return rows.length ? rows[0] : null;
    },
    async save(products, expectedRevision, seed) {
      if (!expectedRevision) throw Object.assign(new Error('Catalog revision required'), { statusCode: 409 });
      // Seed once; concurrent initial saves are protected by the same revision check.
      await query('INSERT INTO tasbeha_catalog (id, products, revision) VALUES (1, $1::jsonb, $2) ON CONFLICT (id) DO NOTHING',
        [JSON.stringify(seed), revision(seed)]);
      const rows = await query('UPDATE tasbeha_catalog SET products = $1::jsonb, revision = $2, updated_at = now() WHERE id = 1 AND revision = $3 RETURNING revision',
        [JSON.stringify(products), revision(products), expectedRevision]);
      if (!rows.length) throw Object.assign(new Error('Catalog changed; reload before saving'), { statusCode: 409 });
      return rows[0].revision;
    },
    async putImage(bytes, extension, mime) {
      const filename = crypto.randomUUID() + extension;
      await query('INSERT INTO tasbeha_catalog_images (filename, mime, content) VALUES ($1, $2, $3)', [filename, mime, bytes]);
      return 'api/catalog-image/' + filename;
    },
    async getImage(filename) {
      const rows = await query('SELECT mime, content FROM tasbeha_catalog_images WHERE filename = $1', [filename]);
      return rows[0] || null;
    }
  };
}
module.exports = { createCatalogStore, revision, store: createCatalogStore(databaseQuery) };
