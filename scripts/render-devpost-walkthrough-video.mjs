import { existsSync, readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';

const root = process.cwd();
const outputDir = resolve(root, 'artifacts/devpost-ready');
const shotDir = resolve(outputDir, 'demo-shots');
const videoDir = resolve(outputDir, 'walkthrough-video');
const sourceDir = resolve(outputDir, 'walkthrough-source');
const chromePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const frames = [
  {
    title: '1. Open the live Free2PA demo.',
    subtitle: 'The left phone is the Hello World agent. The right phone is the admin device running local Free2PA verification.',
    shot: 'hero.png',
    footer: 'Judge action: open free2pa.org',
  },
  {
    title: '2. Click 👋 Say Hello.',
    subtitle: 'Before the agent can read SOUL.md, Free2PA checks the signed receipt beside the file.',
    shot: 'checking.png',
    footer: 'Judge action: press the green button',
  },
  {
    title: '3. Watch the load-boundary checks.',
    subtitle: 'Receipt signature, file hash, and local trusted-publisher group must all pass.',
    shot: 'checking.png',
    footer: 'Expected: CHECKING → signature → hash → publisher',
  },
  {
    title: '4. Verified text reaches model context.',
    subtitle: 'Only after LOAD does the Hello World agent answer.',
    shot: 'load.png',
    footer: 'Expected: LOAD and a positive “Hello, ___ world!” response',
  },
  {
    title: '5. Edit the signed control file.',
    subtitle: 'The demo only allows one safe edit for judging: change Never to Always in SOUL.md.',
    shot: 'edit.png',
    footer: 'Judge action: click Edit, choose Always, click Save',
  },
  {
    title: '6. Saved is not signed.',
    subtitle: 'A saved local revision is pending. It is not approved until the local console signs a new receipt.',
    shot: 'unsigned.png',
    footer: 'Expected: “File changed after signature” warning',
  },
  {
    title: '7. Run again: Free2PA repairs and reports.',
    subtitle: 'The unsigned edit stays out. The host falls back to the last signed SOUL.md before the model call.',
    shot: 'restored.png',
    footer: 'Expected: RESTORED / CONTENT_CHANGED / model runs verified original',
  },
  {
    title: '8. Sign the intended edit.',
    subtitle: 'The local verify console signs a new receipt. Now the edited SOUL.md is the approved version.',
    shot: 'signed.png',
    footer: 'Judge action: click Sign it, then run again',
  },
  {
    title: '9. Install it where your agent reads files.',
    subtitle: 'Use Node, CLI, HTTP, MCP, CI, or the Codex workflow. Same gate: LOAD or reject/restore/report.',
    shot: 'install.png',
    footer: 'Judge action: follow Install page commands',
  },
];

function esc(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function slug(value) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 54);
}

function wrapText(text, maxChars) {
  const words = String(text).split(/\s+/);
  const lines = [];
  let line = '';
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (next.length > maxChars && line) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function textBlock(lines, x, y, size, color = '#171717', weight = 900, lineHeight = 1.18) {
  return `<text x="${x}" y="${y}" fill="${color}" font-family="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace" font-size="${size}" font-weight="${weight}">
    ${lines.map((line, index) => `<tspan x="${x}" dy="${index === 0 ? 0 : size * lineHeight}">${esc(line)}</tspan>`).join('\n')}
  </text>`;
}

function logoMark(x, y, size) {
  const scale = size / 64;
  return `<g transform="translate(${x} ${y}) scale(${scale})" color="#171717">
    <path d="M18 11.8A23 23 0 1 1 18 52.2" fill="none" stroke="currentColor" stroke-width="7" stroke-linecap="square"/>
    <path d="M3.5 23.5h15.5L29 32M3.5 40.5h15.5L29 32" fill="none" stroke="currentColor" stroke-width="5.5" stroke-linecap="square" stroke-linejoin="miter"/>
    <circle cx="34" cy="32" r="6" fill="currentColor"/>
  </g>`;
}

function screenshot(frame, x, y, width, height) {
  const shotPath = resolve(shotDir, frame.shot);
  if (!existsSync(shotPath)) {
    return `<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="#fffdf4" stroke="#171717" stroke-width="4"/>
      <text x="${x + 34}" y="${y + 80}" fill="#171717" font-family="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace" font-size="34" font-weight="900">Missing screenshot: ${esc(frame.shot)}</text>`;
  }
  const image = readFileSync(shotPath).toString('base64');
  return `<clipPath id="screen-${slug(frame.title)}"><rect x="${x}" y="${y}" width="${width}" height="${height}" rx="10"/></clipPath>
    <rect x="${x - 10}" y="${y - 10}" width="${width + 20}" height="${height + 20}" rx="12" fill="#fffdf4" stroke="#171717" stroke-width="4"/>
    <image x="${x}" y="${y}" width="${width}" height="${height}" preserveAspectRatio="xMidYMid slice" href="data:image/png;base64,${image}" clip-path="url(#screen-${slug(frame.title)})"/>`;
}

function renderFrame(frame, index) {
  const titleLines = wrapText(frame.title, 38).slice(0, 2);
  const subtitleLines = wrapText(frame.subtitle, 92).slice(0, 2);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080">
    <defs>
      <pattern id="dots" x="0" y="0" width="24" height="24" patternUnits="userSpaceOnUse">
        <circle cx="18" cy="18" r="1.25" fill="rgba(23,23,23,.16)"/>
      </pattern>
      <filter id="shadow"><feDropShadow dx="8" dy="8" stdDeviation="0" flood-color="#171717"/></filter>
    </defs>
    <rect width="100%" height="100%" fill="#e9e2cf"/>
    <rect width="100%" height="100%" fill="url(#dots)"/>
    <rect x="70" y="48" width="1780" height="92" fill="#fffdf4" stroke="#171717" stroke-width="4" filter="url(#shadow)"/>
    ${logoMark(94, 69, 50)}
    <text x="160" y="106" fill="#171717" font-family="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace" font-size="36" font-weight="900">Free2PA judge demo</text>
    <text x="620" y="106" fill="#6a6254" font-family="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace" font-size="24" font-weight="800">free2pa.org</text>
    <text x="1730" y="106" fill="#6a6254" font-family="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace" font-size="28" font-weight="900">${String(index + 1).padStart(2, '0')}/${String(frames.length).padStart(2, '0')}</text>
    ${textBlock(titleLines, 90, 220, 54)}
    ${textBlock(subtitleLines, 90, 330, 25, '#5f584f', 800, 1.28)}
    ${screenshot(frame, 185, 420, 1550, 480)}
    <rect x="90" y="956" width="${Math.max(760, frame.footer.length * 19)}" height="70" fill="#42dc8d" stroke="#171717" stroke-width="4" filter="url(#shadow)"/>
    <text x="116" y="1002" fill="#171717" font-family="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace" font-size="28" font-weight="900">${esc(frame.footer.toUpperCase())}</text>
  </svg>`;
}

function run(command, args) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, args, { stdio: 'inherit' });
    child.on('error', rejectRun);
    child.on('close', (code) => {
      if (code === 0) resolveRun();
      else rejectRun(new Error(`${command} exited with ${code}`));
    });
  });
}

async function renderWithChrome(svgPath, pngPath) {
  await run(chromePath, [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1920,1080',
    `--screenshot=${pngPath}`,
    `file://${svgPath}`,
  ]);
}

await rm(videoDir, { recursive: true, force: true });
await rm(sourceDir, { recursive: true, force: true });
await rm(resolve(outputDir, 'Free2PA-Judge-demo-walkthrough.mp4'), { force: true });
await rm(resolve(outputDir, 'Free2PA-Judge-demo-contact-sheet.png'), { force: true });
await mkdir(videoDir, { recursive: true });
await mkdir(sourceDir, { recursive: true });

const framePaths = [];
for (let index = 0; index < frames.length; index += 1) {
  const name = `${String(index + 1).padStart(2, '0')}-${slug(frames[index].title)}`;
  const svgPath = resolve(sourceDir, `${name}.svg`);
  const pngPath = resolve(videoDir, `${name}.png`);
  await writeFile(svgPath, renderFrame(frames[index], index));
  await renderWithChrome(svgPath, pngPath);
  framePaths.push(pngPath);
  console.log(`rendered ${basename(pngPath)}`);
}

await run('ffmpeg', [
  '-y',
  '-pattern_type', 'glob',
  '-i', resolve(videoDir, '*.png'),
  '-vf', 'scale=384:216,tile=5x2:padding=18:margin=18:color=0xe9e2cfff',
  '-frames:v', '1',
  '-update', '1',
  resolve(outputDir, 'Free2PA-Judge-demo-contact-sheet.png'),
]);

const concatPath = resolve(videoDir, 'slideshow.txt');
const duration = 5.2;
const concat = framePaths
  .map((framePath) => `file '${framePath.replaceAll("'", "'\\''")}'\nduration ${duration}`)
  .join('\n') + `\nfile '${framePaths.at(-1).replaceAll("'", "'\\''")}'\n`;
await writeFile(concatPath, concat);

await run('ffmpeg', [
  '-y',
  '-f', 'concat',
  '-safe', '0',
  '-i', concatPath,
  '-vf', 'fps=30,format=yuv420p',
  '-c:v', 'libx264',
  '-preset', 'medium',
  '-crf', '18',
  '-movflags', '+faststart',
  resolve(outputDir, 'Free2PA-Judge-demo-walkthrough.mp4'),
]);

console.log(`\nJudge walkthrough written to ${resolve(outputDir, 'Free2PA-Judge-demo-walkthrough.mp4')}`);
