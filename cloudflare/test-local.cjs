// Local-only end-to-end smoke test. Never connects to a Cloudflare account.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),net=require('node:net'),cp=require('node:child_process'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'..'),cli=path.join(root,'node_modules/wrangler/bin/wrangler.js');
const stateRoot=path.join(root,'.wrangler');fs.mkdirSync(stateRoot,{recursive:true});
const state=fs.mkdtempSync(path.join(stateRoot,'test-'));
const env={...process.env,CI:'true',WRANGLER_SEND_METRICS:'false',WRANGLER_HIDE_BANNER:'true'};
const token='a'.repeat(64),hash=crypto.createHash('sha256').update(token).digest('hex');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function port(){return new Promise((resolve,reject)=>{const s=net.createServer();s.on('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});}
let server,logs='',checks=0;
function check(condition,message){assert.ok(condition,message);checks++;}
async function main(){
  cp.execFileSync(process.execPath,[cli,'d1','migrations','apply','DB','--local','--persist-to',state],{cwd:root,env,stdio:'pipe',timeout:120000});
  const p=await port(),base='http://127.0.0.1:'+p;
  server=cp.spawn(process.execPath,[cli,'dev','--local','--ip','127.0.0.1','--port',String(p),'--persist-to',state,'--var','ADMIN_TOKEN_SHA256:'+hash,'--show-interactive-dev-session=false'],{cwd:root,env,stdio:['ignore','pipe','pipe']});
  for(const stream of [server.stdout,server.stderr])stream.on('data',d=>{logs=(logs+d.toString()).slice(-12000);});
  let ready=false;
  for(let i=0;i<180;i++){if(server.exitCode!==null)throw Error('Local Worker exited: '+logs);try{const r=await fetch(base+'/api/products');if(r.ok){ready=true;break;}}catch{}await sleep(500);}
  if(!ready)throw Error('Local Worker did not start: '+logs);
  let cookie='';
  async function req(route,method='GET',body,auth=false,origin=base){
    const headers={};if(method!=='GET'&&method!=='HEAD'&&origin!==null)headers.Origin=origin;
    if(body!==undefined)headers['Content-Type']='application/json';if(auth)headers.Cookie=cookie;
    return fetch(base+route,{method,headers,...(body===undefined?{}:{body:JSON.stringify(body)})});
  }
  for(const route of ['/','/admin','/tasbeha-admin'])check((await req(route)).ok,'page '+route);
  let r=await req('/api/products'),products=await r.json();check(Array.isArray(products)&&products.length>0,'public catalog');
  check(products.every(p=>!p.hidden),'no hidden products');
  check((await req('/p/'+products[0].id)).ok,'product page');
  check((await req('/sitemap.xml')).ok,'sitemap');
  check((await req('/p/999999')).status===404,'missing product');
  check((await req('/api/admin/orders')).status===401,'private orders');
  check((await req('/api/admin/products','POST',{products,revision:'x'})).status===401,'private writes');
  check((await req('/api/admin/login','POST',{password:token},false,'https://evil.example')).status===403,'cross origin');
  check((await req('/api/admin/login','POST',{password:token},false,null)).status===403,'missing origin');
  check((await req('/api/admin/login','POST',{password:'b'.repeat(64)})).status===401,'bad token');
  r=await req('/api/admin/login','POST',{password:token});check(r.status===200,'login');
  const set=r.headers.get('set-cookie')||'';cookie=set.split(';')[0];
  check(set.includes('HttpOnly')&&set.includes('Secure')&&set.includes('SameSite=Strict'),'cookie flags');
  check((await req('/api/admin/check-session','GET',undefined,true)).ok,'session');
  r=await req('/api/products','GET',undefined,true);let all=await r.json(),rev=r.headers.get('x-catalog-revision');
  check(Boolean(rev),'revision');
  all[0]={...all[0],name:'Local test product',stock:3};all[1]={...all[1],hidden:true};
  r=await req('/api/admin/products','POST',{products:all,revision:rev},true);check(r.ok,'save catalog');
  const next=(await r.json()).revision;
  check((await req('/api/admin/products','POST',{products:all,revision:rev},true)).status===409,'stale revision');
  r=await req('/api/products');const live=await r.json();check(live[0].name==='Local test product'&&!live.some(p=>p.id===all[1].id),'persist and hide');
  check((await req('/p/'+all[1].id)).status===404,'hidden page');
  check((await req('/api/admin/products','POST',{products:[{...all[0],stock:-1}],revision:next},true)).status===400,'stock validation');
  check((await req('/api/upload-image','POST',{data:'not-an-image'},true)).status===400,'bad image');
  const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aX0AAAAASUVORK5CYII=';
  r=await req('/api/upload-image','POST',{data:'data:image/png;base64,'+png},true);check(r.ok,'upload image');
  const image=(await r.json()).imagePath;
  check((await req('/'+image)).status===404,'unpublished image private');
  check((await req('/'+image,'GET',undefined,true)).ok,'admin image');
  all[0].image=image;
  r=await req('/api/admin/products','POST',{products:all,revision:next},true);check(r.ok,'publish image');
  r=await req('/'+image);check(r.ok&&r.headers.get('content-type')==='image/png','published image');
  const order={ref:'TEST-1',items:'Test item',total:125.50};
  r=await req('/api/admin/orders','POST',order,true);check(r.status===201,'create test order');const o=await r.json();
  check((await req('/api/admin/orders','POST',order,true)).status===409,'duplicate order');
  check((await req('/api/admin/orders','PATCH',{id:o.id,expected:'confirmed',next:'delivered'},true)).status===400,'invalid order transition');
  check((await req('/api/admin/orders','PATCH',{id:o.id,expected:'confirmed',next:'preparing'},true)).ok,'order transition');
  check((await req('/api/admin/orders','GET',undefined,true)).ok,'order list');
  check((await req('/api/admin/logout','POST',{},true)).ok,'logout');
  check((await req('/api/admin/check-session','GET',undefined,true)).status===401,'session revoked');
  for(let i=0;i<8;i++)check((await req('/api/admin/login','POST',{password:'b'.repeat(64)})).status===401,'failed login '+i);
  check((await req('/api/admin/login','POST',{password:'b'.repeat(64)})).status===429,'rate limit');
  console.log('Cloudflare local D1/Worker integration: '+checks+' checks passed');
}
main().catch(e=>{console.error(e.message);process.exitCode=1;}).finally(async()=>{
  if(server){server.kill();await sleep(1200);}
  const resolved=fs.realpathSync(state),allowed=fs.realpathSync(stateRoot);
  if(path.dirname(resolved)===allowed&&path.basename(resolved).startsWith('test-')){
    try{fs.rmSync(resolved,{recursive:true,force:true,maxRetries:3,retryDelay:500});}catch{}
  }
});
