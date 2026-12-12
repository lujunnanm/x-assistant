// 授权页和授权遮罩共用：显示激活码、本机编号，一键复制给管理员。
export function connectCard({box,statusText,send=message=>chrome.runtime.sendMessage(message)}){
 const el=(tag,className,text)=>{const node=document.createElement(tag);node.className=className;if(text)node.textContent=text;return node;};
 const row=label=>{const line=el('div','card-row'),name=el('span','card-label',label),value=el('code','card-value');line.append(name,value);return {line,name,value};};
 const code=row('激活码'),device=row('本机编号');
 const copy=el('button','secondary card-copy','复制给管理员');copy.type='button';
 box.classList.add('card-info');box.hidden=true;
 box.append(code.line,device.line,copy);
 let info=null,timer=0;
 function draw(){
  code.name.textContent=info.card&&!info.bound?'上次输入的激活码':'激活码';
  code.value.textContent=info.card||'本机没有记录';
  device.value.textContent=info.deviceId||'读取失败';
  box.hidden=false;
 }
 async function refresh(){
  try{const r=await send({kind:'PRO_CARD'});if(r?.ok){info=r.state;draw();}}catch{}
 }
 copy.onclick=async()=>{
  if(!info)return;
  const text=['灯神授权信息','激活码：'+(info.card?info.card+(info.bound?'':'（上次输入）'):'本机没有记录'),
   '本机编号：'+(info.deviceId||'读取失败'),'当前状态：'+statusText(),'版本：'+info.version].join('\n');
  try{await navigator.clipboard.writeText(text);copy.textContent='已复制';}
  catch{copy.textContent='复制失败，请手动选中';}
  clearTimeout(timer);timer=setTimeout(()=>{copy.textContent='复制给管理员';},2000);
 };
 refresh();
 return {refresh};
}
