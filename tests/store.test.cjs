const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),os=require('node:os'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'..'), raw=fs.readFileSync(path.join(root,'index.html'),'utf8'), admin=fs.readFileSync(path.join(root,'admin.html'),'utf8');
function scripts(html){return [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].filter(m=>m[1].trim()&&!m[0].includes('application/ld+json')).map(m=>m[1]);}
function app(name,html){const storage=new Map(), opened=[];const ctx={URL,console,localStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},sessionStorage:{getItem:()=>null},window:{location:{href:'https://tasbeha.vercel.app/'},open:(...a)=>opened.push(a),scrollY:10},document:{getElementById:()=>null},navigator:{},setTimeout:()=>0,clearTimeout:()=>{},setInterval:()=>0,clearInterval:()=>{},fetch:async()=>{throw Error('offline')}};vm.createContext(ctx);for(const src of scripts(html))vm.runInContext(src,ctx);const state=vm.runInContext(name+'()',ctx);if(name==='store'){state.products=JSON.parse(fs.readFileSync(path.join(root,'products.json'),'utf8'));state.catalogSource='live'}return{state,opened,storage,ctx};}
test('dynamic product pages escape text and omit hidden products from sitemap',()=>{
 const {renderProductPage,renderSitemap}=require('../lib/product-page');
 const p={id:123,name:'<script>bad</script>',description:'A & B',category_ar:'Test',price:100,image:'products/example.jpg',sizes:[]};
 const html=renderProductPage(p);
 assert.ok(html.includes('&lt;script&gt;bad&lt;/script&gt;'));
 assert.ok(!html.includes('<script>bad</script>'));
 assert.ok(html.includes('/?product=123#products'));
 const xml=renderSitemap([p,{...p,id:124,hidden:true}]);
 assert.ok(xml.includes('/p/123'));assert.ok(!xml.includes('/p/124'));
});
test('both HTML applications parse',()=>{assert.ok(app('store',raw).state);assert.ok(app('adminApp',admin).state);});
test('initial catalog matches 40 validated image paths',()=>{const products=JSON.parse(fs.readFileSync(path.join(root,'products.json')));assert.equal(products.length,40);for(const p of products){assert.ok(fs.existsSync(path.join(root,p.image)));assert.ok(p.price>0)}assert.equal(new Set(products.map(p=>p.id)).size,40)});
test('price sort ascending and descending',()=>{const {state:s}=app('store',raw);s.sortOrder='price-asc';let values=s.filteredProducts.map(p=>p.price);assert.equal(values[0],Math.min(...values));s.sortOrder='price-desc';values=s.filteredProducts.map(p=>p.price);assert.equal(values[0],Math.max(...values))});
test('size, category and Arabic normalized search combine',()=>{const {state:s}=app('store',raw);s.activeCategory='dresses';s.sizeFilter='M';assert.ok(s.filteredProducts.length>0);assert.ok(s.filteredProducts.every(p=>p.category==='dresses'&&p.sizes.includes('M')));assert.equal(s.normalizeSearch('إكسسوارة'),'اكسسواره')});
test('favorites toggled and persist ID only',()=>{const {state:s,storage}=app('store',raw);const p=s.products[0];s.toggleSaved(p);s.favoritesOnly=true;assert.equal(s.filteredProducts.length,1);assert.deepEqual(JSON.parse(storage.get('tasbeha_saved')),[p.id]);s.toggleSaved(p);assert.equal(s.filteredProducts.length,0)});
test('shared link points to specific product',()=>{const {state:s}=app('store',raw);s.openProduct(s.products[0]);assert.equal(new URL(s.productLink).pathname,'/p/'+s.products[0].id)});
test('multi-size add opens selection and rejects omitted size',()=>{const {state:s}=app('store',raw);let p=s.products.find(p=>p.sizes.length>1);s.addToCart(p);assert.equal(s.productModal,true);s.addToCartFromModal();assert.equal(s.cartCount,0);s.selectedSize=p.sizes[0];s.addToCartFromModal();assert.equal(s.cartCount,1)});
test('out of stock and max inventory enforced',()=>{const {state:s}=app('store',raw);let p=s.products.find(p=>p.sizes.length>1);p.stock=0;s.openProduct(p);s.selectedSize=p.sizes[0];s.addToCartFromModal();assert.equal(s.cartCount,0);p.stock=1;s.addToCartFromModal();assert.equal(s.cartCount,1);s.updateQty(0,1);assert.equal(s.cartCount,1);s.openProduct(p);s.selectedSize=p.sizes[1];s.addToCartFromModal();assert.equal(s.cartCount,1)});
test('checkout refuses stale price, hidden item, unavailable item',()=>{const {state:s}=app('store',raw);let p=s.products[0];s.openProduct(p);s.selectedSize=p.sizes[0];s.addToCartFromModal();assert.equal(s.validateCart(),'');p.price+=1;assert.notEqual(s.validateCart(),'');p.price-=1;p.hidden=true;assert.notEqual(s.validateCart(),'');p.hidden=false;p.stock=0;assert.notEqual(s.validateCart(),'')});
test('WhatsApp opens draft only with valid user data, cart preserved',async()=>{const {state:s,opened,ctx}=app('store',raw);ctx.fetch=async()=>({ok:true,json:async()=>s.products});let p=s.products[0];s.openProduct(p);s.selectedSize=p.sizes[0];s.addToCartFromModal();await s.placeOrder();assert.equal(opened.length,0);s.checkout={name:'QA',phone:'01012345678',city:'Luxor',address:'Synthetic test',notes:''};await s.placeOrder();assert.equal(opened.length,1);assert.equal(new URL(opened[0][0]).hostname,'wa.me');assert.ok(s.orderReady);assert.equal(s.cartCount,1)});
test('admin adds draft hidden; numeric stock and blank sizes preserved',()=>{const {state:s}=app('adminApp',admin);s.openAddModal();s.editModal.product.name='QA';s.editModal.product.image='products/product-57.jpg';s.editModal.product.stock='0';s.editModal.sizesInput='';s.saveProductModal();assert.equal(s.products[0].stock,0);assert.equal(s.products[0].hidden,true);assert.equal(s.products[0].sizes.length,0);assert.equal(s.hasUnsavedChanges,true)});
test('catalog not saved when no successful server load',async()=>{const {state:s}=app('adminApp',admin);await s.saveProducts();assert.equal(s.saving,false);assert.equal(s.toast.type,'error')});
test('real local API: authorization, revisions, stock validation, hidden records, cross-origin denial, upload, logout',async()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'tasbeha-qa-'));
  for(const n of ['lib','products'])fs.cpSync(path.join(root,n),path.join(tmp,n),{recursive:true});
  for(const n of ['products.json','index.html','serve.cjs'])fs.copyFileSync(path.join(root,n),path.join(tmp,n));
  fs.mkdirSync(path.join(tmp,'dist'));fs.copyFileSync(path.join(root,'index.html'),path.join(tmp,'dist','index.html'));
  const testDraftId='a'.repeat(64);const draftFolder=path.join(tmp,'data','supplier-drafts');fs.mkdirSync(draftFolder,{recursive:true});const testPhotoDir=path.join(tmp,'supplier-test-photos');fs.mkdirSync(testPhotoDir);const testPhoto=fs.readFileSync(path.join(tmp,'products',fs.readdirSync(path.join(tmp,'products')).find(f=>f.endsWith('.jpg'))));fs.writeFileSync(path.join(testPhotoDir,'test-photo.jpg'),testPhoto);process.env.SUPPLIER_PHOTO_DIR=testPhotoDir;fs.writeFileSync(path.join(draftFolder,'catalog.json'),JSON.stringify([{id:testDraftId,file:'test-photo.jpg',supplier:'QA Supplier',group:'S99',model:'QA',color:'blue',source:'https://example.com/',ai:'unconfirmed',status:'draft'}]));
  const pass=crypto.randomBytes(18).toString('hex');process.env.ADMIN_PASSWORD=pass;process.env.ADMIN_SESSION_SECRET=crypto.randomBytes(32).toString('hex');
  const srv=require(path.join(tmp,'serve.cjs')).server();await new Promise(r=>srv.listen(0,'127.0.0.1',r));
  const origin='http://127.0.0.1:'+srv.address().port;
  let cookie='';function req(endpoint,method='GET',body,options={}){return fetch(origin+endpoint,{method,headers:{...(cookie?{Cookie:cookie}:{}),...(body?{'Content-Type':'application/json'}:{}),...options},...(body?{body:JSON.stringify(body)}:{})});}
  try{
    let page=await fetch(origin+'/p/1');assert.equal(page.status,200);assert.ok((await page.text()).includes('application/ld+json'));
    let sitemap=await fetch(origin+'/sitemap.xml');assert.equal(sitemap.status,200);assert.ok((await sitemap.text()).includes('/p/1'));
    let r=await req('/api/admin/products','POST',{products:[]});assert.equal(r.status,401);
    r=await req('/api/admin/orders');assert.equal(r.status,401);
    r=await req('/api/admin/supplier-drafts');assert.equal(r.status,401);
    r=await req('/api/admin/supplier-drafts/photo/'+testDraftId);assert.equal(r.status,401);
    r=await req('/api/admin/login','POST',{password:'wrong'});assert.equal(r.status,401);
    r=await req('/api/admin/login','POST',{password:pass});assert.equal(r.status,200);const d=await r.json();assert.equal(d.token,undefined);cookie=r.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');assert.ok(cookie.includes('tasbeha_session='));
    r=await req('/api/admin/supplier-drafts');assert.equal(r.status,200);const supplierDrafts=await r.json();assert.equal(supplierDrafts.length,1);assert.equal(supplierDrafts[0].ready,false);assert.equal(supplierDrafts[0].review.price,null);
    r=await req('/api/admin/supplier-drafts/photo/'+testDraftId);assert.equal(r.status,200);assert.deepEqual(Buffer.from(await r.arrayBuffer()),testPhoto);
    r=await req('/api/admin/supplier-drafts/photo/invalid');assert.equal(r.status,404);
    r=await req('/api/admin/supplier-drafts','PATCH',{id:testDraftId,review:{price:500,stock:4,sizes:'M',permission:false,match:true,stockConfirmed:true}});assert.equal(r.status,200);assert.equal((await r.json()).ready,false);
    r=await req('/api/admin/supplier-drafts','PATCH',{id:testDraftId,review:{price:500,stock:4,sizes:'M',permission:true,match:true,stockConfirmed:true}});assert.equal(r.status,200);assert.equal((await r.json()).ready,true);
    r=await req('/api/admin/supplier-drafts');assert.equal((await r.json())[0].ready,true);
    const privatePath=await fetch(origin+'/data/supplier-drafts/catalog.json');assert.equal(privatePath.status,404);
    r=await req('/api/admin/check-session');assert.equal(r.status,200);
    r=await req('/api/products');let rev=r.headers.get('X-Catalog-Revision');let products=await r.json();assert.equal(products.length,40);assert.ok(rev);
    let fixture=structuredClone(products);fixture[0].stock=3;fixture[1].hidden=true;
    r=await req('/api/admin/products','POST',{products:fixture,revision:'invalid'});assert.equal(r.status,409);
    const bad=structuredClone(fixture);bad[0].stock=-1;r=await req('/api/admin/products','POST',{products:bad,revision:rev});assert.equal(r.status,400);
    const dup=structuredClone(fixture);dup[1].id=dup[0].id;r=await req('/api/admin/products','POST',{products:dup,revision:rev});assert.equal(r.status,400);
    r=await req('/api/admin/products','POST',{products:fixture,revision:rev},{Origin:'https://unrelated.example'});assert.equal(r.status,403);
    r=await req('/api/admin/products','POST',{products:fixture,revision:rev},{Origin:origin});assert.equal(r.status,200);const result=await r.json();assert.ok(result.revision&&rev!==result.revision);
    r=await req('/api/admin/products','POST',{products,revision:rev});assert.equal(r.status,409);
    r=await req('/api/products');const saved=await r.json();assert.equal(saved[0].stock,3);assert.equal(saved[1].hidden,true);
    const pub=await fetch(origin+'/api/products');assert.equal((await pub.json()).length,39);
    r=await req('/api/upload-image','POST',{data:Buffer.from('not image').toString('base64'),filename:'qa.jpg'});assert.equal(r.status,400);
    const img=fs.readFileSync(path.join(tmp,fixture[0].image));r=await req('/api/upload-image','POST',{data:img.toString('base64'),filename:'qa.jpg'});assert.equal(r.status,200);const uploaded=await r.json();assert.ok(fs.existsSync(path.join(tmp,uploaded.imagePath)));
    r=await req('/api/admin/orders');assert.equal(r.status,200);assert.equal((await r.json()).length,0);
    r=await req('/api/admin/orders','POST',{ref:'QA-001',items:'Test product size M',total:-1});assert.equal(r.status,400);
    r=await req('/api/admin/orders','POST',{ref:'QA-001',items:'Test product size M',total:950.25});assert.equal(r.status,201);const order=await r.json();assert.equal(order.total,950.25);assert.equal(order.status,'confirmed');
    r=await req('/api/admin/orders','POST',{ref:'QA-001',items:'Test duplicate',total:10});assert.equal(r.status,409);
    r=await req('/api/admin/orders','PATCH',{id:order.id,expected:'confirmed',next:'delivered'});assert.equal(r.status,400);
    r=await req('/api/admin/orders','PATCH',{id:order.id,expected:'confirmed',next:'preparing'});assert.equal(r.status,200);
    r=await req('/api/admin/orders','PATCH',{id:order.id,expected:'confirmed',next:'cancelled'});assert.equal(r.status,409);
    r=await req('/api/admin/orders','PATCH',{id:order.id,expected:'preparing',next:'shipped'});assert.equal(r.status,200);
    r=await req('/api/admin/orders','PATCH',{id:order.id,expected:'shipped',next:'delivered'});assert.equal(r.status,200);
    r=await req('/api/admin/orders');assert.equal((await r.json())[0].status,'delivered');
    r=await fetch(origin+'/data/orders.sqlite');assert.equal(r.status,404);
    r=await req('/api/admin/sync','POST',{});assert.equal(r.status,410);
    r=await req('/api/admin/logout','POST',{});assert.equal(r.status,200);
    r=await req('/api/admin/check-session');assert.equal(r.status,401);
    console.log('API assertions passed: protected mutation, invalid login, cookies only, revisions, reject invalid stock, duplicate IDs, cross-origin, persistence, hidden products, upload type, logout.');
  }finally{await new Promise(r=>srv.close(r));/* Retain QA fixture in OS temp; no real data changed. */}
});

test('multi-word Arabic search, Arabic product ID and budget filters',()=>{const {state:s}=app('store',raw);s.searchQuery='كروشيه ورد';assert.ok(s.filteredProducts.length>0);assert.ok(s.filteredProducts.every(p=>s.normalizeSearch([p.name,p.description,p.category_ar].join(' ')).includes('كروشيه')&&s.normalizeSearch([p.name,p.description,p.category_ar].join(' ')).includes('ورد')));s.searchQuery='٠١';assert.equal(s.filteredProducts.length,1);assert.equal(s.filteredProducts[0].id,1);s.searchQuery='';s.maxPrice='500';assert.ok(s.filteredProducts.length>0);assert.ok(s.filteredProducts.every(p=>p.price<=500));s.resetFilters();assert.equal(s.filteredProducts.length,40)});
test('confirmed inventory never confused with unknown or stale snapshot',()=>{const {state:s}=app('store',raw);s.products[0].stock=2;s.products[1].stock=0;s.products[2].stock=null;s.stockFilter='confirmed';assert.ok(s.filteredProducts.some(p=>p.id===s.products[0].id));assert.ok(s.filteredProducts.every(p=>p.stock>0));s.catalogSource='snapshot';assert.equal(s.filteredProducts.length,0);s.stockFilter='inquiry';assert.ok(s.filteredProducts.some(p=>p.id===s.products[2].id));assert.equal(s.availabilityText(s.products[0]),'التوفر عند التأكيد على واتساب');s.catalogSource='live';s.stockFilter='unavailable';assert.ok(s.filteredProducts.some(p=>p.id===s.products[1].id))});
test('cart updates stale prices only when user accepts, blocks unavailable checkout',async()=>{const {state:s,ctx}=app('store',raw);ctx.fetch=async()=>({ok:true,json:async()=>s.products});const p=s.products[0];s.openProduct(p);s.selectedSize=p.sizes[0];s.addToCartFromModal();p.price+=25;assert.equal(s.cartPriceChanged,true);s.cartOpen=true;await s.startCheckout();assert.equal(s.checkoutOpen,false);assert.ok(s.cartNotice);s.acceptCurrentPrices();assert.equal(s.cart[0].price,p.price);assert.equal(s.cartPriceChanged,false);await s.startCheckout();assert.equal(s.checkoutOpen,true);s.checkoutOpen=false;p.stock=0;await s.startCheckout();assert.equal(s.checkoutOpen,false);assert.ok(s.cartNotice)});

test('checkout re-fetches live prices before opening a WhatsApp draft',async()=>{const {state:s,ctx,opened}=app('store',raw);const p=s.products[0];s.openProduct(p);s.selectedSize=p.sizes[0];s.addToCartFromModal();s.checkout={name:'QA',phone:'01012345678',city:'Luxor',address:'Synthetic QA',notes:''};const refreshed=structuredClone(s.products);refreshed[0].price+=50;ctx.fetch=async()=>({ok:true,json:async()=>refreshed});await s.placeOrder();assert.equal(opened.length,0);assert.equal(s.cartPriceChanged,true);s.acceptCurrentPrices();await s.placeOrder();assert.equal(opened.length,1);ctx.fetch=async()=>{throw Error('offline')};await s.placeOrder();assert.equal(opened.length,1);assert.equal(s.catalogSource,'snapshot')});

test('curated craft and gifts collection counts are based on visible catalog only',()=>{const {state:s}=app('store',raw);for(const collection of s.curatedCollections){assert.ok(collection.count>0);s.selectCollection(collection.id);assert.equal(s.filteredProducts.length,collection.count);assert.ok(s.filteredProducts.every(p=>s.collectionMatches(p,collection.id)))}s.selectCollection('gifts');assert.ok(s.filteredProducts.every(p=>p.price<=500&&['scarves','accessories'].includes(p.category)));s.products.find(p=>p.id===25).hidden=true;assert.ok(!s.filteredProducts.some(p=>p.id===25));s.filterCategory('dresses');assert.equal(s.activeCollection,'');assert.ok(s.filteredProducts.every(p=>p.category==='dresses'));s.resetFilters();assert.equal(s.filteredProducts.length,39)});
test('recently viewed IDs are bounded, unique, local and hidden products are excluded',()=>{const {state:s,storage}=app('store',raw);for(const p of s.products.slice(0,10))s.openProduct(p);assert.equal(s.recentIds.length,8);s.openProduct(s.products[6]);assert.equal(s.recentIds[0],7);assert.equal(new Set(s.recentIds).size,8);assert.deepEqual(JSON.parse(storage.get('tasbeha_recent')),Array.from(s.recentIds));s.products[6].hidden=true;assert.ok(!s.recentProducts.some(p=>p.id===7));s.clearRecent();assert.equal(s.recentProducts.length,0);assert.equal(storage.has('tasbeha_recent'),false)});
