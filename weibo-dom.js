(()=>{
 const {page,site,media,imageKey}=globalThis.XAssistantWeiboSource;
 const feed='.wbpro-feed-content';
 const repost='.wbpro-feed-retweet,.wbpro-feed-retweetText,.wbpro-feed-rpText,[class*="_retweet_"],[class*="_repost_"]';
 const picture='.picture,[class*="_showPictureViewer_"]';
 const video='video,[class*="_videoBox_"],[class*="_feedVideo_"],[class*="_live_"],[class*="woo-video"]';
 const unsupported='iframe,[class*="_articleCard_"]';
 const label=n=>n?.textContent?.trim()||'';
 function view(card,here=location.href){
  if(!site(here)||!card?.isConnected)return null;
  const content=[...card.querySelectorAll(feed)].find(n=>n.closest('article')===card&&!n.closest(repost));
  if(!content)return null;
  const anchor=[...card.querySelectorAll('a[class*="_time_"][href]')]
   .find(n=>n.closest('article')===card&&!content.contains(n)&&page(n.href));
  const identity=anchor&&page(anchor.href), current=page(here);
  if(!identity||current&&current.key!==identity.key)return null;
  const original=content.querySelector(':scope > .wbpro-feed-ogText');
  const body=original?.querySelector('[class*="_wbtext_"]')??null;
  if(!body&&![...content.children].some(n=>n.matches(picture)))return null;
  return {card,anchor,content,body,original,identity};
 }
 function textOf(body){
  if(!body)return '';
  const plain=body.cloneNode(true);
  for(const n of plain.querySelectorAll('[hidden],[aria-hidden="true"],button,[role="button"]'))n.remove();
  for(const n of plain.querySelectorAll('.expand'))if(/^收起(?:全文|全部)?$/.test(label(n)))n.remove();
  for(const n of plain.querySelectorAll('img'))n.replaceWith(n.getAttribute('alt')||'');
  for(const n of plain.querySelectorAll('br'))n.replaceWith('\n');
  for(const n of plain.querySelectorAll('p'))n.append('\n');
  return (plain.textContent||'').replace(/[\u200B\u2060\uFEFF]/g,'').trim();
 }
 function expander(entry){
  const original=entry?.original;if(!original)return null;
  return [...original.querySelectorAll('.expand,a,button,[role="button"],span')].find(n=>
   !n.closest('[hidden],[aria-hidden="true"]')&&(/^展开(?:全文|全部)$/.test(label(n))||
    n.matches('.expand')&&label(n)==='展开'))||null;
 }
 async function expand(card,expected){
  const entry=view(card);
  if(!entry||entry.identity.key!==expected?.key)throw Error('微博内容已切换，未加入文案库');
  const control=expander(entry);if(!control)return;
  const link=control.closest('a[href]')?.getAttribute('href');
  if(link&&link!=='#'&&!/^javascript:\s*void\(0\);?$/i.test(link))
   throw Error('请点发帖时间进入微博详情页，再点击「+」');
  const length=v=>{const copy=v.body?.cloneNode(true);expander({original:copy})?.remove();
   return textOf(copy).replace(/[.…\s]+$/,'').length;};
  const before=length(entry);
  await new Promise((resolve,reject)=>{
   const done=error=>{clearTimeout(timer);watch.disconnect();if(error)reject(Error(error));else resolve();};
   const check=()=>{
    const current=view(card);
    if(!card.isConnected||current&&current.identity.key!==expected.key){done('微博内容已切换，未加入文案库');return;}
    if(current&&!expander(current)&&length(current)>before)done();
   };
   const watch=new MutationObserver(check);
   const timer=setTimeout(()=>done('没能自动展开全文，请打开微博详情页后再点「+」'),6000);
   watch.observe(card,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['class','hidden','aria-hidden']});
   control.click();
   check();
  });
 }
 function pictureAttachments(groups){
  const files=new Map();
  for(const group of groups){
   const animated=[];
   for(const v of group.querySelectorAll('video')){
    const tile=group.matches('.picture')
     ?v.matches('[class*="_vertVideoImage_"]')&&v.closest('.woo-picture-main')
     :v.matches('[class*="_pic_"]')&&v.closest('[class*="_imgWrap_"]');
    if(!tile||!group.contains(tile))throw Error('未识别微博配图播放器，请收起大图后重试');
    const url=[v.currentSrc,v.getAttribute('src'),v.querySelector('source[src]')?.getAttribute('src')]
     .map(value=>media(value,'video',location.href)).find(Boolean);
    if(!url)throw Error('动图尚未加载或地址无效，未加入文案库');
    animated.push(tile);
    files.set('video:'+new URL(url).pathname,{kind:'video',url});
   }
   for(const img of group.querySelectorAll('img')){
    // The tile's preview/placeholder is not an independent attachment.
    if(animated.some(tile=>tile.contains(img)))continue;
    const url=[img.getAttribute('data-src'),img.getAttribute('data-original'),img.currentSrc,img.getAttribute('src')]
     .map(value=>media(value,'image',location.href)).find(Boolean);
    if(!url)throw Error('有微博配图尚未加载或不可读取，请在图片显示后重试');
    const key=imageKey(new URL(url));
    if(!files.has(key))files.set(key,{kind:'image',url});
   }
  }
  if(groups.length&&!files.size)throw Error('尚未读取到展开的配图，请收起大图再试');
  return [...files.values()];
 }
 function read(card,expected){
  const entry=view(card);
  if(!entry||entry.identity.key!==expected?.key)throw Error('微博内容已切换，未加入文案库');
  const {identity,content,body}=entry;
  if(content.querySelector(repost)||[...card.querySelectorAll(feed)].filter(n=>n.closest('article')===card).length!==1)throw Error('暂不支持转发微博，请打开原帖后使用「+」');
  const groups=[...content.children].filter(n=>n.matches(picture));
  if([...content.querySelectorAll(video)].some(n=>!groups.some(group=>group.contains(n))))
   throw Error('暂不支持独立视频或直播微博，未加入文案库');
  if(content.querySelector(unsupported))throw Error('此微博含暂不支持的附件，未加入文案库');
  if(expander(entry))throw Error('未取得完整的微博正文，请打开详情页后再试');
  const attachments=pictureAttachments(groups),text=textOf(body);
  if(!text&&!attachments.length)throw Error('未读取到微博正文或配图');
  return {type:identity.type,id:identity.id,url:identity.url,title:'',text,attachments};
 }
 globalThis.XAssistantWeibo=Object.freeze({view,read,expand});
})();
