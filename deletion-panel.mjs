import {applyFilters,postedAt} from './deletion-filter.mjs';
import {scanOwnTimeline} from './deletion-scan.mjs';
import {createDeletionBridge} from './deletion-bridge.mjs';
import {verifyOwnLinks} from './deletion-links.mjs';
import {runDeletionPlan} from './deletion-engine.mjs';
const $=id=>document.getElementById(id),pause=ms=>new Promise(r=>setTimeout(r,ms));
const PREVIEW='sacredDeletionPreviewV1',LEDGER='sacredDeletionLedgerV1:',FILTERS='sacredDeletionFiltersV1',VALID=/^\/[a-z0-9_]{1,15}$/;
const GAP_SECONDS=5;
const panelTab=await chrome.tabs.getCurrent();
let snapshot=null,worker=null,controller=null,busy=false,plan=null,bridge=null,lastReport=null,ledger={},shown=[];
const selected=new Set(),say=s=>{$('status').textContent=s;};
const logKey=o=>LEDGER+o;
const KIND={match:'交友',tag:'交友标签',review:'疑似交友'};
const fmt=n=>Number.isFinite(n)?n.toLocaleString('zh-CN'):'未显示';

async function ownTab(){
 if(worker!==null){try{const t=await chrome.tabs.get(worker);if(t.id===worker&&t.url?.startsWith('https://x.com/'))return worker;}catch{}worker=null;}
 worker=(await chrome.tabs.create({url:'https://x.com/home',active:false})).id;return worker;
}
async function actor(tab,signal){
 const until=Date.now()+24000;while(Date.now()<until){if(signal?.aborted)throw Error('已取消');let a;try{a=(await chrome.scripting.executeScript({target:{tabId:tab},func:()=>globalThis.XAssistantDeletionDOM?.account()}))[0]?.result;}catch{}
 if(typeof a==='string'&&VALID.test(a))return a;await pause(250);}throw Error('无法核对登录账号。请先在浏览器登录 X，再重新扫描。');
}

// ---- filters ----
const filterIds=['f-include','f-exclude','f-views','f-friend','f-dup','f-keep','f-loose'];
function filters(){
 return {include:$('f-include').value,exclude:$('f-exclude').value,maxViews:$('f-views').value.trim(),
  friend:$('f-friend').checked,duplicates:$('f-dup').checked,keep:$('f-keep').value,loose:$('f-loose').checked};
}
function loadFilters(saved){
 if(!saved||typeof saved!=='object')return;
 $('f-include').value=String(saved.include||'');$('f-exclude').value=String(saved.exclude||'');
 $('f-views').value=/^\d+$/.test(saved.maxViews||'')?saved.maxViews:'';
 $('f-friend').checked=saved.friend===true;$('f-dup').checked=saved.duplicates===true;$('f-loose').checked=saved.loose===true;
 if(['oldest','newest','views'].includes(saved.keep))$('f-keep').value=saved.keep;
}
const persistFilters=()=>chrome.storage.local.set({[FILTERS]:filters()}).catch(()=>{});

// ---- rendering ----
const live=()=>snapshot?snapshot.rows.filter(r=>ledger[r.id]?.status!=='deleted'):[];
function controls(v){
 busy=v;
 for(const k of ['scan','export-plan','verify-links','select-shown','unselect-shown','unselect-all','verify-unverified','filter-reset',...filterIds])$(k).disabled=v;
 for(const c of document.querySelectorAll('[data-post]'))c.disabled=v;
 $('stop').disabled=!v;
 if(!v)counts();
}
function rowView({row,kind,dup}){
 const box=document.createElement('div');box.className='delete-row';
 const line=document.createElement('label'),c=document.createElement('input');
 c.type='checkbox';c.dataset.post=row.id;c.checked=selected.has(row.id);c.disabled=busy;
 c.onchange=()=>{if(c.checked)selected.add(row.id);else selected.delete(row.id);counts();};
 const txt=document.createElement('span');txt.className='text';txt.textContent=row.text;line.append(c,txt);
 const meta=document.createElement('div');meta.className='meta';
 const at=postedAt(row.id),add=(text,cls)=>{const s=document.createElement('span');if(cls)s.className=cls;s.textContent=text;meta.append(s);};
 if(at)add(at.toLocaleString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}));
 add('曝光 '+fmt(row.views));
 if(KIND[kind])add(KIND[kind],'badge');
 if(dup)add(dup.keeper?'重复 '+dup.size+' 条 · 保留这条':'重复 '+dup.size+' 条',dup.keeper?'badge keep':'badge');
 const a=document.createElement('a');a.href='https://x.com'+snapshot.account+'/status/'+row.id;a.target='_blank';a.rel='noopener noreferrer';a.textContent='查看原帖';meta.append(a);
 box.append(line,meta);return box;
}
function render(){
 if(!snapshot){$('matched').replaceChildren();counts();return;}
 const {items}=applyFilters(live(),filters());shown=items;
 const frag=document.createDocumentFragment();for(const item of items)frag.append(rowView(item));
 $('matched').replaceChildren(frag);
 const un=snapshot.unverified.filter(r=>ledger[r.id]?.status!=='deleted');
 $('unverified-count').textContent=un.length;
 const list=document.createDocumentFragment();
 for(const r of un){const p=document.createElement('p');p.textContent=r.text||('帖子 '+r.id);list.append(p);}
 $('unverified').replaceChildren(list);
 counts();
}
function counts(){
 if(!snapshot){$('summary').textContent='';for(const k of ['prepare','select-shown','unselect-shown','unselect-all','export-plan','verify-unverified'])$(k).disabled=true;return;}
 for(const id of [...selected])if(ledger[id]?.status==='deleted'||!snapshot.rows.some(r=>r.id===id))selected.delete(id);
 const inView=shown.filter(x=>selected.has(x.row.id)).length;
 $('summary').textContent='@'+snapshot.account.slice(1)+' · 已核实原创 '+live().length+' 条 · 符合条件 '+shown.length+' 条 · 已勾选 '+selected.size+' 条'+
  (selected.size>inView?'（其中 '+(selected.size-inView)+' 条不在当前筛选结果里）':'')+' · '+snapshot.coverage;
 $('prepare').disabled=busy||!selected.size;
 $('select-shown').disabled=busy||!shown.length;$('unselect-shown').disabled=busy||!inView;$('unselect-all').disabled=busy||!selected.size;
 $('export-plan').disabled=busy;$('verify-unverified').disabled=busy||!snapshot.unverified.length;
}
async function readLedger(){
 if(!snapshot){ledger={};return;}
 const k=logKey(snapshot.account);ledger=(await chrome.storage.local.get(k))[k]?.records||{};
 const all=Object.values(ledger);
 $('status-ledger').textContent='本机删除记录：已确认删除 '+all.filter(v=>v.status==='deleted').length+' 条，结果待核对 '+all.filter(v=>v.status!=='deleted').length+' 条。';
}

for(const id of filterIds){$(id).addEventListener('input',()=>{render();persistFilters();});$(id).addEventListener('change',()=>{render();persistFilters();});}
$('filter-reset').onclick=()=>{loadFilters({});$('f-keep').value='oldest';render();persistFilters();};
$('select-shown').onclick=()=>{for(const x of shown)selected.add(x.row.id);render();};
$('unselect-shown').onclick=()=>{for(const x of shown)selected.delete(x.row.id);render();};
$('unselect-all').onclick=()=>{selected.clear();render();};

function exportJSON(){
 if(!snapshot)return;
 const picked=snapshot.rows.filter(r=>selected.has(r.id));
 const url=URL.createObjectURL(new Blob([JSON.stringify({account:snapshot.account,at:snapshot.at,coverage:snapshot.coverage,filters:filters(),
  selected:picked,matched:shown.map(x=>({...x.row,kind:x.kind,duplicate:x.dup})),unverified:snapshot.unverified,result:lastReport},null,2)],{type:'application/json'}));
 const a=document.createElement('a');a.href=url;a.download='删帖清单-'+snapshot.account.slice(1)+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),5000);
}
$('export-plan').onclick=exportJSON;

// ---- scan ----
$('scan').onclick=async()=>{
 if(busy)return;controls(true);snapshot=null;selected.clear();plan=null;render();$('progress').replaceChildren();controller=new AbortController();
 try{
  say('正在核对登录账号…');const id=await ownTab(),account=await actor(id,controller.signal);
  await chrome.tabs.update(id,{url:'https://x.com'+account,active:true});
  let ready=false;
  for(let i=0;i<80;i++){if(controller.signal.aborted)throw Error('已停止');try{ready=(await chrome.scripting.executeScript({target:{tabId:id},func:a=>location.pathname.toLowerCase()===a&&globalThis.XAssistantDeletionDOM?.account()===a,args:[account]}))[0]?.result;}catch{}if(ready)break;await pause(200);}
  if(!ready)throw Error('资料页未加载，请重新扫描');
  say('正在读取 @'+account.slice(1)+' 的资料页…');
  const result=await scanOwnTimeline({tabId:id,account,signal:controller.signal,onProgress:v=>{$('progress').textContent='扫描中：已核实 '+v.verified+' 条，待核实 '+v.unverified+' 条。';}});
  snapshot={account,at:Date.now(),...result};await chrome.storage.local.set({[PREVIEW]:snapshot});
  await readLedger();render();say('扫描结束。设好条件后勾选要删的帖子；此步骤没有删除任何帖子。');$('progress').textContent=result.coverage;
 }catch(e){say(e.message);}
 finally{controller=null;controls(false);try{const tab=worker!==null&&await chrome.tabs.get(worker);if(tab?.active&&panelTab?.id)await chrome.tabs.update(panelTab.id,{active:true});}catch{}}
};

// ---- read-only verification of more posts ----
async function verify(urls,label){
 controls(true);controller=new AbortController();
 try{
  say('只读核验'+label+'，不会删除。');const before=snapshot;
  const check=await verifyOwnLinks({account:before.account,urls,signal:controller.signal,onProgress:q=>{$('progress').textContent='已核验 '+q.done+'/'+q.total+'，已确认原创 '+q.verified+' 条。';}});
  const rows=new Map(before.rows.map(r=>[r.id,r])),unverified=new Map(before.unverified.map(r=>[r.id,r]));
  for(const row of check.rows){rows.set(row.id,{...row,views:row.views??rows.get(row.id)?.views??null});unverified.delete(row.id);}
  for(const row of check.unverified)if(!rows.has(row.id))unverified.set(row.id,{...row,text:unverified.get(row.id)?.text||row.text||''});
  snapshot={...before,rows:[...rows.values()],unverified:[...unverified.values()],at:Date.now(),coverage:before.coverage.split('；链接补查')[0]+'；链接补查：'+check.coverage};
  await chrome.storage.local.set({[PREVIEW]:snapshot});render();say('核验结束：新确认 '+check.rows.length+' 条。没有删除任何内容。');
 }catch(e){say(e.message);}finally{controller=null;controls(false);}
}
$('verify-links').onclick=async()=>{
 if(busy||!snapshot){say('请先扫描一次本人资料页。');return;}
 const urls=$('own-links').value.trim().split(/\s+/).filter(Boolean);if(!urls.length)return;
 await verify(urls,'补充链接');$('own-links').value='';
};
$('verify-unverified').onclick=async()=>{
 if(busy||!snapshot?.unverified.length)return;
 const urls=snapshot.unverified.slice(0,500).map(r=>'https://x.com'+snapshot.account+'/status/'+r.id);
 await verify(urls,' '+urls.length+' 条未核实的帖子');
};
$('stop').onclick=()=>controller?.abort();

// ---- delete ----
$('prepare').onclick=()=>{
 if(busy||!snapshot||!selected.size)return;
 try{
  const posts=snapshot.rows.filter(r=>selected.has(r.id)&&ledger[r.id]?.status!=='deleted').map(({id,text})=>({id,text}));
  if(!posts.length)throw Error('没有可删除的已核实帖子');
  plan={id:crypto.randomUUID(),account:snapshot.account,posts};
  const minutes=Math.max(1,Math.ceil(posts.length*(GAP_SECONDS+4)/60));
  $('confirm-summary').textContent='永久删除 @'+plan.account.slice(1)+' 的 '+posts.length+' 条已勾选原创，不能撤销。\n逐条删除，预计约 '+minutes+' 分钟，期间请保持本页打开。\n请输入 @'+plan.account.slice(1)+' 以确认这份固定清单。';
  $('confirm-account').value='';$('approve').disabled=true;$('confirm-dialog').showModal();
 }catch(e){say(e.message);}
};
$('confirm-account').oninput=()=>{$('approve').disabled=!plan||$('confirm-account').value.trim().toLowerCase()!=='@'+plan.account.slice(1);};
$('cancel-confirm').onclick=()=>{plan=null;$('confirm-dialog').close();};
$('approve').onclick=async e=>{
 e.preventDefault();if(busy||!plan)return;const fixed=plan;
 if($('confirm-account').value.trim().toLowerCase()!=='@'+fixed.account.slice(1)){say('请输入清单所属的完整 @账号');return;}
 plan=null;$('confirm-dialog').close();controls(true);controller=new AbortController();
 try{
  const tabId=await ownTab();if(await actor(tabId,controller.signal)!==fixed.account)throw Error('账号有变化，请重新扫描');
  const assertLive=async()=>{if(controller?.signal.aborted||!controller)throw Error('已停止');};
  bridge=createDeletionBridge({tabId,account:fixed.account,assertLive});say('正在按已确认清单逐条删除；请保持此页打开。点「停止」可在当前这条结束后停下。');
  const k=logKey(fixed.account);
  lastReport=await runDeletionPlan({plan:fixed,confirmedPlanId:fixed.id,signal:controller.signal,adapter:{...bridge,readLedger:async()=>(await chrome.storage.local.get(k))[k],
   writeLedger:async(_a,v)=>{await chrome.storage.local.set({[k]:v});const done=Object.values(v.records).filter(r=>r.planId===fixed.id&&r.status==='deleted').length;$('progress').textContent='已确认删除 '+done+' / '+fixed.posts.length+' 条。';}}});
  await chrome.storage.local.set({sacredDeletionLastRun:{account:fixed.account,planId:fixed.id,at:Date.now(),...lastReport}});
  const reasons={unknown:'有一条删除结果无法确认，为避免误操作已停止，请到 X 上核对这条',CANCELLED:'已手动停止'};
  say((lastReport.stopped?'已停止':'已完成')+'：确认删除 '+lastReport.deleted+' 条，跳过 '+lastReport.skipped+' 条，结果未知 '+lastReport.unknown+' 条。'+(lastReport.reason?' '+(reasons[lastReport.reason]||'原因：'+lastReport.reason):''));
 }catch(e){say('已停止：'+e.message);}
 finally{bridge?.close();bridge=null;controller=null;await readLedger();controls(false);render();}
};
window.addEventListener('pagehide',()=>{controller?.abort();bridge?.close();},{once:true});

const saved=await chrome.storage.local.get([PREVIEW,FILTERS]);
loadFilters(saved[FILTERS]);
controls(false);
const prev=saved[PREVIEW];
if(prev&&VALID.test(prev.account)&&Array.isArray(prev.rows)&&Array.isArray(prev.unverified)){snapshot=prev;await readLedger();render();say('显示上次扫描的清单，不会自动删除。'+(prev.rows.some(r=>'views' in r)?'':'这份旧清单没有曝光量，要按曝光筛选请重新扫描。'));}
else{render();say('先扫描本人原创帖；扫描不会删除内容。');}
