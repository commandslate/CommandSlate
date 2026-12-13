// A small responsive page for the Sizes stories: an iframe of it lays out at
// the frame's true width, as a webview does in the app, so the grid reflows
// and the readout names the width.
export const SIZES_STORY_PAGE = `<!doctype html><html><head><style>
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0;border:0}
html,body{height:100%}
:root{color-scheme:dark}
body{font:14px system-ui,sans-serif;background:#11131a;color:#e8ebf2}
header{display:flex;gap:12px;align-items:center;padding:12px 16px;background:#1b1f2a}
b{font-family:ui-monospace,Menlo,monospace}
.badge{padding:3px 10px;border-radius:99px;color:#0b0d12;background:#ff8a7a;font:700 12px ui-monospace,Menlo,monospace}
.grid{display:grid;gap:10px;padding:16px;grid-template-columns:repeat(1,1fr)}
.grid div{aspect-ratio:4/3;border-radius:10px;background:#222838;display:grid;place-items:center;font:700 24px ui-monospace,Menlo,monospace;color:#9aa3b5}
@media(min-width:480px){.grid{grid-template-columns:repeat(2,1fr)}.badge{background:#ffc46b}}
@media(min-width:768px){.grid{grid-template-columns:repeat(3,1fr)}.badge{background:#8fe388}}
@media(min-width:1024px){.grid{grid-template-columns:repeat(4,1fr)}.badge{background:#6fd3ff}}
@media(min-width:1280px){.grid{grid-template-columns:repeat(6,1fr)}.badge{background:#c3a6ff}}
</style></head><body><header><strong>Story page</strong><span class="badge" id="b"></span><b id="w"></b></header>
<div class="grid">${Array.from({ length: 12 }, (_, i) => `<div>${i + 1}</div>`).join("")}</div>
<script>const s=()=>{const w=innerWidth;document.getElementById("w").textContent=w+" × "+innerHeight;document.getElementById("b").textContent=w>=1280?"xl":w>=1024?"lg":w>=768?"md":w>=480?"sm":"xs"};addEventListener("resize",s);s()</script>
</body></html>`;
