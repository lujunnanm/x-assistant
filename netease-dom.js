(()=>{
 const {page,media}=globalThis.XAssistantNeteaseSource;
 const text=node=>(node?.innerText??node?.textContent??'').trim();
 function detail(){
  const identity=page(location.href);if(!identity)return null;
  const pairs=[
   ['.post_main','h1.post_title','.post_body'],
   ['#epContentLeft','h1','#endText'],
   ['#content','h1','#endText'],
  ];
  for(const [selector,head,content] of pairs){
   const root=document.querySelector(selector),title=root?.querySelector(head),body=root?.querySelector(content);
   if(title&&body)return {identity,root,title,body,mount:title};
  }
  return null;
 }
 function read(expected){
  const view=detail(),identity=view?.identity;
  const canon=[document.querySelector('link[rel="canonical"]')?.href,document.querySelector('meta[property="og:url"]')?.content]
   .filter(Boolean).map(url=>{try{return page(new URL(url,location.href).href)?.key;}catch{return null;}});
  if(!identity||identity.key!==expected?.key||!canon.length||canon.some(k=>k!==identity.key))
   throw Error('网易文章尚未就绪或内容已切换，请刷新后重试');
  const {title,body}=view,headline=title.cloneNode(true);
  for(const button of headline.querySelectorAll('button,[data-sacred-netease-copy]'))button.remove();
  if(body.querySelector('video,iframe[src*="v.163.com"],[data-video],.video-player,.video-wrap'))
   throw Error('当前网易「+」仅保存图文，含视频的文章不会丢掉视频后入库');
  const images=new Map();
  for(const image of body.querySelectorAll('img')){
   if(image.closest('[hidden],[aria-hidden="true"],.post_Statement,.post_btm_ad,.post_recommends,.post_copyright'))continue;
   const url=['data-src','data-original','src'].map(k=>image.getAttribute(k)).concat(image.currentSrc)
    .map(src=>media(src,'image',location.href)).find(Boolean);
   if(!url)throw Error('存在尚未加载或不支持的正文图片，请滚动加载后重试');
   const u=new URL(url),key=new URL(u.hostname==='nimg.ws.126.net'?u.searchParams.get('url'):url).pathname;
   if(!images.has(key))images.set(key,{kind:'image',url});
  }
  const content=text(body).split('\n').filter(line=>!/^(?:特别声明[:：]|本文为网易订阅用户上传并发布|网易号平台仅提供信息存储服务)/.test(line.trim())).join('\n').trim();
  if(!text(headline)||(!content&&!images.size)||!view.root.isConnected||page(location.href)?.key!==identity.key)
   throw Error('未取得完整的网易文章内容，请刷新后重试');
  return {type:identity.type,id:identity.id,url:identity.url,title:text(headline),text:content,attachments:[...images.values()]};
 }
 globalThis.XAssistantNetease={detail,read};
})();
