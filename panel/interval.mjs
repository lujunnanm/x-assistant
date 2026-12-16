// Durations are always integer seconds. The paired number inputs are also
// the backing form fields; moving a handle never writes to extension storage.
const clamp=(v,min,max)=>Math.max(min,Math.min(max,v));
function duration(s){
 const h=Math.floor(s/3600),m=Math.floor(s/60)%60,t=s%60;
 return (h?h+'时':'')+(m?m+'分':'')+(t||!s?t+'秒':'');
}
function node(tag,attrs={},...children){
 const el=document.createElement(tag);
 for(const [k,v] of Object.entries(attrs))el.setAttribute(k,v);
 el.append(...children);
 return el;
}

export function makeInterval(name,field,{min,max}){
 const {label,floor,ceiling}=field;
 const root=node('section',{class:'interval','data-interval':name,role:'group','aria-label':label});
 const fields={},labels={},handles={};
 const readout=node('div',{class:'interval-values'});
 const face=node('div',{class:'interval-face'});
 const range=node('div',{'data-part':'range',role:'slider',tabindex:0,'aria-label':label+' 整段移动',title:'拖动整段，保持时间差'});
 face.append(range);
 root.append(node('div',{class:'interval-heading'},node('h3',{},label),readout),face);
 const scales=(name==='posting'?[3600,10800,21600,43200]:[60,300,900]).filter(n=>n<ceiling);
 scales.push(ceiling);
 const fit=()=>scales.find(n=>n>=max);
 let limit=fit(),drag=null,committing=false;
 for(const side of ['min','max']){
  const id='time-'+name+'-'+side,title=side==='min'?'最短':'最长';
  const input=fields[side]=node('input',{id,type:'number',required:'',min:floor,max:ceiling,step:1,
   value:side==='min'?min:max,'aria-label':label+' '+title+'（秒）'});
  const value=labels[side]=node('strong');
  const link=node('label',{for:id,'data-bound':side,tabindex:0,role:'button',title:title+' · 点按精调秒数'},value);
  const edit=node('span',{class:'interval-edit'},input,'秒');
  if(side==='max')readout.append(node('span',{'aria-hidden':true},'～'));
  readout.append(link,edit);
  const focus=()=>{
   readout.classList.add('editing');
   input.focus({preventScroll:true});input.select();
  };
  link.onclick=e=>{e.preventDefault();focus();};
  link.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();focus();}};
  input.oninvalid=()=>readout.classList.add('editing');
  input.oninput=fromNumbers;
  input.onkeydown=e=>{
   if(e.key==='Escape'||e.key==='Enter'){
    e.preventDefault();e.stopPropagation();
    if(e.key==='Escape'){commit();input.blur();}
    else if(fields.min.reportValidity()&&fields.max.reportValidity())input.blur();
   }
  };
  const thumb=handles[side]=node('div',{'data-part':side,role:'slider',tabindex:0,'aria-label':label+' '+title});
  face.append(thumb);
 }
 readout.addEventListener('focusout',e=>{
  if(!readout.contains(e.relatedTarget)&&fields.min.validity.valid&&fields.max.validity.valid)readout.classList.remove('editing');
 });
 function setSlider(el,lo,hi,v,text){
  el.setAttribute('aria-valuemin',lo);el.setAttribute('aria-valuemax',hi);
  el.setAttribute('aria-valuenow',v);el.setAttribute('aria-valuetext',text);
 }
 function render(){
  face.style.setProperty('--start',min/limit*100+'%');
  face.style.setProperty('--end',max/limit*100+'%');
  face.dataset.limit=String(limit);
  labels.min.textContent=duration(min);labels.max.textContent=duration(max);
  for(const side of ['min','max'])labels[side].parentElement.setAttribute('aria-label',
   label+(side==='min'?' 最短 ':' 最长 ')+labels[side].textContent+'，点按精调');
  setSlider(handles.min,floor,max,min,duration(min));
  setSlider(handles.max,min,limit,max,duration(max));
  setSlider(range,floor,limit-max+min,min,duration(min)+' 至 '+duration(max));
 }
 function fromNumbers(){
  const a=fields.min.valueAsNumber,b=fields.max.valueAsNumber;
  for(const input of Object.values(fields))input.setCustomValidity(a>b?'最短时间不能超过最长时间':'');
  if(!fields.min.validity.valid||!fields.max.validity.valid)return;
  min=a;max=b;
  // Entering longer durations expands the rail. Keep the scale stable during drags.
  if(!committing)limit=fit();
  render();
 }
 function commit(side='min'){
  fields.min.value=String(min);fields.max.value=String(max);
  // Both values are written first so the form listener sees a consistent pair.
  committing=true;
  try{fields[side].dispatchEvent(new Event('input',{bubbles:true}));}
  finally{committing=false;}
 }
 function update(part,at,span=max-min){
  const a=min,b=max;
  if(part==='min')min=clamp(at,floor,max);
  else if(part==='max')max=clamp(at,min,limit);
  else{min=clamp(at,floor,limit-span);max=min+span;}
  if(a!==min||b!==max||!fields.min.validity.valid||!fields.max.validity.valid)commit(part==='max'?'max':'min');
 }
 function step(){return limit<=300?1:limit<=900?5:limit<=3600?(name==='posting'?60:10):limit<=21600?60:300;}
 face.onpointerdown=e=>{
  if(drag||e.button!==0||!e.isPrimary)return;
  e.preventDefault();
  const {left,width}=face.getBoundingClientRect();
  let part=e.target.dataset.part;
  if(!part){
   const value=clamp((e.clientX-left)/width,0,1)*limit;
   part=value<(min+max)/2?'min':'max';
   update(part,Math.round(value/step())*step());
  }
  (handles[part]||range).focus({preventScroll:true});
  if(!fields.min.validity.valid||!fields.max.validity.valid)commit();
  readout.classList.remove('editing');
  face.setPointerCapture(e.pointerId);
  drag={id:e.pointerId,part,x:e.clientX,width,span:max-min,initial:part==='max'?max:min};
  root.dataset.drag=part;
 };
 face.onpointermove=e=>{
  if(!drag||e.pointerId!==drag.id)return;
  const {part,initial,span,x,width}=drag;
  const raw=(e.clientX-x)*limit/width,quantum=e.altKey?1:step();
  const low=part==='max'?min:floor,high=part==='min'?max:part==='max'?limit:limit-span;
  const at=initial+raw;
  update(part,at<=low?low:at>=high?high:initial+Math.round(raw/quantum)*quantum,span);
 };
 face.onlostpointercapture=face.onpointercancel=face.onpointerup=e=>{
  if(drag&&e.pointerId===drag.id){drag=null;delete root.dataset.drag;}
 };
 face.onkeydown=e=>{
  const part=e.target.dataset.part;
  if(!part||drag||e.ctrlKey||e.metaKey)return;
  const base=part==='max'?max:min,d=e.shiftKey?step():1;
  const moves={ArrowLeft:-d,ArrowDown:-d,ArrowRight:d,ArrowUp:d,PageDown:-step()*5,PageUp:step()*5,
   Home:-ceiling,End:ceiling};
  if(!Object.hasOwn(moves,e.key))return;
  e.preventDefault();update(part,base+moves[e.key]);
 };
 render();
 return root;
}
