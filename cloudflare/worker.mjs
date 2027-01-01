import seed from '../products.json' with {type:'json'};
import {SECURITY,fail,json,respondError,requireOrigin} from './http.mjs';
import {auth} from './auth.mjs';
import {catalog,getProducts,saveProducts,uploadImage,getImage} from './catalog.mjs';
import {orders} from './orders.mjs';
import {productPage,sitemap} from './render.mjs';

function siteOrigin(url,env){
  if(!env.SITE_ORIGIN)return url.origin;
  let value;try{value=new URL(env.SITE_ORIGIN);}catch{fail(503,'Site origin is not configured');}
  if(value.protocol!=='https:'||value.username||value.password||value.pathname!=='/'||value.search||value.hash)fail(503,'Invalid site origin');
  return value.origin;
}
function document(content,type,head=false,preview=false){
  return new Response(head?null:content,{headers:{...SECURITY,'Content-Type':type,'Cache-Control':'no-cache',...(preview?{'X-Robots-Tag':'noindex, nofollow'}:{})}});
}
export default {
  async fetch(request,env){
    const url=new URL(request.url), path=url.pathname, method=request.method;
    try{
      if(path==='/'||path==='/index.html'){
        if(method!=='GET'&&method!=='HEAD')fail(405,'Method not allowed');
        if(path==='/index.html')return Response.redirect(new URL('/',url).toString(),301);
        const asset=await env.ASSETS.fetch(new Request(new URL('/',url)));
        if(!asset.ok)return asset;
        const html=(await asset.text()).replaceAll('https://tasbeha.vercel.app',siteOrigin(url,env));
        return document(html,'text/html; charset=utf-8',method==='HEAD',env.PREVIEW_MODE==='1');
      }
      if(path==='/robots.txt'){
        const body=env.PREVIEW_MODE==='1'?'User-agent: *\nDisallow: /\n':'User-agent: *\nDisallow: /admin\nDisallow: /tasbeha-admin\nDisallow: /api/admin/\nSitemap: '+siteOrigin(url,env)+'/sitemap.xml\n';
        return document(body,'text/plain; charset=utf-8',method==='HEAD');
      }
      if(path.startsWith('/api/')){
        requireOrigin(request);
        const authResponse=await auth(request,env,path);if(authResponse)return authResponse;
        if(path==='/api/products'&&method==='GET')return await getProducts(request,env,seed);
        if(path==='/api/admin/products'&&method==='POST')return await saveProducts(request,env,seed);
        if(path==='/api/admin/orders')return await orders(request,env);
        if(path==='/api/upload-image'&&method==='POST')return await uploadImage(request,env);
        if(path.startsWith('/api/catalog-image/')&&method==='GET')return await getImage(request,env,seed,path.slice('/api/catalog-image/'.length));
        return json({error:'Not found'},404);
      }
      if(path==='/products.json'){
        if(method!=='GET'&&method!=='HEAD')fail(405,'Method not allowed');
        const c=await catalog(env,seed);return method==='HEAD'?new Response(null,{status:200}):json(c.products.filter(p=>!p.hidden));
      }
      const match=/^\/p\/(\d+)\/?$/.exec(path);
      if(match||path==='/sitemap.xml'){
        if(method!=='GET'&&method!=='HEAD')fail(405,'Method not allowed');
        const c=await catalog(env,seed);
        if(match){
          const p=c.products.find(x=>x.id===Number(match[1])&&!x.hidden);
          if(!p)fail(404,'Product not found');
          return document(productPage(p,siteOrigin(url,env)),'text/html; charset=utf-8',method==='HEAD',env.PREVIEW_MODE==='1');
        }
        return document(sitemap(c.products,siteOrigin(url,env)),'application/xml; charset=utf-8',method==='HEAD',env.PREVIEW_MODE==='1');
      }
      if(path==='/tasbeha-admin')return Response.redirect(new URL('/admin',url).toString(),302);
      return await env.ASSETS.fetch(request);
    }catch(e){return respondError(e);}
  }
};
