export function httpsUrl(value){
 if(typeof value!=='string'||value.length>2048)return null;
 let url;try{url=new URL(value.trim());}catch{return null;}
 return url.protocol==='https:'&&!url.username&&!url.password?url.href:null;
}
