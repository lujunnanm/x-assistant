// 本机记住用过的激活码，给用户联系管理员时查看。激活码与浏览器绑定，按产品要求明文保存和显示。
export const CARD_KEY='xAssistantCardV1';
export const normalizeCard=value=>{
 const code=typeof value==='string'?value.trim().toUpperCase():'';
 return /^DB-[A-F0-9]{32}$/.test(code)?code:'';
};
export async function readCard(storage){
 const saved=(await storage.get(CARD_KEY))[CARD_KEY];
 return normalizeCard(saved?.code)?{code:saved.code,bound:saved.bound===true}:null;
}
// bound：服务器确认这张卡在本浏览器上。没绑上的码也记下来（解绑时要用），但不覆盖已绑定的那张。
export async function rememberCard(storage,value,bound){
 const code=normalizeCard(value);
 if(!code||!bound&&(await readCard(storage))?.bound)return;
 await storage.set({[CARD_KEY]:{code,bound}});
}
export const forgetCard=storage=>storage.remove(CARD_KEY);
