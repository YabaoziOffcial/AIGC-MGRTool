/**
 * 开发期 UI 冒烟：打开分镜卡片视图 → 点生成 → 在弹窗提交 → 等任务完成 → 截图。
 * 用法：node scripts/ui-flow.mjs <projectId> <chapterId> <out.png>
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const [projectId, chapterId, out] = process.argv.slice(2);
if (!projectId || !chapterId) {
  console.error('usage: node scripts/ui-flow.mjs <projectId> <chapterId> <out.png>');
  process.exit(1);
}
const url = `http://127.0.0.1:5199/#/p/${projectId}/storyboard?chapter=${chapterId}&view=board`;
const chromePath = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find((p) => fs.existsSync(p));
const port = 9700 + Math.floor(Math.random() * 200);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'xg-flow-'));
const chrome = spawn(chromePath, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--window-size=1600,1100', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore', windowsHide: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(pathname, options) {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}${pathname}`, options);
      if (res.ok) return await res.json();
    } catch {
      /* retry */
    }
    await sleep(250);
  }
  throw new Error('Chrome CDP 未就绪');
}

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let seq = 0;
    const pending = new Map();
    const logs = [];
    ws.addEventListener('open', () => {
      resolve({
        logs,
        send(method, params = {}) {
          return new Promise((res, rej) => {
            const id = ++seq;
            pending.set(id, { res, rej });
            ws.send(JSON.stringify({ id, method, params }));
          });
        },
        async evaluate(expression) {
          const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
          if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
          return r.result?.value;
        },
      });
    });
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message));
        else res(msg.result);
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        logs.push('console.error: ' + msg.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
      } else if (msg.method === 'Runtime.exceptionThrown') {
        logs.push('exception: ' + (msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text));
      }
    });
    ws.addEventListener('error', reject);
  });
}

let cdp;
try {
  await getJson('/json/version');
  const target = await getJson(`/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
  cdp = await connect(target.webSocketDebuggerUrl);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1100, deviceScaleFactor: 1, mobile: false });
  await cdp.send('Page.navigate', { url });
  await sleep(6000);

  const before = await cdp.evaluate(`(() => ({ cards: document.querySelectorAll('.shot-item').length, title: document.querySelector('.board-scene')?.value ?? '' }))()`);
  console.log('page:', JSON.stringify(before));

  const clicked = await cdp.evaluate(`(() => { const btn = document.querySelector('.board-params .btn.primary'); if(!btn) return 'no-button'; btn.click(); return 'clicked'; })()`);
  console.log('generate click:', clicked);
  await sleep(800);
  const dialog = await cdp.evaluate(`(() => { const h = document.querySelector('.modal h3')?.textContent ?? ''; const btn = document.querySelector('.modal-foot .btn.primary')?.textContent ?? ''; return { title: h, submit: btn }; })()`);
  console.log('dialog:', JSON.stringify(dialog));
  const submitted = await cdp.evaluate(`(() => { const btn = document.querySelector('.modal-foot .btn.primary'); if(!btn) return 'no-submit'; btn.click(); return 'submitted'; })()`);
  console.log('submit:', submitted);

  await sleep(1500);
  const toast = await cdp.evaluate(`document.querySelector('.toast')?.textContent ?? ''`);
  console.log('toast:', JSON.stringify(toast));
  const taskPill = await cdp.evaluate(`document.querySelector('.task-pill')?.textContent ?? ''`);
  console.log('task pill:', JSON.stringify(taskPill));

  await sleep(12000);
  const after = await cdp.evaluate(`(() => ({ pill: document.querySelector('.task-pill')?.textContent ?? '', toast: [...document.querySelectorAll('.toast')].map(t=>t.textContent).join(' | '), version: document.querySelector('.board-version-ctl .mono')?.textContent ?? '', stage: document.querySelector('.board-stage .player')?.className ?? '' }))()`);
  console.log('after:', JSON.stringify(after));

  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, Buffer.from(shot.data, 'base64'));
  console.log('saved', out);
  if (cdp.logs.length) console.log('console errors:\n' + cdp.logs.join('\n'));
} catch (err) {
  console.error('UI 流程失败：', err.message);
  if (cdp?.logs?.length) console.error(cdp.logs.join('\n'));
  process.exitCode = 1;
} finally {
  chrome.kill();
  try {
    fs.rmSync(profile, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}
