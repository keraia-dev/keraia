// SPDX-License-Identifier: AGPL-3.0-only

// One style sheet, named by its hash in the content policy of the page: no other style works in it, also none that a
// text could smuggle in. Colour never says anything alone. The kernel speaks without serifs, everybody else with them.

import { hash } from "node:crypto";

/** Each colour for light and for dark; a test measures their contrast. */
export const COLOURS = {
  page: ["#ffffff", "#14171c"], box: ["#f4f5f7", "#1d2128"], ink: ["#1b1e24", "#e5e8ee"], soft: ["#535a67", "#a9b0bd"], line: ["#cdd2da", "#3b424e"], link: ["#0b539b", "#93c3ff"],
  good: ["#0c5935", "#82dba9"], own: ["#38457a", "#b8c3f5"], care: ["#744600", "#f2c36b"], bad: ["#961a1a", "#ffa39b"], mark: ["#ffe08a", "#5a4810"],
} as const;

export const STYLE = `:root{color-scheme:light dark;${Object.entries(COLOURS).map(([name, [light, dark]]) => `--${name}:light-dark(${light},${dark})`).join(";")}}
*{box-sizing:border-box}
html{scroll-padding-top:1rem}
body{margin:0 auto;padding:1.5rem 1.25rem 4rem;max-width:68rem;background:var(--page);color:var(--ink);font:1rem/1.55 system-ui,sans-serif;overflow-wrap:break-word}
code,.u,a{overflow-wrap:anywhere}
a{color:var(--link);text-underline-offset:.15em}
a:focus-visible{outline:3px solid var(--link);outline-offset:2px}
h1,h2,h3{line-height:1.25;text-wrap:balance}
h1{margin:.25rem 0 1rem;font-size:1.9rem;font-weight:600}
h2{margin:3rem 0 .75rem;font-size:1.35rem}
h3{margin:2rem 0 .5rem;font-size:1.1rem}
p,ul,ol,dl,table{margin:.5rem 0}
ul,ol{padding-inline-start:1.25rem}
code{font:.875em/1.5 ui-monospace,monospace}
table{width:100%;border-collapse:collapse}
caption{text-align:start;font-weight:600;padding:.75rem 0 .25rem}
th[scope=row]{white-space:nowrap}
th,td{padding:.4rem 1rem .4rem 0;border-bottom:1px solid var(--line);text-align:start;vertical-align:top}
dl{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:.3rem 1.25rem}
dt{color:var(--soft)}
dd{margin:0}
dd ul{margin:0;padding:0;list-style:none}
.skip{position:absolute;inset-inline-start:-99rem}
.skip:focus{position:static}
.u{font-family:Charter,"Bitstream Charter",Cambria,"Noto Serif",serif;font-variant-emoji:text}
.x{font:.72em ui-monospace,monospace;color:var(--care);border:1px solid;border-radius:2px;padding:0 .2em;margin:0 .1em;white-space:nowrap}
.state{margin:0;font-weight:600}
.open{color:var(--care)}
.signed{color:var(--good)}
.promises{columns:2 24rem;column-gap:2.5rem}
.promises li{margin:0 0 .5rem;break-inside:avoid}
.warning{margin:0 0 1rem;padding:.9rem 1.1rem;border:2px solid var(--care);border-radius:4px}
.claim{display:grid;grid-template-columns:12.5rem minmax(0,1fr);gap:.6rem 1.5rem;padding:1.25rem 0;border-top:1px solid var(--line)}
.claim:target .label{outline:3px solid var(--link);outline-offset:3px}
.label{align-self:start;margin:0;padding:.35rem .65rem;border:1px solid;border-radius:3px;background:color-mix(in srgb,currentcolor 8%,transparent);font-size:.875rem;font-weight:600;line-height:1.4}
.label a{display:block;color:inherit;font-weight:400}
.verified .label{color:var(--good)}
.authorial .label{color:var(--own);border-style:double;border-width:3px}
.accepted_unverified .label,.unverified .label{color:var(--care);border-style:dashed}
.pending .label{color:var(--care);border-style:dotted;border-width:2px}
.rejected .label{color:var(--bad);border-width:2px}
.body{min-width:0;overflow:clip;overflow-clip-margin:4px}
.body p,.body ul{margin:.35rem 0}
.said{font-size:1.15rem}
.title{font-weight:600}
.why{color:var(--soft)}
.evidence strong{color:var(--bad)}
.evidence{margin:1rem 0 0}
blockquote{margin:.4rem 0;padding:.7rem 1rem;border-radius:3px;background:var(--box);white-space:pre-wrap}
mark{background:var(--mark);color:inherit;padding:.1em 0;text-decoration:underline;text-underline-offset:.2em}
.small{font-size:.9rem}
.one,time,.promises code,a[href^="#D-"],a[href^="#M-"]{white-space:nowrap}
#reading:target .more{display:none}
@media(max-width:46rem){table{font-size:.75rem}td,th{padding-inline-end:.3rem}th[scope=row],table time{white-space:normal}th[scope=row],td .u{overflow-wrap:anywhere}table time{overflow-wrap:normal}.claim{grid-template-columns:minmax(0,1fr)}.label a{display:inline;margin-inline-start:.75rem}dl{grid-template-columns:minmax(0,1fr)}dd{margin-bottom:.4rem}h1{font-size:1.5rem}}
@media print{:root{color-scheme:light;font-size:9.5pt}body{max-width:none;padding:0}nav,.views,.skip{display:none}.claim{grid-template-columns:9.5rem minmax(0,1fr)}h2,h3,.label,.said{break-after:avoid}li,tr,.warning{break-inside:avoid}a{color:inherit}}
`;

const HASH = hash("sha256", STYLE, "base64");
export const CONTENT_POLICY = `default-src 'none'; style-src 'sha256-${HASH}'; base-uri 'none'; form-action 'none'`;
