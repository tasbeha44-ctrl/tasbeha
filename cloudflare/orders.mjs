import {db,fail,json,readJson,text} from './http.mjs';
import {admin} from './auth.mjs';
const transitions={confirmed:['preparing','cancelled'],preparing:['shipped','cancelled'],shipped:['delivered'],delivered:[],cancelled:[]};
function shape(row){return {...row,total:row.total_minor/100};}
export async function orders(request,env){
  await admin(request,env);
  if(request.method==='GET'){
    const data=await db(env).prepare('SELECT * FROM orders ORDER BY created_at DESC LIMIT 1000').all();
    return json(data.results.map(shape));
  }
  if(request.method==='POST'){
    const body=await readJson(request,10000);
    const ref=String(body?.ref||'').trim(),items=text(body?.items,400),value=Number(body?.total),minor=Math.round(value*100);
    if(!/^[a-zA-Z0-9_-]{1,40}$/.test(ref)||!items||!Number.isFinite(value)||minor<=0||minor>100000000||Math.abs(value*100-minor)>0.00001)fail(400,'Invalid order reference, items or total');
    const id=crypto.randomUUID(),now=new Date().toISOString();
    try{
      const row=await db(env).prepare("INSERT INTO orders(id,ref,items,total_minor,status,created_at,updated_at) VALUES(?,?,?,?,'confirmed',?,?) RETURNING *")
        .bind(id,ref,items,minor,now,now).first();
      return json(shape(row),201);
    }catch(e){if(/UNIQUE constraint failed: orders.ref/i.test(String(e)))fail(409,'Order reference already exists');throw e;}
  }
  if(request.method==='PATCH'){
    const body=await readJson(request,10000);
    if(typeof body?.id!=='string'||!/^[a-f0-9-]{36}$/i.test(body.id)||!Object.hasOwn(transitions,body.expected)||!transitions[body.expected].includes(body.next))fail(400,'Invalid order status transition');
    const row=await db(env).prepare('UPDATE orders SET status=?,updated_at=? WHERE id=? AND status=? RETURNING *')
      .bind(body.next,new Date().toISOString(),body.id,body.expected).first();
    if(!row)fail(409,'Order changed. Reload before updating.');
    return json(shape(row));
  }
  fail(405,'Method not allowed');
}
