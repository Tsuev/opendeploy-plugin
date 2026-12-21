import { createServer } from 'node:http';
import { createReadStream, constants } from 'node:fs';
import { access, mkdtemp, rm, stat } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8'
};

export function browserCandidates(env = process.env) {
  const list = [];
  if (env.OPENDEPLOY_BROWSER) list.push(env.OPENDEPLOY_BROWSER);
  if (process.platform === 'darwin') {
    list.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      path.join(env.HOME || '', 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
    );
  } else if (process.platform === 'win32') {
    list.push(
      path.join(env['PROGRAMFILES'] || 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
      path.join(env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe'),
      path.join(env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Microsoft\\Edge\\Application\\msedge.exe')
    );
  } else {
    list.push(
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/snap/bin/chromium',
      '/usr/bin/microsoft-edge'
    );
  }
  const names = process.platform === 'win32'
    ? ['chrome.exe', 'chromium.exe', 'msedge.exe']
    : ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge'];
  for (const dir of String(env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const name of names) list.push(path.join(dir, name));
  }
  return [...new Set(list.filter(Boolean))];
}

export async function findBrowser(env = process.env) {
  for (const candidate of browserCandidates(env)) {
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {
      // try next candidate
    }
  }
  return null;
}

async function serveDirectory(root) {
  const rootPath = path.resolve(root);
  const server = createServer(async (req, res) => {
    try {
      if (!['GET', 'HEAD'].includes(req.method)) { res.writeHead(405); res.end(); return; }
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      let relative = decodeURIComponent(url.pathname);
      if (relative.endsWith('/')) relative += 'index.html';
      let file = path.resolve(rootPath, `.${relative}`);
      if (file !== rootPath && !file.startsWith(`${rootPath}${path.sep}`)) { res.writeHead(403); res.end(); return; }
      let info = await stat(file).catch(() => null);
      if (info?.isDirectory()) { file = path.join(file, 'index.html'); info = await stat(file).catch(() => null); }
      if (!info?.isFile()) {
        file = path.join(rootPath, 'index.html');
        info = await stat(file).catch(() => null);
      }
      if (!info?.isFile()) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Content-Length': info.size });
      if (req.method === 'HEAD') { res.end(); return; }
      createReadStream(file).on('error', () => res.destroy()).pipe(res);
    } catch {
      res.writeHead(500);
      res.end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    url: `http://127.0.0.1:${server.address().port}/`,
    close: () => new Promise(resolve => server.close(() => resolve()))
  };
}

/** Аргументы headless-браузера для превью; внешняя сеть по умолчанию закрыта. */
export function chromiumArgs({ profile, destination, url, allowNetwork = false }) {
  return [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--hide-scrollbars',
    '--window-size=1200,1200',
    '--force-device-scale-factor=1',
    '--virtual-time-budget=5000',
    ...(allowNetwork ? [] : ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']),
    `--user-data-dir=${profile}`,
    `--screenshot=${destination}`,
    url
  ];
}

export async function capturePreview(source, destination, { env = process.env, timeoutMs = 25000, allowNetwork = env.OPENDEPLOY_PREVIEW_ALLOW_NETWORK === '1' } = {}) {
  const browser = await findBrowser(env);
  if (!browser) return { ok: false, reason: 'не найден Chrome, Chromium или Edge; задайте путь в OPENDEPLOY_BROWSER' };
  const site = await serveDirectory(source);
  const profile = await mkdtemp(path.join(tmpdir(), 'opendeploy-chrome-'));
  try {
    const args = chromiumArgs({ profile, destination, url: site.url, allowNetwork });
    const code = await new Promise(resolve => {
      let settled = false;
      const finish = value => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      };
      const child = spawn(browser, args, { stdio: 'ignore' });
      const timer = setTimeout(() => { child.kill('SIGKILL'); finish(1); }, timeoutMs);
      child.on('error', () => finish(1));
      child.on('exit', value => finish(value ?? 1));
    });
    const file = await stat(destination).catch(() => null);
    if (!file?.isFile() || file.size === 0) return { ok: false, reason: code === 0 ? 'браузер не сохранил скриншот' : 'браузер завершился с ошибкой' };
    return { ok: true };
  } finally {
    await site.close().catch(() => {});
    await rm(profile, { recursive: true, force: true }).catch(() => {});
  }
}
