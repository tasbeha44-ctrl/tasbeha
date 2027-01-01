const test = require('node:test');
const assert = require('node:assert/strict');
const { createCatalogStore, revision } = require('../lib/catalog-store');
test('catalog seeds once and rejects stale edits', async () => {
  let state = null;
  const query = async (sql, args = []) => {
    if (sql.startsWith('SELECT products')) return state ? [state] : [];
    if (sql.startsWith('INSERT INTO tasbeha_catalog (')) {
      if (!state) state = { products: JSON.parse(args[0]), revision: args[1] };
      return [];
    }
    if (sql.startsWith('UPDATE tasbeha_catalog ')) {
      if (!state || state.revision !== args[2]) return [];
      state = { products: JSON.parse(args[0]), revision: args[1] };
      return [{ revision: state.revision }];
    }
    throw Error('Unexpected SQL');
  };
  const store = createCatalogStore(query), seed = [{ id: 1, name: 'Seed' }], next = [{ id: 1, name: 'Edited' }];
  assert.equal(await store.read(), null);
  assert.equal(await store.save(next, revision(seed), seed), revision(next));
  assert.deepEqual((await store.read()).products, next);
  await assert.rejects(store.save(seed, revision(seed), seed), { statusCode: 409 });
  await assert.rejects(store.save(seed, '', seed), { statusCode: 409 });
});
test('image bytes stay in storage and get unguessable paths', async () => {
  const images = new Map();
  const store = createCatalogStore(async (sql, args) => {
    if (sql.startsWith('INSERT INTO tasbeha_catalog_images')) { images.set(args[0], { mime: args[1], content: args[2] }); return []; }
    if (sql.startsWith('SELECT mime')) return images.has(args[0]) ? [images.get(args[0])] : [];
    throw Error('Unexpected SQL');
  });
  const bytes = Buffer.from('test image');
  const path = await store.putImage(bytes, '.jpg', 'image/jpeg');
  assert.match(path, /^api\/catalog-image\/[0-9a-f-]{36}\.jpg$/);
  assert.deepEqual((await store.getImage(path.split('/').pop())).content, bytes);
  assert.equal(await store.getImage('missing.jpg'), null);
});
test('preview cannot access production database without an explicitly separate store', async () => {
  const {spawnSync}=require('node:child_process');
  const result=spawnSync(process.execPath,['-e',"require('./lib/catalog-store').store.read().then(()=>process.exit(2)).catch(e=>process.exit(e.statusCode===503?0:3))"],{
    cwd:require('node:path').resolve(__dirname,'..'),
    env:{...process.env,VERCEL:'1',VERCEL_ENV:'preview',STORE_ALLOW_PREVIEW:'',STORE_DATABASE_URL:'',ORDERS_DATABASE_URL:'postgres://not-used.invalid/prod'},
    encoding:'utf8'
  });
  assert.equal(result.status,0,result.stderr);
});
