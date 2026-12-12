// One exact native author menu on the already owned interaction tab.
export async function interactionFollowPage(row,mode,permit){
 const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 const self=()=>document.querySelector('[data-testid="AppTabBar_Profile_Link"]')?.getAttribute('href')?.toLowerCase();
 const drafts=()=>!!document.querySelector('[role="dialog"],[role="alertdialog"],[data-testid="attachments"],[data-testid="pollCreator"]')||[...document.querySelectorAll('[contenteditable="true"]')].some(e=>e.textContent.trim())||[...document.querySelectorAll('input[type="file"]')].some(e=>e.files?.length);
 const refused=()=>{
  const alerts=[...document.querySelectorAll('[data-testid="toast"],[role="alert"]')].filter(e=>e.isConnected&&e.getClientRects().length&&!e.closest('article,[hidden],[inert],[aria-hidden="true"]')).map(e=>e.textContent||'');
  if(alerts.some(t=>/rate limit|too many requests|following too (?:quickly|fast)|(?:关注|操作|请求).{0,8}(?:过于频繁|过快)|频率限制|频次限制/i.test(t)))return {state:'rate_limited',clicked:false,error:'X 提示关注过于频繁，暂停两个关注模块 30 分钟'};
  if(alerts.some(t=>/unable to follow|cannot follow|can[’']t follow|follow(?:ing)? limit|(?:无法|不能)关注|关注.{0,10}(?:上限|受限|限制)/i.test(t)))return {state:'follow_limited',clicked:false,error:'X 提示关注受限，暂停两个关注模块 30 分钟'};
  return null;
 };
 if(location.href!==row.url||self()!==row.account||drafts())return {state:self()?'invalid':'loading',clicked:false,error:'关注目标、登录账号或页面状态不匹配'};
 const allowed=async()=>{
  const values=await chrome.storage.local.get(['xAssistantManagedServiceV1','xAssistantAutoFollowV1','xAssistantRuntimeV1','xAssistantActionGateV1','xAssistantFollowbackLedgerV1']);
  const s=values.xAssistantManagedServiceV1,r=values.xAssistantRuntimeV1;
  return {ok:s?.enabled&&!s.trial&&s.selected?.interaction&&s.account===row.account&&r?.active&&r.account===row.account&&
   r.owner===row.owner&&r.runId===row.runId&&r.documentId===row.documentId&&s.workers?.interaction?.tabId===r.owner&&
   !['submitting','unknown'].includes(r.phase)&&values.xAssistantAutoFollowV1!==false,values};
 };
 const post=()=>[...document.querySelectorAll('[data-testid="primaryColumn"] article[data-testid="tweet"]')].map(a=>globalThis.XAssistantDOM?.post(a)).filter(p=>p&&p.id===row.postId&&p.author.toLowerCase()===row.author);
 const posts=post();if(posts.length!==1)return refused()||{state:'loading',clicked:false,error:'原互动卡片不存在或不唯一'};
 const blueAuthor=article=>{
  try{
   const badges=[...article.querySelectorAll('[data-testid="icon-verified"]')].filter(b=>{
    const name=b.closest('[data-testid="User-Name"]');
    return name&&b.closest('article')===article&&!b.closest('[data-testid="quoteTweet"]')&&
     [...name.querySelectorAll('a[href]')].some(a=>{const u=new URL(a.href);return u.origin==='https://x.com'&&u.pathname.toLowerCase()==='/'+row.author&&!u.search&&!u.hash;});
   });
   if(badges.length!==1)return false;
   const b=badges[0],paths=[...b.querySelectorAll('path')];
   return paths.length===1&&getComputedStyle(b).color.replace(/\s+/g,'')==='rgb(29,155,240)'&&getComputedStyle(paths[0]).fill.replace(/\s+/g,'')==='rgb(29,155,240)';
  }catch{return false;}
 };
 if((mode==='prepare'||mode==='check')&&!blueAuthor(posts[0].article))return {state:'not_blue',clicked:false,error:'仅关注蓝 V：作者未核实为蓝色认证'};
 if(mode==='check')return (await allowed()).ok?{state:'eligible'}:{state:'paused',error:'互动任务已停止或切换'};

 const caret=posts[0].article.querySelector('[data-testid="caret"]');if(!caret)return {state:'loading',clicked:false,error:'原互动卡片菜单按钮不可用'};
 const own=t=>new RegExp('^(?:关注|回关|取消关注|Follow back|Follow|Unfollow)\\s+@'+row.author+'$','i').test(t.trim());
 const readMenu=()=>{
  const held=globalThis.__sacredDirectFollowMenu,menu=document.querySelector('[role="menu"]');
  if(held?.id!==row.id||held.menu!==menu||!menu)return null;
  const matches=[...menu.querySelectorAll('[role="menuitem"]')].filter(e=>own(e.textContent||''));
  if(matches.length!==1)return null;
  const button=matches[0],match=/^(\d+)-(unfollow|follow)$/.exec(button.getAttribute('data-testid')||'');
  if(button.isConnected===false||button.disabled||button.getAttribute('aria-disabled')==='true')return null;
  const followed=/^(取消关注|Unfollow)\s/i.test(button.textContent.trim());
  if(match&&(match[2]==='unfollow')!==followed)return null;
  return {button,targetId:match?.[1]||null,state:followed?'followed':'unfollowed'};
 };
 const openMenu=async()=>{
  if(readMenu())return;
  if(document.querySelector('[role="menu"]'))return;
  if(caret.isConnected===false||location.href!==row.url||self()!==row.account||drafts())return;
  caret.click();
  for(let i=0;i<15;i++){
   const menu=document.querySelector('[role="menu"]');
   if(menu){
    if(!globalThis.__sacredDirectFollowMenu||globalThis.__sacredDirectFollowMenu.id!==row.id||
       globalThis.__sacredDirectFollowMenu.menu!==menu)globalThis.__sacredDirectFollowMenu={id:row.id,menu};
    if(readMenu())return;
    // The portal may mount before its items. If the menu node changes, do
    // not adopt a different dropdown outside this synchronous open attempt.
    await wait(100);
    if(document.querySelector('[role="menu"]')!==menu)return;
    continue;
   }
   await wait(100);
  }
 };
 const closeMenu=()=>{
  const owned=globalThis.__sacredDirectFollowMenu;
  if(owned?.id===row.id&&owned.menu===document.querySelector('[role="menu"]')&&caret.isConnected!==false)caret.click();
  if(owned?.id===row.id)delete globalThis.__sacredDirectFollowMenu;
 };
 if(mode==='prepare'){
  if(!(await allowed()).ok)return {state:'paused'};
  const refusal=refused();if(refusal)return refusal;
  try{
   await openMenu();const target=readMenu();
   return target?{state:target.state,targetId:target.targetId}:{state:'loading',error:'原帖菜单未显示该作者的唯一关注选项'};
  }finally{closeMenu();}
 }
 if(mode==='close'){
  closeMenu();
  return {state:'closed'};
 }
 if(mode==='verify'){
  let previous=false;
  for(let i=0;i<12;i++){
   const refusal=refused();if(refusal)return refusal;
   if(location.href!==row.url||self()!==row.account||drafts())break;
   if(!document.querySelector('[role="menu"]'))await openMenu();
   const current=readMenu();
   const matches=current?.state==='followed'&&(permit.targetId==null||current.targetId===permit.targetId);
   if(matches&&previous)return {state:'followed'};
   previous=matches;await wait(150);
  }
  return {state:'unknown'};
 }
 if(mode!=='click')throw Error('未知即时关注操作');
 const refusedBefore=refused();if(refusedBefore)return refusedBefore;
 const invalid=error=>({state:'invalid',clicked:false,error});
 const leaseValid=held=>held?.leaseId===permit.leaseId&&held.runId===row.runId&&held.owner===row.owner&&held.account===row.account&&held.documentId===permit.documentId&&held.kind==='follow'&&held.module==='interaction'&&Date.now()<held.expiresAt;
 if(Date.now()>=permit.expiresAt)return invalid('关注许可已过期，未点击');
 // Open the exact live card's menu inside the click transaction. Recover
 // once if X closes it during a repaint, never if another menu is open.
 if(!readMenu())await openMenu();
 let auth=await allowed(),target=readMenu();
 if(auth.ok&&!target&&!document.querySelector('[role="menu"]')&&Date.now()<permit.expiresAt){
  const live=post();
  if(live.length!==1||live[0].article!==posts[0].article||caret.isConnected===false||location.href!==row.url||self()!==row.account||drafts()||!blueAuthor(live[0].article))return invalid('关注原帖已变化，未点击');
  await openMenu();auth=await allowed();target=readMenu();
 }
 if(!auth.ok)return {state:'paused',clicked:false};
 const held=auth.values.xAssistantActionGateV1?.holder,records=auth.values.xAssistantFollowbackLedgerV1?.[row.account]||{};
 if(records['@'+row.author]||[permit.targetId,target?.targetId].some(id=>id&&Object.values(records).some(r=>r.targetId===id)))return {state:'invalid',clicked:false,error:'目标已有回关记录'};
 // All final DOM checks and the click are synchronous after the last storage read.
 if(location.href!==row.url||self()!==row.account||drafts())return invalid('关注页面、账号或草稿状态变化，未点击');
 if(!leaseValid(held))return invalid('关注操作许可已变化或过期，未点击');
 const fresh=post();
 if(fresh.length!==1||fresh[0].article!==posts[0].article||caret.isConnected===false)return invalid('关注原帖已重绘或离开列表，未点击');
 if(!target||permit.targetId!=null&&target.targetId!==permit.targetId)return invalid('原帖菜单或作者关注选项已变化，未点击');
 if(target.state==='followed')return {state:'followed',clicked:false};
 if(!blueAuthor(fresh[0].article))return {state:'not_blue',clicked:false,error:'点击前蓝 V 认证已变化，未关注'};
 target.button.click();
 return {state:'attempted',clicked:true};
}
