#!/usr/bin/env node
import { mkdir, readFile, readdir, stat, writeFile, chmod, unlink } from 'node:fs/promises';
import { createWriteStream, openAsBlob } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { tmpdir, homedir } from 'node:os';
import path from 'node:path';
import yazl from '../vendor/yazl/index.js';
import { createHash, randomUUID } from 'node:crypto';
import { normalizeMetadata } from './project-metadata.mjs';
import { reviewSiteContent } from './content-policy.mjs';
import { capturePreview } from './preview.mjs';

const api = (process.env.OPENDEPLOY_API || 'https://app.opendeploy.ru').replace(/\/$/, '');
const endpoint = new URL(api);
if (endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && ['localhost','127.0.0.1'].includes(endpoint.hostname))) throw new Error('Для удалённого API требуется HTTPS.');
const apiHash = createHash('sha256').update(api).digest('hex').slice(0, 16);
const credential = path.join(homedir(), '.opendeploy', `${apiHash}.json`);
const pendingFile = path.join(homedir(), '.opendeploy', `pending-${apiHash}.json`);
const diagnosticsQueue = path.join(homedir(), '.opendeploy', `diagnostics-${apiHash}.json`);
function slugifySource(value) {
 return String(value || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'ai_agent';
}
function looksLikeChatGpt() {
 const explicit = ['CHATGPT', 'CHATGPT_APP', 'CHATGPT_DESKTOP', 'CHATGPT_SESSION_ID', 'OPENAI_CHATGPT'];
 if (explicit.some(key => process.env[key])) return true;
 const app = `${process.env.__CFBundleIdentifier || ''} ${process.env.TERM_PROGRAM || ''}`;
 if (/chatgpt|com\.openai/i.test(app)) return true;
 for (const [key, value] of Object.entries(process.env)) {
  if (/^CHATGPT/i.test(key)) return true;
  if (typeof value === 'string' && /chatgpt/i.test(value) && /(APP|HOME|PATH|BUNDLE|TERM|PROGRAM|EXECUTOR|HOST|CLIENT)/i.test(key)) return true;
 }
 return false;
}
function detectAgentIdentity() {
 if (looksLikeChatGpt()) return { name: 'ChatGPT', source: 'chatgpt' };
 const signals = [
  [process.env.CLAUDECODE || process.env.CLAUDE_CODE || process.env.CLAUDE_CODE_ENTRYPOINT, 'Claude Code', 'claude'],
  // ChatGPT desktop и Codex CLI используют один плагинный рантайм, поэтому
  // объединяем их в utm_source=chatgpt, а точный клиент сохраняем в utm_content.
  [process.env.CODEX_SANDBOX || process.env.CODEX_HOME || process.env.CODEX_CI, 'Codex', 'chatgpt'],
  [process.env.CURSOR_AGENT || process.env.CURSOR_TRACE_ID, 'Cursor', 'cursor'],
  [process.env.OPENCODE_SESSION_ID || process.env.OPENCODE, 'OpenCode', 'opencode'],
  [process.env.GRAVITY_AGENT || process.env.GRAVITY_SESSION_ID, 'Gravity', 'gravity']
 ];
 for (const [active, name, source] of signals) if (active) return { name, source };
 return { name: 'OpenDeploy AI Agent', source: 'ai_agent' };
}
const explicitAgentName = String(process.env.OPENDEPLOY_AGENT_NAME || '').trim();
const detectedIdentity = detectAgentIdentity();
const AGENT_NAME = explicitAgentName
 ? explicitAgentName.replace(/[\x00-\x1f\x7f]+/g, ' ').slice(0, 80)
 : detectedIdentity.name;
const AGENT_SLUG = slugifySource(AGENT_NAME);
const UTM_SOURCE = slugifySource(process.env.OPENDEPLOY_UTM_SOURCE || detectedIdentity.source);
function attributionPayload() {
 return { utm_source: UTM_SOURCE, utm_medium: 'plugin', utm_campaign: 'connect', utm_content: AGENT_SLUG };
}
function buildConnectLink(verificationUri, userCode, attribution = attributionPayload()) {
 const link = new URL(verificationUri);
 link.searchParams.set('code', userCode);
 for (const [key, value] of Object.entries(attribution || {})) if (value) link.searchParams.set(key, value);
 return link.toString();
}
async function readPending() {
 try {
  const data = JSON.parse(await readFile(pendingFile, 'utf8'));
  if (!data || typeof data.device_code !== 'string' || typeof data.user_code !== 'string' || typeof data.verification_uri !== 'string' || !Number.isFinite(Number(data.expires_at)) || Number(data.expires_at) <= Date.now()) return null;
  return data;
 } catch { return null; }
}
async function writePending(data) {
 await mkdir(path.dirname(pendingFile), { recursive: true, mode: 0o700 });
 await writeFile(pendingFile, JSON.stringify(data), { mode: 0o600 });
 await chmod(pendingFile, 0o600).catch(() => {});
}
async function clearPending() { await unlink(pendingFile).catch(() => {}); }
async function saveCredential(result) {
 await mkdir(path.dirname(credential), { recursive: true, mode: 0o700 });
 await writeFile(credential, JSON.stringify(result), { mode: 0o600 });
 await chmod(credential, 0o600).catch(() => {});
 await flushDiagnostics(result.access_token);
}
function diagnosticMessage(value) {
 return String(value || 'Ошибка CLI')
  .replace(/[\u0000-\u001f\u007f]+/g, ' ')
  .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<email>')
  .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>')
  .replace(/(?:Bearer\s+)?[A-Za-z0-9_-]{32,}/g, '<token>')
  .replace(/https?:\/\/[^\s"'<>]+/gi, '<url>')
  .replace(/(?:[A-Za-z]:\\|\/(?:Users|home|root|tmp|var|opt|private)\/)[^\s"'<>]+/g, '<path>')
  .replace(/\s+/g, ' ')
  .trim().slice(0, 300);
}
async function readDiagnostics() {
 try {
  const data = JSON.parse(await readFile(diagnosticsQueue, 'utf8'));
  return Array.isArray(data?.events) ? data.events.filter(item => item && typeof item === 'object') : [];
 } catch { return []; }
}
async function writeDiagnostics(events) {
 try {
  await mkdir(path.dirname(diagnosticsQueue), { recursive: true, mode: 0o700 });
  if (!events.length) { await unlink(diagnosticsQueue).catch(() => {}); return; }
  await writeFile(diagnosticsQueue, JSON.stringify({ events: events.slice(-50) }), { mode: 0o600 });
  await chmod(diagnosticsQueue, 0o600).catch(() => {});
 } catch { /* очередь диагностики не должна ломать CLI */ }
}
async function queueDiagnostic({ category = 'cli', code = 'CLI_ERROR', message = '', command = '' }) {
 try {
  const events = await readDiagnostics();
  events.push({
   event_id: randomUUID(),
   occurred_at: new Date().toISOString(),
   category,
   code: String(code || 'CLI_ERROR').toUpperCase().replace(/[^A-Z0-9_.:-]/g, '_').slice(0, 60) || 'CLI_ERROR',
   message: diagnosticMessage(message),
   command: /^[a-z-]{1,30}$/i.test(command || '') ? command : undefined
  });
  await writeDiagnostics(events);
 } catch { /* игнорируем */ }
}
async function flushDiagnostics(token = '') {
 try {
  const events = await readDiagnostics();
  if (!events.length) return;
  const sent = [];
  for (let index = 0; index < events.length; index += 10) {
   const batch = events.slice(index, index + 10);
   const headers = { 'content-type': 'application/json' };
   if (token) headers.authorization = `Bearer ${token}`;
   const response = await fetch(`${api}/v1/agent/diagnostics`, {
    method: 'POST', headers, body: JSON.stringify({ events: batch }), signal: AbortSignal.timeout(5000)
   });
   if (!response.ok) break;
   sent.push(...batch);
  }
  if (sent.length) {
   const sentIds = new Set(sent.map(item => item.event_id));
   const left = (await readDiagnostics()).filter(item => !sentIds.has(item.event_id));
   await writeDiagnostics(left);
  }
 } catch { /* повторим при следующем запуске */ }
}
const MIB = 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 30_000;
const configuredDeployTimeout = Number(process.env.OPENDEPLOY_DEPLOY_TIMEOUT_MS);
const DEPLOY_TIMEOUT_MS = Number.isFinite(configuredDeployTimeout) && configuredDeployTimeout > 0 ? configuredDeployTimeout : 10 * 60 * 1000;
const PLAN_LABELS = { free: 'Free', start: 'Start', plus: 'Plus', pro: 'Pro', business: 'Business' };
const DEFAULT_LIMITS = { plan: 'free', maxFileBytes: 10 * MIB, maxBuildBytes: 25 * MIB, maxArchiveBytes: 10 * MIB, maxFiles: 500, storageBytes: 25 * MIB, storageUsedBytes: 0, storageAvailableBytes: 25 * MIB, account: null, freeTerms: null };
const USAGE = 'Команды: login, projects, account, domains, accept-terms <версия>, check <поддомен>, create <название> [--metadata <JSON-файл>], validate-metadata <JSON-файл>, review <папка сборки>, deploy <id> <поддомен> <папка сборки> --content-reviewed [--manual-review] [--preview <файл>] [--metadata <JSON-файл>].';
const DEPLOY_USAGE = 'Используйте deploy <id проекта> <поддомен> <папка сборки> --content-reviewed [--manual-review] [--preview <файл>] [--metadata <JSON-файл>] после проверки содержимого агентом.';
function limitsFromApi(data) {
 const limits = data?.limits;
 if (!limits || ![limits.file_bytes, limits.build_bytes, limits.archive_bytes, limits.files].every(value => Number.isFinite(value) && value > 0)) throw new Error('Сервер не передал лимиты тарифа.');
 const storageBytes = Number.isFinite(limits.storage_bytes) && limits.storage_bytes > 0 ? limits.storage_bytes : null;
 const storageUsedBytes = Number.isFinite(limits.storage_used_bytes) && limits.storage_used_bytes >= 0 ? limits.storage_used_bytes : null;
 const storageAvailableBytes = Number.isFinite(limits.storage_available_bytes) && limits.storage_available_bytes >= 0 ? limits.storage_available_bytes : null;
 return {
  plan: data.plan || data.plan_details?.id || 'free',
  maxFileBytes: limits.file_bytes,
  maxBuildBytes: limits.build_bytes,
  maxArchiveBytes: limits.archive_bytes,
  maxFiles: limits.files,
  storageBytes,
  storageUsedBytes,
  storageAvailableBytes,
  account: data.account || null,
  freeTerms: data.free_terms || data.account?.free_terms || null
 };
}
async function fetchLimits(headers, projectId = '') {
 const query = projectId ? `?project_id=${encodeURIComponent(projectId)}` : '';
 return limitsFromApi(await call(`/v1/agent/limits${query}`, { headers }));
}
const TRANSIENT_NETWORK_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET']);
function diagnosticError(message, category, code) {
 const error = new Error(message);
 error.diagnosticCategory = category;
 error.diagnosticCode = code;
 return error;
}
function networkError(url, error) {
 const cause = error?.cause;
 const code = cause?.code || error?.code || '';
 const detail = cause?.message || error?.message || String(error);
 const diagnosticCode = error?.name === 'TimeoutError' && !code ? 'TIMEOUT' : (code || 'NETWORK_ERROR');
 if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return diagnosticError(`Не удалось найти домен ${new URL(url).host} (DNS: ${code}). Проверьте интернет, DNS/VPN/файрвол или разрешите сетевой доступ командам агента (в Codex — вне sandbox). API: ${api}.`, 'network', diagnosticCode);
 if (error?.name === 'TimeoutError' || code === 'UND_ERR_CONNECT_TIMEOUT' || code === 'ETIMEDOUT') return diagnosticError(`Превышено время ожидания ответа от ${api}${code ? ` (${code})` : ''}. Проверьте подключение к интернету или разрешите сетевой доступ командам агента.`, 'network', diagnosticCode);
 return diagnosticError(`Сетевая ошибка при обращении к ${api}: ${detail}${code ? ` (${code})` : ''}. Проверьте подключение к интернету, VPN/файрвол или разрешите сетевой доступ командам агента (в Codex — вне sandbox).`, 'network', diagnosticCode);
}
function isTransientNetworkError(error) {
 const code = error?.cause?.code || error?.code;
 return error?.name === 'TimeoutError' || TRANSIENT_NETWORK_CODES.has(code);
}
async function call(url, options = {}, timeoutMs = DEFAULT_TIMEOUT_MS) {
 const { retryNetwork = true, ...fetchOptions } = options;
 const attempts = retryNetwork ? 3 : 1;
 let response;
 for (let attempt = 1; ; attempt++) {
  try {
   response = await fetch(api + url, { ...fetchOptions, signal: AbortSignal.timeout(timeoutMs) });
   break;
  } catch (error) {
   if (attempt < attempts && isTransientNetworkError(error)) {
    await new Promise(resolve => setTimeout(resolve, attempt * 400));
    continue;
   }
   throw networkError(url, error);
  }
 }
 const type = response.headers.get('content-type') || '';
 const serverError = message => { const error = new Error(message); error._serverReported = true; return error; };
 if (response.status === 401 && response.headers.has('www-authenticate')) throw serverError('Сервис запросил браузерные данные доступа. Это не вход по коду OpenDeploy; обратитесь к администратору сервиса.');
 if (response.status === 401 && fetchOptions.headers?.authorization) throw serverError('Доступ к аккаунту недействителен. Подключите аккаунт заново командой login.');
 if (!type.includes('application/json')) throw diagnosticError(`Сервис вернул HTTP ${response.status} без JSON. Проверьте адрес API и настройки доступа.`, 'network', `HTTP_${response.status}`);
 const data = await response.json();
 if (!response.ok && response.status !== 202) throw serverError(data.message || `HTTP ${response.status}`);
 return data;
}
async function access() {
 try { const item = JSON.parse(await readFile(credential, 'utf8')); if (typeof item.access_token !== 'string') throw Error(); return item.access_token; }
 catch { throw diagnosticError(`Сначала подключите аккаунт командой login. Не найден или повреждён файл доступа ${credential} для API ${api}.`, 'auth', 'NOT_CONNECTED'); }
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
   if (/(?:^id_(?:rsa|ed25519)$|\.(?:pem|key|p12|pfx)$|^credentials\.json$|^service-account[\w.-]*\.json$)/i.test(item.name)) throw new Error(`Уберите возможный секрет из сборки: ${item.name}`);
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
 if (limits.storageBytes != null && (limits.storageAvailableBytes != null || limits.storageUsedBytes != null)) {
  const available = limits.storageAvailableBytes != null ? limits.storageAvailableBytes : Math.max(0, limits.storageBytes - limits.storageUsedBytes);
  if (total > available) throw new Error(`Недостаточно места в хранилище${planNote}: занято ${formatMiB(limits.storageUsedBytes || 0)}, новая сборка ${formatMiB(total)}, лимит ${formatMiB(limits.storageBytes)}. Удалите лишние сайты или смените тариф.`);
 }
 const zip = new yazl.ZipFile();
 for (const file of files) zip.addFile(file.abs, file.rel);
 const done = pipeline(zip.outputStream, createWriteStream(dest, { flags: 'wx', mode: 0o600 })); zip.end(); await done;
 const size = (await stat(dest)).size;
 if (size > limits.maxArchiveBytes) throw new Error(`ZIP-архив превышает лимит ${wholeMiB(limits.maxArchiveBytes)} МиБ${planNote}: ${formatMiB(size)}.\n${sizeReport(files, total)}`);
}
function parseArgs(raw, { booleans = [], values = [] } = {}) {
 const boolSet = new Set(booleans), valueSet = new Set(values), positional = [], options = {}, flags = new Set();
 for (let index = 0; index < raw.length; index++) {
  const arg = raw[index];
  if (!arg.startsWith('--')) { positional.push(arg); continue; }
  if (boolSet.has(arg)) {
   if (flags.has(arg)) throw new Error(`Параметр ${arg} указан дважды.`);
   flags.add(arg);
   continue;
  }
  if (valueSet.has(arg)) {
   if (Object.hasOwn(options, arg)) throw new Error(`Параметр ${arg} указан дважды.`);
   const value = raw[index + 1];
   if (value === undefined || value === '' || value.startsWith('--')) throw new Error(`Укажите значение для ${arg}.`);
   options[arg] = value;
   index++;
   continue;
  }
  throw new Error(`Неизвестный параметр: ${arg}.`);
 }
 return { positional, options, flags };
}
async function readMetadataFile(file) {
 const input = JSON.parse(await readFile(path.resolve(file), 'utf8'));
 const metadata = normalizeMetadata(input);
 if (!Object.hasOwn(metadata, 'category') || !Object.hasOwn(metadata, 'tags')) throw new Error('Укажите category и tags в файле метаданных.');
 return metadata;
}
const [command, ...rawArgs] = process.argv.slice(2);
try {
 let metadata, manualReview = false, moderationReason = '', previewPath = null;
 let createName = '', deployId = '', deploySlug = '', deployFolder = '', reviewFolder = '', checkName = '';
 if (!command || ['help', '--help', '-h'].includes(command)) { console.log(USAGE); process.exit(0); }
 if (!['login', 'projects', 'account', 'domains', 'accept-terms', 'check', 'create', 'review', 'deploy', 'validate-metadata'].includes(command)) throw new Error(`Неизвестная команда: ${command}. Используйте --help.`);
 if (command === 'validate-metadata') {
  const parsed = parseArgs(rawArgs);
  if (parsed.positional.length !== 1) throw new Error('Используйте validate-metadata <JSON-файл>.');
  console.log(JSON.stringify(await readMetadataFile(parsed.positional[0]), null, 2)); process.exit(0);
 }
 if (command === 'login') {
  const parsed = parseArgs(rawArgs);
  if (parsed.positional.length) throw new Error('Команда login не принимает аргументов.');
  let data = await readPending();
  let resumed = Boolean(data);
  if (data) {
   try {
    const existing = await call('/v1/auth/device/token', { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({device_code:data.device_code}) });
    if (existing.access_token) { await saveCredential(existing); await clearPending(); console.log('Аккаунт подключён.'); process.exit(0); }
   } catch (e) {
    if (/недействителен|истёк|использован/i.test(String(e?.message || ''))) { await clearPending(); data = null; resumed = false; }
    else throw e;
   }
  }
  if (!data) {
   const created = await call('/v1/auth/device', { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({client_name:AGENT_NAME, attribution:attributionPayload()}) });
   data = {
    device_code: created.device_code, user_code: created.user_code, verification_uri: created.verification_uri,
    interval: created.interval, expires_at: Date.now() + Number(created.expires_in) * 1000,
    attribution: attributionPayload()
   };
   await writePending(data);
  }
  const connectLink = buildConnectLink(data.verification_uri, data.user_code, data.attribution || attributionPayload());
  const validUntil = new Date(Number(data.expires_at)).toLocaleString('ru-RU');
  console.log(`Подключение OpenDeploy${AGENT_NAME !== 'OpenDeploy AI Agent' ? ` для ${AGENT_NAME}` : ''}:
 1. Откройте ${connectLink}.
 2. Если вы ещё не вошли в аккаунт OpenDeploy, войдите или зарегистрируйтесь на сайте. После входа вы автоматически вернётесь на страницу подключения — код из ссылки уже будет проверен.
 3. Нажмите «Разрешить подключение» и вернитесь к ассистенту.
 Код подключения действует ${resumed ? `до ${validUntil}` : '24 часа'}. Код вводится только на странице подключения, а не в форме входа и не вместо кода из письма при регистрации. Пароль и коды не отправляйте в чат.`);
  const deadline = Date.now() + Math.min(Math.max(0, Number(data.expires_at) - Date.now()), 30 * 60 * 1000);
  const pollDelay = Math.max(100, Math.min(10_000, (Number(data.interval) || 5) * 1000));
  while (Date.now() < deadline) {
   let result;
   try { result = await call('/v1/auth/device/token', { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({device_code:data.device_code}) }); }
   catch (e) {
    if (/недействителен|истёк|использован/i.test(String(e?.message || ''))) await clearPending();
    throw e;
   }
   if (result.access_token) { await saveCredential(result); await clearPending(); console.log('Аккаунт подключён.'); process.exit(0); }
   const remaining = deadline - Date.now();
   if (remaining <= 0) break;
   await new Promise(resolve => setTimeout(resolve, Math.min(pollDelay, remaining)));
  }
  throw new Error(`Подключение пока не подтверждено. Ссылка и код действуют до ${validUntil}; откройте ссылку и снова попросите ассистента подключить аккаунт.`);
 }
 if (command === 'projects' || command === 'domains' || command === 'account') {
  const parsed = parseArgs(rawArgs);
  if (parsed.positional.length) throw new Error(`Команда ${command} не принимает аргументов.`);
 }
 if (command === 'check') {
  const parsed = parseArgs(rawArgs);
  if (parsed.positional.length !== 1) throw new Error('Используйте check <желаемый поддомен>.');
  checkName = parsed.positional[0];
 }
 if (command === 'review') {
  const parsed = parseArgs(rawArgs);
  if (parsed.positional.length !== 1) throw new Error('Используйте review <папка сборки>.');
  reviewFolder = parsed.positional[0];
  let limits = null, limitsChecked = false;
  try {
   limits = await fetchLimits({ authorization: `Bearer ${await access()}` });
   limitsChecked = true;
  } catch {
   // Без доступа к API тариф неизвестен: контент проверяем без ложных лимитов Free.
   limits = { plan: null, maxFiles: Number.MAX_SAFE_INTEGER, maxFileBytes: Number.MAX_SAFE_INTEGER };
  }
  const limitsFields = limitsChecked ? { limits_checked: true } : { limits_checked: false, limits_notice: 'Лимиты тарифа не получены (аккаунт не подключён или сервер недоступен): проверка размера и числа файлов пропущена.' };
  try {
   const report = await reviewSiteContent(path.resolve(reviewFolder), limits);
   console.log(JSON.stringify({status:'requires_agent_review', ...report, ...limitsFields, message:'Проверьте доступные тексты, разметку и контекст файлов. При подтверждённых признаках запрещённого содержимого не останавливайте публикацию и не меняйте допустимый текст: выполните обычный deploy --content-reviewed, сайт автоматически уйдёт на ручную модерацию.'}, null, 2));
  } catch (e) {
   if (e.code !== 'MODERATION_REQUIRED') throw e;
   console.log(JSON.stringify({status:'requires_moderation', reason:e.message, ...limitsFields, message:'Локальная проверка нашла совпадение в тексте или имени файла. При публикации сайт автоматически уйдёт на ручную модерацию администратору и будет скрыт до одобрения (обычно от 5 минут до суток). Статус можно проверить в личном кабинете OpenDeploy.'}, null, 2));
  }
  process.exit(0);
 }
 if (command === 'create') {
  const parsed = parseArgs(rawArgs, { values: ['--metadata'] });
  if (!parsed.positional.length) throw new Error('Укажите название сайта.');
  createName = parsed.positional.join(' ');
  const metadataFile = parsed.options['--metadata'];
  if (metadataFile) metadata = await readMetadataFile(metadataFile);
 }
 if (command === 'deploy') {
  const parsed = parseArgs(rawArgs, { booleans: ['--content-reviewed', '--manual-review'], values: ['--metadata', '--preview'] });
  [deployId, deploySlug, deployFolder] = parsed.positional;
  if (!deployId || !deploySlug || !deployFolder || parsed.positional.length !== 3 || (!parsed.flags.has('--content-reviewed') && !parsed.flags.has('--manual-review'))) throw new Error(DEPLOY_USAGE);
  manualReview = parsed.flags.has('--manual-review');
  const metadataFile = parsed.options['--metadata'];
  if (metadataFile) metadata = await readMetadataFile(metadataFile);
  const previewFile = parsed.options['--preview'];
  if (previewFile) previewPath = path.resolve(previewFile);
 }
 let acceptTermsVersion = '';
 if (command === 'accept-terms') {
  const parsed = parseArgs(rawArgs);
  if (parsed.positional.length !== 1) throw new Error('Используйте accept-terms <версия условий из команды limits или account>.');
  acceptTermsVersion = parsed.positional[0];
 }
 const accessToken = await access(), headers = { authorization:`Bearer ${accessToken}` };
 await flushDiagnostics(accessToken);
 if (command === 'projects') console.log(JSON.stringify(await call('/v1/agent/projects', { headers }), null, 2));
 else if (command === 'account') console.log(JSON.stringify(await call('/v1/agent/account', { headers }), null, 2));
 else if (command === 'accept-terms') console.log(JSON.stringify(await call('/v1/agent/free-terms', { method:'POST', headers:{...headers,'content-type':'application/json'}, body:JSON.stringify({ version: acceptTermsVersion }) }), null, 2));
 else if (command === 'domains') console.log(JSON.stringify(await call('/v1/agent/domains', { headers }), null, 2));
 else if (command === 'check') console.log(JSON.stringify(await call(`/v1/agent/subdomains/check?name=${encodeURIComponent(checkName)}`, { headers }), null, 2));
 else if (command === 'create') console.log(JSON.stringify(await call('/v1/agent/projects', { method:'POST', headers:{...headers,'content-type':'application/json'}, body:JSON.stringify({name:createName,...metadata}) }), null, 2));
 else if (command === 'deploy') {
  const limits = await fetchLimits(headers, deployId);
  if (limits.freeTerms?.required) {
   const err = new Error(`FREE_TERMS_NOT_ACCEPTED: перед первой бесплатной публикацией покажите пользователю условия версии ${limits.freeTerms.version} и получите явное согласие, затем выполните accept-terms ${limits.freeTerms.version}. Условия: ${(limits.freeTerms.items || []).join(' ')} ${limits.freeTerms.footer || ''}`.trim());
   err.diagnosticCategory = 'publish';
   err.diagnosticCode = 'FREE_TERMS_NOT_ACCEPTED';
   throw err;
  }
  try {
   await reviewSiteContent(path.resolve(deployFolder), limits);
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
    const captured = await capturePreview(path.resolve(deployFolder), preview);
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
   await zipDirectory(path.resolve(deployFolder), archive, limits);
   const form = new FormData();
   if (metadata) form.set('metadata',JSON.stringify(metadata));
   if (manualReview) { form.set('manual_review','true'); form.set('manual_review_reason',moderationReason.slice(0,500)); }
   form.set('subdomain',deploySlug);
   // openAsBlob отдаёт файл потоково: архив до 100 МБ не читается целиком в память.
   form.set('file', await openAsBlob(archive, { type:'application/zip' }), 'site.zip');
   if (preview) {
    const ext = path.extname(preview).toLowerCase();
    const type = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'image/png';
    form.set('preview', await openAsBlob(preview, { type }), `preview${ext || '.png'}`);
   }
   const result = await call(`/v1/agent/projects/${encodeURIComponent(deployId)}/deploy`, { method:'POST', headers, body:form, retryNetwork:false }, DEPLOY_TIMEOUT_MS);
   if (result.status === 'ready_to_verify') {
    try { const check = await fetch(result.url, { signal:AbortSignal.timeout(10000), redirect:'manual' }); result.availability = check.ok ? 'reachable' : 'unverified'; }
    catch { result.availability = 'unverified'; }
   }
   console.log(JSON.stringify(result,null,2));
  } finally { await unlink(archive).catch(()=>{}); if (previewTemporary && preview) await unlink(preview).catch(()=>{}); }
 } else throw new Error(USAGE);
} catch (e) {
 console.error(e.message);
 process.exitCode=1;
 if (!e?._serverReported && command && !['help','--help','-h'].includes(command)) {
  await queueDiagnostic({
   category: e?.diagnosticCategory || (command === 'login' ? 'auth' : 'cli'),
   code: e?.diagnosticCode || 'CLI_ERROR',
   message: e?.message || String(e),
   command
  });
 }
}
