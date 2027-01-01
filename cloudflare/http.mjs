export const SECURITY = {
  'X-Content-Type-Options':'nosniff', 'X-Frame-Options':'DENY',
  'Referrer-Policy':'strict-origin-when-cross-origin',
  'Permissions-Policy':'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy':"default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob:; connect-src 'self'; form-action 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'"
};
export class HttpError extends Error {
  constructor(status,message){super(message);this.status=status;}
}
export function fail(status,message){throw new HttpError(status,message);}
export function json(data,status=200,extra={}){
  return new Response(JSON.stringify(data),{status,headers:{...SECURITY,'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...extra}});
}
export function respondError(e){
  return e instanceof HttpError ? json({error:e.message},e.status) : json({error:'Service temporarily unavailable'},503);
}
export function requireOrigin(request){
  if(!['GET','HEAD'].includes(request.method)){
    const origin=request.headers.get('Origin');
    if(!origin || origin!==new URL(request.url).origin) fail(403,'Cross-origin request denied');
  }
}
export async function readJson(request,max=1500000){
  const declared=Number(request.headers.get('Content-Length')||0);
  if(declared>max) fail(413,'Payload too large');
  if(!request.body) fail(400,'JSON body required');
  const reader=request.body.getReader(), chunks=[];let size=0;
  while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;
    if(size>max){await reader.cancel();fail(413,'Payload too large');}chunks.push(value);}
  const out=new Uint8Array(size);let pos=0;for(const c of chunks){out.set(c,pos);pos+=c.length;}
  try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(out));}
  catch{fail(400,'Invalid JSON');}
}
export async function sha(value){
  const bytes=typeof value==='string'?new TextEncoder().encode(value):value;
  const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
  return Array.from(digest,b=>b.toString(16).padStart(2,'0')).join('');
}
export function randomHex(n=32){
  return Array.from(crypto.getRandomValues(new Uint8Array(n)),b=>b.toString(16).padStart(2,'0')).join('');
}
export function equalHex(a,b){
  if(typeof a!=='string'||typeof b!=='string'||a.length!==64||b.length!==64)return false;
  let diff=0;for(let i=0;i<64;i++)diff|=a.charCodeAt(i)^b.charCodeAt(i);return diff===0;
}
export function text(value,max){return String(value??'').replace(/[\x00-\x1f\x7f]/g,' ').trim().slice(0,max);}
export function db(env){if(!env.DB)fail(503,'Database is not configured');return env.DB;}
