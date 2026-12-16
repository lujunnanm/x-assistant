// A background readback can finish *after* the reply scanner stopped. Bind
// that result to the original transaction, not to the latest toast or tab URL.
// A retained pin has a rotated worker token, but the same document identity.
export async function settledInlineReply(read,account,worker,run){
 const id=run?.rowId;
 if(!worker||!/^\/[a-z0-9_]{1,15}$/.test(account)||!run?.runId||run.account!==account||
    run.active!==false||run.phase!=='stopped'||run.submittedAt||run.sending||run.pendingSend||run.claimPending||
    !Number.isInteger(worker.tabId)||worker.pinnedByService!==worker.tabId||worker.unverifiedTab||
    run.owner!==worker.tabId||!worker.documentId||!run.documentId?.startsWith(worker.documentId+':')||
    worker.workspaceIdentity!==run.documentId||!/^\d{1,20}$/.test(id)||typeof run.text!=='string'||!run.text.trim())return;
 const [claims,replies]=await Promise.all([read('xAssistantReplyClaimsV1'),read('xAssistantNotificationRepliesV1')]);
 const c=claims?.[account]?.[id],entry=replies?.[account]?.records?.[id],proof=c?.receipt;
 if(!c?.claimId||c.module!=='notifications'||c.owner!==run.owner||c.documentId!==run.documentId||c.runId!==run.runId||
    !worker.pendingPin&&c.workerToken!==worker.token||!entry||entry.text!==run.text||
    typeof entry.author!=='string'||!/^[a-z0-9_]{1,15}$/i.test(entry.author))return;
 const confirmed=c.status==='confirmed'&&proof?.kind==='confirmed'&&proof.evidence==='target_readback'&&
  proof.parentId===id&&/^[1-9]\d{0,19}$/.test(proof.postId)&&proof.postId!==id&&proof.url==='https://x.com'+account+'/status/'+proof.postId&&
  (entry.status==='unknown'&&entry.reasonCode==='PENDING_TARGET_READBACK'||entry.status==='confirmed'&&entry.receipt?.postId===proof.postId);
 const duplicate=c.status==='duplicate_skipped'&&entry.status==='duplicate_skipped'&&entry.reasonCode==='PLATFORM_DUPLICATE'&&
  [proof,entry.receipt].every(r=>r?.kind==='rejected'&&r.reason==='duplicate'&&r.evidence==='x_notice');
 if(!confirmed&&!duplicate)return;
 return {path:'/'+entry.author.toLowerCase()+'/status/'+id,text:entry.text};
}

// Read-only preflight before repairing or replacing a work tab. Never closes a popup or clears a draft.
export async function prepareWorkerRepair(tab,account,{module,replaceTab=false,documentId=null,settledReply=null}={}){
 if(new URL(tab.url||'about:blank').origin!=='https://x.com')
  throw Error('原工作页已离开 X，请先在该页返回 X，再点恢复；不会另开页面');
 if(tab.discarded||tab.pendingUrl&&tab.pendingUrl!==tab.url)throw Object.assign(Error('原工作页正在切换或已挂起，请就绪后恢复'),{code:'PAGE_NOT_READY'});
 const proof=module==='notifications'&&replaceTab&&documentId?settledReply:null;
 const target={tabId:tab.id,frameIds:[0]};
 const inspect=async()=>chrome.scripting.executeScript({target,world:'ISOLATED',args:[proof],func:(proof)=>{
  if(typeof globalThis.DengshenXRead?.profile!=='function')return {url:location.href,missingReader:true};
  const account=globalThis.DengshenXRead?.profile()?.getAttribute('href')?.toLowerCase();
  const writers=[...document.querySelectorAll('[contenteditable="true"]')].filter(e=>e.textContent?.trim());
  const alreadyHandled=()=>{
   if(!proof||writers.length!==1||location.pathname.toLowerCase().replace(/\/$/,'')!==proof.path)return false;
   const editor=writers[0],scope=editor.closest('[data-testid="inline_reply_offscreen"]');
   if(!scope||!scope.closest('[data-testid="primaryColumn"]')||editor.closest('article,[role="dialog"]')||
      !editor.closest('[data-testid="tweetTextarea_0"]')||scope.querySelectorAll('[data-testid="tweetButtonInline"]').length!==1)return false;
   const cell=scope.closest('[data-testid="cellInnerDiv"]');
   if(!cell||![...cell.querySelectorAll('article a[href]')].some(a=>
    a.pathname?.toLowerCase()===proof.path&&a.origin===location.origin&&a.querySelector('time')))return false;
   const blocks=editor.querySelectorAll('[data-contents="true"] > [data-block="true"]');
   const text=blocks.length?[...blocks].map(b=>b.textContent||'').join('\n'):(editor.innerText??editor.textContent);
   const normal=s=>s.replace(/\r\n?/g,'\n').replace(/\u00a0/g,' ').replace(/\n+$/,'');
   return normal(text)===normal(proof.text);
  };
  const draft=!!document.querySelector('[data-testid="attachments"],[data-testid="pollCreator"]')||
   [...document.querySelectorAll('input[type="file"]')].some(e=>e.files?.length)||
   writers.length>0&&!alreadyHandled();
  // Retained hidden modal shells are not an open dialog. Keep actual draft
  // content protected even when hidden, including files still being uploaded.
  const popup=[...document.querySelectorAll('[role="dialog"],[role="alertdialog"]')].some(e=>{
   const style=getComputedStyle(e);
   return !e.hidden&&!e.closest('[hidden],[aria-hidden="true"],[inert]')&&e.getClientRects().length>0&&style.display!=='none'&&!['hidden','collapse'].includes(style.visibility);
  });
  return {url:location.href,account,draft,popup,primary:!!document.querySelector('[data-testid="primaryColumn"]')};
 }});
 // A reload retires the old isolated world without re-running document_start
 // in retained pins. Restore only the read adapter, never the task scripts.
 let expected=replaceTab?documentId:null;
 const checkDocument=hit=>{
  // Some Ego versions omit documentId. Still require URL and account evidence.
  if(typeof hit?.documentId!=='string')return;
  if(expected&&hit.documentId!==expected)throw Object.assign(Error('原固定页文档已变化，请核对并手动关闭旧页后重开'),{code:'WORKER_REPLACED'});
  expected=hit.documentId;
 };
 const read=async()=>{
  const [hit]=await inspect();
  checkDocument(hit);
  if(hit?.result?.url!==tab.url)throw Object.assign(Error('原工作页地址已变化，请核对原页后重试'),{code:'PAGE_NOT_READY'});
  return hit;
 };
 let probe=await read();
 if(probe.result.missingReader){
  const [loaded]=await chrome.scripting.executeScript({target,world:'ISOLATED',files:['x-recognition.js']});
  checkDocument(loaded);
  probe=await read();
 }
 if(!probe.result.account)throw Object.assign(Error('未能确认原工作页的登录账号，请查看原页后重试'),{code:'PAGE_NOT_READY'});
 if(probe.result.account!==account)throw Object.assign(Error('原工作页账号或页面发生变化，请在原页确认后恢复'),{code:'ACCOUNT_CHANGED'});
 if(probe.result.draft)throw Object.assign(Error('原工作页有未发送草稿，请先处理后恢复；不会另开页面'),{code:'RESIDUAL_DRAFT'});
 if(probe.result.popup)throw Object.assign(Error('原工作页有打开的弹窗，请先处理；不会自动关闭弹窗或另开页面'),{code:'RESIDUAL_POPUP'});
 if(module==='notifications'&&!replaceTab&&!probe.result.primary)throw Object.assign(Error('X 主栏尚未就绪，延后只读检查，不刷新页面'),{code:'PAGE_NOT_READY'});
 return {ready:true,url:probe.result.url,account:probe.result.account};
}
