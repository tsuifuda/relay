// Shared, self-hosted styles. No third-party styles, fonts, or requests.
export const uiTheme = String.raw`
:root {
  color-scheme: light dark;
  --bg: #eef3f7; --card: #fff; --ink: #122238; --muted: #43586d;
  --line: #cdd9e4; --inset: #f3f7fa; --accent: #00675a; --on-accent: #fff;
  --tint: #e6f5f0; --hero: #102638; --halo: #155e5c; --hero-text: #f4fbff; --hero-muted: #c5dce5;
  --danger: #942c36; --danger-bg: #fff1f2; --focus: #006dbc; --shadow: 0 12px 28px #163c5410;
  font: 16px/1.65 system-ui, -apple-system, BlinkMacSystemFont, "Hiragino Sans", sans-serif;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #101b27; --card: #172636; --ink: #f2f7fb; --muted: #bbcedd;
    --line: #3c5468; --inset: #132130; --accent: #66ddc0; --on-accent: #092019;
    --tint: #173c38; --hero: #0b1925; --halo: #15504c; --hero-text: #f4fbff; --hero-muted: #c5dce5;
    --danger: #ffadb1; --danger-bg: #3d242d; --focus: #82caff; --shadow: 0 12px 28px #030c1c40;
  }
}
[data-role="relay"] { --accent: #534191; --tint: #f0edff; --halo: #4c3c76; }
@media (prefers-color-scheme: dark) { [data-role="relay"] { --accent: #cbbaff; --tint: #342d51; --halo: #393054; --on-accent: #211746; } }
* { box-sizing:border-box }
[hidden] { display:none !important }
body { margin:0; background:var(--bg); color:var(--ink) }
main { inline-size:min(100%, 54rem); margin-inline:auto; padding:clamp(.85rem, 3.7vw, 2.2rem); }
.hero {
  background:radial-gradient(ellipse at 96% -28%, var(--halo), transparent 62%), var(--hero);
  color:var(--hero-text); padding:clamp(1.25rem,4vw,2.35rem); border-radius:1.25rem;
  margin-block:.65rem 1.35rem; box-shadow:var(--shadow); overflow-wrap:anywhere;
}
.eyebrow { display:flex; align-items:center; gap:.55rem; margin:0 0 .65rem; color:var(--hero-muted); font-size:.75rem; font-weight:750; letter-spacing:.08em; }
.eyebrow::before { content:""; inline-size:.8rem; block-size:.8rem; flex:none; border:2px solid #98ddd0; border-radius:50% 50% 56% 56%; box-shadow:inset 0 0 0 2px var(--hero); background:#98ddd0; }
.hero h1 { margin:0; font-size:clamp(1.35rem,3.8vw,2.15rem); line-height:1.38; letter-spacing:-.025em; font-weight:800 }
.screen-name { display:inline-block; }
.hero p:not(.eyebrow) { margin:.6rem 0 0; color:var(--hero-muted); max-inline-size:44rem; }
section {
  margin-block:1rem; padding:clamp(1.05rem,3vw,1.7rem); background:var(--card);
  border:1px solid var(--line); border-radius:1rem; box-shadow:var(--shadow); min-inline-size:0;
}
section h2 { margin:0 0 .4rem; font-size:clamp(1.11rem,3vw,1.35rem); line-height:1.4; }
section > p, details p { margin:.35rem 0 .8rem; color:var(--muted); }
section > :last-child { margin-block-end:0; }
.status, output { display:block; color:var(--ink); background:var(--tint); border:1px solid var(--line); border-inline-start:4px solid var(--accent); border-radius:.65rem; padding:.67rem .85rem; margin-block:.7rem; font-size:.94rem; overflow-wrap:anywhere; }
output:empty { display:none; }
output[data-state="error"] { color:var(--danger); border-inline-start-color:var(--danger); background:var(--danger-bg); }
output[data-state="pending"] { opacity:.85; }
#summary { margin:.7rem 0 1rem; background:transparent; border:0; padding:.15rem .05rem; color:var(--muted); }
button, input, select { font:inherit; color:var(--ink); max-inline-size:100%; }
button, a.button-link {
  display:inline-flex; align-items:center; justify-content:center; min-block-size:2.8rem; padding:.55rem .9rem;
  margin:.25rem .3rem .25rem 0; border:1px solid var(--line); border-radius:.62rem;
  background:var(--inset); color:var(--ink); font-weight:720; cursor:pointer; touch-action:manipulation;
  line-height:1.4; text-align:center; white-space:normal;
}
button.primary { color:var(--on-accent); background:var(--accent); border-color:var(--accent); }
button.danger { color:var(--danger); background:var(--danger-bg); border-color:currentColor; }
button:disabled { color:var(--muted); background:var(--inset); border-color:var(--line); opacity:.7; cursor:default; }
button:hover:not(:disabled), a.button-link:hover { filter:brightness(.93); }
button:active:not(:disabled) { transform:translateY(1px); }
a { color:var(--accent); text-decoration-thickness:.09em; text-underline-offset:.18em; }
a.button-link { color:var(--ink); text-decoration:none; width:fit-content; }
:focus-visible { outline:3px solid var(--focus); outline-offset:3px; }
label { display:block; margin:.85rem 0 .55rem; font-weight:700; overflow-wrap:anywhere; }
input:not([type="checkbox"]), select {
  display:block; inline-size:100%; min-block-size:2.8rem; margin:.28rem 0 0; padding:.54rem .72rem;
  background:var(--inset); border:1px solid var(--line); border-radius:.58rem; min-inline-size:0;
}
input[type="checkbox"] { inline-size:1.12rem; block-size:1.12rem; margin:0 .46rem 0 0; accent-color:var(--accent); vertical-align:-.13rem; }
input[type="file"] { padding:.25rem; text-overflow:ellipsis; }
input::file-selector-button { padding:.56rem .75rem; margin-inline-end:.6rem; border:0; border-radius:.42rem; background:var(--tint); color:var(--ink); font:inherit; font-weight:650; cursor:pointer; }
details, .inset {
  background:var(--inset); border:1px solid var(--line); border-radius:.75rem;
  padding:.65rem .8rem; margin:1rem 0 .1rem;
}
.technical-details { margin-block:1rem; min-inline-size:0; }
.technical-details code { overflow-wrap:anywhere; }
.identifier-list { margin:0; }
.identifier-list > div { padding:.6rem 0; border-block-end:1px solid var(--line); }
.identifier-list > div:last-child { border:0; }
.identifier-list dt { font-weight:700; }
.identifier-list dd { margin:0; color:var(--muted); overflow-wrap:anywhere; }
.identifier-list dd code { display:block; font-size:.84rem; }
.device-card { flex:1 1 100%; min-inline-size:0; overflow-wrap:anywhere; }
.device-card p { margin:.2rem 0; }
.device-card .muted { color:var(--muted); font-size:.84rem; }
.device-card .technical-details { margin-block:.5rem 0; }
.device-card .technical-details code { display:block; }
.device-card .technical-details p:empty { display:none; }
summary { cursor:pointer; font-weight:720; padding:.25rem 0; }
pre,code,.mono { font-family:ui-monospace, SFMono-Regular, Consolas,monospace; overflow-wrap:anywhere; }
pre { margin:.7rem 0; padding:.65rem; background:var(--card); border:1px solid var(--line); border-radius:.58rem; white-space:pre-wrap; font-size:.81rem; }
ul.device-list { list-style:none; margin:0; padding:0; }
.device-list li { display:flex; align-items:center; gap:.65rem; justify-content:space-between;
  flex-wrap:wrap; padding:.68rem 0; border-block-end:1px solid var(--line); }
.device-list li:last-child { border:0; }
.device-id { min-inline-size:0; overflow-wrap:anywhere; flex:1 1 14rem; font-size:.84rem; }
.badge { display:inline-block; color:var(--muted); background:var(--inset); padding:.16rem .55rem; border:1px solid var(--line); border-radius:5rem; font-size:.82rem; }
.operation-nav { display:flex; flex-wrap:wrap; gap:.45rem; margin-block:0 1.1rem; }
.operation-nav > * { margin:0; }
#revoke-followup { overflow-wrap:anywhere; }
footer { display:flex; align-items:center; justify-content:space-between; gap:.75rem; flex-wrap:wrap; margin-block:1.15rem; }
@media (max-width: 38rem) {
  section, .hero { border-radius:.9rem; }
  section > button, section .actions > button, footer > button { inline-size:100%; margin-inline:0; }
  .device-list li button { inline-size:100%; margin-inline:0; }
}
@media (prefers-reduced-motion: reduce) { *,*::before,*::after { scroll-behavior:auto!important; transition:none!important; } }
`;
