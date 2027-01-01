import {db,fail,json,readJson,sha,randomHex,equalHex} from './http.mjs';
const TTL=1800, COOKIE='__Host-tasbeha_session';
function token(request){
  const cookie=request.headers.get('Cookie')||'';
  const match=cookie.split(';').map(x=>x.trim()).find(x=>x.startsWith(COOKIE+'='));
  const value=match?.slice(COOKIE.length+1)||'';
  return /^[a-f0-9]{64}$/.test(value)?value:null;
}
function cookie(value,age){return COOKIE+'='+value+'; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age='+age;}
export async function session(request,env){
  const value=token(request);if(!value)return null;
  const row=await db(env).prepare('SELECT expires_at FROM sessions WHERE token_hash=? AND expires_at>?')
    .bind(await sha(value),Math.floor(Date.now()/1000)).first();
  return row||null;
}
export async function admin(request,env){if(!await session(request,env))fail(401,'Unauthorized');}
export async function auth(request,env,path){
  if(!path.startsWith('/api/admin/'))return null;
  if(path==='/api/admin/check-session'&&request.method==='GET'){
    const s=await session(request,env);
    return s?json({authenticated:true,remainingSeconds:Math.max(0,s.expires_at-Math.floor(Date.now()/1000))}):json({authenticated:false},401);
  }
  if(path==='/api/admin/logout'&&request.method==='POST'){
    const t=token(request);if(t)await db(env).prepare('DELETE FROM sessions WHERE token_hash=?').bind(await sha(t)).run();
    return json({success:true},200,{'Set-Cookie':cookie('',0)});
  }
  if(path!=='/api/admin/login')return null;
  if(request.method!=='POST')fail(405,'Method not allowed');
  const expected=String(env.ADMIN_TOKEN_SHA256||'').toLowerCase();
  if(!/^[a-f0-9]{64}$/.test(expected))fail(503,'Admin access is not configured');
  const body=await readJson(request,2048), now=Math.floor(Date.now()/1000);
  const ip=request.headers.get('CF-Connecting-IP')||'local';
  const key=await sha(ip);
  const limit=await db(env).prepare(
    'INSERT INTO login_limits(key,attempts,expires_at) VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET attempts=CASE WHEN expires_at<=? THEN 1 ELSE attempts+1 END, expires_at=CASE WHEN expires_at<=? THEN excluded.expires_at ELSE expires_at END RETURNING attempts,expires_at'
  ).bind(key,now+900,now,now).first();
  if(limit.attempts>8)return json({error:'Too many attempts',retryAfterSeconds:Math.max(1,limit.expires_at-now)},429,{'Retry-After':String(Math.max(1,limit.expires_at-now))});
  const password=body?.password;
  if(typeof password!=='string'||!/^[a-fA-F0-9]{64}$/.test(password)||!equalHex(await sha(password.toLowerCase()),expected))
    return json({error:'Invalid admin token',remainingAttempts:Math.max(0,8-limit.attempts)},401);
  const value=randomHex();
  await db(env).batch([
    db(env).prepare('DELETE FROM sessions WHERE expires_at<=?').bind(now),
    db(env).prepare('DELETE FROM login_limits WHERE expires_at<=? OR key=?').bind(now,key),
    db(env).prepare('INSERT INTO sessions(token_hash,expires_at) VALUES(?,?)').bind(await sha(value),now+TTL)
  ]);
  return json({success:true,expiresIn:TTL},200,{'Set-Cookie':cookie(value,TTL)});
}
