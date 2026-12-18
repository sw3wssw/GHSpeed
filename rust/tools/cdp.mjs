// 极简 CDP 客户端：给 GHSpeed 的 WebView2 做真机 UI 自动化 + 截图
// 用法：node cdp.mjs <port> <cmd> [args]
//   targets
//   eval "<js expression>"
//   shot <out.png>
//   wait "<js expr that returns truthy>" [timeoutMs]
import fs from 'node:fs';

const [, , portArg, cmd, ...rest] = process.argv;
const port = portArg || '9333';

async function getPage() {
  const r = await fetch(`http://127.0.0.1:${port}/json`);
  const list = await r.json();
  const page = list.find((t) => t.type === 'page' && t.url && !t.url.startsWith('devtools')) || list.find((t) => t.type === 'page');
  if (!page) throw new Error('no page target: ' + JSON.stringify(list.map((t) => [t.type, t.url])));
  return page;
}

function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    let id = 0;
    const pending = new Map();
    ws.addEventListener('open', () =>
      resolve({
        send(method, params = {}) {
          return new Promise((res, rej) => {
            const i = ++id;
            pending.set(i, { res, rej });
            ws.send(JSON.stringify({ id: i, method, params }));
          });
        },
        close() {
          ws.close();
        },
      })
    );
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) {
        const p = pending.get(m.id);
        pending.delete(m.id);
        if (m.error) p.rej(new Error(JSON.stringify(m.error)));
        else p.res(m.result);
      }
    });
    ws.addEventListener('error', () => reject(new Error('ws error')));
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  if (cmd === 'targets') {
    const r = await fetch(`http://127.0.0.1:${port}/json`);
    console.log(JSON.stringify(await r.json(), null, 1));
    return;
  }
  const page = await getPage();
  const c = await connect(page.webSocketDebuggerUrl);
  try {
    if (cmd === 'eval') {
      const expr = rest.join(' ');
      const res = await c.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true });
      if (res.exceptionDetails) {
        console.log('EXCEPTION: ' + JSON.stringify(res.exceptionDetails.exception || res.exceptionDetails));
        process.exitCode = 1;
      } else {
        const v = res.result && res.result.value;
        console.log(typeof v === 'string' ? v : JSON.stringify(v));
      }
    } else if (cmd === 'shot') {
      const out = rest[0];
      const res = await c.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
      fs.writeFileSync(out, Buffer.from(res.data, 'base64'));
      console.log('saved ' + out);
    } else if (cmd === 'wait') {
      const expr = rest[0];
      const timeout = Number(rest[1] || 15000);
      const t0 = Date.now();
      let last;
      while (Date.now() - t0 < timeout) {
        const res = await c.send('Runtime.evaluate', { expression: expr, returnByValue: true });
        last = res.result && res.result.value;
        if (last) {
          console.log('ok ' + JSON.stringify(last));
          return;
        }
        await sleep(150);
      }
      console.log('timeout, last=' + JSON.stringify(last));
      process.exitCode = 2;
    } else {
      console.log('unknown cmd ' + cmd);
    }
  } finally {
    c.close();
  }
}

main().catch((e) => {
  console.error('ERR ' + e.message);
  process.exit(1);
});