// A minimal headless-Chrome driver over the DevTools pipe. Node built-ins only.
// Used by build.mjs to render og.png from the live hero, and by tools/verify.mjs.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function findChrome() {
  const named = process.env.CHROME_PATH;
  if (named) return existsSync(named) ? named : null;
  return [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  ].find((p) => existsSync(p)) || null;
}

export async function launchChrome(path = findChrome()) {
  if (!path) throw new Error('Chrome not found (set CHROME_PATH)');
  const profile = await mkdtemp(join(tmpdir(), 'ed02-chrome-'));
  const proc = spawn(path, [
    '--headless=new', '--remote-debugging-pipe', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--disable-sync',
    '--disable-features=Translate,MediaRouter,OptimizationHints', '--hide-scrollbars', '--mute-audio',
    '--force-color-profile=srgb', `--user-data-dir=${profile}`, 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });

  const pending = new Map();
  const listeners = new Set();
  let nextId = 1;
  let tail = Buffer.alloc(0);
  let dead = null;
  proc.stdio[4].on('data', (chunk) => {
    tail = Buffer.concat([tail, chunk]);
    for (let cut = tail.indexOf(0); cut >= 0; cut = tail.indexOf(0)) {
      const msg = JSON.parse(tail.subarray(0, cut).toString('utf8'));
      tail = tail.subarray(cut + 1);
      if (msg.id) {
        const waiter = pending.get(msg.id);
        pending.delete(msg.id);
        if (!waiter) continue;
        if (msg.error) waiter.reject(new Error(`${waiter.method}: ${msg.error.message}`));
        else waiter.resolve(msg.result);
      } else for (const fn of listeners) fn(msg);
    }
  });
  const exited = new Promise((done) => proc.on('exit', () => {
    dead = new Error('Chrome exited');
    for (const waiter of pending.values()) waiter.reject(dead);
    pending.clear();
    done();
  }));
  proc.stdio[3].on('error', () => {});

  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    if (dead) return reject(dead);
    const id = nextId++;
    pending.set(id, { resolve, reject, method });
    proc.stdio[3].write(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }) + '\0');
  });

  return {
    pid: proc.pid,
    send,
    on(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    // a fresh tab: { send(method, params), on(fn), wait(event, ms), eval(expression), close() }
    async page() {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      const mine = new Set();
      const off = this.on((msg) => { if (msg.sessionId === sessionId) for (const fn of mine) fn(msg); });
      const psend = (method, params) => send(method, params, sessionId);
      return {
        send: psend,
        on(fn) { mine.add(fn); return () => mine.delete(fn); },
        wait(event, ms = 15000) {
          return new Promise((resolve, reject) => {
            const timer = setTimeout(() => { mine.delete(fn); reject(new Error(`timed out waiting for ${event}`)); }, ms);
            const fn = (msg) => { if (msg.method === event) { clearTimeout(timer); mine.delete(fn); resolve(msg.params); } };
            mine.add(fn);
          });
        },
        async eval(expression) {
          const res = await psend('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
          if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
          return res.result.value;
        },
        async close() { off(); await send('Target.closeTarget', { targetId }).catch(() => {}); },
      };
    },
    async close() {
      await send('Browser.close').catch(() => {});
      const timer = setTimeout(() => proc.kill('SIGKILL'), 4000);
      await exited;
      clearTimeout(timer);
      await rm(profile, { recursive: true, force: true }).catch(() => {});
    },
  };
}
