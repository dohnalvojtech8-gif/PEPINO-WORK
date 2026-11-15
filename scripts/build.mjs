import {mkdir,copyFile,cp,rm} from 'node:fs/promises';
import {build} from 'esbuild';
await rm('dist',{recursive:true,force:true});await mkdir('dist/src',{recursive:true});await copyFile('index.html','dist/index.html');await copyFile('src/style.css','dist/src/style.css');await cp('public','dist',{recursive:true});await build({entryPoints:['src/app.js'],outfile:'dist/src/app.js',bundle:true,minify:true,format:'esm',target:['es2022']});console.log('Built dist/');
