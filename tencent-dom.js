// Only the main story. Do not take text from the feed, comments or recommendations.
(()=>{
 const {page,media,imageKey}=globalThis.XAssistantTencentSource;
 const ignore='[hidden],[aria-hidden="true"],script,style,noscript,template,aside,nav,button,form,footer,'+
  '.article-recommend,.related-news,.recommend-list,.comment-list,.article-footer,.copyright,.advertisement,'+
  '[data-ad],[data-sacred-tencent-copy],[data-sacred-tencent-list]';
 const inactive=el=>el.matches(ignore)||el.style?.display==='none'||el.style?.visibility==='hidden';
 const blocks=/^(?:P|DIV|SECTION|ARTICLE|H[1-6]|BLOCKQUOTE|LI|FIGURE|FIGCAPTION|BR|TR|PRE)$/;
 function plain(root,pictures){
  const parts=[];
  function walk(node){
   if(node.nodeType===3){parts.push(node.data.replace(/[\t\r\n ]+/g,' '));return;}
   if(node.nodeType!==1||inactive(node))return;
   if(pictures){
    if(node.matches('video,audio,iframe,embed,object,.qnt-video,.tenvideo_player,.txp_player,[data-vid]'))
     throw Error('腾讯新闻「+」仅支持图文，正文包含视频或嵌入内容，未入库');
    if(node.matches('img')){addPicture(node,pictures);return;}
   }
   const block=blocks.test(node.tagName);
   if(block)parts.push('\n');
   for(const child of node.childNodes)walk(child);
   if(block)parts.push('\n');
  }
  walk(root);
  return parts.join('').replace(/[\u200b\ufeff]/g,'').split('\n').map(line=>line.trim()).filter(Boolean).join('\n');
 }
 function addPicture(img,pictures){
  if(img.closest('.avatar,.author-avatar,.qrcode,.qr-code,.emoji,.icon,.ad-wrap')||
    ['width','height'].every(k=>Number(img.getAttribute(k))>0&&Number(img.getAttribute(k))<=24))return;
  const candidates=['data-original','data-src','data-lazy-src','data-original-src','data-url','data-actualsrc','src'].map(k=>img.getAttribute(k));
  candidates.push(img.currentSrc,...(img.getAttribute('srcset')||'').split(',').map(s=>s.trim().split(/\s+/)[0]));
  const url=candidates.map(s=>media(s,'image',location.href)).find(Boolean);
  if(!url)throw Error('腾讯新闻正文图片尚未加载或来源不支持，请在原文中加载图片后重试');
  const key=imageKey(new URL(url));
  if(!pictures.has(key))pictures.set(key,{kind:'image',url});
 }
 function detail(){
  const identity=page(location.href);
  if(!identity)return null;
  for(const root of document.querySelectorAll('.content-article,article,#article,.qq_article')){
   if(root.closest('aside,nav,[hidden],[aria-hidden="true"],.recommend-list,.related-news,.comment-list')||inactive(root))continue;
   const title=root.querySelector(':scope > h1,:scope > header h1,:scope > .article-header h1,.article-title h1,h1.article-title,h1.qq_title');
   const body=root.querySelector('.rich_media_content,.qq_conent,.qq_content,.article-content,.article-body,[itemprop="articleBody"],#Cnt-Main-Article-QQ');
   if(!title||!body||body.contains(title)||inactive(body)||!plain(title))continue;
   return {identity,root,title,body,mount:title};
  }
  return null;
 }
 function read(expected){
  const view=detail();
  if(!view||view.identity.key!==expected?.key)throw Error('文章已切换，请在当前标题旁重新点击');
  const {identity,root,title,body}=view;
  const headline=plain(title);
  const links=[document.querySelector('link[rel="canonical"]')?.href,document.querySelector('meta[property="og:url"]')?.content]
    .filter(Boolean).map(value=>{try{return page(new URL(value,location.href).href);}catch{return null;}});
  const bound=root.getAttribute('data-article-id')||root.getAttribute('data-news-id');
  const clean=s=>s?.replace(/\s+/g,'');
  const sameTitle=clean(document.querySelector('meta[property="og:title"]')?.content||document.title)?.startsWith(clean(headline));
  if(links.some(item=>item?.key!==identity.key)||bound&&bound.toUpperCase()!==identity.id||
     !links.length&&!bound&&!sameTitle)throw Error('腾讯新闻标题与原文地址尚未对应，请刷新后重试');
  const folded=[...root.querySelectorAll('.article-mask,.unfold-btn,.read-more-btn,.show-more-btn')].some(el=>
   !el.closest('[hidden],[aria-hidden="true"],aside,.recommend-list,.related-news,.comment-list')&&!inactive(el)&&
   getComputedStyle(el).display!=='none'&&getComputedStyle(el).visibility!=='hidden');
  if(folded||
     body.matches('[aria-busy="true"],.collapsed,[data-collapsed="true"]'))
   throw Error('请先展开并加载完整正文，再点「+」');
  const pictures=new Map(),text=plain(body,pictures);
  if(!text||!root.isConnected||!body.isConnected||!title.isConnected||page(location.href)?.key!==identity.key)
   throw Error('尚未读到完整的腾讯新闻正文，请加载后重试');
  return {...identity,title:headline,text,attachments:[...pictures.values()]};
 }
 globalThis.XAssistantTencent=Object.freeze({detail,read});
 // An inactive list-reader tab may return its own article, never a submitted
 // action. If the user took over, even briefly, the worker must leave it alone.
 let taken=!document.hidden;
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)taken=true;});
 globalThis.chrome?.runtime?.onMessage?.addListener((msg,sender,respond)=>{
  if(msg?.kind!=='DS_TENCENT_READ'||sender.id!==chrome.runtime.id||sender.tab)return;
  if(taken||!document.hidden||page(location.href)?.key!==msg.key||
    document.querySelector('[contenteditable="true"]:focus,input:focus,textarea:focus')||
    [...document.querySelectorAll('[contenteditable="true"],textarea,input[type="file"]')].some(el=>
      el.files?.length||el.value?.trim()||el.textContent?.trim())){
   respond({status:'taken'});return;
  }
  try{
   if(document.readyState==='loading'||!detail()){respond({status:'waiting'});return;}
   respond({status:'ok',post:read(msg)});
  }catch(e){respond({status:/视频|展开/.test(e.message)?'error':'waiting',error:e.message});}
 });
})();
