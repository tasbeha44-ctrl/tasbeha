const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const root=path.resolve(__dirname,'..');
cp.execFileSync(process.execPath,[path.join(root,'build.cjs')],{cwd:root,stdio:'inherit',env:{...process.env,SITE_URL:'https://tasbeha.vercel.app'}});
cp.execFileSync(process.execPath,[path.join(__dirname,'compress-admin.cjs')],{cwd:root,stdio:'inherit'});
fs.copyFileSync(path.join(__dirname,'_headers'),path.join(root,'dist','_headers'));
