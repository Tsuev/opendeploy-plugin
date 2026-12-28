import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {chmod, mkdtemp, mkdir, rm, truncate, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {reviewSiteContent} from '../bin/content-policy.mjs';
const exec = promisify(execFile);

const cli = fileURLToPath(new URL('../bin/opendeploy.mjs', import.meta.url));
const FREE_LIMITS = {plan: 'free', limits: {file_bytes: 10 * 1024 * 1024, build_bytes: 25 * 1024 * 1024, archive_bytes: 10 * 1024 * 1024, files: 500, storage_bytes: null}};

async function site(html) {
  const folder = await mkdtemp(path.join(tmpdir(), 'opendeploy-policy-'));
  await writeFile(path.join(folder, 'index.html'), html);
  return folder;
}

test('allows an ordinary static site for agent review', async () => {
  const folder = await site('<h1>Портфолио фотографа</h1>');
  try {
    await writeFile(path.join(folder, 'portrait.png'), Buffer.from([0, 1, 2]));
    assert.deepEqual(await reviewSiteContent(folder), {filesChecked:2, mediaFiles:['portrait.png'], otherFiles:[]});
  } finally { await rm(folder, {recursive:true, force:true}); }
});

test('ignores minified JS expressions like 18+Math.random and adult=false flags', async () => {
  const folder = await site('<title>Kinora — Watch Together</title>');
  try {
    await writeFile(path.join(folder, 'app.js'), 'function pick(){return {xPercent:18+Math.random()*64,include_adult:"false",label:"Видео онлайн"}}');
    await reviewSiteContent(folder);
  } finally { await rm(folder, {recursive:true, force:true}); }
});

test('still flags explicit 18+ adult context', async () => {
  const folder = await site('<h1>18+ видео только для взрослых</h1>');
  try {
    await assert.rejects(() => reviewSiteContent(folder), error => {
      assert.equal(error.code, 'MODERATION_REQUIRED');
      assert.match(error.message, /контент для взрослых/);
      return true;
    });
  } finally { await rm(folder, {recursive:true, force:true}); }
});

test('does not flag harmless pages in other languages', async () => {
  const folder = await site('<h1>Willkommen</h1><p>Wir sind ein freundliches Team und helfen Ihnen gern.</p>');
  try {
    await reviewSiteContent(folder);
  } finally { await rm(folder, {recursive:true, force:true}); }
});

for (const [name, content, filename] of [
  ['закрытый ключ', '-----BEGIN RSA PRIVATE KEY-----\nMIIEow==', 'app.js'],
  ['ключ AWS', 'const key = "AKIAIOSFODNN7EXAMPLE";', 'app.js'],
  ['токен GitHub', 'const token = "ghp_' + 'a'.repeat(36) + '";', 'app.js'],
  ['токен OpenAI', 'const key = "sk-proj-' + 'A'.repeat(24) + '";', 'app.js'],
  ['токен Telegram', 'const token = "123456789:' + 'A'.repeat(35) + '";', 'index.html'],
  ['файл credentials.json', '{}', 'credentials.json'],
]) {
  test(`stops publication on a possible secret: ${name}`, async () => {
    const folder = await site('<h1>Обычный сайт</h1>');
    try {
      await writeFile(path.join(folder, filename), content);
      await assert.rejects(() => reviewSiteContent(folder), error => {
        assert.match(error.message, /секрет/i);
        assert.equal(error.code, undefined);
        return true;
      });
    } finally { await rm(folder, {recursive:true, force:true}); }
  });
}

for (const [name, filename, content] of [
  ['CSS-селектор плашки', 'base.css', '#opendeploy-free-badge { clip: rect(0, 0, 0, 0) !important }'],
  ['спейсер плашки', 'base.css', '#opendeploy-free-badge-spacer { flex: 0 0 0 !important }'],
  ['скрипт плашки', 'app.js', 'fetch("/__opendeploy/badge.js")'],
  ['удаление плашки из DOM', 'app.js', 'document.getElementById("opendeploy-free-badge").remove()'],
  ['переменная высоты плашки', 'app.css', ':root { --opendeploy-badge-height: 0px }'],
  ['атрибутный селектор по id плашки', 'style.css', '[id^="opendeploy"] { display: none !important }'],
  ['логотип плашки', 'style.css', 'img[src*="opendeploy.ru/logo-32.png"] { opacity: 0 }'],
]) {
  test(`stops publication when the build tampers with the OpenDeploy badge: ${name}`, async () => {
    const folder = await site('<h1>Обычный сайт</h1>');
    try {
      await writeFile(path.join(folder, filename), content);
      await assert.rejects(() => reviewSiteContent(folder), error => {
        assert.match(error.message, /публикация остановлена.*плашку OpenDeploy/i);
        assert.equal(error.code, undefined);
        return true;
      });
    } finally { await rm(folder, {recursive:true, force:true}); }
  });
}

test('does not block ordinary mentions of OpenDeploy in site text or links', async () => {
  const folder = await site('<h1>Сайт</h1><p>Сделан с помощью OpenDeploy.</p><a href="https://opendeploy.ru/">OpenDeploy</a>');
  try {
    await writeFile(path.join(folder, 'app.js'), 'const brand = "OpenDeploy"; const url = "https://opendeploy.ru/";');
    await reviewSiteContent(folder);
  } finally { await rm(folder, {recursive:true, force:true}); }
});

test('deploy stops before upload when the build hides the OpenDeploy badge', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'opendeploy-badge-tamper-'));
  const requests = [];
  const server = createServer((req, res) => {
    requests.push(req.url);
    if (req.url.startsWith('/v1/agent/limits')) {
      res.writeHead(200, {'content-type': 'application/json'});
      res.end(JSON.stringify(FREE_LIMITS));
      return;
    }
    res.writeHead(201, {'content-type': 'application/json'});
    res.end(JSON.stringify({status: 'published_local'}));
  });
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const api = `http://127.0.0.1:${server.address().port}`;
    const credentials = path.join(folder, '.opendeploy');
    await mkdir(credentials);
    await writeFile(path.join(credentials, `${createHash('sha256').update(api).digest('hex').slice(0, 16)}.json`), JSON.stringify({access_token: 'test'}));
    const build = path.join(folder, 'build');
    await mkdir(build);
    await writeFile(path.join(build, 'index.html'), '<h1>Сайт</h1>');
    await writeFile(path.join(build, 'base.css'), '#opendeploy-free-badge { display: none !important }');
    await assert.rejects(
      () => exec(process.execPath, [cli, 'deploy', 'test', 'midal', build, '--content-reviewed'], {env: {...process.env, HOME: folder, OPENDEPLOY_API: api, OPENDEPLOY_DISABLE_SCREENSHOT: '1'}}),
      error => {
        assert.match(error.stderr, /публикация остановлена.*плашку OpenDeploy/i);
        return true;
      }
    );
    assert.deepEqual(requests, ['/v1/agent/limits?project_id=test']);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(folder, {recursive: true, force: true});
  }
});

test('does not match banned stems inside ordinary Russian words', async () => {
  const folder = await site([
    '<h1>Мидад</h1>',
    '<p>Он упорно шёл вперёд, упорный труд и упорными усилиями.</p>',
    '<p>Бесспорный успех и опорный конспект; сооружение построено.</p>',
    '<p>Героиня книги и 18 + 5 = 23.</p>',
    '<p>Он упорно изучал перевод Корана.</p>',
  ].join(''));
  try {
    await writeFile(path.join(folder, 'app.js'), 'const text = "упорно упорными бесспорный опорный сооружение героиня";');
    await reviewSiteContent(folder);
  } finally { await rm(folder, {recursive:true, force:true}); }
});

for (const [category, content] of [
  ['контент для взрослых', '<h1>Порно видео</h1>'],
  ['контент для взрослых', '<p>Порнография и эротика</p>'],
  ['оружие', '<h1>Купить оружие</h1>'],
  ['оружие', '<p>Взрывчатка и боеприпасы</p>'],
  ['наркотики', '<h1>Продажа наркотиков</h1>'],
  ['наркотики', '<p>Героин и кокаин</p>'],
  ['фишинг', '<h1>Phishing portal</h1>'],
  ['контент для взрослых', '<h1>Pornografie</h1>'],
  ['оружие', '<h1>Waffen kaufen</h1>'],
  ['оружие', '<h1>Armes à vendre</h1>'],
  ['оружие', '<h1>Armas comprar</h1>'],
  ['наркотики', '<h1>Drogen kaufen</h1>'],
]) {
  test(`flags ${category} for automatic moderation`, async () => {
    const folder = await site(content);
    try {
      await assert.rejects(() => reviewSiteContent(folder), error => {
        assert.equal(error.code, 'MODERATION_REQUIRED');
        assert.match(error.message, /ручная модерация/i);
        return true;
      });
    } finally { await rm(folder, {recursive:true, force:true}); }
  });
}

test('uses site context instead of isolated words in dictionary and translation pages', async () => {
  const folder = await site([
    '<html><head><title>Перевод Корана и словарь терминов</title></head><body>',
    '<h1>Толкование и перевод</h1>',
    '<p>В словарной статье встречаются слова: порнография, эротика, героин, кокаин, оружие, взрывчатка, боеприпасы, фишинг.</p>',
    '<p>Он упорно шёл вперёд, упорный труд и упорными усилиями.</p>',
    '</body></html>',
  ].join(''));
  try {
    await writeFile(path.join(folder, 'app.js'), 'const dictionary = "порнография — определение; героин — словарная статья; оружие — термин";');
    await reviewSiteContent(folder);
  } finally { await rm(folder, {recursive:true, force:true}); }
});

test('does not flag a single isolated term without supporting context', async () => {
  const folder = await site('<h1>Заметка</h1><p>В тексте упоминается одно слово: порнография.</p>');
  try {
    await reviewSiteContent(folder);
  } finally { await rm(folder, {recursive:true, force:true}); }
});

test('ignores a risky word in a filename when the page content is harmless', async () => {
  const folder = await site('<h1>Обычный каталог</h1>');
  try {
    await mkdir(path.join(folder, 'pages'));
    await writeFile(path.join(folder, 'pages', 'weapons.html'), '<h1>Каталог</h1><p>Описание раздела</p>');
    await reviewSiteContent(folder);
  } finally { await rm(folder, {recursive:true, force:true}); }
});

test('flags nested files when the page context confirms the category', async () => {
  const folder = await site('<h1>Обычный сайт</h1>');
  try {
    await mkdir(path.join(folder, 'pages'));
    await writeFile(path.join(folder, 'pages', 'weapons.html'), '<h1>Купить оружие</h1><p>Каталог и доставка</p>');
    await assert.rejects(() => reviewSiteContent(folder), /оружие и взрывчатые вещества/);
  } finally { await rm(folder, {recursive:true, force:true}); }
});

test('manual review deploy uploads blocked content with a moderation reason', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'opendeploy-manual-review-'));
  const requests = [];
  const server = createServer(async (req, res) => {
    if (req.url.startsWith('/v1/agent/limits')) {
      res.writeHead(200, {'content-type': 'application/json'});
      res.end(JSON.stringify(FREE_LIMITS));
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push(Buffer.concat(chunks).toString('utf8'));
    res.writeHead(201, {'content-type': 'application/json'});
    res.end(JSON.stringify({status: 'pending_moderation', hidden: true, manual_review: true}));
  });
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const api = `http://127.0.0.1:${server.address().port}`;
    const credentials = path.join(folder, '.opendeploy');
    await mkdir(credentials);
    await writeFile(path.join(credentials, `${createHash('sha256').update(api).digest('hex').slice(0, 16)}.json`), JSON.stringify({access_token: 'test'}));
    const build = path.join(folder, 'build');
    await mkdir(build);
    await writeFile(path.join(build, 'index.html'), '<h1>Образовательный проект</h1><p>Порно видео</p>');
    const result = await exec(process.execPath, [cli, 'deploy', 'test', 'midal', build, '--content-reviewed'], {env: {...process.env, HOME: folder, OPENDEPLOY_API: api, OPENDEPLOY_DISABLE_SCREENSHOT: '1'}});
    assert.equal(JSON.parse(result.stdout).status, 'pending_moderation');
    assert.match(requests[0], /name="manual_review"\r\n\r\ntrue/);
    assert.match(requests[0], /name="manual_review_reason"\r\n\r\n.*ручная модерация/i);
    const review = await exec(process.execPath, [cli, 'review', build], {env: {...process.env, HOME: folder, OPENDEPLOY_API: api, OPENDEPLOY_DISABLE_SCREENSHOT: '1'}});
    assert.equal(JSON.parse(review.stdout).status, 'requires_moderation');
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(folder, {recursive: true, force: true});
  }
});

test('oversized build explains the limit and suggests optimizations', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'opendeploy-size-'));
  const server = createServer((req, res) => {
    res.writeHead(200, {'content-type': 'application/json'});
    res.end(JSON.stringify(FREE_LIMITS));
  });
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const api = `http://127.0.0.1:${server.address().port}`;
    const credentials = path.join(folder, '.opendeploy');
    await mkdir(credentials);
    await writeFile(path.join(credentials, `${createHash('sha256').update(api).digest('hex').slice(0, 16)}.json`), JSON.stringify({access_token: 'test'}));
    const build = path.join(folder, 'build');
    await mkdir(build);
    await writeFile(path.join(build, 'index.html'), '<h1>Сайт</h1>');
    for (const name of ['lesson-1.mp3', 'lesson-2.mp3', 'lesson-3.mp3']) {
      const file = path.join(build, name);
      await writeFile(file, '');
      await truncate(file, 9 * 1024 * 1024);
    }
    await assert.rejects(
      () => exec(process.execPath, [cli, 'deploy', 'test', 'midal', build, '--content-reviewed'], {env: {...process.env, HOME: folder, OPENDEPLOY_API: api, OPENDEPLOY_DISABLE_SCREENSHOT: '1'}}),
      error => {
        assert.match(error.stderr, /Сборка превышает лимит 25 МиБ на тарифе Free: 27,0 МБ/);
        assert.match(error.stderr, /lesson-1\.mp3 — 9,0 МБ \(аудио\)/);
        assert.match(error.stderr, /аудио/);
        assert.match(error.stderr, /внешний хостинг/);
        return true;
      }
    );
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(folder, {recursive: true, force: true});
  }
});

test('paid plan gets larger upload limits from the server', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'opendeploy-plus-'));
  const requests = [];
  const server = createServer(async (req, res) => {
    if (req.url.startsWith('/v1/agent/limits')) {
      res.writeHead(200, {'content-type': 'application/json'});
      res.end(JSON.stringify({plan: 'plus', limits: {file_bytes: 25 * 1024 * 1024, build_bytes: 75 * 1024 * 1024, archive_bytes: 50 * 1024 * 1024, files: 1500, storage_bytes: 300 * 1024 * 1024}}));
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push(Buffer.concat(chunks).toString('latin1'));
    res.writeHead(201, {'content-type': 'application/json'});
    res.end(JSON.stringify({status: 'published_local'}));
  });
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const api = `http://127.0.0.1:${server.address().port}`;
    const credentials = path.join(folder, '.opendeploy');
    await mkdir(credentials);
    await writeFile(path.join(credentials, `${createHash('sha256').update(api).digest('hex').slice(0, 16)}.json`), JSON.stringify({access_token: 'test'}));
    const build = path.join(folder, 'build');
    await mkdir(build);
    await writeFile(path.join(build, 'index.html'), '<h1>Большой сайт</h1>');
    for (const name of ['lesson-1.mp3', 'lesson-2.mp3', 'lesson-3.mp3']) {
      const file = path.join(build, name);
      await writeFile(file, '');
      await truncate(file, 9 * 1024 * 1024);
    }
    const result = await exec(process.execPath, [cli, 'deploy', 'test', 'midal', build, '--content-reviewed'], {env: {...process.env, HOME: folder, OPENDEPLOY_API: api, OPENDEPLOY_DISABLE_SCREENSHOT: '1'}});
    assert.equal(JSON.parse(result.stdout).status, 'published_local');
    assert.match(requests[0], /name="file"; filename="site\.zip"/);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(folder, {recursive: true, force: true});
  }
});

test('deploy automatically captures and uploads a preview screenshot', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'opendeploy-preview-'));
  const requests = [];
  const server = createServer(async (req, res) => {
    if (req.url.startsWith('/v1/agent/limits')) {
      res.writeHead(200, {'content-type': 'application/json'});
      res.end(JSON.stringify(FREE_LIMITS));
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push(Buffer.concat(chunks).toString('latin1'));
    res.writeHead(201, {'content-type': 'application/json'});
    res.end(JSON.stringify({status: 'published_local', preview_uploaded: true}));
  });
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const api = `http://127.0.0.1:${server.address().port}`;
    const credentials = path.join(folder, '.opendeploy');
    await mkdir(credentials);
    await writeFile(path.join(credentials, `${createHash('sha256').update(api).digest('hex').slice(0, 16)}.json`), JSON.stringify({access_token: 'test'}));
    const build = path.join(folder, 'build');
    await mkdir(build);
    await writeFile(path.join(build, 'index.html'), '<h1>Сайт с превью</h1>');
    const fakeBrowser = path.join(folder, 'fake-browser.mjs');
    await writeFile(fakeBrowser, `#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
const shot = args.find(arg => arg.startsWith('--screenshot='))?.slice('--screenshot='.length);
const response = await fetch(args.at(-1));
if (!response.ok || !shot) process.exit(2);
writeFileSync(shot, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=', 'base64'));
`);
    await chmod(fakeBrowser, 0o755);
    const result = await exec(process.execPath, [cli, 'deploy', 'test', 'midal', build, '--content-reviewed'], {env: {...process.env, HOME: folder, OPENDEPLOY_API: api, OPENDEPLOY_BROWSER: fakeBrowser}});
    assert.equal(JSON.parse(result.stdout).preview_uploaded, true);
    assert.match(requests[0], /name="preview"; filename="preview\.png"/);

    const explicit = path.join(folder, 'custom.png');
    await writeFile(explicit, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=', 'base64'));
    await exec(process.execPath, [cli, 'deploy', 'test', 'midal', build, '--content-reviewed', '--preview', explicit], {env: {...process.env, HOME: folder, OPENDEPLOY_API: api, OPENDEPLOY_DISABLE_SCREENSHOT: '1'}});
    assert.match(requests[1], /name="preview"; filename="preview\.png"/);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(folder, {recursive: true, force: true});
  }
});

test('deploy requires explicit completed content review', async () => {
  const folder = await site('<h1>Обычный сайт</h1>');
  try {
    const result = spawnSync(process.execPath, [cli, 'deploy', 'project', 'example', folder], {
      encoding:'utf8',
      env:{...process.env, HOME:folder, OPENDEPLOY_API:'http://127.0.0.1:3100', OPENDEPLOY_DISABLE_SCREENSHOT:'1'},
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /--content-reviewed/);
  } finally { await rm(folder, {recursive:true, force:true}); }
});
