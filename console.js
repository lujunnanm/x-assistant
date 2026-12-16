// One lightweight console on every X page; only managed worker tabs execute tasks.
(() => {
 const local=()=>globalThis.XAssistantRuntime?.storage||chrome.storage.local;
 const root=document.getElementById('x-assistant-float');if(!root)return;
 const api=globalThis.XAssistantRuntime,P=globalThis.XAssistantServicePolicy;
 const names={posting:'发帖',interaction:'互动',notifications:'回帖',followback:'回关'};
 const keys={posting:'xAssistantPostingV1',interaction:'xAssistantRuntimeV1',notifications:'xAssistantNotificationsRuntimeV1',followback:'xAssistantFollowbackRuntimeV1'};
 let service={enabled:false,selected:{posting:false,interaction:false,notifications:false,followback:false},workers:{}},states={},ai={},loaded=false,busy=false,unavailable='',message='';
 const commandIssues={}, actionErrors={};
 const missingProfile='未识别到当前账号，请在 X 主页加载完成后重试';
 const self=()=>globalThis.DengshenXRead?.profile()?.getAttribute('href')?.toLowerCase();
 const uncertain=s=>s?.phase==='unknown'||!s?.active&&['submitting','deleting'].includes(s?.phase);
 const connectStartedAt=Date.now(),CONNECT_TIMEOUT_MS=12000;
 let restarting=null;
 const stamp=ms=>Number.isFinite(ms)?new Date(ms+8*3600000).toISOString().slice(11,19):'';
 const setText=(node,value)=>{if(node.textContent!==value)node.textContent=value;};
 const summary=document.createElement('div');summary.className='service-summary';summary.setAttribute('role','status');root.querySelector('header').append(summary);
 const notices=document.createElement('div');notices.className='workspace-notice';notices.setAttribute('role','status');notices.hidden=true;root.append(notices);
 const footer=document.createElement('nav');footer.className='workspace-links';footer.setAttribute('aria-label','控制台工具');
 footer.innerHTML='<button type="button" data-a="settings">设置</button><button type="button" data-a="logs">日志</button><span>发帖 · 全天 24 小时</span>';root.append(footer);
 // Legacy selection flags are not launch requests when the service is stopped.
 const switchedOn=module=>service.enabled===true&&service.selected?.[module]===true;
 const rows={};
 root.insertBefore(root.querySelector('[data-module="posting"]'),root.querySelector('[data-module="interaction"]'));
 for(const module of Object.keys(names)){
  const section=root.querySelector(`[data-module="${module}"]`),focus=section.querySelector('.countdown');
  const selection=section.querySelector('.module-icon');
  const issue=document.createElement('div');issue.id='dengshen-'+module+'-diagnostic';issue.className='module-issue';issue.hidden=true;
  const detail=document.createElement('span');issue.append(detail);section.append(issue);
  selection.setAttribute('aria-describedby',issue.id);
  const help=document.createElement('button');help.type='button';help.className='ds-recover';help.hidden=true;issue.append(help);
  const reopen=module==='interaction'?document.createElement('button'):null;
  const row={section,selection,focus,issue,detail,help,reopen,lamp:section.querySelector('.state-lamp')};
  for(const button of [selection,focus,help])api.memberUI.guard(button);
  let checkingRestart=false;
  // Snapshot the intent and worker before act() rerenders or awaits the workspace.
  // A failed or stale restart must never fall through to a toggle.
  const invoke=async(event,action)=>{
   if(event?.detail>1||!action||busy||event?.currentTarget?.disabled)return;
   const account=action==='start'?self():service.account,token=service.workers?.[module]?.token;
   if(['start','replace','review'].includes(action)){
    const needsAI=module==='interaction'||module==='notifications';
    const button=event.currentTarget;
    // The icon and the hint share one flight, including the asynchronous AI check.
    const retry=!!reopen&&action==='replace';
    if(retry&&checkingRestart)return;
    if(retry)checkingRestart=true;
    try{if(!await api.memberUI.allow(event,button,needsAI))return;}
    finally{if(retry)checkingRestart=false;}
    if(action!==(button===help?row.helpAction:row.action)||busy||unavailable)return;
   }
   return act(async()=>{
    if(action==='library')return api.call({kind:'OPEN_PANEL',section:'library'});
    if(action==='inspect')return api.call({kind:'SERVICE_FOCUS',module});
    if(action==='replace'||action==='review'){
     const matches=()=>account&&account===self()&&account===service.account;
     if(!matches())throw Error('请在原账号登录后恢复');
     if(action==='review'&&!await api.review(module,account))return;
     if(!switchedOn(module))return;
     if(!matches()||!token||token!==service.workers?.[module]?.token)throw Error('工作页已变化，请核对后再点');
     restarting=module;render();
     try{
      const next=await P.reopenWorker(extra=>api.call({kind:'SERVICE_REPLACE_WORKER',module,account,token,...extra}));
      if(next)merge(next);
     }
     finally{restarting=null;}
     return;
    }
    if(action!=='start'&&action!=='stop')return;
    const on=action==='start';
    if(on===switchedOn(module))return;
    if(on&&!account)throw Error(missingProfile);
    if(on&&module==='interaction'&&!await globalThis.XAssistantEntry?.searchEnabled())await globalThis.XAssistantHomeTimeline?.rememberCurrent();
    if(on?account!==self():account!==service.account)throw Error('登录账号已变化，请刷新页面后重试');
    const next=await api.call({kind:'SERVICE_SET',module,on,account});
    delete commandIssues[module];merge(next);
   },module);
  };
  selection.onclick=event=>invoke(event,row.action);
  if(reopen){
   reopen.type='button';reopen.className='ds-reopen';reopen.hidden=reopen.disabled=true;
   reopen.setAttribute('aria-describedby',issue.id);
   api.memberUI.guard(reopen);
   // Keep the original trusted event. Never proxy via .click() or toggle the module.
   reopen.onclick=event=>row.action==='replace'&&invoke(event,'replace');
   section.append(reopen);
  }
  help.onclick=event=>invoke(event,row.helpAction);
  focus.onclick=()=>!focus.disabled&&act(()=>api.call(commandIssues[module]?.code==='POST_LIBRARY_EMPTY'?{kind:'OPEN_PANEL',section:'library'}:{kind:'SERVICE_FOCUS',module}));
  rows[module]=row;
 }
 function merge(value){
  if(value&&(!Number.isFinite(value.revision)||!Number.isFinite(service.revision)||value.revision>=service.revision)){
   // A failure reported in this tab belongs to one worker, not to the next
   // one created by a watchdog or a restart initiated on another X page.
   for(const module of Object.keys(actionErrors)){
    const old=service.workers?.[module],next=value.workers?.[module];
    if(service.enabled!==value.enabled||service.selected?.[module]!==value.selected?.[module]||
       ['token','tabId','status','code'].some(k=>old?.[k]!==next?.[k]))delete actionErrors[module];
   }
   service=value;
  }
  render();
 }
 async function act(fn,module){
  if(!loaded||busy||unavailable)return;busy=true;message='';if(module)delete actionErrors[module];render();
  try{await globalThis.XAssistantWorkspace.ready;await fn();}
  catch(error){
   // Only the posting key reports a missing posting prerequisite.
   if(error.code==='POST_LIBRARY_EMPTY')commandIssues.posting={code:error.code,message:error.message};
   else if(module&&error.code!=='EXTENSION_CONTEXT_INVALIDATED')actionErrors[module]=error.message||'操作未完成，请稍后重试';
   else message=error.message||'操作未完成，请稍后重试';
  }
  finally{busy=false;render();}
 }
 function render(){
  const ready=!!self();
  if(root.dataset.accountReady!==String(ready))root.dataset.accountReady=String(ready);
  if(ready)for(const name of Object.keys(actionErrors))if(actionErrors[name]===missingProfile)delete actionErrors[name];
  const active=Object.keys(names).filter(switchedOn),enabled=active.length>0;
  root.dataset.workspace='managed';root.dataset.running=String(active.some(module=>P.isModuleWorking(module,Date.now())));root.dataset.serviceEnabled=String(enabled);
  // A slow HELLO / SERVICE_GET is not evidence of an enabled or disabled service.
  // Surface the wait from our existing render clock; never retry a start on timeout.
  const slow=!loaded&&Date.now()-connectStartedAt>=CONNECT_TIMEOUT_MS;
  const paid=api.memberUI.paid();
  setText(summary,unavailable?'控制台不可用 · 请刷新页面或重新加载扩展':slow?'扩展后台未响应，未确认任务已启动。请刷新页面或重新加载扩展。':!loaded?'正在连接控制台':!enabled?(paid?'点击图标开启对应模块':api.memberUI.hint()):service.trial?'单轮诊断 · 不执行发帖':active.map(m=>names[m]).join('、')+'已开启');
  const problems=[];
  for(const module of Object.keys(names)){
   const row=rows[module],state=states[module]||{},worker=service.workers?.[module]||{},selected=switchedOn(module);
   row.section.hidden=false;row.section.dataset.selected=String(selected);
   const locked=!paid&&!selected;
   row.selection.disabled=locked||!loaded||busy||!!unavailable;
   if(selected)delete commandIssues[module];
   const copyIssue=module==='posting'&&commandIssues.posting;
   row.focus.disabled=locked||(!Number.isInteger(worker.tabId)&&!copyIssue)||busy||!!unavailable;
   row.focus.title=locked?api.memberUI.hint():copyIssue?'打开发帖文案库':'查看'+names[module]+'工作页';
   row.focus.dataset.actionLabel=row.focus.title;
   const working=P.isModuleWorking(module,Date.now());
   const trialSkipped=Boolean(service.trial&&!['interaction','notifications'].includes(module));
   const blocked=['blocked','missing','error'].includes(worker.status)||uncertain(state);
   const activity=state.activity,now=Date.now();
   const timeKnown=Number.isFinite(activity?.at)&&(!activity.runId||activity.runId===state.runId);
   const staleSince=P.workerStaleSince(worker,state);
   const stalled=enabled&&selected&&working&&!trialSkipped&&!blocked&&worker.status!=='retrying'&&staleSince>0&&now-staleSince>=P.WORKER_STALE_MS;
   const recent=state.lastIssue,step=timeKnown?activity.step:'等待工作页就绪';
   const queuedFollowbackRestart=module==='followback'&&worker.followbackRestart===true&&enabled&&selected;
   const indicator=P.moduleIndicator(module,service,state,ai[module],now);
   const failedStart=!selected&&(actionErrors[module]||copyIssue);
   const visual=failedStart?'fault':indicator.visual;
   let label=failedStart?'未能启动':indicator.label;
   if(state.active&&(!enabled||!working||!selected))label='收尾中';
   if(copyIssue&&!state.active&&!blocked)label='待文案';
   setText(row.lamp,label);row.lamp.dataset.state={idle:'off',working:'on',waiting:'wait',fault:'warn'}[visual];
   const deadline=indicator.until>now?String(indicator.until):'';
   if(row.section.dataset.nextAt!==deadline)row.section.dataset.nextAt=deadline;
   const info=[];
   if(restarting===module)info.push('正在重开'+names[module]+'工作页…');
   if(actionErrors[module])info.push(actionErrors[module]);
   if(copyIssue)info.push(copyIssue.message);
   if(selected||uncertain(state)){
    if(worker.manualRateUntil>now)info.push('新工作页已就绪，平台限流结束后继续');
    else if(queuedFollowbackRestart)info.push('回关稍后自动重开：'+(worker.error||'工作页异常'));
    else if(blocked){
     if(uncertain(state))info.push(module==='followback'?'仅在当前页核对回关结果；如未显示该账号，请打开工作页定位，不会自动滚动或重复关注':module==='interaction'?'互动回复最多核对 30 秒；超时跳过并保留记录，不会重发':'发送结果待核对，不会重发');
     else if(!actionErrors[module])info.push(worker.status==='missing'?'原工作页已移除，点击重开':worker.error||state.error||'请先查看原工作页，确认没有草稿或弹窗后再重开');
    }
    else if(stalled)info.push('已 '+Math.floor((now-staleSince)/1000)+' 秒无进展：'+step);
    else if(worker.status==='retrying'&&worker.error)info.push('稍后重试：'+worker.error);
    else if(indicator.aiRetry)info.push('AI 请求重试：'+ai[module].error);
    else if(visual==='fault'&&!state.active&&state.error)info.push('停止原因：'+state.error);
   }
   // beginState retains lastIssue for diagnostics. Do not present a previous
   // run's timeout (or an already superseded skip) as a live alarm.
   const history=recent?.runId&&(!state.active||recent.runId!==state.runId);
   const skip=['FOLLOWBACK_REVIEW_TIMEOUT','INTERACTION_REVIEW_TIMEOUT'].includes(recent?.code);
   const coverage=module==='notifications'&&['THREAD_COMMENTS_PENDING','THREAD_COMMENTS_FOLDED'].includes(recent?.code);
   const superseded=(skip||coverage)&&(state.receipt?.at>recent.at||timeKnown&&activity.at>recent.at);
   const noteCodes=['PROFILE_VIEWPORT_PENDING','THREAD_COMMENTS_PENDING','THREAD_COMMENTS_FOLDED','TARGET_SKIPPED_UNSENT','LIKE_TARGET'];
   const quiet=!info.length&&!uncertain(state)&&(skip||noteCodes.includes(recent?.code));
   const diagnostic=selected&&!history&&!superseded&&recent?.message?
    stamp(recent.at)+' '+(recent.code?'['+recent.code+'] ':'')+recent.message+(recent.targetId?' · '+recent.targetId:''):'';
   if(diagnostic&&coverage){
    if(quiet&&visual==='working')info.push('部分评论待补查');
   }else if(diagnostic)info.push(quiet?'本轮提示：'+recent.message:'本轮记录：'+diagnostic);
   const reason=info.join('；');
   row.issue.dataset.tone=quiet?'note':'warning';
   row.issue.dataset.actionFeedback=String(restarting===module||!!actionErrors[module]);
   const restart=paid&&selected&&!service.trial&&(visual==='waiting'||visual==='fault');
   const review=uncertain(state)&&['posting','notifications'].includes(module);
   row.action=locked?null:restart?(review?'review':'replace'):selected?'stop':'start';
   row.helpAction=locked?null:restart?'stop':copyIssue?'library':!selected&&uncertain(state)?(review&&paid?'review':'inspect'):null;
   const actionLabel=locked?names[module]+' · '+api.memberUI.hint():restart?(review?'核对后重开':'重开')+names[module]+'工作页':(selected?'关闭':'开启')+names[module]+'模块';
   const helpLabel={library:'打开文案库',inspect:'查看工作页',review:'核对结果',stop:'停止本模块'}[row.helpAction];
   row.help.hidden=!helpLabel;row.help.disabled=!helpLabel||busy||!!unavailable;
   setText(row.help,helpLabel||'');
   row.help.title=restart?'停止'+names[module]+'模块':helpLabel||'';
   row.issue.hidden=!reason&&!helpLabel;setText(row.detail,reason);row.detail.title=quiet?diagnostic:reason;
   row.selection.toggleAttribute('data-ds-locked',locked);
   row.selection.setAttribute('role',restart?'button':'switch');
   if(restart)row.selection.removeAttribute('aria-checked');
   else row.selection.setAttribute('aria-checked',String(selected));
   row.selection.setAttribute('aria-label',actionLabel);
   const caption=locked?actionLabel:names[module]+' · '+(restarting===module?'正在重开':restart?(review?'核对后重开':'点击重开'):label);
   if(row.reopen){
    row.reopen.hidden=row.action!=='replace';
    row.reopen.disabled=row.reopen.hidden||row.selection.disabled;
    setText(row.reopen,caption);
   }
   if(row.section.dataset.caption!==caption)row.section.dataset.caption=caption;
   row.selection.title=[actionLabel,label,reason].filter(Boolean).join(' · ');
   row.section.dataset.signal=stalled?'stalled':restart||failedStart?'error':selected?'running':'off';
   if(row.section.dataset.visual!==visual)row.section.dataset.visual=visual;

   row.section.title=reason||(state.active&&timeKnown?'当前步骤：'+step:label);
   if(indicator.aiRetry)problems.push(names[module]+'正在重试 AI 请求');
  }
  const note=unavailable||message||Object.values(actionErrors).join(' · ')||problems.join(' · ');notices.hidden=!note;setText(notices,note);
  root.dataset.consoleFault=String(Boolean(unavailable||message||slow));
  const title='打开灯神控制台 · '+(note||summary.textContent||'读取中…');
  if(footer.firstElementChild.title!==title)footer.firstElementChild.title=title;
 }
 footer.querySelector('[data-a="settings"]').onclick=e=>{
  globalThis.DengshenMotion?.remember(e.currentTarget);
  return act(()=>api.call({kind:'OPEN_PANEL',section:'analytics'}));
 };
 footer.querySelector('[data-a="logs"]').onclick=()=>act(()=>api.call({kind:'OPEN_PANEL',section:'logs'}));
 chrome.storage.onChanged.addListener((changes,area)=>{
  if(area!=='local')return;
  if(![...Object.values(keys),'xAssistantPostingCopiesV1','xAssistantAIStatusV2',P.KEY].some(key=>changes[key]))return;
  for(const [name,key] of Object.entries(keys))if(changes[key])states[name]=changes[key].newValue||{};
  if(changes.xAssistantPostingCopiesV1?.newValue?.rows?.some(row=>row.enabled===true))delete commandIssues.posting;
  if(changes.xAssistantAIStatusV2)ai=changes.xAssistantAIStatusV2.newValue||{};
  if(changes[P.KEY])merge(changes[P.KEY].newValue);else render();
 });
 async function refresh(){
  await globalThis.XAssistantWorkspace.ready;
  const [snapshot,data]=await Promise.all([api.call({kind:'SERVICE_GET'}),local().get([...Object.values(keys),'xAssistantAIStatusV2'])]);
  for(const [name,key] of Object.entries(keys))if(!states[name]||Number(data[key]?.revision)>Number(states[name]?.revision))states[name]=data[key]||{};
  ai=data.xAssistantAIStatusV2||{};loaded=true;merge(snapshot);
 }
 refresh().catch(error=>{unavailable||=error.message||'控制台连接失败';render();});
 // Pure UI updates only; ordinary browsing tabs never poll or execute workers.
 const timer=setInterval(()=>{if(!document.hidden)render();},1000);
 window.addEventListener('x-assistant-invalidate',event=>{clearInterval(timer);unavailable=event.detail?.reason||'扩展已更新，请刷新页面';render();});
 window.addEventListener('pagehide',()=>clearInterval(timer),{once:true});
 globalThis.XAssistantConsole={refresh,render};render();
})();
