// One lightweight console on every X page; only managed worker tabs execute tasks.
(() => {
 const local=()=>globalThis.XAssistantRuntime?.storage||chrome.storage.local;
 const root=document.getElementById('x-assistant-float');if(!root)return;
 const api=globalThis.XAssistantRuntime,P=globalThis.XAssistantServicePolicy;
 const names={posting:'发帖',interaction:'互动',notifications:'回帖',followback:'回关'};
 const keys={posting:'xAssistantPostingV1',interaction:'xAssistantRuntimeV1',notifications:'xAssistantNotificationsRuntimeV1',followback:'xAssistantFollowbackRuntimeV1'};
 let service={enabled:false,selected:{posting:false,interaction:false,notifications:false,followback:false},workers:{}},states={},ai={},loaded=false,busy=false,unavailable='',message='';
 const commandIssues={}, actionErrors={};
 const self=()=>document.querySelector('[data-testid="AppTabBar_Profile_Link"]')?.getAttribute('href')?.toLowerCase();
 const uncertain=s=>s?.phase==='unknown'||!s?.active&&['submitting','deleting'].includes(s?.phase);
 const connectStartedAt=Date.now(),CONNECT_TIMEOUT_MS=12000;
 let restarting=null;
 const reviewBeforeRecovery=new Set(['SEND_UNKNOWN','RESIDUAL_DRAFT','RESIDUAL_POPUP','ACCOUNT_CHANGED','PAGE_CHANGED',
  'RATE_LIMIT','FOLLOW_RATE_LIMIT','RETRY_WAIT','WORKER_REPLACING']);
 const stamp=ms=>Number.isFinite(ms)?new Date(ms+8*3600000).toISOString().slice(11,19):'';
 const setText=(node,value)=>{if(node.textContent!==value)node.textContent=value;};
 const controls=document.createElement('div');controls.className='master-control';
 const wordmark=chrome.runtime.getURL('icons/dengshen-switch-wordmark.png');
 controls.innerHTML=`<button type="button" data-a="service-toggle" role="switch" aria-checked="false" aria-label="开启灯神" disabled><span class="dengshen-wordmark" aria-hidden="true"><img class="dengshen-stroke dengshen-stroke--deng" src="${wordmark}" width="1774" height="887" alt=""><img class="dengshen-stroke dengshen-stroke--shen" src="${wordmark}" width="1774" height="887" alt=""><img class="dengshen-stroke dengshen-stroke--dot" src="${wordmark}" width="1774" height="887" alt=""></span></button>`;
 root.querySelector('header').prepend(controls);const master=controls.querySelector('button');
 const summary=document.createElement('div');summary.className='service-summary';summary.setAttribute('role','status');controls.after(summary);
 const notices=document.createElement('div');notices.className='workspace-notice';notices.setAttribute('role','status');notices.hidden=true;root.append(notices);
 const footer=document.createElement('nav');footer.className='workspace-links';footer.setAttribute('aria-label','控制台工具');
 footer.innerHTML='<button type="button" data-a="settings">设置</button><button type="button" data-a="logs">日志</button><span>发帖 · 全天 24 小时</span>';root.append(footer);
 const rows={};
 root.insertBefore(root.querySelector('[data-module="posting"]'),root.querySelector('[data-module="interaction"]'));
 for(const module of Object.keys(names)){
  const section=root.querySelector(`[data-module="${module}"]`),focus=section.querySelector('.countdown');
  const selection=section.querySelector('.module-icon');
  const issue=document.createElement('div');issue.id='dengshen-'+module+'-diagnostic';issue.className='module-issue';issue.hidden=true;
  const detail=document.createElement('span');issue.append(detail);section.append(issue);
  selection.setAttribute('aria-describedby',issue.id);
  const row={section,selection,focus,issue,detail,lamp:section.querySelector('.state-lamp'),action:'toggle'};
  selection.onclick=event=>event?.detail>1?Promise.resolve():act(async()=>{
   const action=row.action,token=service.workers?.[module]?.token;
   if(action==='library'){await api.call({kind:'OPEN_PANEL',section:'library'});return;}
   if(action==='inspect'){await api.call({kind:'SERVICE_FOCUS',module});return;}
   if(action==='review'||action==='replace'){
    if(!self()||self()!==service.account?.toLowerCase())throw Error('请在原账号登录后恢复');
    if(action==='review'&&!await api.review(module,self()))return;
    // While the master is off, review can settle the old result without
    // starting anything. Do not close a work tab in this state.
    if(!service.enabled)return;
    restarting=module;render();
    try{merge(await api.call({kind:'SERVICE_REPLACE_WORKER',module,account:self(),token}));}
    finally{restarting=null;}
    return;
   }
   if(module==='interaction'&&!service.selected?.interaction&&!await globalThis.XAssistantEntry?.searchEnabled())await globalThis.XAssistantHomeTimeline?.rememberCurrent();
   const next=await api.call({kind:'SERVICE_SET',selected:{[module]:!service.selected?.[module]},account:self()});
   delete commandIssues[module];merge(next);
  },module);
  focus.onclick=()=>act(()=>api.call(commandIssues[module]?.code==='POST_LIBRARY_EMPTY'?{kind:'OPEN_PANEL',section:'library'}:{kind:'SERVICE_FOCUS',module}));
  rows[module]=row;
 }
 function merge(value){if(value&&(!Number.isFinite(value.revision)||!Number.isFinite(service.revision)||value.revision>=service.revision))service=value;render();}
 async function act(fn,module){
  if(!loaded||busy||unavailable)return;busy=true;message='';if(module)delete actionErrors[module];render();
  try{await globalThis.XAssistantWorkspace.ready;await fn();}
  catch(error){
   // An unavailable posting library is a posting prerequisite, not a failed
   // master switch. Never change module selection or enable copy to hide it.
   if(error.code==='POST_LIBRARY_EMPTY')commandIssues.posting={code:error.code,message:error.message};
   else if(module&&error.code!=='EXTENSION_CONTEXT_INVALIDATED')actionErrors[module]=error.message||'操作未完成，请稍后重试';
   else message=error.message||'操作未完成，请稍后重试';
  }
  finally{busy=false;render();}
 }
 function render(){
  const postingWorking=P.isModuleWorking('posting',Date.now()),enabled=!!service.enabled;
  const optional=['interaction','notifications','followback'].filter(module=>service.selected?.[module]===true);
  const postingSelected=service.selected?.posting===true,working=postingSelected&&postingWorking||optional.length>0;
  root.dataset.workspace='managed';root.dataset.running=String(enabled&&working);root.dataset.serviceEnabled=String(enabled);
  // A slow HELLO / SERVICE_GET is not evidence of an enabled or disabled service.
  // Surface the wait from our existing render clock; never retry a start on timeout.
  const slow=!loaded&&Date.now()-connectStartedAt>=CONNECT_TIMEOUT_MS;
  master.title=enabled?'关闭灯神':'开启灯神';master.setAttribute('aria-label',master.title);master.setAttribute('aria-checked',String(enabled));master.disabled=!loaded||busy||!!unavailable||!enabled&&!self();
  setText(summary,unavailable?'控制台不可用 · 请刷新页面或重新加载扩展':slow?'扩展后台未响应，未确认任务已启动。请刷新页面或重新加载扩展。':!loaded?'正在连接控制台':!enabled?'点击开启灯神':service.trial?'单轮诊断 · 不执行发帖':working?'已开启 · 工作页由插件管理':'已开启 · 请选择模块');
  const problems=[];
  for(const module of Object.keys(names)){
   const row=rows[module],state=states[module]||{},worker=service.workers?.[module]||{},selected=service.selected?.[module]===true;
   row.section.hidden=false;row.section.dataset.selected=String(selected);
   row.selection.disabled=!loaded||busy||!!unavailable;
   const copyIssue=module==='posting'&&commandIssues.posting;
   row.focus.disabled=(!Number.isInteger(worker.tabId)&&!copyIssue)||busy||!!unavailable;
   row.focus.title=copyIssue?'打开发帖文案库':'查看'+names[module]+'工作页';
   row.focus.dataset.actionLabel=row.focus.title;
   const working=P.isModuleWorking(module,Date.now());
   const trialSkipped=Boolean(service.trial&&!['interaction','notifications'].includes(module));
   const blocked=['blocked','missing','error'].includes(worker.status)||uncertain(state);
   const waiting=state.active&&['waiting','paused_waiting'].includes(state.phase);
   const activity=state.activity,now=Date.now();
   const timeKnown=Number.isFinite(activity?.at)&&(!activity.runId||activity.runId===state.runId);
   const waitUntil=Math.max(waiting&&Number.isFinite(state.nextAt)?state.nextAt:0,timeKnown&&Number.isFinite(activity.until)?activity.until:0);
   const staleSince=P.workerStaleSince(worker,state);
   const stalled=enabled&&selected&&working&&!trialSkipped&&!blocked&&worker.status!=='retrying'&&staleSince>0&&now-staleSince>=P.WORKER_STALE_MS;
   const recent=state.lastIssue,step=timeKnown?activity.step:'等待工作页就绪';
   const queuedFollowbackRestart=module==='followback'&&worker.followbackRestart===true&&enabled&&selected;
   let label=queuedFollowbackRestart||worker.restartAt?'等待重启':trialSkipped?'本次不测':!selected?'未启用':!enabled?'待命':!working?'休息中':['followback','interaction'].includes(module)&&uncertain(state)?'核对中':blocked?'待处理':stalled?'无进展':state.active?(waiting||waitUntil>now?'等待中':'运行中'):worker.status==='retrying'?'稍后重试':worker.status==='starting'?'准备中':module==='followback'?'未运行':'等待中';
   if(state.active&&(!enabled||!working||!selected))label='收尾中';
   if(copyIssue&&!state.active&&!blocked)label='待文案';
   setText(row.lamp,label);row.lamp.dataset.state=blocked||stalled?'warn':state.active?'on':enabled&&selected&&working&&!trialSkipped?'wait':'off';
   const deadline=worker.restartAt?String(worker.restartAt):state.active&&waitUntil>now?String(waitUntil):enabled&&selected&&Number.isFinite(worker.retryAt)?String(worker.retryAt):'';
   if(row.section.dataset.nextAt!==deadline)row.section.dataset.nextAt=deadline;
   const info=[];
   if(restarting===module)info.push('正在重开'+names[module]+'工作页…');
   if(actionErrors[module])info.push(actionErrors[module]);
   if(copyIssue)info.push(copyIssue.message+'；点击发帖图标打开文案库');
   if(queuedFollowbackRestart)info.push('回关稍后自动重开：'+(worker.error||'工作页异常'));
   else if(blocked)info.push(uncertain(state)?(module==='followback'?'仅在当前页核对回关结果；如未显示该账号，请打开工作页定位，不会自动滚动或重复关注':module==='interaction'?'互动回复最多核对 30 秒；超时跳过并保留记录，不会重发':'发送结果待核对，不会重发'):worker.status==='missing'?'工作页不可用（原标签页已移除或替换）':worker.error||'工作页需要处理');
   else if(stalled)info.push('已 '+Math.floor((now-staleSince)/1000)+' 秒无进展：'+step);
   else if(worker.status==='retrying'&&worker.error)info.push('稍后重试：'+worker.error);
   else if(!state.active&&state.error)info.push('停止原因：'+state.error);
   // Deferred coverage and skips are real records, not stopped workers. Keep
   // full diagnostics available without presenting a previous run as a new alarm.
   const deferred={PROFILE_VIEWPORT_PENDING:'资料页位置待复核，未检查项保留',THREAD_COMMENTS_PENDING:'评论未全部显示，按单帖补查',THREAD_COMMENTS_FOLDED:'X 折叠了部分回复，未展开，按单帖补查',TARGET_SKIPPED_UNSENT:'目标未核对，已跳过且未发送',LIKE_TARGET:'回复已确认，未核实点赞目标'};
   const history=recent?.runId&&(!state.active||recent.runId!==state.runId);
   const needsReview=recent?.code==='SEND_UNKNOWN'||uncertain(state);
   const pending=deferred[recent?.code];
   const quiet=!info.length&&!needsReview&&(!!history||!!pending);
   const diagnostic=recent?.message?stamp(recent.at)+' '+(recent.code?'['+recent.code+'] ':'')+recent.message+(recent.targetId?' · '+recent.targetId:''):'';
   if(diagnostic)info.push(history&&!needsReview?'上轮记录：'+diagnostic:quiet?'本轮提示：'+(pending||recent.message)+' · '+stamp(recent.at):'上次异常 '+diagnostic);
   const reason=info.join('；');
   row.issue.dataset.tone=quiet?'note':'warning';
   row.issue.dataset.actionFeedback=String(restarting===module||!!actionErrors[module]);
   // 报错时点图标 = 关闭原标签页并重开工作页；平台限流冷却期间除外。
   const limited=(worker.retryReason==='rate_limit'||['RATE_LIMIT','FOLLOW_RATE_LIMIT'].includes(worker.code))&&Number(worker.retryAt)>now;
   const retryingFault=worker.status==='retrying'&&!!worker.error&&!limited;
   const stoppedFault=!state.active&&!!state.error&&['running','stopped'].includes(worker.status);
   const wantsRecovery=enabled&&selected&&!trialSkipped&&(blocked||!!worker.restartAt||stalled||worker.code==='RECOVERY_EXHAUSTED'||retryingFault||stoppedFault);
   row.action=copyIssue?'library':queuedFollowbackRestart&&limited?'toggle':uncertain(state)?(['followback','interaction'].includes(module)?(wantsRecovery?'replace':'inspect'):'review'):wantsRecovery?'replace':'toggle';
   const hint=row.action==='replace'&&!limited?'点图标：关闭原标签页并重开工作页':row.action==='review'&&enabled&&selected?'点图标核对结果，确认后关闭原标签页并重开':'';
   const shown=[reason,hint].filter(Boolean).join('；');
   row.issue.hidden=!shown;setText(row.detail,shown);row.detail.title=quiet?diagnostic:shown;
   const actionLabel=row.action==='library'?'打开发帖文案库':row.action==='review'?'核对'+names[module]+'结果':
    row.action==='inspect'?'查看'+names[module]+'待核对工作页':row.action==='replace'?'恢复'+names[module]+'：关闭原标签页并重开工作页':(selected?'关闭':'开启')+names[module]+'模块';
   row.selection.setAttribute('role',row.action==='toggle'?'switch':'button');
   if(row.action==='toggle')row.selection.setAttribute('aria-checked',String(selected));else row.selection.removeAttribute('aria-checked');
   row.selection.setAttribute('aria-label',actionLabel);
   row.selection.title=[actionLabel,row.action==='toggle'&&!enabled?'总开关关闭':label,reason].filter(Boolean).join(' · ');
   const inUse=enabled&&selected&&working&&!trialSkipped;
   const aiFault=module!=='followback'&&ai[module]?.error&&ai[module]?.retrying;
   const recentFault=recent?.message&&!history&&!pending&&Number.isFinite(recent.at)&&(!timeKnown||recent.at>=activity.at);
   const canSignalRecovery=wantsRecovery&&!uncertain(state)&&!reviewBeforeRecovery.has(worker.code)&&
    !(worker.retryReason==='rate_limit'&&Number(worker.retryAt)>now);
   const recoverySignal=inUse&&(stalled||canSignalRecovery||worker.code==='RECOVERY_EXHAUSTED');
   const errorSignal=copyIssue||uncertain(state)||actionErrors[module]||
    inUse&&(blocked||worker.restartAt||worker.status==='retrying'&&worker.error||!state.active&&state.error||recentFault||aiFault);
   row.section.dataset.signal=recoverySignal?'stalled':errorSignal?'error':inUse?'running':'off';
   row.section.title=reason||(state.active&&timeKnown?'当前步骤：'+step:label);
   if(module!=='followback'&&enabled&&selected&&ai[module]?.error&&ai[module]?.retrying)problems.push(names[module]+'正在重试 AI 请求');
  }
  const note=unavailable||message||Object.values(actionErrors).join(' · ')||problems.join(' · ');notices.hidden=!note;setText(notices,note);
  root.dataset.consoleFault=String(Boolean(unavailable||message||slow));
  master.title=note||summary.textContent;
 }
 master.onclick=event=>event?.detail>1?Promise.resolve():act(async()=>{
  if(!service.enabled&&!self())throw Error('请先登录 X 并等待账号加载完成');
  if(!service.enabled&&service.selected?.interaction&&!await globalThis.XAssistantEntry?.searchEnabled())await globalThis.XAssistantHomeTimeline?.rememberCurrent();
  merge(await api.call({kind:'SERVICE_SET',enabled:!service.enabled,account:self()}));
 });
 footer.querySelector('[data-a="settings"]').onclick=()=>act(()=>api.call({kind:'OPEN_PANEL',section:'overview'}));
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
