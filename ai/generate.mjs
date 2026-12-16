// 把一次改写 / 回复请求变成 DeepSeek 调用，并把结果裁剪成允许的字段。
import {translationLanguage} from '../copy-translation.mjs';
import {createAIError,sanitizeHTTPDiagnostic} from '../ai-recovery.mjs';
import {normalizeReplyImages} from '../reply-context.mjs';
import {normalizeVoice} from '../reply-memory.mjs';
import {inlineReplyImages,inlineZhihuImages,serializeVisionRequest} from '../reply-images.mjs';
import {readConfig,planCall,taskFor} from './config.mjs';
import {readKey,chatPayload,postChat,recordCall} from './deepseek.mjs';
import {systemPrompt,isRewriteMode} from './prompts.mjs';

// Skip reasons the model may name. needs_owner and identity_question leave the thread to the account owner.
export const SKIP_REASONS=Object.freeze(['conversation_ended','needs_owner','identity_question']);
const LEGACY_FOOTER=/(?:\s*(?:关注我交个朋友呀?|交个朋友呀?|(?:请|尽快)?回关(?:我)?)[\s，,。.!！]*)+$/u;
const ROUTES=new Set(['zhihu-rewrite','timeline-rewrite','comment-rewrite','post','reply','notification-reply']);
const isReplyMode=mode=>mode==='reply'||mode==='notification';

export function stripLegacyFooter(text){
 return typeof text==='string'?text.replace(LEGACY_FOOTER,'').trim():text;
}

// url 是内部路由名（如 "/reply"），不是网络地址。
function modeFor(url){
 const route=url.slice(url.lastIndexOf('/')+1);
 if(!ROUTES.has(route))throw createAIError('invalid_input');
 return route==='notification-reply'?'notification':route;
}

// Each row of the branch says whom it answers and whether that is the current account,
// so the model does not have to match numeric parent IDs itself.
export function annotateBranch(context,account){
 if(!context)return {};
 const rows=[context.root,...(context.history||[]),context.target].filter(Boolean);
 const authors=new Map(rows.map(row=>[row.id,row.author]));
 const tag=row=>{
  if(!row)return row;
  const parent=row.parentId?authors.get(row.parentId)??null:null;
  return {...row,replying_to:parent,...(account?{to_you:parent!==null&&parent===account}:{})};
 };
 return {root:tag(context.root),history:(context.history||[]).map(tag),target:tag(context.target)};
}

const zhihuSource=input=>input.sourceType==='article'
 ?{source_type:'article',title_text:input.titleText,article_text:input.text,image_count:input.imageUrls?.length||0}
 :{question_text:input.questionText,answer_text:input.text,image_count:input.imageUrls?.length||0};

// Optional, worker-built context for replies: cross-thread memory and a length ceiling.
function voiceFields(input){
 const voice=normalizeVoice(input.voice);
 if(!voice)return {};
 return Object.fromEntries([['author_memory','authorMemory'],['recent_own_replies','recentOwnReplies'],['avoid_openers','avoidOpeners'],['reply_budget','replyBudget'],['reply_shape','replyShape']]
  .filter(([,from])=>voice[from]).map(([to,from])=>[to,voice[from]]));
}

// 发给模型的用户内容（图片尚未内联）。
function userData(mode,input){
 if(mode==='zhihu-rewrite')return zhihuSource(input);
 if(mode==='comment-rewrite'){
  if(!input.rootText?.trim()||!input.text?.trim())throw createAIError('invalid_input');
  return {reference_post_text:input.rootText,comment_text:input.text};
 }
 if(isReplyMode(mode)){
  const branch=annotateBranch(input.context,typeof input.currentAccount==='string'?input.currentAccount.toLowerCase():'');
  return {post_text:input.text,original_post:branch.root,conversation_history:branch.history||[],reply_target:branch.target,
   confirmed_own_replies:input.selfReplies||[],...(input.currentAccount?{current_account:input.currentAccount}:{}),...voiceFields(input)};
 }
 const title=mode==='timeline-rewrite'&&typeof input.titleText==='string'&&input.titleText.trim();
 return {...(title?{title_text:input.titleText.trim()}:{}),
  [mode==='post'||mode==='timeline-rewrite'?'reference_text':'post_text']:input.text};
}

function replyParts(data){
 const parts=[{type:'text',text:JSON.stringify(data)}],seen=new Set();
 for(const row of [data.original_post,...data.conversation_history,data.reply_target]){
  if(!row||seen.has(row.id))continue;
  seen.add(row.id);
  const images=normalizeReplyImages(row.imageUrls);
  if(images.length&&!/^\d+$/.test(row.id||''))throw createAIError('invalid_input');
  for(const [index,url] of images.entries()){
   // Labels and image contents remain untrusted user data, tied to their post.
   parts.push({type:'text',text:JSON.stringify({image_of_post:row.id,image_index:index+1})},
    {type:'image_url',image_url:{url,detail:'auto'}});
  }
 }
 return parts;
}
function zhihuParts(data,input){
 const label=input.sourceType==='article'?'文章图片 ':'回答图片 ';
 const parts=[{type:'text',text:JSON.stringify(data)}];
 for(const [i,url] of (input.imageUrls||[]).entries())parts.push({type:'text',text:label+(i+1)},{type:'image_url',image_url:{url,detail:'auto'}});
 return parts;
}

// Parts with images; a single text part collapses back to a plain string.
function userParts(mode,data,input){
 if(mode==='zhihu-rewrite')return zhihuParts(data,input);
 if(isReplyMode(mode))return replyParts(data);
 return [{type:'text',text:JSON.stringify(data)}];
}

function maxTokensFor(mode,input,targetLanguage){
 if(isReplyMode(mode))return 8192;
 const longSource=targetLanguage||mode==='zhihu-rewrite'||mode==='timeline-rewrite'&&
  (input.toutiaoType==='article'||input.sohuType==='article'||input.neteaseType==='article'||input.tencentType==='article');
 return longSource?8192:isRewriteMode(mode)?4096:512;
}

function parseCompletion(data){
 const choice=data?.choices?.[0];
 if(choice?.finish_reason!=='stop'||typeof choice.message?.content!=='string')throw createAIError('format');
 let value;
 try{value=JSON.parse(choice.message.content);}catch{throw createAIError('format');}
 if(!value||typeof value!=='object'||Array.isArray(value))throw createAIError('format');
 return value;
}

// Only whitelisted fields leave this module; never pass arbitrary provider fields through.
function publicResult(mode,value){
 const result={action:value.action,text:value.text};
 if(isReplyMode(mode)){
  if(value.action==='skip'&&SKIP_REASONS.includes(value.reason))result.reason=value.reason;
  if(value.action==='send_reply'&&typeof value.memory_note==='string'&&value.memory_note.trim())result.memoryNote=value.memory_note;
 }
 if(isRewriteMode(mode)&&value.action==='save_copy'&&['standard','reaction','verify'].includes(value.style))result.style=value.style;
 if(mode==='zhihu-rewrite'&&value.action==='save_copy')result.imageIndexes=value.image_indexes;
 return result;
}

async function diagnosticFor(response,{key,prompt,input,parts}){
 if(response.status!==400)return;
 try{
  const c=input.context;
  return sanitizeHTTPDiagnostic(await response.json(),{secrets:[key],
   texts:[prompt,input.text,input.rootText,input.questionText,input.titleText,c?.root?.text,...(c?.history||[]).map(r=>r.text),c?.target?.text,...(input.selfReplies||[]).map(r=>r.text)],
   imageCount:parts.filter(p=>p.type==='image_url').length});
 }catch{} // malformed/empty bodies must not hide the actual HTTP status
}

export async function directGenerate(url,options,{storage=chrome.storage.local,fetcher=fetch}={}){
 const key=await readKey(storage),mode=modeFor(url);
 let input;
 try{input=JSON.parse(options.body);}catch{throw createAIError('invalid_input');}
 const targetLanguage=isRewriteMode(mode)?translationLanguage(input.targetLanguage):'';
 const prompt=await systemPrompt({mode,input,targetLanguage,rewriteRetry:options.rewriteRetry,maxBodyWeight:options.maxBodyWeight,storage});

 const data=userData(mode,input),rawParts=userParts(mode,data,input);
 const withImages=rawParts.some(part=>part.type==='image_url');
 const inline=mode==='zhihu-rewrite'?inlineZhihuImages:inlineReplyImages;
 const content=!withImages?rawParts[0].text:await inline(rawParts,{fetcher,signal:options.signal});
 options.signal?.throwIfAborted();

 const plan=planCall(await readConfig(storage),taskFor(mode),{hasImages:withImages});
 const payload=chatPayload({...plan,maxTokens:maxTokensFor(mode,input,targetLanguage),
  messages:[{role:'system',content:prompt},{role:'user',content}]});
 const body=Array.isArray(content)?serializeVisionRequest(payload):JSON.stringify(payload);

 const startedAt=Date.now();
 const {response,done}=await postChat({key,body,thinking:plan.thinking,signal:options.signal,fetcher});
 let value;
 try{
  if(!response.ok){
   const diagnostic=await diagnosticFor(response,{key,prompt,input,parts:rawParts});
   await recordCall(storage,plan,{ok:false,startedAt,error:'HTTP '+response.status});
   return {ok:false,status:response.status,...(diagnostic?{diagnostic}:{}),json:async()=>({error:`HTTP ${response.status}`})};
  }
  const completion=await response.json();
  value=parseCompletion(completion);
  await recordCall(storage,plan,{ok:true,startedAt,usage:completion.usage});
 }catch{
  await recordCall(storage,plan,{ok:false,startedAt,error:'返回格式无效'});
  throw createAIError('format');
 }finally{done();}
 if(!targetLanguage&&mode!=='post'&&value.action!=='skip')value.text=stripLegacyFooter(value.text);
 const result=publicResult(mode,value);
 return {ok:true,status:200,json:async()=>result};
}
