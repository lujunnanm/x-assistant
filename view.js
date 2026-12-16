(()=>{
 if(document.getElementById('x-assistant-float'))return;
 const root=document.createElement('aside');root.id='x-assistant-float';root.dataset.license='locked';root.setAttribute?.('aria-label','灯神控制台');root.innerHTML=`
 <header></header>
 <section data-module="interaction"><button type="button" class="module-icon" role="switch" aria-checked="false" aria-label="互动模块" disabled><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M17 6.8h.8a3.7 3.7 0 0 1 3.7 3.7v4.6a3.7 3.7 0 0 1-3.7 3.7v2.1l-3.1-2.1h-2.3a3.7 3.7 0 0 1-3.6-3.1"/><path d="M6 3.2h7.2A3.8 3.8 0 0 1 17 7v4.1a3.8 3.8 0 0 1-3.8 3.8H8l-3.1 2.3v-2.4a3.8 3.8 0 0 1-2.7-3.6V7A3.8 3.8 0 0 1 6 3.2Z"/><path d="M6 7.7h7.1M6 10.5h5.2"/></svg></button><span class="state-lamp" role="status" data-state="off" hidden>已停止</span><div class="status" data-status="interaction" role="status" hidden>互动模块已停止</div></section>
 <section data-module="posting"><button type="button" class="module-icon" role="switch" aria-checked="false" aria-label="发帖模块" disabled><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="m4.1 17.9 1.4-5.1L16.1 2.3a1.5 1.5 0 0 1 2.1 0l2.6 2.6a1.5 1.5 0 0 1 0 2.1L10.2 17.5Z"/><path d="m14 4.4 4.7 4.7M5.5 12.8l4.7 4.7M3.5 21.2h17"/></svg></button><span class="state-lamp" role="status" data-state="off" hidden>已停止</span></section>
 <section data-module="notifications"><button type="button" class="module-icon" role="switch" aria-checked="false" aria-label="回帖模块" disabled><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.4a8.5 8.5 0 0 1-8.5 8.5H4l1.8-4a8.5 8.5 0 1 1 15.2-4.5Z"/><path d="M8.6 11.7h.1m3.7 0h.1m3.7 0h.1"/></svg></button><span class="state-lamp" role="status" data-state="off" hidden>已停止</span><div class="status" data-status="notifications" role="status" hidden>回帖已停止</div></section>
 <section data-module="followback"><button type="button" class="module-icon" role="switch" aria-checked="false" aria-label="回关模块" disabled><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="7.4" r="3.5"/><path d="M2.8 20.4v-1.3a6.2 6.2 0 0 1 10.6-4.4m1.8 2.5 2.5 2.5 4-4.6"/></svg></button><span class="state-lamp" role="status" data-state="off" hidden>已停止</span></section>
`;document.documentElement.append(root);
root.dataset.build=chrome.runtime.getManifest().version;

 const invalidate=message=>window.dispatchEvent(new CustomEvent('x-assistant-invalidate',{detail:{reason:message}}));
 // A retired content script cannot handle clicks. The analytics teardown
 // may unslot the toolbar synchronously, so remove this exact node last.
 window.addEventListener('x-assistant-invalidate',event=>{
  if(event.detail?.code==='EXTENSION_CONTEXT_INVALIDATED')queueMicrotask(()=>root.remove());
 },{once:true});
 window.addEventListener('x-assistant-invalidate',event=>{const message=event.detail?.reason||'扩展已更新，请刷新页面';root.querySelectorAll('button').forEach(button=>button.disabled=true);root.querySelectorAll('[role="status"]').forEach(status=>status.textContent=message);},{once:true});
 // A sleeping MV3 worker may miss one heartbeat. Stop only on repeated failures.
 let heartbeatFailures=0,heartbeatPending=false;
 const heartbeat=setInterval(async()=>{
  if(heartbeatPending)return;
  heartbeatPending=true;let timeout;
  try{
   await Promise.race([globalThis.XAssistantRuntime.call({kind:'PING'}),new Promise((_,reject)=>{timeout=setTimeout(()=>reject(Error('后台响应超时')),4000);})]);
   heartbeatFailures=0;
  }catch(error){
   if(globalThis.XAssistantRuntime.retired()){clearInterval(heartbeat);return;}
   if(++heartbeatFailures>=3){clearInterval(heartbeat);invalidate(/Extension context invalidated/i.test(error.message)?'扩展已更新，请刷新当前 X 页面':'后台连续 3 次连接失败，已安全停止。请刷新页面后重试');}
  }finally{clearTimeout(timeout);heartbeatPending=false;}
 },30000);
 window.addEventListener('x-assistant-invalidate',()=>clearInterval(heartbeat),{once:true});
 window.addEventListener('pagehide',()=>clearInterval(heartbeat),{once:true});
 const timerRenders=[];
 root.querySelectorAll('section').forEach(section=>{
 const posting=section.dataset.module==='posting',notification=section.dataset.module==='notifications';
 const moduleName={posting:'发帖',interaction:'互动',notifications:'回帖',followback:'回关'}[section.dataset.module];
 const timer=document.createElement('button');timer.type='button';timer.disabled=true;timer.className='countdown';timer.innerHTML='<span>—</span>';section.insertBefore(timer,section.querySelector('.state-lamp'));
 let lastText='',textDeadline=null;
 const sync=()=>{
  const output=section.querySelector('.status'),text=output?.textContent?.trim()||'',lamp=section.querySelector('.state-lamp');
  const routine=/^(?:互动|发帖|回帖|回关|清理)?(?:模块)?已停止(?:\s*·.*)?$/.test(text);
  const error=/(?:异常|失败|错误|无法|未知|超时|中断|断开|不一致|未确认|未成功|不匹配|已更新|未找到|请刷新|失效|未配置|余额|额度|安全停止)/.test(text.replace('（并非发送失败）',''));
  // Scheduler ownership outranks stale driver steps while a module has yielded.
  const yielding=!!lamp&&lamp.dataset.state!=='on'&&(!posting||lamp.dataset.state==='off');
  const showDetail=!lamp||error;
  if(output)output.hidden=!showDetail;
  if(lamp){lamp.dataset.quiet=String(showDetail);lamp.setAttribute('aria-hidden',String(showDetail&&root.dataset?.workspace!=='managed'));}
  const match=text.match(/(?:下次(?:发帖|回帖|回关|清理|检查)\s*|下一条\s*·?\s*|等待下一帖\s*·?\s*|·\s*)([0-9]+(?:\.[0-9]+)?)\s*秒/);
  if(text!==lastText){lastText=text;textDeadline=match?Date.now()+Number(match[1])*1000:null;}
  const liveSeconds=textDeadline!==null&&(!yielding||notification&&/\b下一条\b|下一条/u.test(text))?Math.max(0,(textDeadline-Date.now())/1000):null;
  const deadlineSeconds=section.dataset?.nextAt&&Number.isFinite(Number(section.dataset.nextAt))?Math.max(0,(Number(section.dataset.nextAt)-Date.now())/1000):null;
  const remaining=liveSeconds??deadlineSeconds;
  const seconds=remaining===null?null:Math.ceil(remaining);
  const value=seconds===null?'—':seconds>=60?`${Math.floor(seconds/60)}:${String(Math.floor(seconds%60)).padStart(2,'0')}`:String(seconds);
  if(timer.querySelector('span').textContent!==value)timer.querySelector('span').textContent=value;
  timer.setAttribute('aria-label',`${timer.dataset?.actionLabel||`查看${moduleName??''}工作页`}，${seconds===null?'暂无倒计时':`剩余 ${seconds} 秒`}`);

  if(root.dataset?.workspace!=='managed')section.title=error||!yielding?text:lamp?.textContent||text;
 };new MutationObserver(sync).observe(section,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['data-state','data-next-at']});sync();
 timerRenders.push(sync);
 });
 const countdownTick=setInterval(()=>{if(!document.hidden)timerRenders.forEach(sync=>sync());},1000);
 window.addEventListener('x-assistant-invalidate',()=>clearInterval(countdownTick),{once:true});
 window.addEventListener('pagehide',()=>clearInterval(countdownTick),{once:true});
})();
