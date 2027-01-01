const fs=require('node:fs'),path=require('node:path');
const base=path.resolve(__dirname,'..','data','supplier-drafts'),catalog=path.join(base,'catalog.json'),reviews=path.join(base,'reviews.json');
const photoDir=process.env.SUPPLIER_PHOTO_DIR||path.resolve(__dirname,'..','..','Tasbeha-Marketing','05-External-References-Not-For-Publishing');
function err(message,statusCode){return Object.assign(new Error(message),{statusCode})}
function rows(){return fs.existsSync(catalog)?JSON.parse(fs.readFileSync(catalog,'utf8')):[]}
function readReviews(){return fs.existsSync(reviews)?JSON.parse(fs.readFileSync(reviews,'utf8')):{}}
function numberOrNull(x,max,integer=false){if(x==null||x==='')return null;const n=Number(x);if(!Number.isFinite(n)||n<0||n>max||(integer&&!Number.isInteger(n)))throw err('Invalid numeric value',400);return n}
const defaults={cost:null,price:null,stock:null,sizes:'',permission:false,match:false,stockConfirmed:false};
function publicRow(r,review){const d={...defaults,...review};return {...r,photo:'/api/admin/supplier-drafts/photo/'+r.id,review:d,ready:d.price>0&&d.stock>0&&Boolean(d.sizes.trim())&&d.permission===true&&d.match===true&&d.stockConfirmed===true}}
function list(){const state=readReviews();return rows().map(r=>publicRow(r,state[r.id]))}
function update(id,d){const item=rows().find(r=>r.id===id);if(!item)throw err('Draft not found',404);if(!d||typeof d!=='object')throw err('Invalid review',400);const next={cost:numberOrNull(d.cost,1000000),price:numberOrNull(d.price,1000000),stock:numberOrNull(d.stock,100000,true),sizes:String(d.sizes||'').trim().slice(0,100),permission:d.permission===true,match:d.match===true,stockConfirmed:d.stockConfirmed===true,updatedAt:new Date().toISOString()};if(next.price!==null&&next.price<=0)throw err('Price must be greater than zero',400);const state=readReviews();state[item.id]=next;fs.mkdirSync(base,{recursive:true});const temp=reviews+'.tmp-'+process.pid;fs.writeFileSync(temp,JSON.stringify(state,null,2),'utf8');fs.renameSync(temp,reviews);return publicRow(item,next)}
function photo(id){if(!/^[0-9a-f]{64}$/.test(id))throw err('Invalid ID',404);const r=rows().find(x=>x.id===id);if(!r||!/^[-a-zA-Z0-9_]+\.jpg$/i.test(r.file))throw err('Not found',404);const full=path.resolve(photoDir,r.file);if(path.dirname(full)!==path.resolve(photoDir)||!fs.existsSync(full))throw err('Not found',404);return fs.readFileSync(full)}
module.exports={list,update,photo};
