const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const status=['confirmed','preparing','shipped','delivered','cancelled'];
const transitions={confirmed:['preparing','cancelled'],preparing:['shipped','cancelled'],shipped:['delivered'],delivered:[],cancelled:[]};
const schema="CREATE TABLE IF NOT EXISTS tasbeha_orders (id text PRIMARY KEY, ref text NOT NULL UNIQUE, items text NOT NULL,total_minor integer NOT NULL CHECK(total_minor > 0),status text NOT NULL CHECK(status IN ('confirmed','preparing','shipped','delivered','cancelled')),created_at text NOT NULL,updated_at text NOT NULL)";
const isCloud=Boolean(process.env.VERCEL||process.env.VERCEL_ENV);
let local,pool;
function err(message,statusCode){return Object.assign(new Error(message),{statusCode});}
function validate(data){if(!data||typeof data!=='object')throw err('Invalid order',400);const ref=String(data.ref||'').trim(),items=String(data.items||'').trim(),value=Number(data.total);const minor=Math.round(value*100);if(!/^[a-zA-Z0-9_-]{1,40}$/.test(ref)||!items||items.length>400||!Number.isFinite(value)||minor<=0||minor>100000000||Math.abs(value*100-minor)>0.00001)throw err('Invalid order reference, items or total',400);return{ref,items,total_minor:minor}}
async function query(sql,params=[]){
 if(isCloud){
   if(!process.env.ORDERS_DATABASE_URL||(process.env.VERCEL_ENV!=='production'&&process.env.ORDERS_ALLOW_PREVIEW!=='1'))throw err('Orders database not configured in this environment',503);
   if(!pool){const {Pool}=require('pg');pool=new Pool({connectionString:process.env.ORDERS_DATABASE_URL,max:1,connectionTimeoutMillis:3000,idleTimeoutMillis:10000});pool.on('error',()=>console.error('Orders database idle connection failed'));}
   return (await pool.query(sql,params)).rows;
 }
 if(!local){const {DatabaseSync}=require('node:sqlite');const folder=path.resolve(__dirname,'..','data');fs.mkdirSync(folder,{recursive:true});local=new DatabaseSync(path.join(folder,'orders.sqlite'));local.exec(schema);}
 const localSql=sql.replace(/\$\d+/g,'?');
 return local.prepare(localSql).all(...params);
}
function shape(row){return {...row,total:row.total_minor/100}}
async function list(){return (await query('SELECT * FROM tasbeha_orders ORDER BY created_at DESC LIMIT 1000')).map(shape)}
async function add(data){const item=validate(data),now=new Date().toISOString(),id=crypto.randomUUID();try{const rows=await query("INSERT INTO tasbeha_orders (id,ref,items,total_minor,status,created_at,updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *",[id,item.ref,item.items,item.total_minor,'confirmed',now,now]);return shape(rows[0]);}catch(e){if(e.code==='23505'||/UNIQUE constraint failed/i.test(e.message))throw err('Order reference already exists',409);throw e;}}
async function update(id,expected,next){if(!status.includes(expected)||!transitions[expected].includes(next)||typeof id!=='string'||!/^[-a-f0-9]{36}$/i.test(id))throw err('Invalid order status transition',400);const rows=await query('UPDATE tasbeha_orders SET status=$1,updated_at=$2 WHERE id=$3 AND status=$4 RETURNING *',[next,new Date().toISOString(),id,expected]);if(!rows.length)throw err('Order changed; reload',409);return shape(rows[0]);}
module.exports={list,add,update};
