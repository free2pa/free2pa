import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

const root = process.cwd();
const svgPath = resolve(root, 'artifacts/social-card.svg');
const pngPath = resolve(root, 'public/social-card.png');
const chromePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

function logoMark(x, y, size, color = '#171717') {
  const scale = size / 64;
  return `<g transform="translate(${x} ${y}) scale(${scale})" color="${color}">
    <path d="M18 11.8A23 23 0 1 1 18 52.2" fill="none" stroke="currentColor" stroke-width="7" stroke-linecap="square"/>
    <path d="M3.5 23.5h15.5L29 32M3.5 40.5h15.5L29 32" fill="none" stroke="currentColor" stroke-width="5.5" stroke-linecap="square" stroke-linejoin="miter"/>
    <circle cx="34" cy="32" r="6" fill="currentColor"/>
  </g>`;
}

function esc(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function text(lines, x, y, size, { color = '#171717', weight = 900, lineHeight = 1.1 } = {}) {
  return `<text x="${x}" y="${y}" fill="${color}" font-family="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace" font-size="${size}" font-weight="${weight}">
    ${lines.map((line, index) => `<tspan x="${x}" dy="${index === 0 ? 0 : size * lineHeight}">${esc(line)}</tspan>`).join('\n')}
  </text>`;
}

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <defs>
    <pattern id="dots" width="24" height="24" patternUnits="userSpaceOnUse">
      <circle cx="18" cy="18" r="1.4" fill="#171717" opacity=".1"/>
    </pattern>
    <filter id="shadow" x="-8%" y="-8%" width="116%" height="116%">
      <feOffset dx="10" dy="10" result="offset"/>
      <feFlood flood-color="#171717" result="color"/>
      <feComposite in="color" in2="offset" operator="in" result="shadow"/>
      <feMerge>
        <feMergeNode in="shadow"/>
        <feMergeNode in="SourceGraphic"/>
      </feMerge>
    </filter>
  </defs>

  <rect width="1200" height="630" fill="#e9e2cf"/>
  <rect width="1200" height="630" fill="url(#dots)"/>

  <rect x="52" y="46" width="1096" height="538" rx="0" fill="#fffdf4" stroke="#171717" stroke-width="5" filter="url(#shadow)"/>
  <rect x="52" y="46" width="1096" height="72" fill="#dfeaff" stroke="#171717" stroke-width="5"/>
  <circle cx="91" cy="82" r="10" fill="#c72b2b" stroke="#171717" stroke-width="4"/>
  <circle cx="127" cy="82" r="10" fill="#ffe45c" stroke="#171717" stroke-width="4"/>
  <circle cx="163" cy="82" r="10" fill="#0a8f4b" stroke="#171717" stroke-width="4"/>
  ${logoMark(1018, 61, 43)}

  <rect x="92" y="154" width="220" height="42" fill="#171717"/>
  ${text(['LOCAL TRUST GATE'], 108, 183, 21, { color: '#fffdf4', weight: 900, lineHeight: 1 })}

  ${text(['Free2PA'], 90, 285, 94, { weight: 950, lineHeight: .95 })}
  ${text(['Verify signed agent', 'control files before', 'model context.'], 94, 355, 46, { color: '#171717', weight: 900, lineHeight: 1.08 })}

  <g transform="translate(620 178)">
    <rect x="0" y="0" width="314" height="76" fill="#f7f1de" stroke="#171717" stroke-width="4"/>
    <rect x="18" y="20" width="36" height="36" fill="#dfeaff" stroke="#171717" stroke-width="4"/>
    ${text(['SOUL.md'], 74, 48, 26, { weight: 900, lineHeight: 1 })}

    <rect x="0" y="116" width="314" height="76" fill="#f7f1de" stroke="#171717" stroke-width="4"/>
    <rect x="18" y="136" width="36" height="36" fill="#dfeaff" stroke="#171717" stroke-width="4"/>
    ${text(['AGENTS.md'], 74, 164, 26, { weight: 900, lineHeight: 1 })}

    <path d="M335 38h64M335 154h64M399 38v116M399 96h32" fill="none" stroke="#171717" stroke-width="7" stroke-linecap="square"/>
    <circle cx="462" cy="96" r="42" fill="#0a8f4b" stroke="#171717" stroke-width="5"/>
    ${text(['LOAD'], 425, 105, 28, { weight: 950, lineHeight: 1 })}

    <rect x="246" y="244" width="286" height="96" fill="#dff4e7" stroke="#171717" stroke-width="4"/>
    ${text(['signature PASS', 'hash PASS', 'publisher PASS'], 271, 279, 20, { color: '#171717', weight: 900, lineHeight: 1.22 })}
  </g>

  <line x1="92" y1="520" x2="1094" y2="520" stroke="#171717" stroke-width="4"/>
  ${text(['free2pa.org'], 94, 558, 25, { color: '#6a6254', weight: 900, lineHeight: 1 })}
  ${text(['Provenance for AI agent controls'], 604, 558, 25, { color: '#6a6254', weight: 900, lineHeight: 1 })}
</svg>
`;

await mkdir(dirname(svgPath), { recursive: true });
await writeFile(svgPath, svg);

await new Promise((resolvePromise, reject) => {
  const child = spawn(chromePath, [
    '--headless=new',
    '--disable-gpu',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-extensions',
    '--disable-sync',
    '--no-first-run',
    '--no-default-browser-check',
    '--hide-scrollbars',
    '--user-data-dir=/private/tmp/free2pa-social-card-chrome',
    '--window-size=1200,630',
    `--screenshot=${pngPath}`,
    `file://${svgPath}`,
  ], { stdio: 'inherit' });
  const stopChrome = setTimeout(() => {
    if (existsSync(pngPath)) {
      child.kill('SIGTERM');
    }
  }, 6000);
  child.on('error', reject);
  child.on('exit', (code) => {
    clearTimeout(stopChrome);
    if (code === 0) {
      resolvePromise();
      return;
    }
    if (existsSync(pngPath)) {
      resolvePromise();
      return;
    }
    reject(new Error(`Chrome exited with ${code}`));
  });
});

console.log(`Wrote ${pngPath}`);
