// Remaining membership time for display: "29 天 3 小时", "5 小时 12 分", "8 分钟".
export function remaining(ms){
 const minutes=Math.max(0,Math.ceil(ms/60_000));
 const days=Math.floor(minutes/1440),hours=Math.floor(minutes%1440/60),rest=minutes%60;
 if(days)return days+' 天'+(hours?' '+hours+' 小时':'');
 if(hours)return hours+' 小时'+(rest?' '+rest+' 分':'');
 return rest+' 分钟';
}
