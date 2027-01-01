const http=require('node:http'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
if(!process.env.ADMIN_SESSION_SECRET)process.env.ADMIN_SESSION_SECRET=crypto.randomBytes(32).toString('hex');
const {handleApiRequest}=require('./lib/backend');
const root=__dirname,dist=path.join(root,'dist');const types={'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.jpg':'image/jpeg','.jpeg':'image/jpeg','.png':'image/png','.webp':'image/webp','.json':'application/json','.xml':'application/xml','.txt':'text/plain; charset=utf-8'};
function server(){return http.createServer(async(req,res)=>{
try{const url=new URL(req.url,'http://127.0.0.1');const pn=url.pathname;
if(/^\/p\/\d+\/?$/.test(pn))return await handleApiRequest(req,res,"/api/product-page/"+pn.split("/")[2]);
if(pn==="/sitemap.xml")return await handleApiRequest(req,res,"/api/sitemap");
if(pn.startsWith('/api/'))return await handleApiRequest(req,res,pn);
if(req.method!=='GET'&&req.method!=='HEAD'){res.writeHead(405);return res.end();}
let f;if(pn==='/'||pn==='/index.html')f=path.join(dist,'index.html');else if(['/admin','/admin.html','/tasbeha-admin'].includes(pn))f=path.join(dist,'admin.html');else if(/^\/products\/[\w-]+\.(?:jpe?g|png|webp)$/i.test(pn))f=path.join(root,pn.slice(1));else if(/^\/p\/\d+\/?$/.test(pn)){const id=Number(pn.split('/')[2]);const catalog=JSON.parse(fs.readFileSync(path.join(root,'products.json'),'utf8'));if(!catalog.some(p=>p.id===id&&!p.hidden)){res.writeHead(404);return res.end('Product not found')}f=path.join(dist,'p',id+'.html');}else if(/^\/(?:assets\/[\w.-]+|logo(?:-wide)?\.(?:jpg|png)|products\.json|robots\.txt|sitemap\.xml)$/.test(pn))f=path.join(dist,pn.slice(1));else{res.writeHead(404);return res.end('Not found')}
if(!fs.existsSync(f)){res.writeHead(404);return res.end('Not found')}
res.setHeader('Content-Type',types[path.extname(f)]||'application/octet-stream');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Cache-Control','no-store');res.setHeader('X-Frame-Options','DENY');if(pn.includes('admin'))res.setHeader('X-Robots-Tag','noindex, nofollow');
if(req.method==='HEAD')return res.end();fs.createReadStream(f).pipe(res);
}catch(e){if(!res.headersSent)res.writeHead(500);res.end('Server error')}
});}
if(require.main===module)server().listen(Number(process.env.PORT||4182),'127.0.0.1',()=>console.log('Local preview: http://127.0.0.1:'+(process.env.PORT||4182)));
module.exports={server};
