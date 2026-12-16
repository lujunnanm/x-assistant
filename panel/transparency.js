// Preview while dragging, coalescing changes for the host document and floating controls.
export function setupTransparency(){
 const material=globalThis.DengshenGlass;
 const slider=document.getElementById('glass-transparency');
 const output=document.getElementById('glass-percent');
 let timer,editing=false,requested=null,writing=false;
 function display(value){
  slider.value=String(value);output.value=value+'%';
  slider.setAttribute('aria-valuetext',output.value);
 }
 material.listen(value=>{if(!editing&&!writing)display(value);});
 material.ready.then(()=>{slider.disabled=false;});
 async function flush(){
  clearTimeout(timer);timer=0;
  if(writing)return;
  writing=true;
  try{
   while(requested!==null){
    const value=requested;requested=null;
    await material.save(value);
   }
  }catch{output.value='未保存';}
  finally{writing=false;}
 }
 slider.addEventListener('input',()=>{
  editing=true;display(slider.valueAsNumber);
  requested=slider.valueAsNumber;
  if(!timer)timer=setTimeout(flush,55);
 });
 slider.addEventListener('change',()=>{
  editing=false;
  if(!writing||requested!==null)requested=slider.valueAsNumber;
  flush();
 });
 window.addEventListener('pagehide',flush,{once:true});
}
