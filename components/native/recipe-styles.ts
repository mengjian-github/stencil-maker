// The site's own visual recipe, written by the design stage and owned by the
// site's engineer from then on. PageRenderer links it in every page's <head>.
// The page's geometry is the platform's layout kit (app/frame.css); the site's
// look is this recipe and the styles its engineer writes. Rules that fetch,
// execute or cover the page are not allowed in it.
//
// The ground is the bench's light paper sheet (--background); the deep mat
// green is scoped to the .mat / .ss-band bands (header, hero, footer), so one
// text colour clears every ground it is set on.
export const recipeStyles: string = `:root{--background:#F2F4EE;--surface:#FFFFFF;--surface-alt:#E7ECE2;--text:#12241F;--text-on-dark:#F3F5F1;--text-on-mat:#F3F5F1;--text-muted:#3D5148;--accent:#E9A33B;--accent-ink:#241603;--on-accent:#241603;--line:#C9D2C8;--line-dark:#2C5A50;--bridge:#E9A33B;--danger:#B4341F;--radius-sheet:14px;--radius-control:9px;--font-display:"Hanken Grotesk","Helvetica Neue",Arial,sans-serif;--font-body:"Hanken Grotesk","Helvetica Neue",Arial,sans-serif}
html,body{background:var(--background);color:var(--text);font-family:var(--font-body);line-height:1.6}
body{background-image:linear-gradient(to right,rgba(16,35,30,.05) 1px,transparent 1px),linear-gradient(to bottom,rgba(16,35,30,.05) 1px,transparent 1px);background-size:32px 32px}
h1,h2,h3{font-family:var(--font-display);letter-spacing:-.015em}
.ss-tool,.ss-card,.panel,.well{background:var(--surface);border:2px solid var(--line);border-radius:var(--radius-sheet);color:var(--text)}
.mat,.ss-band{background:#14403A;color:var(--text-on-mat)}
.mat a,.ss-band a{color:#F6D79A}
.mat h1,.mat h2,.mat h3,.mat p,.mat li,.mat label,.mat span,.mat td,.mat th{color:var(--text-on-mat)}
.regmark{position:absolute;width:14px;height:14px;border:3px solid var(--accent);pointer-events:none}
button.ss-primary{background:var(--accent);color:var(--accent-ink);min-height:52px;border-radius:var(--radius-control);font-weight:650}
button.ss-primary[aria-disabled="true"]{background:#D9B37A;color:#4A381C}
button.ss-secondary{background:transparent;color:var(--text);border:2px solid var(--line);min-height:44px;border-radius:var(--radius-control)}
.mat button.ss-secondary{color:var(--text-on-mat);border-color:#4A7A6E}
.ss-drop{background:var(--surface-alt);border:2px dashed var(--line-dark);border-radius:12px}
input,select{background:#fff;border:2px solid var(--line);border-radius:var(--radius-control);min-height:44px;color:var(--text)}
input:focus-visible,select:focus-visible,button:focus-visible,summary:focus-visible,a:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
.status-line{background:var(--surface-alt);border-top:2px solid var(--line);color:var(--text)}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition-duration:.01ms!important}}`;
