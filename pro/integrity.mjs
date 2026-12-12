// pro/integrity.mjs —— 新增文件。
// 作用：对“决定是否放行”的关键文件做自检，算出一个整体完整性摘要（digest）。
//   - 本地即时防御：可用服务器签名的哈希清单验证关键文件未被篡改（verifyAgainstManifest）。
//   - 服务端生效：把 digest 随心跳上报，Worker 比对已发布版本的期望值；不符则不下发提示词/令牌、并可远程封禁。
//     （这样即便破解者删掉本地校验调用，也拿不到服务器那份“真正让功能可用”的东西。）
//
// 诚实提醒：纯客户端自检总能被连同校验一起改掉；它的价值是“抬高成本 + 配合服务端交叉核验”。

// 关键文件：任何一个被改动都可能用于绕过授权，故纳入摘要。
export const CRITICAL_FILES=Object.freeze([
 'manifest.json',
 'background.js',
 'pro/runtime.mjs',
 'pro/access.mjs',
 'pro/client.mjs',
 'pro/environment.mjs',
 'pro/integrity.mjs',
 'pro/prompts.mjs',
 'ai/deepseek.mjs',
 'ai/generate.mjs',
 'ai-client.mjs',
 'bg/commands.mjs',
 'bg/replies.mjs',
 'action-gate.mjs',
 'managed-service.mjs',
]);

const hex=buf=>[...new Uint8Array(buf)].map(b=>b.toString(16).padStart(2,'0')).join('');
async function sha256(bytes){return hex(await crypto.subtle.digest('SHA-256',bytes));}

const resourceURL=(path,resource)=>resource?resource(path):chrome.runtime.getURL(path);

// 单个文件的哈希（读失败记为空串，使缺文件也会改变整体摘要）。
async function fileHash(path,{fetchFn=fetch,resource}={}){
 try{
  const res=await fetchFn(resourceURL(path,resource),{cache:'no-store'});
  if(!res.ok)return '';
  return await sha256(await res.arrayBuffer());
 }catch{return '';}
}

// 关键文件的整体完整性摘要：对 "path:hash" 排序拼接后再 SHA-256。
export async function computeDigest(files=CRITICAL_FILES,opts={}){
 const list=[...files].sort();
 const lines=[];
 for(const path of list)lines.push(path+':'+await fileHash(path,opts));
 const version=chrome.runtime.getManifest?.().version||'';
 const body=new TextEncoder().encode(version+'\n'+lines.join('\n'));
 return {version,digest:await sha256(body),files:list.length};
}

// 逐文件清单（用于本地比对，或上报给 Worker 定位被改的文件）。
export async function fileHashes(files=CRITICAL_FILES,opts={}){
 const out={};
 for(const path of files)out[path]=await fileHash(path,opts);
 return out;
}

// —— 可选：用服务器签名的哈希清单做本地即时校验 ——
// manifest 形如 {version, files:{path:hash,...}}；signature 为 base64url 的 ECDSA(P-256,SHA-256) 签名。
// publicKeySpkiB64 为扩展内置的验证公钥（SPKI DER base64，无 PEM 头）。
export async function verifyManifestSignature(manifestText,signatureB64url,publicKeySpkiB64){
 try{
  const spki=Uint8Array.from(atob(publicKeySpkiB64),c=>c.charCodeAt(0));
  const key=await crypto.subtle.importKey('spki',spki,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
  const sig=b64urlToBytes(signatureB64url);
  const data=new TextEncoder().encode(manifestText);
  return await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,sig,data);
 }catch{return false;}
}

// 对照已验签的清单检查本地关键文件；返回不符文件列表（空数组=一致）。
export async function verifyAgainstManifest(manifest,opts={}){
 const local=await fileHashes(Object.keys(manifest.files||{}),opts);
 const mismatched=[];
 for(const [path,expected] of Object.entries(manifest.files||{})){
  if(local[path]!==expected)mismatched.push(path);
 }
 return mismatched;
}

function b64urlToBytes(text){
 const b64=text.replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-text.length%4)%4);
 return Uint8Array.from(atob(b64),c=>c.charCodeAt(0));
}
