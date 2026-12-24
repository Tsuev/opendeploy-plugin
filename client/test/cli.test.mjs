import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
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

test('deploy stops before upload when the plan storage quota is exhausted', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'opendeploy-storage-'));
  const requests = [];
  const server = createServer(async (req, res) => {
    requests.push(req.url);
    if (req.url === '/v1/agent/limits') {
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
    assert.deepEqual(requests, ['/v1/agent/limits']);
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
    if (req.url === '/v1/agent/limits') {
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
