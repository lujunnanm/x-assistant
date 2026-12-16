// Both reply modules call this only after opening the verified target detail.
(() => {
  const MAX_OWN_TURNS=3;
  // Only one already-claimed notification can be prepared. This is a bound on
  // overlapping read/generation work, never a reduction in the send interval.
  const PREPARE_AHEAD_MS=12000;
  const STABLE_MS=200, REPAINT_MS=3000;
  async function generate({row,account,module,runId,signal,deadline=Infinity,notBefore=0,validate=()=>{}}){
    const T=globalThis.XAssistantTasks,D=globalThis.XAssistantDOM;
    const guard=()=>{T.check(signal,deadline);globalThis.XAssistantWorkspace?.check(signal);if(D.account()!==account.toLowerCase())throw new T.TaskError('ACCOUNT_CHANGED','读取对话时账号变化');validate();};
    const blockedVideo=()=>module==='notifications'?D.replyVideoOnly?.(row):D.replyHasVideo?.(row);
    const videoSkip=()=>({action:'skip',text:'',postId:row.id,skipReason:'video_post'});
    const cooldownAt=Number.isFinite(notBefore)?notBefore:0;
    const notification=module==='notifications';
    const waitCooldown=async recheck=>{
      if(Date.now()<cooldownAt)globalThis.XAssistantWorkspace?.progress?.(recheck?'回复已准备，等待冷却结束':'等待回复冷却结束',{until:cooldownAt});
      while(Date.now()<cooldownAt){
        await T.sleep(Math.min(1000,cooldownAt-Date.now()),signal,deadline);
        guard();if(blockedVideo())return false;
        if(recheck)await recheck();
      }
      guard();return !blockedVideo();
    };
    guard();if(blockedVideo())return videoSkip();
    const read=()=>{guard();return D.replyContext(row,account);};
    globalThis.XAssistantWorkspace?.progress?.('读取原帖、当前对话分支和已确认回复');
    // Require two complete, identical reads. No old fields are merged into a
    // newly loaded card, and a partial read breaks the stability interval.
    const stable=(probe,timeout)=>{
      let previous,since;
      return T.waitForPage(()=>{
        const value=probe();
        if(!value){previous=undefined;return null;}
        const key=JSON.stringify(value);
        if(key!==previous){previous=key;since=Date.now();return null;}
        return Date.now()-since>=STABLE_MS?value:null;
      },{signal,deadline,timeout,interval:STABLE_MS});
    };
    const beforeEdit=()=>{
      guard();
      if(!notification||!globalThis.document)return;
      if(D.dialogs?.().length||document.querySelector('[role="alertdialog"],[data-testid="attachments"],[data-testid="pollCreator"]')||
        [...document.querySelectorAll('input[type="file"]')].some(e=>e.files?.length)||
        [...document.querySelectorAll('[contenteditable="true"]')].some(e=>(globalThis.XAssistantCore?.editorText?.(e)??e.textContent??'').trim()))
        throw Object.assign(new T.TaskError('RESIDUAL_DRAFT','详情已有草稿或弹窗，保留现场'),{preserveDrafts:true});
    };
    let context=notification?await stable(read,5000):await T.waitForPage(read,{signal,deadline,timeout:5000});
    guard();
    if(blockedVideo())return videoSkip();
    if(!context)return {action:'skip',text:'',postId:row.id,skipReason:'context_unavailable'};
    // Interaction conversations end after MAX_OWN_TURNS replies by this account in the same branch.
    // 灯神 2 回帖 has no turn cap: the model decides when a conversation has ended.
    const owner=account.toLowerCase().replace(/^\//,'');
    if(module!=='notifications'&&context.history.filter(item=>String(item.author||'').toLowerCase()===owner).length>=MAX_OWN_TURNS)
      return {action:'skip',text:'',postId:row.id,skipReason:'conversation_ended'};
    const containsImages=value=>[value.root,...value.history,value.target].some(item=>item.imageUrls?.length);
    const ahead=module==='notifications'&&cooldownAt-Date.now()<=PREPARE_AHEAD_MS;
    if(!containsImages(context)&&Date.now()<cooldownAt&&!ahead){
      if(!await waitCooldown())return videoSkip();
      context=notification?await stable(read,5000):read();
      if(!context)return {action:'skip',text:'',postId:row.id,skipReason:'context_unavailable'};
    }
    const snapshot=JSON.stringify(context),hasImages=containsImages(context);
    const verify=(allowWait=false)=>{
      guard();
      if(blockedVideo())throw new T.TaskError('VIDEO_POST','目标评论只有无法读取的视频，未发送');
      const live=read();
      if(JSON.stringify(live)===snapshot)return live;
      if(!notification)throw new T.TaskError('TARGET_UPDATED','生成后原帖、图片或对话内容已变化，未发送');
      // A verified read-only card can authorize waiting, never using an editor.
      const card=!live&&allowWait&&D.missingReplyControlsContext?.(row,account);
      if(card&&JSON.stringify(card)===snapshot)return null;
      if(!live&&!card&&allowWait&&D.missingAncestorText?.(row,account,context))return null;
      const missingEditor=!live&&!card&&D.detailReply?.(row,true)?.reason==='controls';
      const snapshotIssue=live||card?'context_changed':missingEditor?'editor_unavailable':'context_unavailable';
      const why=live||card?'原帖、图片或对话已变化':missingEditor?'回复控件暂时无法核对':'对话暂时无法完整读取';
      throw Object.assign(new T.TaskError('TARGET_UPDATED',why+'，未发送'),{snapshotIssue});
    };
    // Only before handing the text to the editor, and only once per claim.
    // Validation during editing or submission remains synchronous and strict.
    let repaint=false;
    const validatePrepared=()=>{verify();};
    const recheck=async()=>{
      beforeEdit();
      if(verify(notification&&!repaint))return;
      repaint=true;
      const doc=globalThis.document;
      const events=['pointerdown','keydown','beforeinput','input','paste','drop','submit','change'];
      let touched=false;
      const touch=e=>{if(e.isTrusted)touched=true;};
      const waiting=()=>{
        if(touched)throw Object.assign(new T.TaskError('RESIDUAL_DRAFT','等待回复框时检测到手动操作，保留现场'),{preserveDrafts:true});
        beforeEdit();
        return verify(true);
      };
      globalThis.XAssistantWorkspace?.progress?.('等待页面稳定，重新核对原评论');
      for(const type of events)doc?.addEventListener?.(type,touch,true);
      try{
        const restored=await stable(waiting,REPAINT_MS);
        if(!restored){
          waiting();validatePrepared(); // report the current cause if still missing
          throw Object.assign(new T.TaskError('TARGET_UPDATED','页面未稳定，未发送'),{snapshotIssue:'context_unavailable'});
        }
        waiting();validatePrepared();
      }finally{for(const type of events)doc?.removeEventListener?.(type,touch,true);}
    };
    beforeEdit();
    globalThis.XAssistantWorkspace?.progress?.(hasImages?'正在读图并生成回复':'正在根据对话生成回复');
    const generated=await T.bounded(()=>globalThis.XAssistantRuntime.call({kind:module==='notifications'?'AI_NOTIFICATION_REPLY':'AI_REPLY',runId,post:{id:row.id,text:context.target.text,context}}),{signal,deadline});
    guard();
    if(blockedVideo())return videoSkip();
    if(generated.postId!==row.id)throw new T.TaskError('TARGET_MISMATCH','AI 回复目标不匹配');
    await recheck();
    // No editor is opened before this deadline. Re-validate the full context
    // after every wait and at submission, even if generation finishes early.
    if(!await waitCooldown(recheck))return videoSkip();
    validatePrepared();
    return {...generated,sourceText:context.target.text,validatePrepared,...(repaint?{repaintRecovered:true}:{})};
  }
  globalThis.XAssistantReplyPreparation={generate,PREPARE_AHEAD_MS};
})();
