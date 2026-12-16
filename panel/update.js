// Chrome manages downloads and installation. Never fetch or execute a patch here.
export function init(){
 const runtime=chrome.runtime;
 const current=runtime.getManifest().version;
 const check=document.getElementById('update-check');
 const status=document.getElementById('update-status');
 document.getElementById('update-version').textContent='灯神 '+current;
 const display=(text,tone='')=>{status.textContent=text;status.dataset.tone=tone;};
 if(!runtime.getManifest().update_url){
  // Only Web Store installs carry update_url; an unpacked copy never updates itself.
  document.getElementById('update-source').textContent='手动安装';
  check.hidden=true;
  const hint=document.querySelector('[data-page="update"] .hint');if(hint)hint.hidden=true;
  display('当前版本：'+current+'。手动安装版不会自动更新。拿到新版后，用新文件替换原 extension 文件夹的内容，再到扩展管理页点「重新加载」。不要先卸载扩展。','warn');
  return;
 }
 if(typeof runtime.requestUpdateCheck!=='function'){
  check.disabled=true;
  display('当前浏览器不支持手动检查。请通过 Chrome 网上应用店管理更新。','warn');
  return;
 }
 let nextCheck=0;
 check.onclick=async()=>{
  if(check.disabled)return;
  if(Date.now()<nextCheck){
   display('刚刚检查过，请在 '+Math.ceil((nextCheck-Date.now())/1000)+' 秒后重试。','warn');
   return;
  }
  check.disabled=true;check.setAttribute('aria-busy','true');
  display('正在向 Chrome 检查更新…');
  let ready=false;
  try{
   const result=await runtime.requestUpdateCheck();
   nextCheck=Date.now()+60000;
   if(result?.status==='update_available'){
    const version=result.version||result.details?.version;
    display('发现新版本'+(version?' '+version:'')+'。Chrome 将自动处理更新。请等任务结束后关闭灯神面板；若仍未生效，再重启浏览器。','ok');
    ready=true;
   }else if(result?.status==='no_update'){
    display('Chrome 暂未提供新版本。当前版本：'+current+'。','ok');
   }else if(result?.status==='throttled'){
    display('Chrome 暂时限制了检查频率。请稍后再试，自动更新不受此按钮影响。','warn');
   }else throw Error('unknown update status');
  }catch{
   display('这次未能确认更新。请检查网络，确认灯神来自 Chrome 网上应用店后再试。','error');
  }finally{
   check.removeAttribute('aria-busy');
   check.disabled=ready;
  }
 };
}
