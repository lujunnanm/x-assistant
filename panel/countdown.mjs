// Presentation only: never send messages, persist a grant, or decide access.
const pad=n=>String(n).padStart(2,'0');
export function remainingTime(ms){
 if(!Number.isSafeInteger(ms)||ms<=0)return '';
 const seconds=Math.ceil(ms/1000),days=seconds>86400?Math.floor(seconds/86400):0;
 const hours=Math.floor(seconds/3600)-days*24;
 return (days?days+' 天 ':'')+[hours,Math.floor(seconds/60)%60,seconds%60].map(pad).join(':');
}

// Absolute deadlines survive sleep and throttling. At most one timer per visible page.
export function createCountdown(node,onElapsed=()=>{},prefix='剩余 '){
 if(!node)return ()=>{};
 const label=node.querySelector('[role="timer"]')||node;
 let deadline=0,timer,closed=false,paused=false;
 function draw(){
  clearTimeout(timer);
  if(closed)return;
  const left=deadline-Date.now(),value=remainingTime(left);
  if(!value){
   const elapsed=deadline>0;
   deadline=0;node.hidden=true;label.textContent='';
   if(elapsed)onElapsed();
   return;
  }
  if(paused||document.hidden)return;
  const text=prefix+value;
  if(label.textContent!==text)label.textContent=text;
  node.hidden=false;
  timer=setTimeout(draw,(left-1)%1000+1);
 }
 function resume(){paused=false;draw();}
 function suspend(event){
  paused=true;clearTimeout(timer);
  if(event.persisted)return;
  closed=true;
  document.removeEventListener('visibilitychange',draw);
  window.removeEventListener('pageshow',resume);
  window.removeEventListener('pagehide',suspend);
 }
 document.addEventListener('visibilitychange',draw);
 window.addEventListener('pageshow',resume);
 window.addEventListener('pagehide',suspend);
 return expiresAt=>{
  deadline=Number.isSafeInteger(expiresAt)&&expiresAt>0?expiresAt:0;
  draw();
 };
}
