import {httpsUrl} from '../https-url.mjs';

// 新接入只保存在当前浏览器，绝不读取旧的未隔离配置或使用发行方默认值。
export const GROK_CONNECTION_KEY='dsWbGrokConnectionV2';
export function createGrokConnection(storage){
 let queue=Promise.resolve();
 const serial=fn=>{const result=queue.then(fn);queue=result.catch(()=>{});return result;};
 const clear=()=>storage.remove(GROK_CONNECTION_KEY);
 const validate=(url,key)=>{
  const target=httpsUrl(url),secret=typeof key==='string'?key.trim().replace(/^Bearer\s+/i,''):'';
  return target&&secret&&secret.length<=500&&!/[\x00-\x1f\x7f]/.test(secret)?{url:target,key:secret}:null;
 };
 return {
  read:()=>serial(async()=>{
   const entry=(await storage.get(GROK_CONNECTION_KEY))[GROK_CONNECTION_KEY];
   return validate(entry?.url,entry?.key);
  }),
  save:(url,key)=>serial(async()=>{
   const entry=validate(url,key);
   if(!entry)throw Error('请填写你自己的 HTTPS Webhook URL 和有效密钥。');
   await storage.set({[GROK_CONNECTION_KEY]:entry});
  }),
  clear:()=>serial(clear),
  changeAuthorization:task=>serial(async()=>{
   // 绑定前清除当前接入，存储失败则不继续，避免不同授权复用上一位的凭据。
   await clear();
   return task();
  }),
 };
}

export const grokConnection=createGrokConnection({
 get:key=>chrome.storage.local.get(key),
 set:value=>chrome.storage.local.set(value),
 remove:key=>chrome.storage.local.remove(key),
});

// 两个正式授权入口共用。验卡心跳不影响现有接入；重新绑定时不沿用上一份凭据。
export function sendAuthorizationMessage(kind,data={},runtime=chrome.runtime,connection=grokConnection){
 const send=()=>runtime.sendMessage({...data,kind});
 if(kind==='PRO_ACTIVATE')return connection.changeAuthorization(send);
 return send();
}
