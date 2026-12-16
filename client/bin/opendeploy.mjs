#!/usr/bin/env node
import { mkdir, readFile, readdir, stat, writeFile, chmod, unlink } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { tmpdir, homedir } from 'node:os';
import path from 'node:path';
import yazl from 'yazl';
import { createHash, randomUUID } from 'node:crypto';
import { normalizeMetadata } from './project-metadata.mjs';
import { reviewSiteContent } from './content-policy.mjs';
import { capturePreview } from './preview.mjs';

const api = (process.env.OPENDEPLOY_API || 'https://app.opendeploy.ru').replace(/\/$/, '');
const endpoint = new URL(api);
if (endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && ['localhost','127.0.0.1'].includes(endpoint.hostname))) throw new Error('Для удалённого API требуется HTTPS.');
const credential = path.join(homedir(), '.opendeploy', `${createHash('sha256').update(api).digest('hex').slice(0, 16)}.json`);
const MIB = 1024 * 1024;
const PLAN_LABELS = { free: 'Free', plus: 'Plus', pro: 'Pro', business: 'Business' };
const DEFAULT_LIMITS = { plan: 'free', maxFileBytes: 10 * MIB, maxBuildBytes: 25 * MIB, maxArchiveBytes: 10 * MIB, maxFiles: 500 };
function limitsFromApi(data) {
 const limits = data?.limits;
 if (!limits || ![limits.file_bytes, limits.build_bytes, limits.archive_bytes, limits.files].every(value => Number.isFinite(value) && value > 0)) throw new Error('Сервер не передал лимиты тарифа.');
 return {
  plan: data.plan || 'free',
  maxFileBytes: limits.file_bytes,
  maxBuildBytes: limits.build_bytes,
  maxArchiveBytes: limits.archive_bytes,
  maxFiles: limits.files
 };
}
async function fetchLimits(headers) {
 return limitsFromApi(await call('/v1/agent/limits', { headers }));
}
async function call(url, options = {}) {
 const response = await fetch(api + url, { ...options, signal: AbortSignal.timeout(30000) });
 const type = response.headers.get('content-type') || '';
 if (response.status === 401 && response.headers.has('www-authenticate')) throw new Error('Сервис запросил браузерные данные доступа. Это не вход по коду OpenDeploy; обратитесь к администратору сервиса.');
 if (response.status === 401 && options.headers?.authorization) throw new Error('Доступ к аккаунту недействителен. Подключите аккаунт заново командой login.');
 if (!type.includes('application/json')) throw new Error(`Сервис вернул HTTP ${response.status} без JSON. Проверьте адрес API и настройки доступа.`);
 const data = await response.json();
 if (!response.ok && response.status !== 202) throw new Error(data.message || `HTTP ${response.status}`);
 return data;
}
async function access() {
 try { const item = JSON.parse(await readFile(credential, 'utf8')); if (typeof item.access_token !== 'string') throw Error(); return item.access_token; }
 catch { throw new Error('Сначала подключите аккаунт командой login.'); }
}
const formatMiB = bytes => `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} МБ`;
const fileCategory = rel => {
 const ext = path.extname(rel).toLowerCase();
 if (['.mp4','.webm','.mov','.mkv','.avi','.m4v'].includes(ext)) return 'видео';
 if (['.mp3','.wav','.ogg','.m4a','.aac','.flac'].includes(ext)) return 'аудио';
 if (['.png','.jpg','.jpeg','.gif','.webp','.avif','.ico','.bmp','.tiff'].includes(ext)) return 'изображения';
 if (['.woff','.woff2','.ttf','.otf','.eot'].includes(ext)) return 'шрифты';
 if (['.js','.mjs','.css','.map'].includes(ext)) return 'код и стили';
 if (['.pdf','.zip','.rar','.7z','.gz','.tar'].includes(ext)) return 'документы и архивы';
 return 'прочие файлы';
};
const categoryHints = {
 'видео': 'перенесите видео на внешний хостинг и встраивайте по ссылке',
 'аудио': 'перенесите аудио на внешний хостинг или выложите отдельной ссылкой',
 'изображения': 'сожмите изображения и переведите в WebP/AVIF, уменьшите разрешение, удалите неиспользуемые',
 'шрифты': 'оставьте только нужные начертания в woff2',
 'код и стили': 'минифицируйте JS/CSS, удалите source maps и неиспользуемые библиотеки',
 'документы и архивы': 'уберите из сборки документы, архивы и исходники',
 'прочие файлы': 'удалите неиспользуемые и дублирующиеся файлы'
};
function sizeReport(files, total) {
 const largest = [...files].sort((a, b) => b.size - a.size).slice(0, 5);
 const groups = new Map();
 for (const file of files) {
  const category = fileCategory(file.rel);
  groups.set(category, (groups.get(category) || 0) + file.size);
 }
 const topGroups = [...groups].sort((a, b) => b[1] - a[1]).slice(0, 3);
 const lines = [`Самые тяжёлые файлы:`, ...largest.map(file => `- ${file.rel} — ${formatMiB(file.size)} (${fileCategory(file.rel)})`)];
 lines.push(`Больше всего занимают: ${topGroups.map(([name, size]) => `${name} — ${formatMiB(size)}`).join(', ')}.`);
 lines.push(`Что можно сделать: ${topGroups.map(([name]) => categoryHints[name]).filter((hint, index, list) => list.indexOf(hint) === index).join('; ')}.`);
 return lines.join('\n');
}
async function zipDirectory(source, dest, limits = DEFAULT_LIMITS) {
 const root = await stat(source).catch(() => null);
 if (!root?.isDirectory()) throw new Error('Укажите существующую папку статической сборки.');
 const index = await stat(path.join(source, 'index.html')).catch(() => null);
 if (!index?.isFile()) throw new Error('В корне сборки должен быть index.html.');
 const files = []; let total = 0;
 async function walk(dir, relative = '') {
  for (const item of await readdir(dir, { withFileTypes: true })) {
   if (item.isSymbolicLink() || item.name.startsWith('.')) throw new Error(`Уберите скрытые файлы и ссылки из сборки: ${item.name}`);
   if (/(?:^id_(?:rsa|ed25519)$|\.(?:pem|key|p12|pfx)$)/i.test(item.name)) throw new Error(`Уберите возможный секрет из сборки: ${item.name}`);
   const abs = path.join(dir, item.name), rel = path.posix.join(relative, item.name);
   if (item.isDirectory()) await walk(abs, rel);
   else if (item.isFile()) { const file = await stat(abs); files.push({ abs, rel, size: file.size }); total += file.size; }
   else throw new Error('Недопустимый тип файла.');
  }
 }
 await walk(source);
 const planLabel = PLAN_LABELS[limits.plan] || limits.plan;
 const planNote = planLabel ? ` на тарифе ${planLabel}` : '';
 const wholeMiB = bytes => Math.round(bytes / MIB);
 const oversized = files.find(file => file.size > limits.maxFileBytes);
 if (oversized) throw new Error(`Файл ${oversized.rel} превышает лимит ${wholeMiB(limits.maxFileBytes)} МиБ${planNote} (${formatMiB(oversized.size)}). Это ${fileCategory(oversized.rel)}: ${categoryHints[fileCategory(oversized.rel)]}.`);
 if (total > limits.maxBuildBytes) throw new Error(`Сборка превышает лимит ${wholeMiB(limits.maxBuildBytes)} МиБ${planNote}: ${formatMiB(total)}.\n${sizeReport(files, total)}`);
 if (files.length > limits.maxFiles) throw new Error(`Сборка содержит ${files.length} файлов при лимите ${limits.maxFiles}${planNote}. Удалите неиспользуемые файлы, исходники, архивы и дубликаты, объедините мелкие файлы.`);
 const zip = new yazl.ZipFile();
 for (const file of files) zip.addFile(file.abs, file.rel);
 const done = pipeline(zip.outputStream, createWriteStream(dest, { flags: 'wx', mode: 0o600 })); zip.end(); await done;
 const size = (await stat(dest)).size;
 if (size > limits.maxArchiveBytes) throw new Error(`ZIP-архив превышает лимит ${wholeMiB(limits.maxArchiveBytes)} МиБ${planNote}: ${formatMiB(size)}.\n${sizeReport(files, total)}`);
}
const [command, ...args] = process.argv.slice(2);
try {
 let metadata, manualReview = false, moderationReason = '', previewPath = null;
 const metadataIndex = args.indexOf('--metadata');
 if (metadataIndex !== -1) {
  if (!['create','deploy'].includes(command) || metadataIndex !== args.length-2 || !args[metadataIndex+1]) throw new Error('Используйте --metadata <JSON-файл> последним параметром create или deploy.');
  const file = args.splice(metadataIndex,2)[1];
  const input = JSON.parse(await readFile(path.resolve(file),'utf8'));
  metadata = normalizeMetadata(input);
  if (!Object.hasOwn(metadata,'category') || !Object.hasOwn(metadata,'tags')) throw new Error('Укажите category и tags в файле метаданных.');
 }
 const previewIndex = args.indexOf('--preview');
 if (previewIndex !== -1) {
  if (command !== 'deploy' || previewIndex !== args.length-2 || !args[previewIndex+1]) throw new Error('Используйте --preview <PNG/JPEG/WebP-файл> перед --metadata или последним параметром deploy.');
  previewPath = path.resolve(args.splice(previewIndex,2)[1]);
 }
 if (command === 'validate-metadata') {
  if (args.length !== 1) throw new Error('Используйте validate-metadata <JSON-файл>.');
  const data = normalizeMetadata(JSON.parse(await readFile(path.resolve(args[0]),'utf8')));
  if (!Object.hasOwn(data,'category') || !Object.hasOwn(data,'tags')) throw new Error('Укажите category и tags.');
  console.log(JSON.stringify(data,null,2)); process.exit(0);
 }
 if (!command || ['help', '--help', '-h'].includes(command)) {
  console.log('Команды: login, projects, check <поддомен>, create <название> [--metadata <JSON-файл>], validate-metadata <JSON-файл>, review <папка сборки>, deploy <id> <поддомен> <папка сборки> --content-reviewed [--manual-review] [--preview <файл>] [--metadata <JSON-файл>].');
  process.exit(0);
 }
 if (!['login', 'projects', 'check', 'create', 'review', 'deploy'].includes(command)) throw new Error(`Неизвестная команда: ${command}. Используйте --help.`);
 if (command === 'login') {
  const data = await call('/v1/auth/device', { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({client_name:'OpenDeploy AI Agent'}) });
  console.log(`Подключение OpenDeploy:
1. Откройте ${data.verification_uri}.
2. Если вы ещё не вошли в аккаунт OpenDeploy, войдите или зарегистрируйтесь на сайте. При регистрации может понадобиться отдельный код из письма.
3. После входа снова откройте ${data.verification_uri}.
4. На странице подключения введите код ${data.user_code} и нажмите «Проверить код», затем подтвердите подключение.
Код подключения вводится на странице подключения, а не в форме входа. Пароль и коды не отправляйте в чат.`);
  const deadline = Date.now() + data.expires_in*1000;
  while (Date.now() < deadline) {
   await new Promise(resolve => setTimeout(resolve, Math.max(5, data.interval)*1000));
   const result = await call('/v1/auth/device/token', { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({device_code:data.device_code}) });
   if (result.access_token) { await mkdir(path.dirname(credential), { recursive:true, mode:0o700 }); await writeFile(credential, JSON.stringify(result), { mode:0o600 }); await chmod(credential,0o600); console.log('Аккаунт подключён.'); process.exit(0); }
  }
  throw new Error('Время подключения истекло.');
 }
 if (command === 'review') {
  if (args.length !== 1) throw new Error('Используйте review <папка сборки>.');
  let limits = DEFAULT_LIMITS;
  try { limits = await fetchLimits({ authorization: `Bearer ${await access()}` }); } catch { /* review works offline with Free limits */ }
  try {
   const report = await reviewSiteContent(path.resolve(args[0]), limits);
   console.log(JSON.stringify({status:'requires_agent_review', ...report, message:'Проверьте доступные тексты, разметку и контекст файлов. При признаках запрещённого содержимого остановите публикацию.'}, null, 2));
  } catch (e) {
   if (e.code !== 'MODERATION_REQUIRED') throw e;
   console.log(JSON.stringify({status:'requires_moderation', reason:e.message, message:'Локальная проверка нашла совпадение в тексте или имени файла. При публикации сайт автоматически уйдёт на ручную модерацию администратору и будет скрыт до одобрения (обычно от 5 минут до суток).'}, null, 2));
  }
  process.exit(0);
 }
 if (command === 'deploy') {
  const [id, slug, folder, ...flags] = args;
  const allowed = new Set(['--content-reviewed', '--manual-review']);
  if (!id || !slug || !folder || !flags.length || flags.some(flag => !allowed.has(flag)) || new Set(flags).size !== flags.length || (!flags.includes('--content-reviewed') && !flags.includes('--manual-review'))) throw new Error('Используйте deploy <id проекта> <поддомен> <папка сборки> --content-reviewed [--manual-review] [--metadata <JSON-файл>] после проверки содержимого агентом.');
  manualReview = flags.includes('--manual-review');
 }
 const accessToken = await access(), headers = { authorization:`Bearer ${accessToken}` };
 if (command === 'projects') console.log(JSON.stringify(await call('/v1/agent/projects', { headers }), null, 2));
 else if (command === 'check') { if (!args[0]) throw new Error('Укажите желаемый поддомен.'); console.log(JSON.stringify(await call(`/v1/agent/subdomains/check?name=${encodeURIComponent(args[0])}`, { headers }), null, 2)); }
 else if (command === 'create') { if (!args[0]) throw new Error('Укажите название сайта.'); console.log(JSON.stringify(await call('/v1/agent/projects', { method:'POST', headers:{...headers,'content-type':'application/json'}, body:JSON.stringify({name:args.join(' '),...metadata}) }), null, 2)); }
 else if (command === 'deploy') {
  const [id, slug, folder] = args;
  const limits = await fetchLimits(headers);
  try {
   await reviewSiteContent(path.resolve(folder), limits);
  } catch (e) {
   if (e.code !== 'MODERATION_REQUIRED') throw e;
   manualReview = true;
   moderationReason = e.message;
  }
  if (manualReview && !moderationReason) moderationReason = 'Запрошена ручная модерация.';
  const archive = path.join(tmpdir(), `opendeploy-${randomUUID()}.zip`);
  let preview = previewPath, previewTemporary = false;
  try {
   if (!preview && process.env.OPENDEPLOY_DISABLE_SCREENSHOT !== '1') {
    preview = path.join(tmpdir(), `opendeploy-preview-${randomUUID()}.png`);
    previewTemporary = true;
    const captured = await capturePreview(path.resolve(folder), preview);
    if (!captured.ok) {
     console.error(`Превью не создано: ${captured.reason}. Сайт будет опубликован без скриншота.`);
     await unlink(preview).catch(()=>{}); preview = null;
    } else {
     const info = await stat(preview).catch(()=>null);
     if (!info || info.size > 5 * 1024 * 1024) { console.error('Превью не создано: скриншот превышает 5 МБ. Сайт будет опубликован без скриншота.'); await unlink(preview).catch(()=>{}); preview = null; }
    }
   } else if (preview) {
    const info = await stat(preview).catch(()=>null);
    if (!info?.isFile()) throw new Error('Файл превью не найден.');
    if (info.size > 5 * 1024 * 1024) throw new Error('Превью не должно превышать 5 МБ.');
   }
   await zipDirectory(path.resolve(folder), archive, limits);
   const form = new FormData(); if (metadata) form.set('metadata',JSON.stringify(metadata)); if (manualReview) { form.set('manual_review','true'); form.set('manual_review_reason',moderationReason.slice(0,500)); } form.set('subdomain',slug); form.set('file',new Blob([await readFile(archive)],{type:'application/zip'}),'site.zip');
   if (preview) { const ext = path.extname(preview).toLowerCase(); const type = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'image/png'; form.set('preview', new Blob([await readFile(preview)], {type}), `preview${ext || '.png'}`); }
   const result = await call(`/v1/agent/projects/${encodeURIComponent(id)}/deploy`, { method:'POST', headers, body:form });
   if (result.status === 'ready_to_verify') {
    try { const check = await fetch(result.url, { signal:AbortSignal.timeout(10000), redirect:'manual' }); result.availability = check.ok ? 'reachable' : 'unverified'; }
    catch { result.availability = 'unverified'; }
   }
   console.log(JSON.stringify(result,null,2));
  } finally { await unlink(archive).catch(()=>{}); if (previewTemporary && preview) await unlink(preview).catch(()=>{}); }
 } else throw new Error('Команды: login, projects, check <поддомен>, create <название> [--metadata <JSON-файл>], validate-metadata <JSON-файл>, review <папка сборки>, deploy <id> <поддомен> <папка сборки> --content-reviewed [--manual-review] [--preview <файл>] [--metadata <JSON-файл>].');
} catch (e) { console.error(e.message); process.exitCode=1; }
