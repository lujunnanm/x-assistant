(()=>{
 const instanceId=crypto.randomUUID();
 // Isolated worlds can outlive a reload. A missing runtime.id is terminal *here*,
 // unlike a temporarily sleeping worker. Never issue another extension operation.
 let retired=false;
 const contextError=()=>Object.assign(Error('扩展已更新，请刷新当前页面'),{code:'EXTENSION_CONTEXT_INVALIDATED'});
 const isInvalid=e=>e?.code==='EXTENSION_CONTEXT_INVALIDATED'||/extension context invalidated/i.test(e?.message||'');
 const retire=()=>{if(!retired){retired=true;globalThis.window?.dispatchEvent(new CustomEvent('x-assistant-invalidate',{detail:{reason:contextError().message,code:'EXTENSION_CONTEXT_INVALIDATED'}}));}return contextError();};
 const assertContext=()=>{let id;try{id=globalThis.chrome?.runtime?.id;}catch(e){if(!isInvalid(e))throw e;}if(retired||!id)throw retire();};
 const io=async operation=>{assertContext();try{const value=await operation();assertContext();return value;}catch(e){if(isInvalid(e))throw retire();throw e;}};
 const storage={get:key=>io(()=>chrome.storage.local.get(key)),set:values=>io(()=>chrome.storage.local.set(values))};
 const call=async message=>{const result=await io(()=>chrome.runtime.sendMessage({...message,instanceId}));if(!result?.ok)throw Object.assign(Error(result?.error||'扩展后台未响应，请刷新页面'),{code:result?.code,submitted:result?.submitted,confirmed:result?.confirmed,...(Number.isInteger(result?.httpStatus)&&result.httpStatus>=100&&result.httpStatus<=599?{httpStatus:result.httpStatus}:{}),...(Number.isFinite(result?.retryAt)?{retryAt:result.retryAt}:{})});return result.state;};
 const abort=()=>new DOMException('任务已停止','AbortError');
 const check=signal=>{if(signal?.aborted)throw abort();assertContext();if(signal)globalThis.XAssistantWorkspace?.check(signal);};
 // Hidden tab timers may be coalesced. A short worker-side timer delivers a
 // wake-up only: it neither grants a write permit nor starts a task.
 const sleepPart=(ms,signal,guard)=>new Promise((resolve,reject)=>{
  guard(signal);let settled=false;
  const finish=e=>{if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',cancel);if(e)reject(e);else resolve();};
  const cancel=()=>finish(abort()),timer=setTimeout(()=>finish(),ms);
  signal?.addEventListener('abort',cancel,{once:true});
  if(globalThis.document?.hidden&&globalThis.XAssistantWorkspace?.active?.()&&ms>0){
   call({kind:'WORKER_WAKE',ms:Math.ceil(ms)}).then(()=>finish(),()=>{}); // local timer is the fallback
  }
 });
 const sleepWith=async(ms,signal,guard)=>{
  const end=Date.now()+Math.max(0,ms);
  do{await sleepPart(Math.max(0,Math.min(15000,end-Date.now())),signal,guard);guard(signal);}while(Date.now()<end);
 };
 const sleep=(ms,signal)=>sleepWith(ms,signal,check);
 // Receipt readback after a click does not authorize another click, even on Stop.
 const wakeReadOnly=(ms,signal)=>sleepWith(ms,signal,s=>{if(s?.aborted)throw abort();});
 const runtime=(module,action,extra={})=>call({kind:'RUNTIME',module,action,...extra});
 const review=async(module,account)=>{
  const s=await runtime(module,'get');if(!['unknown','submitting','deleting'].includes(s.phase))return true;
  if(s.active)throw Error('请先结束旧任务，再核对平台记录');
  const action=module==='followback'?'回关':module==='cleanup'?'删除':'发送',postingNote=module==='posting'?'\n\n确认后这条不确定文案会自动停用，其他启用文案继续按顺序发送；不会自动重试本条。':'\n\n只有已核对完成才点“确定”。将保留旧记录，开始新的轮换；不会自动重试旧任务。',accepted=confirm(`上次${action}结果未知。请先在 X 核对并处理这条记录：\n\n`+(s.text||'（请查看平台记录）')+postingNote);
  if(!accepted)return false;
  await runtime(module,'resolve',{runId:s.runId,account,reviewed:true});return true;
 };
 // Share a single display state across every "+" and automation switch in this
 // isolated world. Authority stays with the worker; DOM flags are cosmetic.
 const memberUI=(()=>{
  const tips=new WeakMap(),checking=new WeakSet(),listeners=new Set();
  let status=null,request=null,poll,expiry,closed=false;
  // An offline status is the last confirmed membership, usable until leaseUntil.
  const leased=()=>!status?.offline||status.leaseUntil>Date.now();
  const paid=()=>!closed&&!retired&&leased()&&!status?.refunded&&status?.status==='active'&&Number.isSafeInteger(status.expiresAt)&&status.expiresAt>Date.now();
  const offline=()=>!leased()||status?.status==='unavailable';
  const hint=()=>!status?'正在核对会员…':offline()?'暂时无法核对会员，无需重复付款':'会员功能，暂不可用';
  // Keep the disabled button as the hit target instead of letting a tap
  // reach the host article/link, a drag handle or an ancestor shortcut.
  function stopDisabled(event){
   if(!event.currentTarget.disabled)return;
   if(event.type.startsWith('key')&&!['Enter',' '].includes(event.key))return;
   event.preventDefault();event.stopImmediatePropagation();
  }
  function guard(button){
   for(const type of ['pointerdown','pointerup','mousedown','mouseup','click','auxclick','dblclick','keydown','keyup'])
    button.addEventListener(type,stopDisabled,true);
  }
  function paint(button){
   if(!tips.has(button))return;
   const inactive=['saved','busy'].includes(button.dataset.state);
   const locked=!paid()&&!inactive;
   button.disabled=locked||inactive;
   button.toggleAttribute('data-ds-locked',locked);
   const tip=locked?'「+」改写入库 · '+hint():tips.get(button);
   button.title=tip;button.setAttribute('aria-label',tip);
  }
  function render(){
   clearTimeout(expiry);
   if(paid())expiry=setTimeout(render,Math.min(2147483647,(status.offline?Math.min(status.expiresAt,status.leaseUntil):status.expiresAt)-Date.now()+1));
   for(const button of document.querySelectorAll('button.x-assistant-copy-post'))paint(button);
   for(const fn of listeners)fn();
  }
  function refresh(fresh=false){
   if(closed||retired)return Promise.resolve();
   if(!request)request=call({kind:'PRO_STATUS',fresh}).catch(()=>paid()?status:{status:'unavailable'}).then(next=>{
    const changed=status?.status!==next?.status||status?.expiresAt!==next?.expiresAt||status?.offline!==next?.offline||status?.leaseUntil!==next?.leaseUntil||status?.refunded!==next?.refunded;
    status=next;
    if(changed&&!closed)render();
   }).finally(()=>{request=null;});
   return request;
  }
  const wake=()=>{if(!document.hidden)void refresh();};
  // Only wake the worker; never infer a grant from a local storage event.
  const changed=(delta,area)=>{if(area==='local'&&delta.dengshenLicenseGraceV1)wake();};
  const shutdown=()=>{
   closed=true;clearInterval(poll);clearTimeout(expiry);
   document.removeEventListener('visibilitychange',wake);
   try{chrome.storage.onChanged.removeListener(changed);}catch{}
   listeners.clear();
  };
  function start(){
   if(poll||closed)return;
   poll=setInterval(()=>{if(!paid())wake();},60000);
   document.addEventListener('visibilitychange',wake);
   chrome.storage.onChanged?.addListener(changed);
   window.addEventListener('x-assistant-invalidate',shutdown,{once:true});
   window.addEventListener('pagehide',e=>{if(!e.persisted)shutdown();});
   wake();
  }
  function describe(button,tip){
   if(!tips.has(button))guard(button);
   tips.set(button,tip);paint(button);start();
  }
  function subscribe(fn){listeners.add(fn);fn();start();}
  async function aiReady(){
   const info=await call({kind:'PRO_AI_READY'});
   if(info?.configured===false)await call({kind:'PRO_OPEN_AI'});
   return info?.configured===true;
  }
  // Text rewrites require a provider; a media-only capture does not.
  async function collect(kind,post){
   if(!paid())throw Error('请先核对会员状态');
   if((kind==='NETEASE_REWRITE_ADD'||post.text?.trim()||post.title?.trim())&&!await aiReady())throw Error('请先在 AI 设置接入 API Key');
   if(!paid())throw Error('请先核对会员状态');
   return call({kind,post});
  }
  async function allow(event,button,needsAI=false){
   if(!event?.isTrusted||!button?.isConnected||button.disabled||!paid()||checking.has(button))return false;
   checking.add(button);
   try{
    await refresh();
    if(!paid()||!button.isConnected||button.disabled)return false;
    if(needsAI&&!await aiReady())return false;
    return paid()&&button.isConnected&&!button.disabled;
   }catch{
    if(!closed&&!paid()){status={status:'unavailable'};render();}
    return false;
   }finally{checking.delete(button);}
  }
  return {paid,hint,describe,subscribe,allow,collect,guard};
 })();
 globalThis.XAssistantRuntime={call,runtime,storage,assertContext,isInvalid,retired:()=>retired,sleep,wakeReadOnly,check,abort,review,instanceId,memberUI};
})();
