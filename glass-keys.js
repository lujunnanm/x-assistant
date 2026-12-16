// Stroke-only symbols shared by the settings page and the X controls.
// A user-space gradient keeps horizontal and vertical paths visible as well.
(()=>{
 const glyphs={
  "interaction": "<path d=\"M17 6.8h.8a3.7 3.7 0 0 1 3.7 3.7v4.6a3.7 3.7 0 0 1-3.7 3.7v2.1l-3.1-2.1h-2.3a3.7 3.7 0 0 1-3.6-3.1\"/><path d=\"M6 3.2h7.2A3.8 3.8 0 0 1 17 7v4.1a3.8 3.8 0 0 1-3.8 3.8H8l-3.1 2.3v-2.4a3.8 3.8 0 0 1-2.7-3.6V7A3.8 3.8 0 0 1 6 3.2Z\"/><path d=\"M6 7.7h7.1M6 10.5h5.2\"/>",
  "posting": "<path d=\"m4.1 17.9 1.4-5.1L16.1 2.3a1.5 1.5 0 0 1 2.1 0l2.6 2.6a1.5 1.5 0 0 1 0 2.1L10.2 17.5Z\"/><path d=\"m14 4.4 4.7 4.7M5.5 12.8l4.7 4.7M3.5 21.2h17\"/>",
  "notifications": "<path d=\"M21 11.4a8.5 8.5 0 0 1-8.5 8.5H4l1.8-4a8.5 8.5 0 1 1 15.2-4.5Z\"/><path d=\"M8.6 11.7h.1m3.7 0h.1m3.7 0h.1\"/>",
  "followback": "<circle cx=\"9\" cy=\"7.4\" r=\"3.5\"/><path d=\"M2.8 20.4v-1.3a6.2 6.2 0 0 1 10.6-4.4m1.8 2.5 2.5 2.5 4-4.6\"/>",
  "power": "<path d=\"M12 2.5v9M6.4 5.8a8.9 8.9 0 1 0 11.2 0\"/>",
  "close": "<path d=\"m6 6 12 12M18 6 6 18\"/>"
};
 const id='ds-key-'+crypto.randomUUID();
 const icons={};
 for(const [key,shape] of Object.entries(glyphs)){
  const ref=id+'-'+key;
  const line=key==='close'||key==='power'?shape:
   `<g stroke="rgba(0,0,0,.48)" stroke-width="var(--ds-glyph-shadow,2.9)" transform="translate(0 .6)">${shape}</g><g stroke-width="var(--ds-glyph-ink,2.38)">${shape}</g><g stroke="var(--ds-etch,transparent)" stroke-width=".35">${shape}</g>`;
  icons[key]=`<svg aria-hidden="true" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="url(#${ref}) currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><defs><linearGradient id="${ref}" gradientUnits="userSpaceOnUse" x1="5" y1="3" x2="18" y2="21"><stop offset="0" stop-color="var(--ds-stroke-a,currentColor)"/><stop offset=".39" stop-color="var(--ds-stroke-b,currentColor)"/><stop offset=".8" stop-color="var(--ds-stroke-c,currentColor)"/><stop offset="1" stop-color="var(--ds-stroke-d,var(--ds-stroke-a,currentColor))"/></linearGradient></defs>${line}</svg>`;
 }
 globalThis.DengshenKeys=Object.freeze(icons);
})();
