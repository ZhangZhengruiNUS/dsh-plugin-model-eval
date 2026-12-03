import { build } from 'esbuild';
import {mkdir, writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {projectRoot, publicDistribution} from './distribution.mjs';

export async function buildPlugin({distribution = publicDistribution, outDir = resolve(projectRoot, 'lib'), calibration = false} = {}) {
  const {packageName, apiPrefix, dataDirectory, dataOwner, preferencePrefix} = distribution;
  const define = {__MODEL_EVAL_DISTRIBUTION__: JSON.stringify({packageName, apiPrefix, dataDirectory, dataOwner, preferencePrefix})};
  await mkdir(outDir, {recursive:true});
  await build({
    absWorkingDir: projectRoot, entryPoints: ['src/index.ts'], outfile: resolve(outDir, 'index.js'),
    bundle: true, format: 'esm', platform: 'node', target: 'node24',
    define: {...define, __ESTIMATION_CALIBRATION__: String(calibration)},
  });
  const client = await build({
    absWorkingDir: projectRoot, entryPoints: ['src/client/index.tsx'], bundle: true, format: 'cjs', platform: 'browser',
    target: 'es2022', external: ['react','react-dom'], write: false, loader: {'.css':'text'}, define,
  });
  await writeFile(resolve(outDir, 'client.js'), `window.__ModuleLoader__.load({id:${JSON.stringify(packageName)},factory(require){
const module={exports:{}};const exports=module.exports;
${client.outputFiles[0].text}
return module.exports;
}});\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildPlugin({calibration: process.env.MODEL_EVAL_BUILD_CALIBRATION === '1'});
}
