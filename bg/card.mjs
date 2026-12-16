// An inert, public entry page may only redeem a single-use challenge held by
// the isolated top-frame script for this tab. Never expose the settings page.
function named(s,path){
 return s.id===chrome.runtime.id&&s.frameId>0&&Number.isInteger(s.tab?.id)&&
  (!s.documentLifecycle||s.documentLifecycle==='active')&&s.url?.split('#')[0]===chrome.runtime.getURL(path);
}
async function top(s,op,values={}){
 return chrome.tabs.sendMessage(s.tab.id,{kind:'DS_CARD_HOST',op,frame:s.frameId,...values},{frameId:0}).catch(()=>null);
}
export async function cardRequest(msg,s){
 if(msg.op==='bind'&&named(s,'glass-entry.html')&&typeof msg.proof==='string'){
  return top(s,'bind',{proof:msg.proof});
 }
 if(!(named(s,'panel.html')||named(s,'analytics.html')))return null;
 if(msg.op==='ready')return top(s,'ready',{view:msg.view});
 if(msg.op==='close')return top(s,'close');
 if(msg.op==='check')return top(s,'check');
 return null;
}
export async function showCard(tabId,page='panel',section='analytics',toggle=false){
 if(!Number.isInteger(tabId))return false;
 try{
  const result=await chrome.tabs.sendMessage(tabId,{kind:'DS_CARD_SHOW',page,section,toggle},{frameId:0});
  return result?.shown===true;
 }catch{return false;}
}
