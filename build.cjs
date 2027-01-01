const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const root=__dirname,out=path.join(root,'dist'),assets=path.join(out,'assets');
if(path.resolve(out)!==path.join(path.resolve(root),'dist'))throw Error('Unsafe output path');
fs.rmSync(out,{recursive:true,force:true});fs.mkdirSync(assets,{recursive:true});
execFileSync(process.execPath,[require.resolve('tailwindcss/lib/cli.js'),'-c','tailwind.config.cjs','-i','styles.css','-o',path.join(assets,'store.css'),'--minify'],{cwd:root,stdio:'inherit'});
fs.copyFileSync(require.resolve('alpinejs/dist/cdn.min.js'),path.join(assets,'alpine.min.js'));
for(const f of ['index.html','admin.html','logo.jpg','logo.png','logo-wide.jpg'])fs.copyFileSync(path.join(root,f),path.join(out,f));
const products=JSON.parse(fs.readFileSync(path.join(root,'products.json'),'utf8'));
fs.writeFileSync(path.join(out,'products.json'),JSON.stringify(products.filter(p=>!p.hidden)));
fs.mkdirSync(path.join(out,'products'),{recursive:true});for(const f of fs.readdirSync(path.join(root,'products'))){if(/^[a-zA-Z0-9_-]+\.(?:jpe?g|png|webp)$/i.test(f))fs.copyFileSync(path.join(root,'products',f),path.join(out,'products',f))}
const {siteOrigin}=require('./lib/site-url');
const index=path.join(out,'index.html');fs.writeFileSync(index,fs.readFileSync(index,'utf8').replaceAll('https://tasbeha.vercel.app',siteOrigin()));
console.log('Built static storefront and dashboard:',products.length,'catalog rows');

require('./product-pages.cjs').generate(out,products);
