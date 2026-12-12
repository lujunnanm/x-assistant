// 把工作台成稿追加进现有发帖文案库。只追加，不改动任何已有条目。
import {validatePostingCopies,normalizePostingText,postingMediaIssue,normalizePostingCopies} from '../posting-copy.mjs';
import {WORKBENCH_PREFIX} from './origin.mjs';
import {makeId,httpsUrl} from './store.mjs';

// 这些站点的链接会被「+」用来判断“是否已采集”，工作台条目不写入，免得两边互相影响。
const COLLECTED_HOSTS=/(?:^|\.)(?:x\.com|twitter\.com|zhihu\.com|toutiao\.com|sohu\.com|163\.com)$/i;
export function librarySourceUrls(evidence=[]){
 return [...new Set(evidence.map(e=>httpsUrl(e?.url)).filter(url=>url&&!COLLECTED_HOSTS.test(new URL(url).hostname)))].slice(0,5);
}
export function appendWorkbenchCopy(raw,draft,{enabled=true,now=Date.now()}={}){
 const library=normalizePostingCopies(raw),text=normalizePostingText(draft?.text);
 if(!text)throw Error('稿子是空的，没有导入');
 if(text.length>10000)throw Error('正文超过文案库的 10000 字上限');
 const same=library.rows.find(row=>normalizePostingText(row.text)===text);
 if(same)throw Error('文案库里已经有一模一样的正文（ID '+same.id+'），没有重复导入');
 const row={id:WORKBENCH_PREFIX+makeId('c',now).slice(2),text,enabled:enabled===true,createdAt:new Date(now).toISOString()};
 const sourceUrls=librarySourceUrls(draft.evidence);
 if(sourceUrls.length)row.sourceUrls=sourceUrls;
 const issue=postingMediaIssue(row);
 if(issue)throw Error(issue.message);
 const rows=validatePostingCopies([...library.rows,row]);
 return {library:{revision:library.revision+1,rows},row:rows.at(-1)};
}
