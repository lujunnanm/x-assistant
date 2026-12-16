// One local, presentation-only preference. Scoped to the extension's own hosts;
// never fade a parent element (that would dim type and neon strokes as well).
(()=>{
 if(globalThis.DengshenGlass)return;
 const key='dsGlassTransparencyV1',fallback=75;
 const normalize=v=>Number.isFinite(v)?Math.min(100,Math.max(0,Math.round(v))):fallback;
 const listeners=new Set();
 let current=fallback,revision=0;
 function update(value){
  current=normalize(value);revision++;
  for(const fn of listeners)fn(current);
 }
 function listen(fn){
  listeners.add(fn);fn(current);
  return ()=>listeners.delete(fn);
 }
 function bind(el){
  return listen(v=>{
   // Remove the fixed frost at the clear end without fading foreground content.
   const clear=Math.max(0,(v-80)/20);
   const density=(1-v/100)*(1-.22*Math.max(0,(v-70)/30))*(1-.35*clear);
   const blur=1-clear+14*Math.pow(Math.max(0,density-.03),1.2);
   const light=.73-Math.min(.75,density)*.71;
   const set=(name,val)=>el.style.setProperty('--ds-'+name,val);
   set('tint',density.toFixed(3));
   // Frost, not opacity, keeps page text behind the glass from competing with ours.
   set('blur',(blur+4*(1-clear)).toFixed(1)+'px');
   set('card-blur',(blur+16*(1-clear)).toFixed(1)+'px');
   set('dock-blur',(blur+12*(1-clear)).toFixed(1)+'px');
   set('veil',(.14*(1-clear)).toFixed(3));
   set('on-light',light.toFixed(3));
   set('card-light',(light*(.85+.15*clear)).toFixed(3));
   set('on-dark',(1-density*.71).toFixed(3));
   set('glaze',(.18+.43*density-.13*clear).toFixed(3));
  });
 }
 // A normal map of a rounded lens, not a capture of the website. Only the
 // backdrop is displaced; foreground content stays sharp and hit-tested as usual.
 function lens(root,box){
  if(!globalThis.ResizeObserver||!CSS.supports('backdrop-filter','url(#lens) blur(1px)'))return;
  const svgNS='http://www.w3.org/2000/svg';
  const svg=document.createElementNS(svgNS,'svg');
  const id='ds-lens-'+crypto.randomUUID();
  svg.style.cssText='position:absolute;pointer-events:none;width:0;height:0;overflow:hidden';
  svg.setAttribute('aria-hidden','true');
  const add=(parent,tag,attrs)=>{
   const node=document.createElementNS(svgNS,tag);
   for(const [key,value] of Object.entries(attrs))node.setAttribute(key,value);
   parent.append(node);return node;
  };
  const filter=add(svg,'filter',{id,x:0,y:0,width:1,height:1,'color-interpolation-filters':'sRGB'});
  const map=add(filter,'feImage',{preserveAspectRatio:'none',result:'surface'});
  const lens=add(filter,'feDisplacementMap',{in:'SourceGraphic',in2:'surface',xChannelSelector:'R',yChannelSelector:'G',scale:0});
  root.append(svg);
  let previous='',frame=0;
  // A URL fragment has to resolve inside the same shadow tree as the filter.
  const sheet=box===root.host?document.createElement('style'):null;
  if(sheet)root.append(sheet);
  const off=()=>{if(sheet)sheet.textContent='';else box.style.removeProperty('--ds-lens-map');};
  map.addEventListener('error',off);
  function draw(){
   frame=0;
   const w=box.offsetWidth,h=box.offsetHeight;
   if(!w||!h)return;
   const key=w+':'+h;
   if(previous===key)return;
   previous=key;
   try{
    const cap=Math.min(w,h),radius=Math.min(cap*.5,cap<90?21:w>520?32:26);
    const edge=Math.min(radius*1.28,cap*.21),bend=edge*1.32;
    const canvas=document.createElement('canvas');
    const cw=canvas.width=Math.ceil(w/2),ch=canvas.height=Math.ceil(h/2);
    const ctx=canvas.getContext('2d'),image=ctx.createImageData(cw,ch);
    for(let j=0,idx=0;j<ch;j++){
     const y=(j+.5)*h/ch-h*.5,dy=Math.abs(y)-h*.5+radius;
     for(let i=0;i<cw;i++,idx+=4){
      const x=(i+.5)*w/cw-w*.5,dx=Math.abs(x)-w*.5+radius;
      const corner=dx>0&&dy>0;
      const len=corner?Math.sqrt(dx*dx+dy*dy):Math.max(dx,dy);
      const dist=Math.max(0,radius-len);
      const weight=dist<edge?Math.pow(1-dist/edge,2.35):0;
      const nx=corner?dx/len:dx>=dy?1:0;
      const ny=corner?dy/len:dx<dy?1:0;
      image.data[idx]=128-127*weight*Math.sign(x)*nx;
      image.data[idx+1]=128-127*weight*Math.sign(y)*ny;
      image.data[idx+3]=255;
     }
    }
    ctx.putImageData(image,0,0);
    lens.setAttribute('scale',String(bend*2));
    map.setAttribute('href',canvas.toDataURL());
    if(sheet)sheet.textContent='.dock.fixed{--ds-lens-map:url(#'+id+')}';
    else box.style.setProperty('--ds-lens-map','url(#'+id+')');
   }catch{off();}
  }
  const observer=new ResizeObserver(()=>{if(!frame)frame=requestAnimationFrame(draw);});
  observer.observe(box);
  return ()=>{observer.disconnect();cancelAnimationFrame(frame);off();svg.remove();sheet?.remove();};
 }
 const ready=chrome.storage.local.get(key).then(data=>{
  if(!revision)update(data[key]);
 }).catch(()=>{});
 chrome.storage.onChanged.addListener((changes,area)=>{
  if(area==='local'&&changes[key])update(changes[key].newValue);
 });
 if(globalThis.document?.currentScript?.hasAttribute("data-glass-page"))bind(document.documentElement);
 globalThis.DengshenGlass=Object.freeze({bind,lens,listen,ready,save:value=>chrome.storage.local.set({[key]:normalize(value)})});
})();
