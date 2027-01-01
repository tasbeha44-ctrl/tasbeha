import {db,fail,json,readJson,sha,text} from './http.mjs';
import {session,admin} from './auth.mjs';
const categories={"dresses":"فساتين مرسومة","abayas":"عبايات فنية","scarves":"إسكارفات مطرزة","accessories":"إكسسوارات وحقائب"};
const imagePattern=/^(?:products\/[a-zA-Z0-9_-]+\.(?:jpg|jpeg|png|webp)|api\/catalog-image\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:jpg|png|webp))$/i;
function product(raw,index){
  if(!raw||typeof raw!=='object'||Array.isArray(raw))fail(400,'Invalid product');
  const id=Number(raw.id), price=Number(raw.price), name=text(raw.name,180);
  if(!Number.isSafeInteger(id)||id<1||id>2147483647||!name||!Number.isFinite(price)||price<1||price>10000000)fail(400,'Invalid product name, ID or price at row '+(index+1));
  if(raw.stock!=null&&(!Number.isInteger(raw.stock)||raw.stock<0||raw.stock>100000))fail(400,'Invalid stock');
  if(!Object.hasOwn(categories,raw.category)||!imagePattern.test(String(raw.image||'')))fail(400,'Invalid category or image');
  return {id,name,category:raw.category,category_ar:categories[raw.category],price:Math.round(price),image:String(raw.image),
    ...(raw.badge?{badge:text(raw.badge,60)}:{}),isHandmade:raw.isHandmade!==false,description:text(raw.description,2000),
    sizes:Array.isArray(raw.sizes)?[...new Set(raw.sizes.map(s=>text(s,45)).filter(Boolean))].slice(0,30):[],
    stock:raw.stock==null?null:raw.stock,hidden:Boolean(raw.hidden)};
}
export async function catalog(env,seed){
  const row=await db(env).prepare('SELECT products,revision FROM catalog WHERE id=1').first();
  return row?{products:JSON.parse(row.products),revision:row.revision}:{products:seed,revision:await sha(JSON.stringify(seed))};
}
export async function getProducts(request,env,seed){
  const authenticated=Boolean(await session(request,env));
  const current=await catalog(env,seed);
  return json(authenticated?current.products:current.products.filter(p=>!p.hidden),200,
    authenticated?{'X-Catalog-Revision':current.revision}:{});
}
export async function saveProducts(request,env,seed){
  await admin(request,env);
  const body=await readJson(request);
  if(!body||!Array.isArray(body.products)||body.products.length>1000||typeof body.revision!=='string')fail(400,'Invalid catalog');
  const products=body.products.map(product), ids=new Set(products.map(p=>p.id));
  if(ids.size!==products.length)fail(400,'Duplicate product ID');
  const initial=await sha(JSON.stringify(seed)), revision=await sha(JSON.stringify(products));
  await db(env).prepare('INSERT OR IGNORE INTO catalog(id,products,revision,updated_at) VALUES(1,?,?,?)')
    .bind(JSON.stringify(seed),initial,Date.now()).run();
  const result=await db(env).prepare('UPDATE catalog SET products=?,revision=?,updated_at=? WHERE id=1 AND revision=?')
    .bind(JSON.stringify(products),revision,Date.now(),body.revision).run();
  if(!result.meta.changes)fail(409,'Catalog changed. Reload before saving.');
  return json({success:true,count:products.length,revision,synced:true});
}
function imageType(b){
  if(b.length>=12&&b[0]===0xff&&b[1]===0xd8&&b[2]===0xff)return ['jpg','image/jpeg'];
  if(b.length>=12&&b[0]===0x89&&b[1]===0x50&&b[2]===0x4e&&b[3]===0x47&&b[4]===0x0d&&b[5]===0x0a&&b[6]===0x1a&&b[7]===0x0a)return ['png','image/png'];
  if(b.length>=12&&String.fromCharCode(...b.slice(0,4))==='RIFF'&&String.fromCharCode(...b.slice(8,12))==='WEBP')return ['webp','image/webp'];
  return null;
}
export async function uploadImage(request,env){
  await admin(request,env);
  const body=await readJson(request), raw=typeof body?.data==='string'?body.data.replace(/^data:image\/(?:jpeg|png|webp);base64,/i,''):'';
  if(!raw||raw.length>1400000||!/^[A-Za-z0-9+/]+={0,2}$/.test(raw))fail(400,'Invalid image');
  let binary;try{binary=atob(raw);}catch{fail(400,'Invalid image');}
  if(binary.length>1000000)fail(413,'Please compress image below 1 MB');
  const bytes=new Uint8Array(binary.length);for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
  const type=imageType(bytes);if(!type)fail(400,'Only JPEG, PNG or WebP images are allowed');
  const filename=crypto.randomUUID()+'.'+type[0];
  await db(env).prepare('INSERT INTO images(filename,mime,content,created_at) VALUES(?,?,?,?)')
    .bind(filename,type[1],bytes.buffer,Date.now()).run();
  return json({success:true,imagePath:'api/catalog-image/'+filename});
}
export async function getImage(request,env,seed,filename){
  if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.(jpg|png|webp)$/i.test(filename))fail(404,'Image not found');
  const authenticated=Boolean(await session(request,env));
  const visible=(await catalog(env,seed)).products.some(p=>!p.hidden&&p.image==='api/catalog-image/'+filename);
  if(!authenticated&&!visible)fail(404,'Image not found');
  const row=await db(env).prepare('SELECT mime,content FROM images WHERE filename=?').bind(filename).first();
  if(!row)fail(404,'Image not found');
  const bytes=row.content instanceof ArrayBuffer?row.content:new Uint8Array(row.content).buffer;
  return new Response(bytes,{headers:{'Content-Type':row.mime,'X-Content-Type-Options':'nosniff','Cache-Control':visible?'public, max-age=60':'private, no-store'}});
}
