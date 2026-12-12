import { build } from 'esbuild';
const result = await build({
 entryPoints:['server/cloudflare.ts'], outfile:'infra/cloudflare/.build/worker.mjs',
 bundle:true, format:'esm', platform:'neutral', target:'es2022', external:['node:*'],
 minify:true, sourcemap:false, metafile:true,
});
const inputs=Object.keys(result.metafile.inputs);
if (inputs.some(path=>path.includes('@aws-sdk') || /server\/(lambda|guard-store)\.ts$/.test(path))) {
 throw new Error('AWS module entered the Cloudflare bundle');
}
console.log('Cloudflare Worker packaged without AWS modules or source maps.');
