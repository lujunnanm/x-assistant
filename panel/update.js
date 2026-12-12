// 检查更新：只有「检查更新」和「立即更新」两个按钮。仓库固定在 update/core.mjs 里。
// 插件文件夹的写入授权存在扩展自己的 IndexedDB 里，网页读不到。
import {$,send,action} from './ui.js';
import {KEYS} from '../state.mjs';
import {checkRemote,download,install,isLoadedFolder,versionOf} from '../update/core.mjs';

const DONE_KEY='xAssistantUpdatedV1',SERVICE_KEY='xAssistantManagedServiceV1';
const manifest=chrome.runtime.getManifest();
let release=null;

function idb(mode,run){
 return new Promise((resolve,reject)=>{
  const open=indexedDB.open('xAssistantUpdateV1',1);
  open.onupgradeneeded=()=>open.result.createObjectStore('kv');
  open.onerror=()=>reject(open.error);
  open.onsuccess=()=>{
   const db=open.result,tx=db.transaction('kv',mode),request=run(tx.objectStore('kv'));
   tx.oncomplete=()=>{db.close();resolve(request.result);};
   tx.onerror=tx.onabort=()=>{db.close();reject(tx.error);};
  };
 });
}
const load=key=>idb('readonly',s=>s.get(key));
const save=(key,value)=>idb('readwrite',s=>value===undefined?s.delete(key):s.put(value,key));

function status(text,tone='info'){const box=$('update-status');box.textContent=text;box.dataset.tone=tone;}

async function check(){
 release=null;status('正在检查…');
 try{release=await checkRemote({current:manifest});}
 catch(error){status(error.message,'error');return;}
 if(!release.newer){status(`已是最新版本（${release.current}）`,'ok');return;}
 status(`发现新版本 ${release.latest}（当前 ${release.current}），点「立即更新」自动安装`,'warn');
}

const loaded=dir=>isLoadedFolder(dir,async name=>(await fetch(chrome.runtime.getURL(name),{cache:'no-store'})).text());

// 浏览器规定插件要写自己的文件夹，必须由人选一次并点允许；之后记住，不再询问文件夹。
// 6.5: 已授权时全程静默；授权过期只弹一个「允许」（选「每次访问时都允许」后不再弹）；
// 只有从没选过或文件夹搬过家，才弹选择窗口，并默认打开「下载」文件夹。
async function writableFolder(){
 const saved=await load('dir');
 if(saved){
  let permission=await saved.queryPermission({mode:'readwrite'});
  if(permission!=='granted'){
   status('请在浏览器提示里点「允许」，选「每次访问时都允许」以后就不再询问','warn');
   permission=await saved.requestPermission({mode:'readwrite'});
  }
  if(permission!=='granted')throw Error('没有写入权限，未做任何改动');
  try{if(await loaded(saved))return saved;}
  catch(error){if(error.name!=='NotFoundError')throw error;}
  await save('dir',undefined);
 }
 if(!window.showDirectoryPicker)throw Error('这个浏览器不支持写入文件夹，请手动下载新版覆盖');
 status('首次更新：请选择灯神正在使用的 extension 文件夹（一般在「下载」里），以后全自动','warn');
 let dir;
 try{dir=await window.showDirectoryPicker({id:'dengshen-extension',mode:'readwrite',startIn:'downloads'});}
 catch(error){
  if(error.name==='AbortError')return null;
  if(error.name==='SecurityError')throw Error('插件文件夹换过位置了，请再点一次「立即更新」重新选择');
  throw error;
 }
 if(!await loaded(dir))throw Error('选的不是正在使用的插件文件夹。路径见 chrome://extensions → 灯神「详情」→「来源」');
 await save('dir',dir);
 return dir;
}

const busyRuns=async()=>Object.values(await chrome.storage.local.get(Object.values(KEYS))).some(run=>run?.active);
async function stopModules(){
 const service=(await chrome.storage.local.get(SERVICE_KEY))[SERVICE_KEY];
 if(!service?.enabled&&!await busyRuns())return false;
 status('正在停止模块，等已提交的任务收尾…');
 await send('STOP_ALL',{reason:'update'});
 for(let i=0;i<90;i++){
  if(!await busyRuns())return true;
  await new Promise(resolve=>setTimeout(resolve,1000));
 }
 throw Error('还有任务没收尾，暂时没有安装。请稍后再点一次');
}

async function apply(){
 if(release&&!release.newer){status(`已是最新版本（${release.current}）`,'ok');return;}
 $('update-apply').disabled=true;
 try{
  const dir=await writableFolder();
  if(!dir){$('update-apply').disabled=false;status('没有选择文件夹，未做任何改动','warn');return;}
  if(!release?.newer){
   status('正在检查…');release=await checkRemote({current:manifest});
   if(!release.newer){$('update-apply').disabled=false;status(`已是最新版本（${release.current}）`,'ok');return;}
  }
  status('正在下载…');
  const changed=await download(release,dir,{progress:(done,total)=>status(`正在下载 ${done} / ${total}`)});
  // 6.5: 记下更新前的运行状态，重载后由后台自动恢复，不用手动重开。
  const service=(await chrome.storage.local.get(SERVICE_KEY))[SERVICE_KEY];
  const resume={enabled:service?.enabled===true,account:service?.account||null,
   workerTabs:Object.values(service?.workers||{}).map(worker=>worker?.tabId).filter(Number.isInteger)};
  const stopped=await stopModules();
  status('正在安装…');
  await install(changed,dir);
  await chrome.storage.local.set({[DONE_KEY]:{from:release.current,to:release.latest,stopped,resume,files:changed.length,at:Date.now()}});
  status('安装完成，正在自动重载…','ok');
  setTimeout(()=>chrome.runtime.reload(),600);
 }catch(error){$('update-apply').disabled=false;status(error.message,'error');}
}

async function showDone(){
 const done=(await chrome.storage.local.get(DONE_KEY))[DONE_KEY];
 if(!done)return false;
 if(versionOf(manifest)===done.to){
  const tail=done.resumed?'，已自动恢复运行':done.resumeError?`；自动恢复失败：${done.resumeError}，请在总览里手动开启`:done.stopped?'；更新前未在运行，保持关闭':'';
  status(`已更新到 ${done.to}，X 页面已自动刷新${tail}`,done.resumeError?'warn':'ok');
 }
 else status(`文件已写入，但当前仍是 ${versionOf(manifest)}。请到 chrome://extensions 点灯神的「重新加载」`,'error');
 await chrome.storage.local.remove(DONE_KEY);
 return true;
}

export function init(){
 $('update-check').onclick=action(check,'update');
 $('update-apply').onclick=action(apply,'update');
 // 6.5: 按钮常亮，点一下即可；打开页面时先在后台查一次版本。
 $('update-apply').disabled=false;
 showDone().then(done=>{if(!done)return check();}).catch(error=>status(error.message,'error'));
}
