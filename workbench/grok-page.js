// 在 Grok 页面上发现“灯神情报”时，给一个手动收取按钮。不替你发消息，也不自动导入。
(()=>{
 if(globalThis.__dsWorkbenchGrok)return;globalThis.__dsWorkbenchGrok=true;
 const MARK='dengshen-intel-v1';
 const onGrok=()=>location.hostname==='grok.com'||location.pathname.startsWith('/i/grok');
 let seen='',timer=0,due=0,button=null,payload='',stopped=false;
 function candidate(){
  const blocks=[...document.querySelectorAll('pre')].map(e=>e.textContent).filter(t=>t.includes(MARK)&&!t.includes('<带引号的 ISO 时间>')); // 跳过回显的指令模板
  if(blocks.length)return blocks.join('\n\n');
  const text=(document.querySelector('main')||document.body)?.innerText||'';
  return text.includes(MARK)?text:'';
 }
 function remove(){button?.remove();button=null;}
 function show(label){
  if(!button){
   button=document.createElement('button');button.type='button';button.id='dengshen-grok-collect';
   button.style.cssText='position:fixed;left:16px;bottom:16px;z-index:2147483647;padding:11px 16px;border:1px solid #8feeff;border-radius:10px;background:#18191a;color:#8feeff;font:600 13px system-ui;cursor:pointer;box-shadow:0 8px 24px #0008';
   button.addEventListener('click',collect);document.documentElement.append(button);
  }
  button.textContent=label;button.disabled=false;
 }
 async function collect(event){
  if(!event.isTrusted)return;
  button.disabled=true;button.textContent='正在收进工作台…';
  try{
   const response=await chrome.runtime.sendMessage({kind:'WB_GROK_IMPORT',text:payload});
   if(!response?.ok)throw Error(response?.error||'后台未响应');
   const s=response.state;
   show('已收进：帖子 +'+s.posts+' · 资讯 +'+s.news+' · 选题 +'+s.topics+' · 稿子 +'+s.drafts+(s.checks?' · 核查 '+s.checks:''));
   button.disabled=true;
  }catch(error){show('收取失败：'+error.message);}
 }
 async function scan(){
  timer=0;due=0;
  if(stopped)return;
  if(!onGrok()){remove();seen='';return;}
  const text=candidate();
  if(text===seen)return;
  seen=text;
  if(!text){remove();return;}
  try{
   const response=await chrome.runtime.sendMessage({kind:'WB_GROK_PEEK',text});
   if(response?.code==='WORKBENCH_UNAVAILABLE'){stopped=true;observer.disconnect();remove();return;}
   if(!response?.ok){remove();return;}
   const c=response.state;
   if(!(c.posts+c.news+c.questions+c.checks+c.drafts)){remove();return;}
   payload=text;
   show('收进灯神工作台 · 帖子 '+c.posts+' · 资讯 '+c.news+' · 问题 '+c.questions+(c.drafts?' · 稿子 '+c.drafts:'')+(c.checks?' · 核查 '+c.checks:''));
  }catch(error){if(/context invalidated/i.test(error.message)){stopped=true;observer.disconnect();remove();}}
 }
 // 回复是流式输出的：等页面安静下来再读。
 function plan(){
  if(stopped||!onGrok()&&!button)return;
  const now=Date.now();due||=now+8000;
  clearTimeout(timer);timer=setTimeout(scan,Math.max(0,Math.min(1500,due-now)));
 }
 const observer=new MutationObserver(plan);
 observer.observe(document.documentElement,{childList:true,subtree:true,characterData:true});
 plan();
})();
