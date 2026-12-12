// 从 GitHub 仓库检查并安装新版本。纯逻辑，不碰界面，方便单独测试。
// 流程：读仓库最新提交 → 找到与本插件同一 key 的 manifest → 比较版本号 →
// 只下载内容变了的文件并逐个核对 → 写入插件文件夹（manifest 最后写，失败则还原）。

// 更新仓库（公开）。换仓库或分支只改这一行。
export const REPO='https://github.com/lujunnanm/x-assistant/tree/main';

const API='https://api.github.com';
const RAW='https://raw.githubusercontent.com';
const MAX_BYTES=200*1024*1024;

const fail=(code,message)=>Object.assign(Error(message),{code});

export function parseRepo(input){
 let text=String(input||'').trim();
 if(!text)return null;
 text=text.replace(/^git@github\.com:/i,'').replace(/^(https?:\/\/)?(www\.)?github\.com\//i,'').replace(/[?#].*$/,'').replace(/\/+$/,'');
 const [owner,name,marker,...rest]=text.split('/');
 const repo=name?.replace(/\.git$/i,'');
 const ok=/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner||'')&&/^[A-Za-z0-9._-]{1,100}$/.test(repo||'')&&repo!=='.'&&repo!=='..';
 if(!ok||(marker&&(marker!=='tree'||!rest.length)))return null;
 return {owner,repo,branch:rest.join('/')};
}

export const versionOf=manifest=>String(manifest?.version_name||manifest?.version||'');

export function compareVersions(a,b){
 const parts=value=>String(value).match(/\d+/g)?.map(Number)||[0];
 const x=parts(a),y=parts(b);
 for(let i=0;i<Math.max(x.length,y.length);i++){const d=(x[i]||0)-(y[i]||0);if(d)return d>0?1:-1;}
 return 0;
}

export async function blobSha(bytes){
 const head=new TextEncoder().encode(`blob ${bytes.length}\0`);
 const joined=new Uint8Array(head.length+bytes.length);joined.set(head);joined.set(bytes,head.length);
 return [...new Uint8Array(await crypto.subtle.digest('SHA-1',joined))].map(b=>b.toString(16).padStart(2,'0')).join('');
}

// 仓库里允许写进插件文件夹的相对路径：不含 .. 与隐藏文件；以 _ 开头的名字 Chrome 会拒绝加载。
export function safePath(path){
 return !!path&&!path.includes('\\')&&path.split('/').every(part=>part&&!part.startsWith('.')&&!part.startsWith('_'));
}

function github(fetcher){
 return async function get(url,accept){
  let response;
  try{response=await fetcher(url,{headers:{accept},cache:'no-store'});}
  catch{throw fail('NETWORK','连不上 GitHub，请检查网络后重试');}
  if(response.ok)return response;
  if((response.status===403||response.status===429)&&response.headers.get('x-ratelimit-remaining')==='0'){
   const reset=Number(response.headers.get('x-ratelimit-reset'))*1000;
   const minutes=Number.isFinite(reset)&&reset>Date.now()?Math.ceil((reset-Date.now())/60000):60;
   throw fail('RATE_LIMIT',`GitHub 访问次数暂时用完（同一网络出口共用，开代理时更容易用完），约 ${minutes} 分钟后再试`);
  }
  if(response.status===404)throw fail('NOT_FOUND','找不到更新仓库，它需要是公开的');
  throw fail('GITHUB',`GitHub 返回错误 ${response.status}`);
 };
}

// 返回 {latest,current,newer,...}；newer 为真时可交给 download。
export async function checkRemote({repo=REPO,current,fetcher=(...args)=>fetch(...args)}){
 const target=parseRepo(repo);
 if(!target)throw fail('REPO','请填写仓库地址，例如 https://github.com/用户名/仓库名');
 const get=github(fetcher),base=`${API}/repos/${target.owner}/${target.repo}`;
 // 6.5: 先读仓库根目录的 manifest.json（raw 地址不占 API 次数）。没有新版本就直接返回，
 // 只有确实有新版本时才调用 API 列文件，避免平时检查把每小时 60 次额度用完。
 try{
  const response=await fetcher(`${RAW}/${target.owner}/${target.repo}/${encodeURIComponent(target.branch||'HEAD')}/manifest.json`,{cache:'no-store'});
  if(response.ok){
   const remote=JSON.parse((await response.text()).replace(/^\uFEFF/,''));
   if(remote?.key===current.key&&compareVersions(versionOf(remote),versionOf(current))<=0)
    return {current:versionOf(current),latest:versionOf(remote),newer:false};
  }
 }catch{}
 const commit=(await (await get(`${base}/commits/${encodeURIComponent(target.branch||'HEAD')}`,'application/vnd.github.sha')).text()).trim();
 if(!/^[0-9a-f]{40}$/.test(commit))throw fail('GITHUB','GitHub 返回的提交号无法识别');
 const listing=await (await get(`${base}/git/trees/${commit}?recursive=1`,'application/vnd.github+json')).json();
 if(listing.truncated)throw fail('TOO_LARGE','仓库文件太多，无法完整列出；请把插件单独放一个仓库');
 const blobs=listing.tree.filter(entry=>entry.type==='blob'&&entry.mode!=='120000');

 const read=async(entry,fullPath)=>{
  // 走 raw 地址按提交号下载，不占 API 次数。
  const response=await get(`${RAW}/${target.owner}/${target.repo}/${commit}/${fullPath.split('/').map(encodeURIComponent).join('/')}`,'*/*');
  const bytes=new Uint8Array(await response.arrayBuffer());
  if(await blobSha(bytes)!==entry.sha)throw fail('CORRUPT',`下载的文件不完整：${fullPath}`);
  return bytes;
 };

 const candidates=blobs.filter(e=>/(^|\/)manifest\.json$/.test(e.path)&&e.path.split('/').length<=3)
  .sort((a,b)=>a.path.split('/').length-b.path.split('/').length);
 let found=null;
 for(const entry of candidates.slice(0,8)){
  const bytes=await read(entry,entry.path);
  let manifest;try{manifest=JSON.parse(new TextDecoder().decode(bytes).replace(/^\uFEFF/,''));}catch{continue;}
  // key 决定扩展 ID。只认与本机相同的 key，换错仓库不会覆盖掉授权和数据。
  if(manifest.key!==current.key)continue;
  const root=entry.path.slice(0,-'manifest.json'.length);
  if(!found||compareVersions(versionOf(manifest),versionOf(found.manifest))>0)found={root,manifest,manifestBytes:bytes};
 }
 if(!found)throw fail('NOT_THIS_EXTENSION','仓库里没有找到灯神插件（manifest.json 的 key 要与本机一致）');

 const files=blobs.filter(e=>e.path.startsWith(found.root))
  .map(e=>({entry:e,path:e.path.slice(found.root.length)})).filter(f=>safePath(f.path));
 const latest=versionOf(found.manifest);
 return {current:versionOf(current),latest,newer:compareVersions(latest,versionOf(current))>0,commit,root:found.root,
  manifest:found.manifest,manifestBytes:found.manifestBytes,files,read};
}

async function locate(dir,path,create){
 const parts=path.split('/'),name=parts.pop();
 for(const part of parts)dir=await dir.getDirectoryHandle(part,{create});
 return {dir,name};
}
export async function readLocal(root,path){
 try{
  const {dir,name}=await locate(root,path,false);
  return new Uint8Array(await (await (await dir.getFileHandle(name)).getFile()).arrayBuffer());
 }catch(error){
  if(error.name==='NotFoundError'||error.name==='TypeMismatchError')return null;
  throw error;
 }
}
export async function writeLocal(root,path,bytes){
 const {dir,name}=await locate(root,path,true);
 const writable=await (await dir.getFileHandle(name,{create:true})).createWritable();
 try{await writable.write(bytes);await writable.close();}
 catch(error){await writable.abort?.().catch(()=>{});throw error;}
}
export async function removeLocal(root,path){
 const {dir,name}=await locate(root,path,false);await dir.removeEntry(name);
}

// 确认选中的就是 Chrome 正在加载的那个文件夹（不是备份副本）：写一个探针文件，再从扩展自身地址读回。
export async function isLoadedFolder(root,fetchOwn){
 const name=`update-probe-${crypto.randomUUID().slice(0,8)}.txt`,mark=crypto.randomUUID();
 await writeLocal(root,name,new TextEncoder().encode(mark));
 try{return (await fetchOwn(name))===mark;}
 catch{return false;}
 finally{await removeLocal(root,name).catch(()=>{});}
}

// 全部下载并核对完才返回，之后才允许动本机文件。
export async function download(release,root,{progress=()=>{},concurrency=6}={}){
 const changed=[];
 for(const file of release.files){
  const old=await readLocal(root,file.path);
  if(!old||await blobSha(old)!==file.entry.sha)changed.push({...file,old});
 }
 const total=changed.reduce((sum,f)=>sum+(f.entry.size||0),0);
 if(total>MAX_BYTES)throw fail('TOO_LARGE','更新内容超过 200 MB，已取消');
 let next=0,done=0;
 const worker=async()=>{
  while(next<changed.length){
   const file=changed[next++];
   file.bytes=file.path==='manifest.json'?release.manifestBytes:await release.read(file.entry,release.root+file.path);
   progress(++done,changed.length);
  }
 };
 await Promise.all(Array.from({length:Math.min(concurrency,changed.length)},worker));
 // 新版本声明要加载的关键文件必须齐全，避免装上一个打不开的版本。
 const names=new Set(release.files.map(f=>f.path)),m=release.manifest;
 const needed=[m.background?.service_worker,m.options_page,m.options_ui?.page,m.action?.default_popup,
  ...(m.content_scripts||[]).flatMap(s=>[...(s.js||[]),...(s.css||[])])].filter(Boolean);
 const missing=needed.map(p=>p.replace(/^\//,'')).find(p=>!names.has(p));
 if(missing)throw fail('INCOMPLETE',`仓库里缺少文件 ${missing}，没有安装`);
 return changed;
}

export async function install(changed,root){
 const ordered=[...changed].sort((a,b)=>(a.path==='manifest.json')-(b.path==='manifest.json'));
 const written=[];
 try{
  for(const file of ordered){written.push(file);await writeLocal(root,file.path,file.bytes);}
 }catch(error){
  let restored=true;
  for(const file of written.reverse()){
   try{if(file.old)await writeLocal(root,file.path,file.old);else await removeLocal(root,file.path);}
   catch(e){if(e.name!=='NotFoundError')restored=false;}
  }
  throw fail('WRITE',restored?`写入失败，已还原为原版本：${error.message}`:`写入失败且未能完全还原，请用安装包覆盖 extension 文件夹：${error.message}`);
 }
 return ordered.length;
}
