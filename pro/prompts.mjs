// pro/prompts.mjs —— 新增文件。
// 作用：把 AI 的“提示词/人格规则”（原 bridge/*.txt，产品质量核心）改为**凭授权令牌**从 Worker 下发。
// 破解者即使挖掉本地放行判断，没有有效令牌也拿不到提示词（前提：发布包里不再带 bridge/*.txt，见 tools/make-release.mjs）。
//
// 令牌来源：membership.status() 成功后返回的 {token, tokenExp}（见 client.mjs / access.mjs / runtime.mjs）。
// 兼容：Worker 未就绪前把 REMOTE_PROMPTS 置 false，走本地 bridge/*.txt（行为同原版）。
//
// 本地缓存（本版重点）：
//   - 新鲜期 30 分钟：期内直接用缓存，不联网；提示词在服务端更新后，最迟 30 分钟生效。
//   - 过期后带 etag 向 Worker 校验，未变化（304）只刷新时间戳，不重复下载。
//   - 联网失败 / Worker 暂时异常时，可用过期不超过 24 小时的缓存兜底，避免误伤正版用户。
//   - 缓存命中也要求“当前持有未过期的授权令牌”，所以拷走缓存数据的破解版同样用不了。
//   - 授权被服务端拒绝（401/403）时立即清除对应缓存；扩展版本变化时缓存自动失效。
//   - 同一提示词同时多个请求时只发一次网络请求。

import {LICENSE_API} from './environment.mjs';

export const REMOTE_PROMPTS=true; // 分阶段上线时先置 false，Worker 就绪后改 true 再发版

export const PROMPT_CACHE_MS=30*60*1000;      // 本地缓存新鲜期：30 分钟
export const PROMPT_STALE_MAX_MS=24*60*60*1000; // 联网失败时，过期缓存最多还能兜底多久：24 小时

const MODE_FILE={
 'zhihu-rewrite':'zhihu-rewrite-rules.txt',
 'comment-rewrite':'comment-rewrite-rules.txt',
 'timeline-rewrite':'timeline-rewrite-rules.txt',
 'post':'post-rules.txt',
 'reply':'reply-rules.txt',
 'notification':'reply-rules.txt',
 'viral':'viral-rewrite-rules.txt', // 「+」爆款叙事改写，叠加在改写提示词之后
};
const MODES=new Set(Object.keys(MODE_FILE));
const CACHE_PREFIX='dengshenPromptCacheV1:';

const reason=code=>Object.assign(new Error(code),{code});

// token 由后台在验证成功后写入 storage.session（只在内存，重启即失，避免落盘）。
const TOKEN_KEY='dengshenOpTokenV1';
export async function storeToken(value,storage=chrome.storage.session){
 if(value&&typeof value.token==='string')await storage.set({[TOKEN_KEY]:value});
 else await storage.remove(TOKEN_KEY);
}
async function currentToken(storage,now){
 const v=(await storage.get(TOKEN_KEY))[TOKEN_KEY];
 return v&&typeof v.token==='string'&&v.tokenExp>now()+5_000?v:null;
}

// 联网失败 / 服务端暂时异常时的兜底：过期缓存在 24 小时内可用，否则报读取失败。
function staleOrFail(cached,t){
 if(cached&&t>=cached.at&&t-cached.at<PROMPT_STALE_MAX_MS)return cached.text;
 throw reason('prompt_load');
}

async function load(mode,{storage,session,fetchFn,now}){
 if(!MODES.has(mode))throw reason('invalid_input');
 const token=await currentToken(session,now);
 if(!token)throw reason('prompt_auth'); // 让上层刷新授权后重试
 const version=chrome.runtime.getManifest?.().version||'';
 const cacheKey=CACHE_PREFIX+mode;
 const stored=(await storage.get(cacheKey))[cacheKey];
 // 版本不一致的缓存直接作废，避免新旧版本提示词错配。
 const cached=stored&&typeof stored.text==='string'&&stored.text&&stored.ver===version?stored:null;
 const t=now();
 // 新鲜期内直接用缓存，不联网。cached.at 在未来（系统时间被回拨）时视为不新鲜。
 if(cached&&t>=cached.at&&t-cached.at<PROMPT_CACHE_MS)return cached.text;

 let response;
 try{
  response=await fetchFn(LICENSE_API+'/v1/prompts',{
   method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+token.token},
   body:JSON.stringify({mode,version,have:cached?.etag||null}),
   signal:AbortSignal.timeout(8_000),cache:'no-store',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'});
 }catch{
  return staleOrFail(cached,t); // 网络抖动：用过期不超过 24 小时的缓存
 }
 // 授权被服务端拒绝：清缓存并要求重新授权（先于解析响应体，避免解析失败时误走兜底）。
 if(response.status===401||response.status===403){
  try{await storage.remove(cacheKey);}catch{/* 清缓存失败不影响拒绝结果 */}
  throw reason('prompt_auth');
 }
 // 未变化：只刷新时间戳，继续用缓存文本。
 if(response.status===304&&cached){
  await storage.set({[cacheKey]:{...cached,at:t}});
  return cached.text;
 }
 let data;
 try{data=await response.json();}catch{return staleOrFail(cached,t);}
 // 限流(429)、服务端错误(5xx)、缺失(404)等：能用缓存兜底就兜底，不让正版因服务端小故障中断。
 if(!response.ok||typeof data?.text!=='string'||!data.text.trim())return staleOrFail(cached,t);
 await storage.set({[cacheKey]:{text:data.text,etag:typeof data.etag==='string'?data.etag:null,at:t,ver:version}});
 return data.text;
}

// 同一提示词同时多个请求时合并成一次（缓存过期瞬间多路并发 AI 调用的常见情形）。
const inflight=new Map();
export function remotePrompt(mode,{storage=chrome.storage.local,session=chrome.storage.session,fetchFn=fetch,now=Date.now}={}){
 const existing=inflight.get(mode);
 if(existing)return existing;
 const pending=load(mode,{storage,session,fetchFn,now}).finally(()=>{inflight.delete(mode);});
 inflight.set(mode,pending);
 return pending;
}

// 本地回退（Worker 未就绪时用）：读 bridge/*.txt。正式包里这些文件已被删除，仅在 REMOTE_PROMPTS=false 的过渡包使用。
export async function localPrompt(mode,{fetchFn=fetch,resource=path=>chrome.runtime.getURL(path)}={}){
 if(!MODES.has(mode))throw reason('invalid_input');
 const res=await fetchFn(resource('bridge/'+MODE_FILE[mode]));
 if(res.ok===false)throw reason('prompt_load');
 const text=await res.text();
 if(!text.trim())throw reason('prompt_load');
 return text;
}

// 统一入口：供 deepseek-direct.readPrompt 调用。
export async function loadBasePrompt(mode,opts={}){
 return REMOTE_PROMPTS?remotePrompt(mode,opts):localPrompt(mode,opts);
}
