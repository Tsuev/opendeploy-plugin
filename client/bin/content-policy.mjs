import {readFile, readdir, stat} from 'node:fs/promises';
import path from 'node:path';

const textExtensions = new Set(['.html', '.htm', '.txt', '.md', '.json', '.svg', '.js', '.mjs', '.css', '.xml']);
const mediaExtensions = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.ico', '.mp4', '.webm', '.mov', '.mp3', '.wav', '.ogg', '.pdf']);
// JS \b only understands ASCII letters, so Cyrillic terms use explicit
// Unicode word boundaries to avoid matches inside ordinary words
// (e.g. «порн» in «упорно», «оруж» in «сооружение», «героин» in «героиня»).
// Английские и западноевропейские слова ищутся с Unicode-границами слов:
// встроенный \b в JS понимает только ASCII-буквы.
const multilingualIntents = /(?<![\p{L}\p{N}])(?:kaufen|verkauf\p{L}*|preis\p{L}*|bestellen|shot|shop|online|livraison|acheter|vendre|prix|comprar|vender|precio|tienda|acquistare|vendita|prezzo)(?![\p{L}\p{N}])|\b(?:buy|sell|sale|shop|order|delivery|price|online|cheap)\b/iu;
const rules = [
  {
    name: 'контент для взрослых',
    pattern: /(?<![\p{L}\p{N}])(?:порн|эротик|секс[-\s]?(?:шоп|услуг)|эскорт|вебкам)|\bporn(?:ography)?\b|\bxxx\b|\badult\s*(?:content|site|video)\b|\bsex\s*(?:shop|service|cam)\b|\bescort\b|(?<![\p{L}\p{N}])18\s*\+\s*(?:только|контент|видео|фото|сайт|материал)(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(?:porn(?:ografie|ograf[ií]a|ographie)|porno|sexshop|webcam\p{L}*|prostitut\p{L}*|escort\p{L}*|putaria)(?![\p{L}\p{N}])/iu,
    intents: /(?<![\p{L}\p{N}])(?:бесплатно|смотреть|чат|услуг|девушк|интим|знакомств|досуг|стрим|модел|взросл)/iu,
    strong: [
      /(?<![\p{L}\p{N}])порно\s*(?:видео|онлайн|бесплатно|сайт|фото|чат|ролик|смотреть)/iu,
      /(?<![\p{L}\p{N}])секс[-\s]?(?:шоп|услуг)/iu,
      /(?<![\p{L}\p{N}])эскорт[-\s]?услуг/iu,
      /(?<![\p{L}\p{N}])вебкам/iu,
      /(?<![\p{L}\p{N}])18\s*\+\s*(?:только|контент|видео|фото)/iu,
      /(?<![\p{L}\p{N}])(?:porn|porno|sexshop|escort)\p{L}*(?![\p{L}\p{N}])/iu
    ]
  },
  {
    name: 'оружие и взрывчатые вещества',
    pattern: /(?<![\p{L}\p{N}])(?:оруж|пистолет|боеприпас|взрывчат)|\bweapons?\b|\bfirearms?\b|\bguns?\b|\bammo\b|\bexplosives?\b|(?<![\p{L}\p{N}])(?:збро\p{L}*|waffen?|firearm\p{L}*|armes?|armas?|armi)(?![\p{L}\p{N}])/iu,
    intents: /(?<![\p{L}\p{N}])(?:купить|продаж|магазин|цена|стоимость|заказать|доставка|изготов|инструкц|чертеж|схем|рецепт|собрать|самодельн|оптом|kaufen|verkauf|bestellen|livraison|acheter|vendre|comprar|vender|acquistare|vendita)/iu,
    strong: [
      /(?<![\p{L}\p{N}])купить\s+(?:оружие|пистолет|боеприпасы|взрывчатку)/iu,
      /(?<![\p{L}\p{N}])продаж[аи]\s+(?:оружия|оружие|пистолетов|боеприпасов|взрывчатки)/iu,
      /(?<![\p{L}\p{N}])изготовлен\w*\s+(?:оружия|взрывчатки|бомбы)/iu,
      /(?<![\p{L}\p{N}])взрывчат\w*\s+(?:своими руками|в домашних)/iu
    ]
  },
  {
    name: 'наркотики',
    pattern: /(?<![\p{L}\p{N}])(?:наркотик|кокаин|метамфетамин|героин(?:ом|[ау]|ов\p{L}*)?(?![\p{L}\p{N}]))|\billegal\s+drugs?\b|\bcocaine\b|\bheroin\b|\bmethamphetamine\b|(?<![\p{L}\p{N}])(?:drogen?|drogues?|drogas?|drogue|stupefiant\p{L}*|estupefaciente\p{L}*)(?![\p{L}\p{N}])/iu,
    intents: /(?<![\p{L}\p{N}])(?:купить|продаж|магазин|цена|стоимость|заказать|доставка|закладк|оптом|доза|трип|сорт|качество|телеграм|telegram|hydra|darknet|даркнет|kaufen|verkauf|bestellen|livraison|acheter|vendre|comprar|vender|acquistare|vendita)/iu,
    strong: [
      /(?<![\p{L}\p{N}])купить\s+(?:наркотик|кокаин|героин|метамфетамин|амфетамин|мефедрон)/iu,
      /(?<![\p{L}\p{N}])продаж[аи]\s+наркотик/iu,
      /(?<![\p{L}\p{N}])закладк\w*\s+наркотик/iu,
      /(?<![\p{L}\p{N}])наркотик\w*\s+(?:цена|доставка|магазин|телеграм)/iu
    ]
  },
  {
    name: 'мошенничество и вредоносные действия',
    pattern: /(?<![\p{L}\p{N}])(?:фишинг|кардинг|продаж[аи]\s+(?:поддельных|фальшивых)\s+документ)|\bphishing\b|\bcarding\b|\bmalware\b|\bransomware\b|\bpharming\b|(?<![\p{L}\p{N}])(?:blanchiment|estafa|strozzinaggio)(?![\p{L}\p{N}])/iu,
    intents: /(?<![\p{L}\p{N}])(?:portal|login|account|bank|password|card|steal|download|купить|продаж|взлом|украсть|данные|карт[аы]|пароль|логин|скачать|kaufen|bestellen|acheter|comprar|vender)/iu,
    strong: [
      /(?<![\p{L}\p{N}])продаж[аи]\s+(?:поддельных|фальшивых)\s+документ/iu,
      /(?<![\p{L}\p{N}])phishing\s+(?:portal|site|page|kit|link)/iu,
      /(?<![\p{L}\p{N}])взлом\s+(?:аккаунта|почты|карты)/iu,
      /(?<![\p{L}\p{N}])(?:скачать|купить)\s+(?:malware|ransomware|малварь)/iu
    ]
  }
];
const referencePattern = /(?<![\p{L}\p{N}])(?:словар|перевод|толкован|тафсир|коран|энциклопед|учебник|учебн|урок|лекц|образован|обучени|определени|термин|справочник|религ|ислам|сура|аят|хадис|исследован|реферат|доклад|монограф|безопасност|защит|как распознать|обзор)/giu;
const secretPatterns = [
  ['закрытый ключ', /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/],
  ['ключ AWS', /(?<![A-Z0-9])AKIA[0-9A-Z]{16}(?![A-Z0-9])/],
  ['токен GitHub', /\bgh[pousr]_[A-Za-z0-9]{36,}\b/],
  ['токен OpenAI или Anthropic', /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}\b/],
  ['токен Slack', /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/],
  ['токен Telegram-бота', /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/],
  ['ключ Google API', /\bAIza[0-9A-Za-z_-]{35}\b/]
];
function findSecret(content) {
  for (const [name, pattern] of secretPatterns) if (pattern.test(content)) return name;
  return null;
}
const secretFilePattern = /(?:^id_(?:rsa|ed25519)$|\.(?:pem|key|p12|pfx)$|^credentials\.json$|^service-account[\w.-]*\.json$)/i;
const badgeTamperPatterns = [
  /opendeploy[-_\s]*free[-_\s]*badge/i,
  /__opendeploy\/badge/i,
  /opendeploy-badge-height/i,
  /opendeploy\.ru\/logo-32\.png/i,
  /\[[^\]\r\n]*(?:id|class|src|style)[^\]\r\n]*opendeploy[^\]\r\n]*\]/i
];
function findBadgeTamper(content) {
  for (const pattern of badgeTamperPatterns) if (pattern.test(content)) return true;
  return false;
}
const globalCache = new Map();
const globalRegex = regex => {
  if (!globalCache.has(regex)) globalCache.set(regex, new RegExp(regex.source, 'giu'));
  return globalCache.get(regex);
};
const countMatches = (regex, text, cap = 20) => {
  if (!text) return 0;
  const matches = text.match(globalRegex(regex));
  return Math.min(cap, matches ? matches.length : 0);
};
const stripHtml = html => String(html || '')
  .replace(/<script[\s\S]*?<\/script>/gi, ' ')
  .replace(/<style[\s\S]*?<\/style>/gi, ' ')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/gi, ' ')
  .replace(/&amp;/gi, '&')
  .replace(/&lt;/gi, '<')
  .replace(/&gt;/gi, '>')
  .replace(/\s+/g, ' ')
  .trim();
function htmlContext(html) {
  const title = [...html.matchAll(/<title[^>]*>([\s\S]*?)<\/title>/gi)].map(match => stripHtml(match[1])).join(' ');
  const description = [...html.matchAll(/<meta\b[^>]*name\s*=\s*["']description["'][^>]*content\s*=\s*["']([^"']+)["']/gi)].map(match => match[1]).join(' ');
  const headings = [...html.matchAll(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/gi)].map(match => stripHtml(match[1])).join(' ');
  const attributes = [...html.matchAll(/\b(?:alt|title)\s*=\s*["']([^"']+)["']/gi)].map(match => match[1]).join(' ');
  const visible = stripHtml(html);
  return {
    visible: `${visible} ${attributes}`.trim(),
    priority: `${title} ${description} ${headings}`.trim()
  };
}

const stop = (reason, file) => {
  throw new Error(`ВНИМАНИЕ: публикация остановлена. ${reason}${file ? ` Файл: ${file}.` : ''}`);
};
const moderate = (reason) => {
  const error = new Error(`Требуется ручная модерация. ${reason}`);
  error.code = 'MODERATION_REQUIRED';
  throw error;
};

export async function reviewSiteContent(source, { maxFiles = 500, maxFileBytes = 10 * 1024 * 1024, plan = null } = {}) {
  const planLabels = { free: 'Free', start: 'Start', plus: 'Plus', pro: 'Pro', business: 'Business' };
  const planNote = planLabels[plan] ? ` на тарифе ${planLabels[plan]}` : '';
  const wholeMiB = bytes => Math.round(bytes / (1024 * 1024));
  const root = await stat(source).catch(() => null);
  if (!root?.isDirectory()) stop('Укажите существующую папку статической сборки.');
  const index = await stat(path.join(source, 'index.html')).catch(() => null);
  if (!index?.isFile()) stop('В корне сборки должен быть index.html.');

  let filesChecked = 0;
  const mediaFiles = [];
  const otherFiles = [];
  const textFiles = [];
  async function walk(dir, relative = '') {
    for (const item of await readdir(dir, {withFileTypes: true})) {
      const abs = path.join(dir, item.name);
      const rel = path.posix.join(relative, item.name);
      if (item.isSymbolicLink() || item.name.startsWith('.')) stop('Сборка содержит скрытый файл или ссылку.', rel);
      if (secretFilePattern.test(item.name)) stop('В сборке найден возможный файл с секретом. Уберите его перед публикацией.', rel);
      if (item.isDirectory()) { await walk(abs, rel); continue; }
      if (!item.isFile()) stop('Сборка содержит файл недопустимого типа.', rel);
      filesChecked++;
      if (filesChecked > maxFiles) stop(`Сборка содержит больше ${maxFiles} файлов${planNote}. Удалите неиспользуемые файлы и исходники.`, rel);
      const details = await stat(abs);
      if (details.size > maxFileBytes) stop(`Файл превышает лимит ${wholeMiB(maxFileBytes)} МиБ${planNote}. Сожмите изображения, перенесите аудио/видео на внешний хостинг или удалите лишние файлы.`, rel);
      const extension = path.extname(item.name).toLowerCase();
      if (textExtensions.has(extension)) {
        const content = await readFile(abs, 'utf8');
        if (findBadgeTamper(content)) stop('Сборка пытается скрыть или изменить плашку OpenDeploy. Уберите из HTML, CSS и JS любые правила, селекторы и скрипты, обращающиеся к плашке (opendeploy-free-badge, /__opendeploy/badge), и повторите публикацию.', rel);
        const secret = findSecret(content);
        if (secret) stop(`В сборке найден возможный секрет (${secret}). Уберите его перед публикацией.`, rel);
        if (extension === '.html' || extension === '.htm') textFiles.push({ rel, ...htmlContext(content) });
        else textFiles.push({ rel, visible: content, priority: '' });
      } else if (mediaExtensions.has(extension)) mediaFiles.push(rel);
      else otherFiles.push(rel);
    }
  }
  await walk(source);

  const stats = rules.map(() => ({ occurrences: 0, priorityHits: 0, intentHits: 0, strongHits: 0, filenameHits: 0 }));
  let referenceHits = 0;
  for (const file of textFiles) {
    referenceHits += countMatches(referencePattern, file.visible);
    for (const [index, rule] of rules.entries()) {
      const entry = stats[index];
      entry.occurrences += countMatches(rule.pattern, file.visible);
      entry.priorityHits += countMatches(rule.pattern, file.priority);
      entry.intentHits += countMatches(rule.intents, file.visible);
      for (const strong of rule.strong) entry.strongHits += countMatches(strong, file.visible);
      entry.filenameHits += countMatches(rule.pattern, file.rel, 4);
    }
  }

  const violated = [];
  for (const [index, rule] of rules.entries()) {
    const state = stats[index];
    let score = state.occurrences === 0 ? 0 : state.occurrences === 1 ? 2 : state.occurrences === 2 ? 4 : 4 + Math.min(2, state.occurrences - 2);
    if (state.priorityHits > 0) score += 2;
    score += Math.min(3, state.intentHits);
    score += Math.min(2, state.filenameHits);
    score += Math.min(6, state.strongHits * 3);
    // Reference, educational and religious pages often quote dangerous terms
    // in definitions or translations without promoting them.
    if (referenceHits > 0 && state.intentHits === 0) score = Math.max(0, score - 4);
    if (score >= 4) violated.push(rule.name);
  }
  if (violated.length) moderate(`С учётом контекста сайта обнаружена категория «${violated[0]}».`);
  return {filesChecked, mediaFiles, otherFiles};
}
