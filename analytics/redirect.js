// Keep existing bookmarks; #overview here means earnings, not the old switch page.
const tab=location.hash.slice(1);
const section=['overview','qual','top','vel','radar','data','diag'].includes(tab)?'analytics-'+tab:'analytics';
location.replace(chrome.runtime.getURL('panel.html')+'#'+section);
