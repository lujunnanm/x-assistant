// 从已打开的 X 标签页读取当前登录账号（只读），用于在控制台里直接开启模块。
export async function detectAccount(){
 const tabs=await chrome.tabs.query({url:'https://x.com/*'});
 // 当前窗口的活动页优先，其余按最近访问。
 tabs.sort((a,b)=>Number(b.active)-Number(a.active)||(b.lastAccessed||0)-(a.lastAccessed||0));
 for(const tab of tabs.slice(0,5)){
  try{
   const [hit]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:()=>{
    const read=globalThis.DengshenXRead,href=(read?read.profile():document.querySelector('a[data-testid="AppTabBar_Profile_Link"]'))?.getAttribute('href');
    return href&&/^\/[A-Za-z0-9_]{1,15}$/.test(href)?href:null;}});
   if(hit?.result)return {account:hit.result,tabId:tab.id,hasTab:true};
  }catch{} // 页面未加载完或已丢弃，试下一个
 }
 return {account:null,hasTab:tabs.length>0};
}

// 互动用首页时间线时，记住用户当前选中的那一栏（与工作页浮窗的行为一致）。
export async function rememberHomeTimeline(tabId){
 try{await chrome.scripting.executeScript({target:{tabId},func:()=>globalThis.XAssistantHomeTimeline?.rememberCurrent()});}catch{}
}
