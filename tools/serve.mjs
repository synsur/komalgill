// Zero-dependency strict-CSP local preview server for komalgill.com concepts & builds.
// Usage:
//   node tools/serve.mjs concepts 4400
//   node tools/serve.mjs concepts 4400 --lan   (binds 0.0.0.0 so you can test on real iPhone Safari)

import { createServer } from 'node:http';
import { readFile, readdir, realpath, stat } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

const args = process.argv.slice(2);
const lanMode = args.includes('--lan');
const positional = args.filter((a) => !a.startsWith('--'));

let root;
try {
  root = await realpath(resolve(positional[0] || 'concepts'));
} catch {
  console.error(`serve.mjs: folder not found at ${resolve(positional[0] || 'concepts')}`);
  process.exit(2);
}
const port = Number(positional[1] || 4400);
const host = lanMode ? '0.0.0.0' : '127.0.0.1';

const HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; " +
    "connect-src 'self'; worker-src 'self'; form-action 'self'; base-uri 'self'; frame-ancestors 'none'; object-src 'none'",
};

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

const COMPRESSIBLE = /^(text\/|application\/(json|xml|manifest\+json)|image\/svg\+xml)/;

async function isFile(full) {
  try {
    if (!(await stat(full)).isFile()) return false;
  } catch {
    return false;
  }
  let dir = root;
  for (const part of full.slice(root.length).split(sep).filter(Boolean)) {
    let names;
    try {
      names = await readdir(dir);
    } catch {
      return false;
    }
    if (!names.includes(part)) return false;
    dir = join(dir, part);
  }
  return true;
}

async function isDir(full) {
  try {
    return (await stat(full)).isDirectory();
  } catch {
    return false;
  }
}

async function find(pathname) {
  const clean = normalize(pathname).replace(/^([/\\])+/, '');
  const full = join(root, clean);
  if (full !== root && !full.startsWith(root + sep)) return null;
  if (full !== root && (await isFile(full))) return { file: full, isDirIndex: false };
  if (full !== root && (await isFile(full + '.html'))) return { file: full + '.html', isDirIndex: false };
  if (await isFile(join(full, 'index.html'))) return { file: join(full, 'index.html'), isDirIndex: true };
  return null;
}

function readBody(req, limit) {
  return new Promise((done, fail) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size <= limit) chunks.push(c);
    });
    req.on('end', () => done({ text: Buffer.concat(chunks).toString('utf8'), tooBig: size > limit }));
    req.on('error', fail);
  });
}

async function handleContact(req, send) {
  const answer = (status, payload, extra) =>
    send(status, JSON.stringify(payload), TYPES['.json'], extra);
  if (req.method !== 'POST') {
    return answer(405, { ok: false, error: 'Method not allowed' }, { Allow: 'POST' });
  }
  const { text, tooBig } = await readBody(req, 64 * 1024);
  let body = {};
  if (/x-www-form-urlencoded/i.test(String(req.headers['content-type'] || ''))) {
    body = Object.fromEntries(new URLSearchParams(text));
  } else {
    try {
      body = JSON.parse(text || '{}') || {};
    } catch {
      body = {};
    }
  }
  if (tooBig || JSON.stringify(body).length > 20000) {
    return answer(413, { ok: false, error: 'Message is too long.' });
  }
  if (body.company_url) {
    return answer(200, { ok: true }, { 'X-Stand-In-Dropped': 'honeypot' });
  }
  const has = (v) => String(v ?? '').trim().length > 0;
  if (!has(body.name) || !has(body.contact) || !has(body.message)) {
    return answer(400, { ok: false, error: 'Please include your name, email, and a short note.' });
  }
  return answer(200, { ok: true, standIn: true, message: 'Stand-in preview accepted (nothing sent).' });
}

const server = createServer(async (req, res) => {
  const send = (status, body, type, extra = {}) => {
    res.writeHead(status, { ...HEADERS, 'Content-Type': type, 'Cache-Control': 'no-store', ...extra });
    res.end(req.method === 'HEAD' ? undefined : body);
  };
  try {
    const cut = req.url.indexOf('?');
    const rawPath = cut < 0 ? req.url : req.url.slice(0, cut);
    const search = cut < 0 ? '' : req.url.slice(cut);
    const redirect = (to) => send(308, '', TYPES['.txt'], { Location: encodeURI(to) + search });

    let asked;
    try {
      asked = decodeURIComponent(rawPath);
    } catch {
      return send(400, 'Bad request', TYPES['.txt']);
    }
    if (!asked.startsWith('/')) return send(400, 'Bad request', TYPES['.txt']);

    if (asked === '/api/contact') return await handleContact(req, send);
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return send(405, 'Method not allowed', TYPES['.txt'], { Allow: 'GET, HEAD' });
    }

    let pathname = asked.replace(/\/{2,}/g, '/');
    if (pathname.endsWith('/index.html')) {
      const target = pathname.slice(0, -10) || '/';
      return redirect(target);
    }

    // Ensure subdirectory concept folders get a trailing slash so relative CSS/JS/SW links resolve cleanly
    const cleanRel = normalize(pathname).replace(/^([/\\])+/, '');
    const candidateDir = join(root, cleanRel);
    if (
      pathname !== '/' &&
      !pathname.endsWith('/') &&
      candidateDir.startsWith(root + sep) &&
      (await isDir(candidateDir)) &&
      (await isFile(join(candidateDir, 'index.html')))
    ) {
      return redirect(pathname + '/');
    }

    const found = await find(pathname);
    if (!found) {
      const notFoundPage = join(root, '404.html');
      if (await isFile(notFoundPage)) {
        return send(404, await readFile(notFoundPage), TYPES['.html']);
      }
      return send(404, 'Not found', TYPES['.txt']);
    }

    const type = TYPES[extname(found.file).toLowerCase()] || 'application/octet-stream';
    const data = await readFile(found.file);

    const extra = {};
    if (found.file.endsWith('sw.js')) {
      extra['Service-Worker-Allowed'] = '/';
    }

    // Preserve uncompressed mode when requested via ?raw=1 (useful for exact byte-count inspection)
    const rawRequested = /(?:^|[?&])raw=1(?:&|$)/.test(search);
    if (!rawRequested && COMPRESSIBLE.test(type)) {
      const accepts = String(req.headers['accept-encoding'] || '');
      if (/\bbr\b/.test(accepts)) {
        const packed = brotliCompressSync(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } });
        return send(200, packed, type, { ...extra, 'Content-Encoding': 'br', Vary: 'Accept-Encoding' });
      }
      if (/\bgzip\b/.test(accepts)) {
        return send(200, gzipSync(data), type, { ...extra, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' });
      }
    }
    return send(200, data, type, { ...extra, Vary: 'Accept-Encoding' });
  } catch (err) {
    return send(500, String((err && err.message) || err), TYPES['.txt']);
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`serve.mjs: port ${port} is already in use. Try port ${port + 1}.`);
  } else {
    console.error(`serve.mjs: ${err.message}`);
  }
  process.exit(2);
});

server.listen(port, host, () => {
  console.log(`Serving ${root}`);
  console.log(`  Local: http://localhost:${port}/`);
  if (lanMode) {
    const nets = networkInterfaces();
    for (const [name, list] of Object.entries(nets)) {
      for (const info of list || []) {
        if (info.family === 'IPv4' && !info.internal) {
          console.log(`  LAN (${name}): http://${info.address}:${port}/`);
        }
      }
    }
  }
});
