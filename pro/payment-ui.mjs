import {sendAuthorizationMessage} from '../workbench/grok-connection.mjs';
import {paymentError,paymentMessage} from './payment.mjs';

export function connectPayment({buy,renew,feedback,onClaim}){
 let sending=false,checking=false,seen='';
 const show=state=>{
  feedback.textContent=paymentMessage(state);
  feedback.hidden=!feedback.textContent;
  if(state?.status==='claimed'){
   const key=state.action+':'+state.expiresAt;
   if(seen!==key){seen=key;onClaim();}
  }
 };
 const begin=async(kind)=>{
  if(sending)return;
  sending=true;
  buy.disabled=renew.disabled=true;
  try{
   const r=await sendAuthorizationMessage(kind);
   if(!r?.ok)throw Error(r?.code);
   show(r.state);
  }catch(e){
   feedback.textContent=paymentError(e.message);
   feedback.hidden=false;
  }finally{sending=false;buy.disabled=renew.disabled=false;}
 };
 const check=async()=>{
  if(document.hidden||sending||checking)return;
  checking=true;
  try{
   const r=await sendAuthorizationMessage('PRO_PAYMENT_STATUS');
   // An idle background must not immediately erase a failed-launch explanation.
   if(r?.ok&&r.state?.status!=='idle')show(r.state);
  }catch{}finally{checking=false;}
 };
 buy.addEventListener('click',()=>begin('PRO_BUY'));
 renew.addEventListener('click',()=>begin('PRO_RENEW'));
 const timer=setInterval(check,6000);
 document.addEventListener('visibilitychange',check);
 window.addEventListener('pagehide',()=>{
  clearInterval(timer);document.removeEventListener('visibilitychange',check);
 },{once:true});
 check();
}
