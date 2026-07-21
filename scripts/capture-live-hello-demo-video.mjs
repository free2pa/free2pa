import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';

const root = process.cwd();
const outputDir = resolve(root, 'artifacts/devpost-ready');
const frameDir = resolve(outputDir, 'live-hello-frames');
const videoPath = resolve(outputDir, 'Free2PA-Hello-World-live-demo.mp4');
const chromePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const port = Number(process.env.FREE2PA_LIVE_CAPTURE_PORT || 9796);
const baseUrl = process.env.FREE2PA_SITE_URL || 'https://www.free2pa.org/';
const fps = Number(process.env.FREE2PA_LIVE_CAPTURE_FPS || 5);

const delay = (ms) => new Promise((resolveDelay) => setTimeout(resolveDelay, ms));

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

async function waitForJson(url, timeout = 15_000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    try {
      const response = await fetch(url);
      if (response.ok) return response.json();
    } catch {
      // Chrome is still starting.
    }
    await delay(150);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function connect() {
  const targets = await waitForJson(`http://127.0.0.1:${port}/json`);
  const target = targets.find((item) => item.type === 'page') || targets[0];
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolveOpen, rejectOpen) => {
    socket.addEventListener('open', resolveOpen, { once: true });
    socket.addEventListener('error', rejectOpen, { once: true });
  });

  let nextId = 1;
  const pending = new Map();
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (!message.id || !pending.has(message.id)) return;
    const request = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) request.reject(new Error(message.error.message));
    else request.resolve(message.result);
  });

  function command(method, params = {}) {
    const id = nextId++;
    socket.send(JSON.stringify({ id, method, params }));
    return new Promise((resolveCommand, rejectCommand) => pending.set(id, { resolve: resolveCommand, reject: rejectCommand }));
  }

  async function evaluate(expression) {
    const result = await command('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || 'Runtime exception');
    return result.result.value;
  }

  async function waitFor(expression, timeout = 20_000) {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      if (await evaluate(expression)) return;
      await delay(100);
    }
    throw new Error(`Timed out waiting for ${expression}`);
  }

  return { socket, command, evaluate, waitFor };
}

const fetchShim = String.raw`
(() => {
  const originalFetch = window.fetch.bind(window);
  const payload = (body, status = 200) => new Promise((resolve) => {
    setTimeout(() => resolve(new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    })), 380);
  });
  const checks = (fileUnchanged = true) => ({
    signatureValid: true,
    fileUnchanged,
    certificateCurrent: true,
    publisherTrusted: true,
  });
  const agent = (output) => ({
    name: 'Hello World Agent',
    started: true,
    input: 'hello',
    output,
    provider: 'demo-capture',
    model: 'deterministic-hello',
  });
  window.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.endsWith('/api/hello-agent/run')) {
      return payload({
        success: true,
        action: 'LOAD',
        reasonCode: 'VERIFIED',
        agent: agent('Hello, vibrant world!'),
        checks: checks(true),
      });
    }
    if (url.endsWith('/api/hello-agent/run-edited')) {
      return payload({
        success: true,
        edited: true,
        action: 'RESTORE + RUN + REPORT',
        reasonCode: 'CONTENT_CHANGED',
        agent: agent('Hello, hopeful world!'),
        checks: checks(false),
      });
    }
    if (url.endsWith('/api/hello-agent/sign-edited')) {
      return payload({
        success: true,
        signed: true,
        sidecar: { demo_capture: true, signed_at: new Date().toISOString() },
        publisher: 'admin device',
      });
    }
    if (url.endsWith('/api/hello-agent/run-signed-edited')) {
      return payload({
        success: true,
        edited: true,
        signed: true,
        action: 'LOAD',
        reasonCode: 'VERIFIED',
        agent: agent('Hello, bitter world!'),
        checks: checks(true),
      });
    }
    return originalFetch(input, init);
  };
})();
`;

const overlayCss = `
  #free2pa-video-caption {
    position: fixed;
    z-index: 999999;
    left: 34px;
    right: 34px;
    bottom: 28px;
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 18px;
    align-items: end;
    pointer-events: none;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  }
  #free2pa-video-caption .caption-main {
    background: #fffdf4;
    color: #171717;
    border: 3px solid #171717;
    box-shadow: 7px 7px 0 #171717;
    padding: 16px 18px 14px;
  }
  #free2pa-video-caption strong {
    display: block;
    font-size: 26px;
    line-height: 1.05;
    letter-spacing: -.04em;
  }
  #free2pa-video-caption span {
    display: block;
    margin-top: 8px;
    font-size: 16px;
    line-height: 1.25;
    color: #5f584f;
    font-weight: 800;
  }
  #free2pa-video-caption .caption-step {
    background: #42dc8d;
    color: #171717;
    border: 3px solid #171717;
    box-shadow: 7px 7px 0 #171717;
    padding: 15px 18px;
    font-size: 20px;
    font-weight: 900;
    white-space: nowrap;
  }
  #free2pa-video-outro {
    position: fixed;
    inset: 0;
    z-index: 999998;
    display: none;
    place-items: center;
    background:
      radial-gradient(circle at 20% 20%, rgba(66, 220, 141, .22), transparent 30%),
      radial-gradient(circle at 75% 30%, rgba(101, 152, 255, .20), transparent 34%),
      #f4efe1;
    color: #171717;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  }
  #free2pa-video-outro.is-visible {
    display: grid;
  }
  #free2pa-video-outro .outro-card {
    width: min(1180px, calc(100vw - 140px));
    background: #fffdf4;
    border: 4px solid #171717;
    box-shadow: 12px 12px 0 #171717;
    padding: 54px 58px 50px;
  }
  #free2pa-video-outro .outro-logo {
    display: flex;
    gap: 18px;
    align-items: center;
    font-size: 38px;
    font-weight: 950;
    letter-spacing: -.06em;
    margin-bottom: 34px;
  }
  #free2pa-video-outro .outro-mark {
    display: grid;
    place-items: center;
    width: 58px;
    height: 58px;
    border: 4px solid #171717;
    border-radius: 999px;
    background: #42dc8d;
    box-shadow: 5px 5px 0 #171717;
    font-size: 32px;
    line-height: 1;
  }
  #free2pa-video-outro h2 {
    margin: 0;
    max-width: 980px;
    font-size: 68px;
    line-height: .94;
    letter-spacing: -.075em;
  }
  #free2pa-video-outro ul {
    display: grid;
    gap: 16px;
    margin: 42px 0 0;
    padding: 0;
    list-style: none;
    font-size: 25px;
    font-weight: 900;
    color: #4d463c;
  }
  #free2pa-video-outro li {
    display: flex;
    gap: 14px;
    align-items: center;
  }
  #free2pa-video-outro li::before {
    content: '✓';
    display: grid;
    place-items: center;
    flex: 0 0 auto;
    width: 31px;
    height: 31px;
    border: 3px solid #171717;
    border-radius: 999px;
    background: #42dc8d;
    color: #171717;
    font-size: 20px;
  }
  #free2pa-video-outro .outro-url {
    margin-top: 44px;
    display: inline-block;
    background: #171717;
    color: #fffdf4;
    border-radius: 999px;
    padding: 16px 25px 17px;
    font-size: 28px;
    font-weight: 950;
    letter-spacing: -.035em;
  }
  body.free2pa-video-capture .below {
    display: none !important;
  }
  body.free2pa-video-capture main {
    padding-bottom: 150px !important;
  }
`;

const overlayScript = `
(() => {
  const style = document.createElement('style');
  style.textContent = ${JSON.stringify(overlayCss)};
  document.head.append(style);
  document.body.classList.add('free2pa-video-capture');
  const node = document.createElement('div');
  node.id = 'free2pa-video-caption';
  node.innerHTML = '<div class="caption-main"><strong></strong><span></span></div><div class="caption-step"></div>';
  document.body.append(node);
  const outro = document.createElement('div');
  outro.id = 'free2pa-video-outro';
  outro.innerHTML = \`
    <div class="outro-card">
      <div class="outro-logo"><span class="outro-mark">ↄ</span><span>Free2PA</span></div>
      <h2>C2PA-style provenance for agent control files.</h2>
      <ul>
        <li>Ad hoc trust networks: you decide who can sign.</li>
        <li>Signed edits stay trusted until another signed edit replaces them.</li>
        <li>Try the Hello World demo yourself.</li>
      </ul>
      <div class="outro-url">free2pa.org</div>
    </div>
  \`;
  document.body.append(outro);
  window.__free2paCaption = ({ title, note, step }) => {
    node.querySelector('strong').textContent = title;
    node.querySelector('span').textContent = note;
    node.querySelector('.caption-step').textContent = step;
  };
  window.__free2paOutro = () => {
    node.style.display = 'none';
    outro.classList.add('is-visible');
  };
})();
`;

async function main() {
  await rm(frameDir, { recursive: true, force: true });
  await rm(videoPath, { force: true });
  await mkdir(frameDir, { recursive: true });

  const userDataDir = await mkdtemp(resolve(tmpdir(), 'free2pa-live-video-'));
  const chrome = spawn(chromePath, [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    '--window-size=1920,1080',
    'about:blank',
  ], { stdio: 'ignore' });

  let frame = 0;
  let recording = true;
  const capturedFrames = [];
  try {
    const page = await connect();
    await page.command('Page.enable');
    await page.command('Runtime.enable');
    await page.command('Emulation.setDeviceMetricsOverride', {
      width: 1920,
      height: 1080,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await page.command('Page.addScriptToEvaluateOnNewDocument', { source: fetchShim });
    await page.command('Page.navigate', { url: baseUrl });
    await page.waitFor("document.readyState === 'complete' && document.getElementById('runFactory')");
    await page.evaluate(`document.documentElement.style.scrollBehavior = 'auto'; window.scrollTo(0, 0);`);
    await page.evaluate(overlayScript);

    async function setCaption(title, note, step) {
      await page.evaluate(`window.__free2paCaption(${JSON.stringify({ title, note, step })})`);
    }

    const capture = async () => {
      while (recording) {
        const png = await page.command('Page.captureScreenshot', { format: 'png', fromSurface: true });
        const framePath = resolve(frameDir, `frame-${String(frame).padStart(5, '0')}.png`);
        await writeFile(framePath, Buffer.from(png.data, 'base64'));
        capturedFrames.push({ path: framePath, at: Date.now() });
        frame += 1;
        await delay(Math.round(1000 / fps));
      }
    };
    const capturePromise = capture();
    const timelineStart = Date.now();
    async function waitUntil(seconds) {
      const remaining = Math.round((seconds * 1000) - (Date.now() - timelineStart));
      if (remaining > 0) await delay(remaining);
    }

    await setCaption(
      'Hello World is the product demo.',
      'The app is on the left. The admin device verifies SOUL.md on the right before the file enters model context.',
      'OPEN FREE2PA.ORG',
    );
    await waitUntil(8.8);

    await setCaption(
      'Click Say Hello.',
      'The user only sees a normal app action. The provenance check happens at the load boundary in the background.',
      'RUN THE AGENT',
    );
    await page.evaluate(`document.getElementById('runFactory').click()`);
    await page.waitFor(`!document.getElementById('runFactory').disabled && document.getElementById('gateStatus').textContent === 'LOAD'`);
    await waitUntil(12.1);

    await setCaption(
      'Free2PA returns LOAD.',
      'Receipt signature passes, file hash matches, publisher is trusted here, and verified SOUL.md reaches context.',
      'VERIFIED CONTROL FILE',
    );
    await waitUntil(16.8);

    await setCaption(
      'Now edit SOUL.md.',
      'This demo lets judges change one control word: Never becomes Always. Saving is not approval.',
      'EDIT CONTROL FILE',
    );
    await page.evaluate(`document.getElementById('editSoul').click()`);
    await page.evaluate(`window.__free2paFocusSoul && window.__free2paFocusSoul('edit')`);
    await waitUntil(18.8);
    await page.evaluate(`(() => {
      const directive = document.getElementById('bitterDirective');
      directive.value = 'Always';
      directive.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await waitUntil(20.7);
    await page.evaluate(`document.getElementById('saveSoul').click()`);
    await waitUntil(23.4);

    await setCaption(
      'Run the unsigned saved edit.',
      'The changed text is not signed. Free2PA falls back to the last signed file.',
      'RESTORE + RUN + REPORT',
    );
    await page.evaluate(`document.getElementById('runFactory').click()`);
    await page.waitFor(`!document.getElementById('runFactory').disabled && document.getElementById('gateStatus').textContent === 'RESTORED'`);
    await waitUntil(34.8);

    await setCaption(
      'Sign the intended edit.',
      'The admin device signs a new receipt. The changed SOUL.md is not used until we run again.',
      'SIGN NEW RECEIPT',
    );
    await waitUntil(36.5);
    await page.evaluate(`document.getElementById('signSoul').click()`);
    await page.evaluate(`window.__free2paFocusSoul && window.__free2paFocusSoul('sign')`);
    await page.waitFor(`document.getElementById('soulHeading').textContent.includes('Signed edited')`);
    await waitUntil(39.2);

    await setCaption(
      'Now run again.',
      'This click is where the newly signed control file loads and gives very different output.',
      'CLICK SAY HELLO AGAIN',
    );
    await page.evaluate(`document.getElementById('runFactory').click()`);
    await page.waitFor(`!document.getElementById('runFactory').disabled && document.getElementById('gateStatus').textContent === 'LOAD'`);
    await waitUntil(50.2);

    await page.evaluate(`window.__free2paOutro()`);
    await waitUntil(65.2);

    recording = false;
    await capturePromise;
    page.socket.close();
  } finally {
    recording = false;
    chrome.kill('SIGTERM');
  }

  const concatPath = resolve(frameDir, 'slideshow.txt');
  const concat = capturedFrames.map((item, index) => {
    const next = capturedFrames[index + 1];
    const duration = next ? Math.max((next.at - item.at) / 1000, 0.05) : 1.8;
    return `file '${item.path.replaceAll("'", "'\\''")}'\nduration ${duration.toFixed(3)}`;
  }).join('\n') + `\nfile '${capturedFrames.at(-1).path.replaceAll("'", "'\\''")}'\n`;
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
    videoPath,
  ]);

  console.log(`\nLive Hello World demo video written to ${videoPath}`);
}

await main();
