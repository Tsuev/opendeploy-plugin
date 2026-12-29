import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../bin/opendeploy.mjs', import.meta.url));

async function writeCredential(folder, api) {
  const credentials = path.join(folder, '.opendeploy');
  await mkdir(credentials, { recursive: true });
  const name = `${createHash('sha256').update(api).digest('hex').slice(0, 16)}.json`;
  await writeFile(path.join(credentials, name), JSON.stringify({ access_token: 'test' }));
}

test('review without account checks content without applying Free limits', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'opendeploy-review-offline-'));
  try {
    const build = path.join(folder, 'build');
    await mkdir(build);
    await writeFile(path.join(build, 'index.html'), '<h1>Обычный сайт</h1>');
    const result = await exec(process.execPath, [cli, 'review', build], {
      env: { ...process.env, HOME: folder, OPENDEPLOY_API: 'http://127.0.0.1:9' }
    });
    const report = JSON.parse(result.stdout);
    assert.equal(report.status, 'requires_agent_review');
    assert.equal(report.limits_checked, false);
    assert.match(report.limits_notice, /лимиты тарифа не получены/i);
    assert.match(report.message, /ручную модерацию/i);
    assert.doesNotMatch(report.message, /остановите публикацию/i);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('review moderation report points to the OpenDeploy cabinet', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'opendeploy-review-moderation-'));
  try {
    const build = path.join(folder, 'build');
    await mkdir(build);
    await writeFile(path.join(build, 'index.html'), '<h1>Купить оружие</h1>');
    const result = await exec(process.execPath, [cli, 'review', build], {
      env: { ...process.env, HOME: folder, OPENDEPLOY_API: 'http://127.0.0.1:9' }
    });
    const report = JSON.parse(result.stdout);
    assert.equal(report.status, 'requires_moderation');
    assert.match(report.message, /Статус можно проверить в личном кабинете OpenDeploy: http:\/\/127\.0\.0\.1:9\/\?project=<ID проекта>/);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('review rejects a build that hides the OpenDeploy badge even without an account', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'opendeploy-review-badge-'));
  try {
    const build = path.join(folder, 'build');
    await mkdir(build);
    await writeFile(path.join(build, 'index.html'), '<h1>Сайт</h1>');
    await writeFile(path.join(build, 'base.css'), '#opendeploy-free-badge { clip: rect(0, 0, 0, 0) !important }');
    await assert.rejects(
      () => exec(process.execPath, [cli, 'review', build], {
        env: { ...process.env, HOME: folder, OPENDEPLOY_API: 'http://127.0.0.1:9' }
      }),
      error => {
        assert.match(error.stderr, /публикация остановлена.*плашку OpenDeploy/i);
        return true;
      }
    );
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('deploy stops before upload when the plan storage quota is exhausted', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'opendeploy-storage-'));
  const requests = [];
  const server = createServer(async (req, res) => {
    requests.push(req.url);
    if (req.url.startsWith('/v1/agent/limits')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ plan: 'plus', limits: { file_bytes: 25 * 1024 * 1024, build_bytes: 75 * 1024 * 1024, archive_bytes: 50 * 1024 * 1024, files: 1500, storage_bytes: 2000, storage_used_bytes: 1500 } }));
      return;
    }
    res.writeHead(201, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: 'published_local' }));
  });
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const api = `http://127.0.0.1:${server.address().port}`;
    await writeCredential(folder, api);
    const build = path.join(folder, 'build');
    await mkdir(build);
    await writeFile(path.join(build, 'index.html'), '<h1>Большая главная</h1>');
    await writeFile(path.join(build, 'data.txt'), 'x'.repeat(1000));
    await assert.rejects(
      () => exec(process.execPath, [cli, 'deploy', 'test', 'midal', build, '--content-reviewed'], {
        env: { ...process.env, HOME: folder, OPENDEPLOY_API: api, OPENDEPLOY_DISABLE_SCREENSHOT: '1' }
      }),
      error => {
        assert.match(error.stderr, /Недостаточно места в хранилище на тарифе Plus/);
        assert.match(error.stderr, /занято 0,0 МБ/);
        assert.match(error.stderr, /смените тариф/);
        return true;
      }
    );
    assert.deepEqual(requests, ['/v1/agent/limits?project_id=test']);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(folder, { recursive: true, force: true });
  }
});

test('deploy accepts flags and options in any order', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'opendeploy-flags-'));
  const requests = [];
  const server = createServer(async (req, res) => {
    if (req.url.startsWith('/v1/agent/limits')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ plan: 'free', limits: { file_bytes: 10 * 1024 * 1024, build_bytes: 25 * 1024 * 1024, archive_bytes: 10 * 1024 * 1024, files: 500, storage_bytes: null, storage_used_bytes: null } }));
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push(Buffer.concat(chunks).toString('latin1'));
    res.writeHead(201, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: 'published_local' }));
  });
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const api = `http://127.0.0.1:${server.address().port}`;
    await writeCredential(folder, api);
    const build = path.join(folder, 'build');
    await mkdir(build);
    await writeFile(path.join(build, 'index.html'), '<h1>Портфолио фотографа</h1>');
    const metadataFile = path.join(folder, 'metadata.json');
    await writeFile(metadataFile, JSON.stringify({ category: 'portfolio', tags: ['фото'], description: 'Портфолио фотографа.' }));
    const preview = path.join(folder, 'preview.png');
    await writeFile(preview, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=', 'base64'));
    const env = { ...process.env, HOME: folder, OPENDEPLOY_API: api, OPENDEPLOY_DISABLE_SCREENSHOT: '1' };
    const result = await exec(process.execPath, [cli, 'deploy', '--content-reviewed', '--metadata', metadataFile, 'test', '--preview', preview, 'photo', build], { env });
    assert.equal(JSON.parse(result.stdout).status, 'published_local');
    assert.match(requests[0], /name="metadata"/);
    assert.match(requests[0], /name="preview"; filename="preview\.png"/);
    assert.match(requests[0], /name="subdomain"\r\n\r\nphoto/);
    await assert.rejects(
      () => exec(process.execPath, [cli, 'deploy', 'test', 'photo', build, '--content-reviewed', '--manual-review', '--content-reviewed'], { env }),
      /указан дважды/
    );
    await assert.rejects(
      () => exec(process.execPath, [cli, 'deploy', 'test', 'photo', build, '--content-reviewed', '--unknown'], { env }),
      /Неизвестный параметр/
    );
    assert.equal(requests.length, 1);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(folder, { recursive: true, force: true });
  }
});

test('projects explains which credential file was expected', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'opendeploy-no-credential-'));
  try {
    const api = 'http://127.0.0.1:9';
    const name = `${createHash('sha256').update(api).digest('hex').slice(0, 16)}.json`;
    await assert.rejects(
      () => exec(process.execPath, [cli, 'projects'], {
        env: { ...process.env, HOME: folder, OPENDEPLOY_API: api }
      }),
      error => {
        assert.match(error.stderr, /Сначала подключите аккаунт командой login/);
        assert.ok(error.stderr.includes(path.join(folder, '.opendeploy', name)));
        assert.ok(error.stderr.includes(api));
        return true;
      }
    );
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('projects reports network failures with API and sandbox guidance', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'opendeploy-network-error-'));
  try {
    const api = 'http://127.0.0.1:9';
    await writeCredential(folder, api);
    await assert.rejects(
      () => exec(process.execPath, [cli, 'projects'], {
        env: { ...process.env, HOME: folder, OPENDEPLOY_API: api }
      }),
      error => {
        assert.match(error.stderr, /Сетевая ошибка при обращении к http:\/\/127\.0\.0\.1:9/);
        assert.match(error.stderr, /разрешите сетевой доступ/);
        return true;
      }
    );
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('network diagnostic is queued and delivered after the connection recovers', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'opendeploy-diagnostics-'));
  let mode = 'drop';
  let diagnosticBody = null;
  const paths = [];
  const server = createServer(async (req, res) => {
    paths.push(req.url);
    if (req.url === '/v1/agent/diagnostics') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      diagnosticBody = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      res.writeHead(202, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ accepted: diagnosticBody.events.length }));
      return;
    }
    if (mode === 'drop') { req.socket.destroy(); return; }
    if (req.url === '/v1/agent/projects') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ projects: [] }));
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ code: 'NOT_FOUND', message: 'Not found' }));
  });
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const api = `http://127.0.0.1:${server.address().port}`;
    await writeCredential(folder, api);
    const env = { ...process.env, HOME: folder, OPENDEPLOY_API: api };
    await assert.rejects(() => exec(process.execPath, [cli, 'projects'], { env }), /Сетевая ошибка/);
    assert.equal(paths.filter(item => item === '/v1/agent/diagnostics').length, 0);
    mode = 'normal';
    const result = await exec(process.execPath, [cli, 'projects'], { env });
    assert.deepEqual(JSON.parse(result.stdout), { projects: [] });
    assert.ok(diagnosticBody);
    assert.equal(diagnosticBody.events.length, 1);
    assert.equal(diagnosticBody.events[0].category, 'network');
    assert.equal(diagnosticBody.events[0].command, 'projects');
    assert.ok(paths.indexOf('/v1/agent/diagnostics') < paths.lastIndexOf('/v1/agent/projects'));
    const third = await exec(process.execPath, [cli, 'projects'], { env });
    assert.deepEqual(JSON.parse(third.stdout), { projects: [] });
    assert.equal(paths.filter(item => item === '/v1/agent/diagnostics').length, 1);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(folder, { recursive: true, force: true });
  }
});

function cleanAgentEnv(overrides = {}) {
  const env = { ...process.env };
  for (const key of [
    'CHATGPT', 'CHATGPT_APP', 'CHATGPT_DESKTOP', 'CHATGPT_SESSION_ID', 'OPENAI_CHATGPT',
    '__CFBundleIdentifier', 'TERM_PROGRAM', 'CLAUDECODE', 'CLAUDE_CODE', 'CLAUDE_CODE_ENTRYPOINT',
    'CODEX_SANDBOX', 'CODEX_HOME', 'CODEX_CI', 'CURSOR_AGENT', 'CURSOR_TRACE_ID',
    'OPENCODE', 'OPENCODE_SESSION_ID', 'GRAVITY_AGENT', 'GRAVITY_SESSION_ID',
    'OPENDEPLOY_AGENT_NAME', 'OPENDEPLOY_UTM_SOURCE'
  ]) delete env[key];
  return { ...env, ...overrides };
}

function loginServer({ getApi, tokenHandler }) {
  let deviceBody = null, tokenPolls = 0;
  const paths = [];
  const server = createServer(async (req, res) => {
    paths.push(req.url);
    if (req.url === '/v1/auth/device') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      deviceBody = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ device_code: 'device-code-123', user_code: 'ABCD-2345', verification_uri: `${getApi()}/connect`, expires_in: 3600, interval: 0.05 }));
      return;
    }
    if (req.url === '/v1/auth/device/token') {
      tokenPolls += 1;
      return tokenHandler(req, res, tokenPolls);
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ code: 'NOT_FOUND', message: 'Not found' }));
  });
  return { server, paths, getDeviceBody: () => deviceBody };
}

test('login adds ChatGPT UTM to the connect link and sends attribution', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'opendeploy-login-utm-'));
  let api = '';
  const { server, getDeviceBody } = loginServer({
    getApi: () => api,
    tokenHandler: (_req, res, polls) => {
      if (polls === 1) {
        res.writeHead(202, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ status: 'pending' }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ access_token: 'token-1', token_type: 'Bearer', expires_in: 1000 }));
    }
  });
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    api = `http://127.0.0.1:${server.address().port}`;
    const result = await exec(process.execPath, [cli, 'login'], {
      env: cleanAgentEnv({ HOME: folder, OPENDEPLOY_API: api, CHATGPT: '1' })
    });
    const body = getDeviceBody();
    assert.equal(body.client_name, 'ChatGPT');
    assert.deepEqual(body.attribution, { utm_source: 'chatgpt', utm_medium: 'plugin', utm_campaign: 'connect', utm_content: 'chatgpt' });
    const linkLine = result.stdout.split('\n').find(line => line.includes('/connect?'));
    assert.ok(linkLine, result.stdout);
    const link = new URL(linkLine.match(/https?:\/\/\S+/)[0].replace(/\.$/, ''));
    assert.equal(link.searchParams.get('code'), 'ABCD-2345');
    assert.equal(link.searchParams.get('utm_source'), 'chatgpt');
    assert.equal(link.searchParams.get('utm_medium'), 'plugin');
    assert.equal(link.searchParams.get('utm_campaign'), 'connect');
    assert.equal(link.searchParams.get('utm_content'), 'chatgpt');
    assert.match(result.stdout, /Аккаунт подключён/);
    const hash = createHash('sha256').update(api).digest('hex').slice(0, 16);
    const saved = JSON.parse(await readFile(path.join(folder, '.opendeploy', `${hash}.json`), 'utf8'));
    assert.equal(saved.access_token, 'token-1');
    await assert.rejects(() => stat(path.join(folder, '.opendeploy', `pending-${hash}.json`)));
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(folder, { recursive: true, force: true });
  }
});

test('login reuses an approved pending device request without creating a new link', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'opendeploy-login-resume-'));
  let api = '';
  const { server, paths } = loginServer({
    getApi: () => api,
    tokenHandler: (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ access_token: 'token-resumed', token_type: 'Bearer', expires_in: 1000 }));
    }
  });
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    api = `http://127.0.0.1:${server.address().port}`;
    const hash = createHash('sha256').update(api).digest('hex').slice(0, 16);
    await mkdir(path.join(folder, '.opendeploy'), { recursive: true });
    await writeFile(path.join(folder, '.opendeploy', `pending-${hash}.json`), JSON.stringify({
      device_code: 'approved-device',
      user_code: 'WXYZ-6789',
      verification_uri: `${api}/connect`,
      expires_at: Date.now() + 60_000,
      attribution: { utm_source: 'chatgpt', utm_medium: 'plugin', utm_campaign: 'connect', utm_content: 'codex' }
    }));
    const result = await exec(process.execPath, [cli, 'login'], {
      env: cleanAgentEnv({ HOME: folder, OPENDEPLOY_API: api, CODEX_SANDBOX: '1' })
    });
    assert.match(result.stdout, /Аккаунт подключён/);
    assert.equal(paths.includes('/v1/auth/device'), false);
    const saved = JSON.parse(await readFile(path.join(folder, '.opendeploy', `${hash}.json`), 'utf8'));
    assert.equal(saved.access_token, 'token-resumed');
    await assert.rejects(() => stat(path.join(folder, '.opendeploy', `pending-${hash}.json`)));
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(folder, { recursive: true, force: true });
  }
});

test('first free publication proceeds without terms confirmation', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'opendeploy-terms-'));
  const requests = [];
  const server = createServer(async (req, res) => {
    requests.push({ url: req.url, method: req.method, body: '' });
    if (req.url.startsWith('/v1/agent/limits')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        plan: 'free',
        limits: { file_bytes: 10 * 1024 * 1024, build_bytes: 25 * 1024 * 1024, archive_bytes: 10 * 1024 * 1024, files: 500, storage_bytes: 25 * 1024 * 1024, storage_used_bytes: 0 }
      }));
      return;
    }
    if (req.url.endsWith('/deploy')) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      requests[requests.length - 1].body = Buffer.concat(chunks).toString('latin1');
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'published_local', url: 'http://hello.lvh.me:3200/', hosting: { status: 'active_free', remainingDays: 30 }, updates: { limit: 10, used: 0, remaining: 10, unlimited: false } }));
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ code: 'NOT_FOUND', message: 'Not found' }));
  });
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const api = `http://127.0.0.1:${server.address().port}`;
    await writeCredential(folder, api);
    const build = path.join(folder, 'build');
    await mkdir(build);
    await writeFile(path.join(build, 'index.html'), '<h1>Привет</h1>');
    const env = { ...process.env, HOME: folder, OPENDEPLOY_API: api, OPENDEPLOY_DISABLE_SCREENSHOT: '1' };
    const deployed = await exec(process.execPath, [cli, 'deploy', 'test', 'hello', build, '--content-reviewed'], { env });
    assert.equal(JSON.parse(deployed.stdout).status, 'published_local');
    assert.equal(requests.filter(item => item.url.endsWith('/deploy')).length, 1);
    assert.equal(requests.some(item => item.url.includes('free-terms')), false);
    await assert.rejects(() => exec(process.execPath, [cli, 'accept-terms', 'free-2027-01'], { env }), /Неизвестная команда/);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(folder, { recursive: true, force: true });
  }
});
