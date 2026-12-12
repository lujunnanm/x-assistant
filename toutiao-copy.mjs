import './toutiao-source.js';
import {translationLanguage} from './copy-translation.mjs';
import {POSTING_MAX_IMAGES,normalizePostingCopies,validatePostingCopies,formatTimelineRewriteText,timelineRewriteFingerprint} from './posting-copy.mjs';

const {page,media}=globalThis.XAssistantToutiaoSource;
export const validToutiaoKey=value=>typeof value==='string'&&/^(?:article|w|video):[1-9]\d{0,29}$/.test(value);
export const toutiaoRowId=post=>'toutiao_ai_'+post.type+'_'+post.id;
export function toutiaoRowKey(row){
 const match=row?.id?.match(/^toutiao_ai_(article|w|video)_([1-9]\d{0,29})$/);
 if(match)return match[1]+':'+match[2];
 return row?.sourceUrls?.map(url=>page(url)?.key).find(Boolean)||null;
}

export function validateToutiaoSource(raw){
 const post=page(raw?.url);
 if(!post||post.id!==raw.id||post.type!==raw.type||post.url!==raw.url)throw Error('头条内容地址或身份无效');
 return validateCollection(raw,post,media,'头条');
}

export function validateCollection(raw,post,media,platform,{videoCandidates=false,mixed=false,imageKey=u=>u.pathname.replace(/~tplv-.*$/,"")}={}){
 if(typeof raw.title!=='string'||raw.title.length>4000||typeof raw.text!=='string'||raw.title.length+raw.text.length>60000)throw Error(platform+'正文或标题无效（正文与标题合计上限 60000 字符）');
 if(!Array.isArray(raw.attachments)||raw.attachments.length>50)throw Error(platform+'附件列表无效');
 const unique=new Map();
 for(const a of raw.attachments){
  if(!['image','video'].includes(a?.kind))throw Error(platform+'附件类型无效');
  const url=media(a.url,a.kind);if(!url)throw Error(platform+'附件地址无效');
  const u=new URL(url),key=a.kind==='image'?a.kind+':'+imageKey(u):a.kind+':'+url;
  let extra={};
  if(videoCandidates&&post.type==='video'&&a.kind==='video'){
   if(!Number.isFinite(a.duration)||a.duration<=0||!Array.isArray(a.urls)||!a.urls.length||a.urls.length>6||a.urls[0]!==a.url)throw Error(platform+'视频文件列表无效');
   const urls=[...new Set(a.urls.map(value=>media(value,'video')))];
   if(urls.includes(null))throw Error(platform+'视频文件地址无效');
   extra={urls,duration:a.duration};
  }else if(mixed&&a.kind==='video'&&a.urls!==undefined){
   if(!Array.isArray(a.urls)||!a.urls.length||a.urls.length>6||a.urls[0]!==a.url)throw Error(platform+'视频文件列表无效');
   const urls=[...new Set(a.urls.map(value=>media(value,'video')))];
   if(urls.includes(null))throw Error(platform+'视频文件地址无效');
   extra={urls};
  }
  if(!unique.has(key))unique.set(key,{kind:a.kind,url,...extra});
 }
 const all=[...unique.values()],videos=all.filter(a=>a.kind==='video'),images=all.filter(a=>a.kind==='image');
 if(post.type==='video'&&videos.length!==1)throw Error('没有读取到唯一的视频文件，未加入文案库');
 if(!mixed&&videos.length&&(videos.length!==1||images.length))throw Error('文案库只支持单独的视频附件，不能与图片或其他视频混合；未入库、未丢弃附件');
 if(mixed&&videos.length>POSTING_MAX_IMAGES)throw Error(platform+'单条内容最多保存 4 个附件，未入库');
 const keep=images.slice(0,POSTING_MAX_IMAGES-(mixed?videos.length:0));
 const attachments=mixed?all.filter(a=>a.kind==='video'||keep.includes(a)):videos.length?videos:keep;
 const omittedImages=images.length-keep.length;
 const title=raw.title.trim(),text=raw.text.trim();
 if((post.type==='article'&&!title)||(!title&&!text&&!attachments.length))throw Error(platform+'内容为空，未加入文案库');
 return {...post,title,text,attachments,omittedImages};
}

export const toutiaoRewriteText=post=>[post.title,post.text].filter(Boolean).join('\n\n');
export function appendToutiaoRewrite(raw,post,rewritten,files,language,createdAt=new Date().toISOString()){
 return appendCollection(raw,post,rewritten,files,language,createdAt,{rowId:toutiaoRowId,rowKey:toutiaoRowKey,platform:'头条'});
}

export function appendCollection(raw,post,rewritten,files,language,createdAt,{rowId,rowKey,platform,mixed=false}){
 const library=normalizePostingCopies(raw),key=post.key,id=rowId(post);
 const existing=library.rows.find(row=>row.id===id||rowKey(row)===key);
 if(existing)return {library,row:existing,added:false};
 const sourceText=toutiaoRewriteText(post),text=sourceText?formatTimelineRewriteText(rewritten?.text,rewritten?.style):'';
 if(sourceText&&(!text?.trim()||(!translationLanguage(language)&&timelineRewriteFingerprint(text)===timelineRewriteFingerprint(sourceText))))
  throw Error('没有有效的'+platform+'改写正文，未加入文案库');
 if(!Array.isArray(files)||files.length!==post.attachments.length||files.some((file,i)=>!(post.attachments[i].kind==='video'?/^data:video\/mp4;/:/^data:image\/(?:jpeg|png|webp|gif);/).test(file)))throw Error(platform+'附件未完整读取，未加入文案库');
 if(!mixed&&files.length>1&&files.some(file=>file.startsWith('data:image/gif;')))throw Error('GIF 动图只能单独作为一个附件，未入库、未丢弃附件');
 const row={id,text,enabled:true,sourceUrls:[post.url],createdAt,...(files.length===1?{image:files[0]}:files.length?{images:files}:{})};
 const next={revision:library.revision+1,rows:validatePostingCopies([...library.rows,row])};
 return {library:next,row:next.rows.at(-1),added:true};
}
