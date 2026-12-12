// 记录：运行日志、互动统计、回帖记忆、已关注库。
import {$,h,send,note,action,confirmChange,onLocalChange,download} from './ui.js';
import {MEMORY_KEY,stats as memoryStats} from '../reply-memory.mjs';
import {collectFollowing} from '../following.mjs';
import {detectAccount} from './account.js';

const FOLLOWED='xAssistantFollowedV1',SCAN='xAssistantFollowingScanV1',RUNTIME='xAssistantRuntimeV1';
let logs=[];

function renderLogs(){
 const module=$('log-module').value,ai={posting:'AI_POST',interaction:'AI_REPLY',notifications:'AI_NOTIFICATION_REPLY'};
 const shown=logs.filter(entry=>!module||entry.module===module||entry.message.startsWith(module+' ·')||entry.message.startsWith(ai[module]+' ·'));
 $('logs').replaceChildren(...shown.map(l=>h('div',{},`${new Date(l.time).toLocaleString()} · ${l.message}`)));
}

const SKIP_LABELS={self:'自身帖子',confirmed:'已确认成功',uncertain:'结果待核对',retry_cooldown:'暂时退避',author_confirmed:'历史同作者筛选',author_blocked:'作者限制回复',unrelated:'旧主题筛选',no_text:'无可核对正文或媒体',low_exposure:'曝光不足或不可读',low_likes:'点赞不足或不可读',low_comments:'评论不足或不可读',already_following:'历史已关注筛选',follow_unknown:'历史关注状态筛选',incomplete_text:'正文未完整展开',unchanged_mismatch:'正文未变的安全跳过',ai_error:'AI生成失败',ai_skip:'历史AI跳过',media_library:'纯媒体使用文案库',content_length_library:'AI 正文过长使用文案库',followback_suffix:'历史回关尾句',follower_greeting:'历史已关注问候',non_follower_greeting:'历史未关注问候',follower_library:'已关注文案库',non_follower_library:'未关注文案库',unknown_relation_library:'关系未知文案库',send_failed:'发送前失败',unknown:'发送结果未知',video_post:'视频帖跳过'};
function renderDiagnostics(state){
 const d=state?.diagnostics,node=$('interaction-diagnostics');
 if(!d){node.textContent='开始互动后记录。';return;}
 const group=counts=>Object.entries(counts||{}).map(([key,count])=>`${SKIP_LABELS[key]||key} ${count}`).join(' · ')||'暂无记录';
 node.textContent=`本次进程已检查 ${d.seen||0} 条。筛选排除：${group(d.skips)}。尝试结果：${group(d.outcomes)}。`;
}

async function renderMemory(){
 const all=(await chrome.storage.local.get(MEMORY_KEY))[MEMORY_KEY]||{};
 const total=Object.values(all).reduce((sum,account)=>{const n=memoryStats(account);return {authors:sum.authors+n.authors,replies:sum.replies+n.replies,pending:sum.pending+n.pending};},{authors:0,replies:0,pending:0});
 $('memory-status').textContent=total.authors||total.replies?'已记住 '+total.authors+' 位对话者、最近 '+total.replies+' 条已发出的回复。':'暂无记忆。';
 $('memory-clear').disabled=!(total.authors||total.replies||total.pending);
}

async function renderFollowing(){
 const data=await chrome.storage.local.get([FOLLOWED,SCAN]);
 const scan=data[SCAN]||{},rows=Object.values(data[FOLLOWED]?.handles||{});
 $('following-status').textContent=scan.message||'尚未读取';$('following-count').textContent=`共 ${rows.length} 个账号（历史合并）`;
 $('following-read').disabled=!!scan.active;$('following-stop').disabled=!scan.active;
 $('following-list').textContent=rows.slice(-30).map(r=>r.handle).join(' · ');
}

async function readFollowing(){
 const {account}=await detectAccount();
 if(!account)throw Error('请先打开已登录的 X 页面');
 const scanId=crypto.randomUUID();
 await chrome.storage.local.set({[SCAN]:{active:true,scanId,message:'正在打开自己的关注列表'}});
 try{
  const page=await chrome.tabs.create({url:'https://x.com'+account+'/following',active:true});
  for(let i=0;i<100;i++){const t=await chrome.tabs.get(page.id);if(t.status==='complete')break;await new Promise(r=>setTimeout(r,100));}
  await chrome.scripting.executeScript({target:{tabId:page.id},func:collectFollowing,args:[account,scanId]});
 }catch(e){await chrome.storage.local.set({[SCAN]:{active:false,scanId,message:'读取失败：'+e.message}});throw e;}
}

export function init(){
 $('log-module').onchange=renderLogs;
 send('GET').then(app=>{logs=app.logs||[];renderLogs();}).catch(e=>note(e.message,'error'));
 chrome.storage.local.get(RUNTIME).then(d=>renderDiagnostics(d[RUNTIME])).catch(()=>{});
 $('memory-clear').onclick=action(async()=>{
  if(!await confirmChange('清空后，回帖不再认得以前聊过的人，也不会参考以前说过的话。已发出的回复、回复记录和文案库不受影响。','清空记忆'))return;
  await chrome.storage.local.remove(MEMORY_KEY);await renderMemory();note('回帖记忆已清空');
 },'memory');
 $('following-read').onclick=action(readFollowing,'following');
 $('following-stop').onclick=async()=>{
  try{const s=(await chrome.storage.local.get(SCAN))[SCAN]||{};await chrome.storage.local.set({[SCAN]:{...s,active:false,message:'已请求停止读取'}});}
  catch(e){note(e.message,'error');}
 };
 $('following-export').onclick=action(async()=>{
  const data=(await chrome.storage.local.get(FOLLOWED))[FOLLOWED]||{handles:{}};
  download('x-following-library.json',new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
 },'following');
 onLocalChange(['app',RUNTIME,MEMORY_KEY,FOLLOWED,SCAN],changes=>{
  if(changes.app){logs=changes.app.newValue?.logs||[];renderLogs();}
  if(changes[RUNTIME])renderDiagnostics(changes[RUNTIME].newValue);
  if(changes[MEMORY_KEY])renderMemory().catch(()=>{});
  if(changes[FOLLOWED]||changes[SCAN])renderFollowing().catch(()=>{});
 });
 renderMemory().catch(()=>{$('memory-status').textContent='无法读取回帖记忆';});
 renderFollowing().catch(()=>{});
}
