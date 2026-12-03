// Pack one channel distribution of the plugin: build into isolated staging under
// .local/, copy only the manifest-declared assets, run `npm pack --ignore-scripts`
// through the npm CLI that launched us, verify the archive against the same
// distribution, and leave a uniquely named tarball plus receipt in .local/packages/.
// The repo root is only ever read; every write stays under .local/. No network,
// no publish, no install scripts.
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {dirname,isAbsolute,join,relative,resolve} from 'node:path';
import {loadDistribution,manifestFor,patchFor,projectRoot,readmeFor} from './distribution.mjs';
import {buildPlugin} from './build.mjs';
import {verifyPackage} from './verify-package.mjs';

const packagesDir=resolve(projectRoot,'.local/packages');
const stagingRoot=resolve(projectRoot,'.local/staging');
const npmCacheDir=resolve(projectRoot,'.local/npm-cache');
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const stamp=()=>new Date().toISOString().replace(/[-:]/g,'').replace(/\.\d+Z$/,'Z');
function fail(code,detail){throw new Error(detail===undefined?code:`${code}: ${detail}`);}

function verifyBundleInventory(libDir,manifest){
  const exported=Object.values(manifest.exports??{});
  const expected=new Set(exported.filter(value=>typeof value==='string'&&value.startsWith('./lib/')).map(value=>value.slice('./lib/'.length)));
  if(expected.size<2)fail('CHANNEL_MANIFEST_LIB_EXPORTS');
  const built=readdirSync(libDir,{withFileTypes:true});
  if(built.length!==expected.size||built.some(entry=>!entry.isFile()||!entry.name.endsWith('.js')||!expected.has(entry.name)))
    fail('BUNDLE_INVENTORY',JSON.stringify({expected:[...expected].sort(),built:built.map(entry=>entry.name).sort()}));
}
const plainSegment=/^[^*?[\]!{}]*$/,starSegment=/^[^*?[\]!{}]*\*[^*?[\]!{}]*$/;
function copyChannelAssets(manifest,stagingDir){
  const patterns=manifest.files;
  if(!Array.isArray(patterns)||!patterns.length)fail('CHANNEL_MANIFEST_FILES');
  for(const pattern of patterns){
    if(typeof pattern!=='string')fail('CHANNEL_MANIFEST_FILES',JSON.stringify(pattern));
    const segments=pattern.split('/');
    if(segments[0]==='lib')continue; // exact lib files come from the channel build only
    if(pattern==='README.md'||pattern==='cordis.patch.yml')continue; // generated from the distribution
    const stars=segments.filter(segment=>segment==='**').length;
    if(stars>1||(stars===1&&segments.at(-1)!=='**')||segments.some(segment=>!segment||segment==='..'||!(segment==='**'||plainSegment.test(segment)||starSegment.test(segment))))
      fail('UNSUPPORTED_FILES_PATTERN',pattern);
    const sources=[];
    collectAssetFiles(pattern,segments,projectRoot,sources);
    if(!sources.length)fail('PACK_ASSET_MISSING',pattern);
    for(const source of sources){
      const within=relative(projectRoot,source);
      if(!within||within.startsWith('..')||isAbsolute(within))fail('PACK_ASSET_OUTSIDE_ROOT',source);
      const destination=join(stagingDir,within);
      mkdirSync(dirname(destination),{recursive:true});
      copyFileSync(source,destination);
    }
  }
}
function collectAssetFiles(pattern,segments,directory,out){
  if(!segments.length)return;
  const [first,...rest]=segments;
  if(first==='**'){collectAllAssetFiles(pattern,directory,out);return;}
  let entries;
  try{entries=readdirSync(directory,{withFileTypes:true});}catch{fail('PACK_ASSET_MISSING',pattern);}
  const regexp=new RegExp('^'+first.replace(/[.+^${}()|[\]\\]/g,'\\$&').replace(/\*/g,'[^/]*')+'$');
  for(const entry of entries){
    if(!regexp.test(entry.name))continue;
    const path=join(directory,entry.name);
    if(entry.isSymbolicLink())fail('PACK_ASSET_SYMLINK',path);
    if(!rest.length){if(!entry.isFile())fail('PACK_ASSET_NOT_FILE',path);out.push(path);}
    else if(entry.isDirectory())collectAssetFiles(pattern,rest,path,out);
  }
}
function collectAllAssetFiles(pattern,directory,out){
  let entries;
  try{entries=readdirSync(directory,{withFileTypes:true});}catch{fail('PACK_ASSET_MISSING',pattern);}
  for(const entry of entries){
    const path=join(directory,entry.name);
    if(entry.isSymbolicLink())fail('PACK_ASSET_SYMLINK',path);
    if(entry.isDirectory())collectAllAssetFiles(pattern,path,out);
    else if(entry.isFile())out.push(path);
  }
}
function npmPack(stagingDir,outputDir){
  const npmCli=process.env.npm_execpath??join(dirname(process.execPath),'node_modules','npm','bin','npm-cli.js');
  if(!npmCli||!existsSync(npmCli))fail('NPM_CLI_NOT_FOUND',String(process.env.npm_execpath??'npm_execpath is not set; run via npm run pack:channel'));
  mkdirSync(npmCacheDir,{recursive:true});
  const result=spawnSync(process.execPath,[npmCli,'pack','--offline','--ignore-scripts','--json','--pack-destination',outputDir],{
    cwd:stagingDir,encoding:'utf8',stdio:['ignore','pipe','pipe'],
    env:{...process.env,npm_config_update_notifier:'false',npm_config_audit:'false',npm_config_fund:'false',npm_config_progress:'false',npm_config_cache:npmCacheDir},
  });
  if(result.error)fail('NPM_PACK_FAILED',result.error.message);
  if(result.status!==0)fail('NPM_PACK_FAILED',[result.stderr,result.stdout].map(part=>String(part).trim()).filter(Boolean).join('\n'));
  let packed;
  try{packed=JSON.parse(result.stdout)[0];}catch{fail('NPM_PACK_OUTPUT',String(result.stdout).slice(0,500));}
  if(!packed?.filename||!/^[a-z0-9][a-z0-9.-]*\.tgz$/.test(packed.filename)||!existsSync(join(outputDir,packed.filename)))fail('NPM_PACK_OUTPUT_MISSING',String(packed?.filename));
  return packed;
}
try{
  const cliArgs=process.argv.slice(2).filter(arg=>arg!=='--');
  if(cliArgs.length>1||cliArgs.some(arg=>arg.startsWith('-')))fail('PACK_USAGE','npm run pack:channel [-- .local/channels/<profile>.json]');
  const profilePath=cliArgs[0];
  if(profilePath!==undefined&&!existsSync(resolve(projectRoot,profilePath)))fail('CHANNEL_PROFILE_NOT_FOUND',profilePath);
  const sourcePackage=JSON.parse(readFileSync(resolve(projectRoot,'package.json'),'utf8'));
  const distribution=await loadDistribution(profilePath);
  const manifest=manifestFor(sourcePackage,distribution);
  mkdirSync(packagesDir,{recursive:true});
  mkdirSync(stagingRoot,{recursive:true});
  const stagingDir=mkdtempSync(join(stagingRoot,'pack-'));
  try{
    const libDir=join(stagingDir,'lib');
    await buildPlugin({distribution,outDir:libDir});
    verifyBundleInventory(libDir,manifest);
    writeFileSync(join(stagingDir,'package.json'),JSON.stringify(manifest,null,2)+'\n');
    writeFileSync(join(stagingDir,'README.md'),readmeFor(readFileSync(resolve(projectRoot,'README.md'),'utf8'),sourcePackage,distribution));
    writeFileSync(join(stagingDir,'cordis.patch.yml'),patchFor(distribution));
    copyChannelAssets(manifest,stagingDir);
    for(const [locale,title] of Object.entries(distribution.localeTitles??{})){
      const path=join(stagingDir,'locale',`${locale}.json`);
      const messages=JSON.parse(readFileSync(path,'utf8'));
      messages.meta.title=title;
      writeFileSync(path,JSON.stringify(messages,null,2)+'\n');
    }
    const outputDir=mkdtempSync(join(packagesDir,`${stamp()}-`));
    const packed=npmPack(stagingDir,outputDir);
    const tarballName=packed.filename;
    const tarballPath=join(outputDir,tarballName);
    let verification,verifyError;
    try{verification=(await verifyPackage(tarballPath,distribution)).report;}
    catch(error){verifyError=error;}
    const tarballBytes=readFileSync(tarballPath);
    const receiptPath=join(outputDir,`${tarballName.replace(/\.tgz$/,'')}.receipt.json`);
    writeFileSync(receiptPath,JSON.stringify({
      schemaVersion:1,
      status:verifyError?'verification-failed':'passed',
      createdAt:new Date().toISOString(),
      channel:profilePath===undefined?'public':'internal',
      profilePath:profilePath??null,
      distribution:{...distribution},
      package:{name:manifest.name,version:manifest.version,enginesDsh:manifest.engines?.dsh},
      tarball:{file:tarballName,bytes:tarballBytes.length,sha256:hash(tarballBytes)},
      npmPack:{filename:packed.filename,entryCount:packed.entryCount??null,size:packed.size??null,unpackedSize:packed.unpackedSize??null},
      node:process.versions.node,
      ...(verifyError?{error:verifyError.message??String(verifyError)}:{}),
      verification:verification??null,
    },null,2)+'\n');
    process.stdout.write([
      `channel: ${profilePath===undefined?'public':'internal'}`,
      `distribution: ${distribution.packageName} (${distribution.apiPrefix})`,
      `tarball: ${relative(projectRoot,tarballPath)}`,
      `sha256: ${hash(tarballBytes)}`,
      `files: ${verification?.files??packed.entryCount??'?'}`,
      `verification: ${verifyError?`FAILED (${verifyError.message??verifyError})`:'passed'}`,
      `receipt: ${relative(projectRoot,receiptPath)}`,
    ].join('\n')+'\n');
    if(verifyError)process.exitCode=1;
  }finally{rmSync(stagingDir,{recursive:true,force:true});}
}catch(error){process.stderr.write(`${error.message}\n`);process.exitCode=1;}
