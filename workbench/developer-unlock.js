const form=document.getElementById('developer-unlock'),secret=document.getElementById('developer-password');
const panel=document.getElementById('developer-lock-panel'),message=document.getElementById('developer-message');
const app=document.querySelector('.shell'),lock=document.getElementById('developer-lock');
let opened=false,checking=false;
const call=async(kind,extra={})=>{
 const result=await chrome.runtime.sendMessage({kind,...extra});
 if(!result?.ok)throw Error(result?.error||'工作台后台未就绪，请从扩展管理页重新加载。');
 return result.state;
};
const say=text=>{message.textContent=text;};
async function open(status){
 if(opened||!status?.unlocked||status.expiresAt<=Date.now())return;
 opened=true;
 try{
  await import('./workbench.js');
  app.inert=false;app.hidden=false;panel.hidden=true;
  const expiry=async()=>{
   if(checking)return;
   checking=true;
   try{if(!(await call('WB_DEV_STATUS')).unlocked)location.reload();}
   catch{location.reload();}
   finally{checking=false;}
  };
  const timer=setInterval(expiry,10000);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)void expiry();});
  addEventListener('pagehide',()=>clearInterval(timer),{once:true});
 }catch(error){
  opened=false;
  await call('WB_DEV_LOCK').catch(()=>{});
  say(error.message);
 }
}
form.addEventListener('submit',async event=>{
 event.preventDefault();
 if(opened)return;
 const submit=form.querySelector('button');
 if(submit.disabled)return;
 submit.disabled=true;say('正在验证…');
 const request=call('WB_DEV_UNLOCK',{password:secret.value});secret.value='';
 try{const status=await request;say('');await open(status);}
 catch(error){say(error.message);secret.focus();}
 finally{submit.disabled=false;}
});
lock.addEventListener('click',async()=>{
 try{await call('WB_DEV_LOCK');}finally{app.inert=true;app.hidden=true;location.reload();}
});
call('WB_DEV_STATUS').then(open,error=>say(error.message));
