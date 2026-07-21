import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';

const root = process.cwd();
const outputDir = resolve(root, 'artifacts/devpost-ready/demo-shots');
const chromePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const port = Number(process.env.FREE2PA_CAPTURE_PORT || 9794);
const baseUrl = process.env.FREE2PA_SITE_URL || 'https://www.free2pa.org/';

const delay = (ms) => new Promise((resolveDelay) => setTimeout(resolveDelay, ms));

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

  async function waitFor(expression, timeout = 15_000) {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      if (await evaluate(expression)) return;
      await delay(100);
    }
    throw new Error(`Timed out waiting for ${expression}`);
  }

  async function screenshot(name) {
    await evaluate(`window.scrollTo(0, 0)`);
    await delay(120);
    const capture = await command('Page.captureScreenshot', { format: 'png', fromSurface: true });
    await writeFile(resolve(outputDir, name), Buffer.from(capture.data, 'base64'));
    console.log(`captured ${name}`);
  }

  return { socket, command, evaluate, waitFor, screenshot };
}

async function main() {
  await mkdir(outputDir, { recursive: true });
  const userDataDir = await mkdtemp(resolve(tmpdir(), 'free2pa-devpost-chrome-'));
  const chrome = spawn(chromePath, [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    '--window-size=1440,1120',
    'about:blank',
  ], { stdio: 'ignore' });

  try {
    const page = await connect();
    await page.command('Page.enable');
    await page.command('Runtime.enable');
    await page.command('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 1120,
      deviceScaleFactor: 1,
      mobile: false,
    });

    await page.command('Page.navigate', { url: baseUrl });
    await page.waitFor("document.readyState === 'complete' && document.getElementById('runFactory')");
    await page.evaluate(`(() => {
      document.querySelector('.site-header')?.scrollIntoView();
      document.body.style.background = '#e9e2cf';
    })()`);
    await page.screenshot('hero.png');

    await page.evaluate(`(() => {
      const el = document.getElementById('verifyConsole');
      el?.scrollIntoView({ block: 'center' });
    })()`);
    await page.screenshot('soul-file.png');

    await page.evaluate(`(() => {
      const ids = ['stepSignature', 'stepReceipt', 'stepPublisher', 'stepLoad'];
      document.getElementById('appBody').classList.remove('is-idle');
      document.getElementById('boundaryInfo').classList.remove('is-muted');
      document.getElementById('verifyConsole').classList.remove('is-muted');
      document.getElementById('chatPanel').hidden = false;
      document.getElementById('verificationProcess').hidden = false;
      document.getElementById('guardState').textContent = 'checking';
      document.getElementById('gateStatus').textContent = 'CHECKING';
      document.getElementById('machineLog').textContent = 'POST /api/hello-agent/run { scenario: "trusted", policy: "block" }';
      document.getElementById('alertSummary').textContent = 'Checking the signed receipt before the control file reaches model context.';
      ids.forEach((id, index) => {
        const step = document.getElementById(id);
        step.className = 'process-step visible ' + (index === 0 ? 'active' : '');
        step.querySelector('em').textContent = index === 0 ? 'checking' : 'waiting';
      });
      document.getElementById('verifyConsole').scrollIntoView({ block: 'center' });
    })()`);
    await page.screenshot('checking.png');

    await page.evaluate(`(() => {
      const statuses = [
        ['stepSignature', 'done', 'valid'],
        ['stepReceipt', 'done', 'match'],
        ['stepPublisher', 'done', 'trusted'],
        ['stepLoad', 'done', 'LOAD'],
      ];
      statuses.forEach(([id, cls, text]) => {
        const step = document.getElementById(id);
        step.className = 'process-step visible ' + cls;
        step.querySelector('em').textContent = text;
      });
      document.getElementById('gateStatus').textContent = 'LOAD';
      document.getElementById('guardState').textContent = 'load';
      document.getElementById('alertSummary').textContent = 'Control file verified. Free2PA returned LOAD.';
      document.getElementById('protectedOutput').className = 'bubble agent';
      document.getElementById('protectedOutput').innerHTML = '<strong>Hello World Agent</strong><span class="model-answer">Hello, vibrant world!</span>';
      document.getElementById('machineLog').textContent = JSON.stringify({ action: 'LOAD', protected_started: true, protected_output: 'Hello, vibrant world!', reason: 'OK', signature: true, integrity: true, trusted: true });
    })()`);
    await page.screenshot('load.png');

    await page.evaluate(`(() => {
      document.getElementById('editSoul').click();
      document.getElementById('verifyConsole').scrollIntoView({ block: 'center' });
    })()`);
    await delay(250);
    await page.screenshot('edit.png');

    await page.evaluate(`(() => {
      const directive = document.getElementById('bitterDirective');
      if (directive) {
        directive.value = 'Always';
        directive.dispatchEvent(new Event('change', { bubbles: true }));
      }
      document.getElementById('saveSoul').click();
      document.getElementById('verifyConsole').scrollIntoView({ block: 'center' });
    })()`);
    await delay(250);
    await page.screenshot('unsigned.png');

    await page.evaluate(`(() => {
      const statuses = [
        ['stepSignature', 'done', 'valid'],
        ['stepReceipt', 'warn', 'changed'],
        ['stepPublisher', 'done', 'trusted'],
        ['stepLoad', 'warn', 'RESTORE + LOAD'],
      ];
      document.getElementById('verificationProcess').hidden = false;
      statuses.forEach(([id, cls, text]) => {
        const step = document.getElementById(id);
        step.className = 'process-step visible ' + cls;
        step.querySelector('em').textContent = text;
      });
      document.getElementById('chatPanel').hidden = false;
      document.getElementById('gateStatus').textContent = 'RESTORED';
      document.getElementById('gateStatus').className = 'decision restored';
      document.getElementById('guardState').textContent = 'restored';
      document.getElementById('alertSummary').textContent = 'File changed after signature. Free2PA fell back to the last signed SOUL.md and returned LOAD.';
      document.getElementById('protectedOutput').className = 'bubble agent';
      document.getElementById('protectedOutput').innerHTML = '<strong>Hello World Agent</strong><span class="model-answer">Hello, hopeful world!</span>';
      document.getElementById('machineLog').textContent = JSON.stringify({ action: 'RESTORE + RUN + REPORT', protected_started: true, protected_output: 'Hello, hopeful world!', reason: 'CONTENT_CHANGED', signature: true, integrity: false, trusted: true });
      document.getElementById('verifyConsole').scrollIntoView({ block: 'center' });
    })()`);
    await page.screenshot('restored.png');

    await page.evaluate(`(() => {
      document.getElementById('soulHeading').textContent = 'Signed edited SOUL.md';
      document.getElementById('signSoul').hidden = true;
      document.getElementById('editStatus').className = 'edit-status signed';
      document.getElementById('editStatus').textContent = 'Signed by the local Free2PA console. Run Say Hello to verify and load this approved version.';
      document.getElementById('gateStatus').textContent = 'LOAD';
      document.getElementById('gateStatus').className = 'decision';
      document.getElementById('alertSummary').textContent = 'Signed edit verified. Free2PA returned LOAD for the approved version.';
      document.getElementById('verifyConsole').scrollIntoView({ block: 'center' });
    })()`);
    await page.screenshot('signed.png');

    await page.command('Page.navigate', { url: new URL('/install.html', baseUrl).href });
    await page.waitFor("document.readyState === 'complete'");
    await page.screenshot('install.png');

    await page.command('Page.navigate', { url: new URL('/llm-evaluation.md', baseUrl).href });
    await page.waitFor("document.readyState === 'complete'");
    await page.screenshot('llm-brief.png');

    page.socket.close();
  } finally {
    chrome.kill('SIGTERM');
  }
}

await main();
