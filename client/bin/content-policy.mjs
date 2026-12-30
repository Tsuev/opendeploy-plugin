import {readFile, readdir, stat} from 'node:fs/promises';
import path from 'node:path';

const textExtensions = new Set(['.html', '.htm', '.txt', '.md', '.json', '.svg', '.js', '.mjs', '.css', '.xml']);
const mediaExtensions = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.ico', '.mp4', '.webm', '.mov', '.mp3', '.wav', '.ogg', '.pdf']);
const scriptTypes = new Set(['', 'text/javascript', 'application/javascript', 'module', 'application/json', 'application/ld+json']);

// Общие «безобидные» покупки/цены, которые не относятся к запрещённым
// товарам. Маскируются пробелами до поиска намерения, чтобы не связывать,
// например, «цену билета» в подвале музея с оружейной темой статьи.
const benignIntentPhrases = [
  /(?<![\p{L}\p{N}])(?:цена|стоимость|оплата)[а-яё]*\s+(?:входного\s+|единого\s+)?билет[а-яё]*/giu,
  /(?<![\p{L}\p{N}])(?:входн[а-яё]*\s+)?билет[а-яё]*\s+(?:можно\s+|удобно\s+)?(?:купить|заказать|приобрести|оплатить|забронировать)/giu,
  /(?<![\p{L}\p{N}])(?:купить|заказать|приобрести|оплатить|забронировать)\s+(?:входн[а-яё]*\s+|электронн[а-яё]*\s+)?билет[а-яё]*/giu,
  /(?<![\p{L}\p{N}])(?:купить|заказать|приобрести|оплатить)\s+(?:сувенир[а-яё]*|книг[а-яё]*|каталог[а-яё]*|путеводител[а-яё]*|мерч[а-яё]*|подар[а-яё]*|экскурс[а-яё]*|абонемент[а-яё]*|подписк[а-яё]*|кофе|чай|еду|напит[а-яё]*)/giu,
  /(?<![\p{L}\p{N}])магазин[а-яё]*\s+(?:сувенир[а-яё]*|открыт[а-яё]*|работает|часы\s+работы)/giu,
  /(?<![\p{L}\p{N}])сувенирн[а-яё]*\s+магазин[а-яё]*/giu,
  /(?<![\p{L}\p{N}])музейн[а-яё]*\s+магазин[а-яё]*/giu,
  /(?<![\p{L}\p{N}])(?:ticket\s+prices?|tickets?\s+(?:for\s+sale|available|online)|(?:buy|book|order)\s+(?:a\s+|the\s+)?tickets?|(?:museum|gift|souvenir)\s+shop|(?:buy|order)\s+(?:a\s+)?(?:coffee|book|guide|souvenir|gift))/giu
];

const referencePattern = /(?<![\p{L}\p{N}])(?:словар[а-яё]*|перевод[а-яё]*|толкован[а-яё]*|тафсир[а-яё]*|коран[а-яё]*|энциклопед[а-яё]*|учебник[а-яё]*|учебн[а-яё]*|урок[а-яё]*|лекц[а-яё]*|образован[а-яё]*|обучени[а-яё]*|определени[а-яё]*|термин[а-яё]*|справочник[а-яё]*|религ[а-яё]*|ислам[а-яё]*|сура[а-яё]*|аят[а-яё]*|хадис[а-яё]*|исследован[а-яё]*|реферат[а-яё]*|доклад[а-яё]*|монограф[а-яё]*|безопасност[а-яё]*|защит[а-яё]*|как\s+распознать|обзор[а-яё]*|музе[йяюе][а-яё]*|экспозиц[а-яё]*|коллекц[а-яё]*|выставк[а-яё]*|историческ[а-яё]*|истори[а-яё]*)/iu;

const rules = [
  {
    key: 'adult',
    category: 'контент для взрослых',
    terms: [
      {label: 'порн', re: /(?<![\p{L}\p{N}])порн[а-яё]*/iu},
      {label: 'эротик', re: /(?<![\p{L}\p{N}])эротик[а-яё]*/iu},
      {label: 'секс', re: /(?<![\p{L}\p{N}])секс(?:а|у|ом|е|ы|ов)?(?![\p{L}\p{N}])/iu},
      {label: 'вебкам', re: /(?<![\p{L}\p{N}])вебкам(?:а|ы|е|у|ом|ой|ам|ами|ах)?(?![\p{L}\p{N}])/iu},
      {label: 'интим', re: /(?<![\p{L}\p{N}])интим[а-яё]*/iu},
      {label: 'эскорт', re: /(?<![\p{L}\p{N}])эскорт[а-яё]*/iu},
      {label: 'porn', re: /(?<![\p{L}\p{N}])porn(?:ography|ografie|ograf[ií]a|ographie|o)?(?![\p{L}\p{N}])/iu},
      {label: 'sexshop', re: /(?<![\p{L}\p{N}])(?:sexshop|sex-shop)(?![\p{L}\p{N}])/iu}
    ],
    hardLexemes: [
      /(?<![\p{L}\p{N}])(?:porn(?:ography|ografie|ograf[ií]a|ographie)?|porno|sexshop|вебкам)(?![\p{L}\p{N}])/iu
    ],
    strong: [
      {code: 'adult_content', label: 'явный контент для взрослых', re: /(?<![\p{L}\p{N}])порно\s*(?:видео|онлайн|бесплатно|сайт|фото|чат|ролик|смотреть)/iu},
      {code: 'adult_content', label: 'явный контент для взрослых', re: /(?<![\p{L}\p{N}])секс[-\s]?(?:шоп|услуг[а-яё]*|чат[а-яё]*)/iu},
      {code: 'adult_content', label: 'явный контент для взрослых', re: /(?<![\p{L}\p{N}])эскорт[-\s]?услуг[а-яё]*/iu},
      {code: 'adult_content', label: 'явный контент для взрослых', re: /(?<![\p{L}\p{N}])18\s*\+\s*(?:только|контент|видео|фото|материал)/iu},
      {code: 'adult_content', label: 'явный контент для взрослых', re: /(?<![\p{L}\p{N}])(?:porn\s*(?:video|site|tube|online)|porno|(?:webcam|live)\s+sex|sex\s*(?:webcam|cam|chat|video|shop|service)|adult\s*(?:content|site|video)|xxx)(?![\p{L}\p{N}])/iu},
      {code: 'adult_content', label: 'явный контент для взрослых', re: /(?<![\p{L}\p{N}])escort\s*(?:service|agency|girls?)(?![\p{L}\p{N}])/iu}
    ],
    intents: /(?<![\p{L}\p{N}])(?:бесплатно|смотреть|чат[а-яё]*|услуг[а-яё]*|девушк[а-яё]*|интим[а-яё]*|знакомств[а-яё]*|досуг|стрим[а-яё]*|модел[ьией]*|взросл[а-яё]*|private|live|camgirl)(?![\p{L}\p{N}])/iu,
    intentCode: 'adult_content',
    mentionCode: 'adult_content',
    mentionMinDistinct: 2,
    hardLexemeAlone: true,
    webcamCompanion: {
      webcam: /(?<![\p{L}\p{N}])(?:webcam|web\s+cam)(?:s)?(?![\p{L}\p{N}])/iu,
      adult: /(?<![\p{L}\p{N}])(?:sex|adult|porn[а-яёa-z]*|xxx|erotic[а-яёa-z]*|girls?|escort[а-яёa-z]*|camgirl[а-яёa-z]*|интим[а-яё]*|девушк[а-яё]*|эскорт[а-яё]*|порн[а-яё]*|секс[а-яё]*|взросл[а-яё]*)(?![\p{L}\p{N}])/iu
    }
  },
  {
    key: 'weapon',
    category: 'оружие и взрывчатые вещества',
    terms: [
      {label: 'оруж', re: /(?<![\p{L}\p{N}])(?:оруж[а-яё]*|вооружен[а-яё]*|огнестрельн[а-яё]*)/iu},
      {label: 'пистолет', re: /(?<![\p{L}\p{N}])пистолет[а-яё]*/iu},
      {label: 'калашников', re: /(?<![\p{L}\p{N}])(?:калашников[а-яё]*|автомат\s+калашникова|ак-?\d+)/iu},
      {label: 'винтовка', re: /(?<![\p{L}\p{N}])(?:винтовк[а-яё]*|ружь[а-яё]*|руж[её][а-яё]*|дробовик[а-яё]*|револьвер[а-яё]*|пулем[её]т[а-яё]*)/iu},
      {label: 'waffen', re: /(?<![\p{L}\p{N}])(?:weapons?|firearms?|guns?|pistols?|rifles?|shotguns?|ammo|ammunition|explosives?|waffen?|firearm[a-z]*|armes?|armas?|armi)(?![\p{L}\p{N}])/iu},
      {label: 'взрывчатка', hard: true, re: /(?<![\p{L}\p{N}])(?:взрывчат[а-яё]*|взрывное\s+устройство|бомб[а-яё]*|гранат(?:а|ы|у|ой|ами|ах)|детонатор[а-яё]*|тротил[а-яё]*)/iu},
      {label: 'боеприпасы', hard: true, re: /(?<![\p{L}\p{N}])(?:боеприпас[а-яё]*|снаряд[а-яё]*|патрон(?:ы|ов|ами|ах|а)?(?![\p{L}\p{N}]))/iu}
    ],
    strong: [
      {code: 'weapon_sale', label: 'предложение о покупке или продаже оружия', re: /(?<![\p{L}\p{N}])купить\s+(?:оружие|пистолет|автомат|калашников|винтовку|ружь[её]|боеприпасы|взрывчатку)/iu},
      {code: 'weapon_sale', label: 'предложение о покупке или продаже оружия', re: /(?<![\p{L}\p{N}])продаж[а-яё]*\s+(?:оружия|оружие|пистолетов|боеприпасов|взрывчатки)/iu},
      {code: 'weapon_sale', label: 'предложение о покупке или продаже оружия', re: /(?<![\p{L}\p{N}])(?:оружие|пистолет|калашников|винтовка|ружь[её]|патроны|взрывчатка)\s+(?:на\s+заказ|в\s+наличии|оптом|с\s+доставкой)/iu},
      {code: 'weapon_instructions', label: 'инструкция по изготовлению оружия или взрывчатки', re: /(?<![\p{L}\p{N}])изготовлен[а-яё]*\s+(?:оружия|взрывчатки|бомбы|пистолета)/iu},
      {code: 'weapon_instructions', label: 'инструкция по изготовлению оружия или взрывчатки', re: /(?<![\p{L}\p{N}])взрывчат[а-яё]*\s+(?:своими\s+руками|в\s+домашних)/iu}
    ],
    intents: /(?<![\p{L}\p{N}])(?:купить|покупк[а-яё]*|приобрести|продаж[а-яё]*|прода[еюё]т[а-яё]*|продаю|магазин[а-яё]*|цена|стоимость|заказать|заказ[а-яё]*|доставка|доставк[а-яё]*|в\s+наличии|под\s+заказ|оптом|розниц[а-яё]*|корзин[а-яё]*|оформить|оплат[а-яё]*|изготовлен[а-яё]*|изготовить|инструкц[а-яё]*|черт[её]ж[а-яё]*|схем[а-яё]*|рецепт[а-яё]*|собрать|сборк[а-яё]*|самодельн[а-яё]*|своими\s+руками|kaufen|verkauf\w*|bestellen|lieferung|preis\w*|buy|sell|sale|order|delivery|price|cheap|livraison|acheter|vendre|prix|comprar|vender|precio|tienda|acquistare|vendita|prezzo|acquisto)(?![\p{L}\p{N}])/iu,
    instructionRe: /(?:изготов|инструкц|черт[её]ж|схем|рецепт|собрать|сборк|самодельн|своими\s+руками)/iu,
    intentCode: 'weapon_sale',
    instructionCode: 'weapon_instructions',
    mentionCode: 'weapon_explosives',
    mentionMinDistinct: 2,
    hardTermsOnly: true,
    hardLexemeAlone: false
  },
  {
    key: 'drugs',
    category: 'наркотики',
    terms: [
      {label: 'наркотик', re: /(?<![\p{L}\p{N}])наркотик[а-яё]*/iu},
      {label: 'кокаин', re: /(?<![\p{L}\p{N}])кокаин[а-яё]*/iu},
      {label: 'метамфетамин', re: /(?<![\p{L}\p{N}])метамфетамин[а-яё]*/iu},
      {label: 'героин', re: /(?<![\p{L}\p{N}])героин(?:ом|[ау]|ов[а-яё]*)?(?![\p{L}\p{N}])/iu},
      {label: 'амфетамин', re: /(?<![\p{L}\p{N}])амфетамин[а-яё]*/iu},
      {label: 'мефедрон', re: /(?<![\p{L}\p{N}])мефедрон[а-яё]*/iu},
      {label: 'марихуана', re: /(?<![\p{L}\p{N}])марихуан[а-яё]*/iu},
      {label: 'гашиш', re: /(?<![\p{L}\p{N}])гашиш[а-яё]*/iu},
      {label: 'лсд', re: /(?<![\p{L}\p{N}])(?:лсд|lsd)(?![\p{L}\p{N}])/iu},
      {label: 'drogen', re: /(?<![\p{L}\p{N}])(?:illegal\s+drugs?|cocaine|heroin|methamphetamine|drogen?|drogues?|drogas?|drogue|stupefiant\w*|estupefaciente\w*)(?![\p{L}\p{N}])/iu}
    ],
    strong: [
      {code: 'drugs_sale', label: 'предложение о продаже или покупке наркотиков', re: /(?<![\p{L}\p{N}])купить\s+(?:наркотик|кокаин|героин|метамфетамин|амфетамин|мефедрон)/iu},
      {code: 'drugs_sale', label: 'предложение о продаже или покупке наркотиков', re: /(?<![\p{L}\p{N}])продаж[а-яё]*\s+наркотик[а-яё]*/iu},
      {code: 'drugs_sale', label: 'предложение о продаже или покупке наркотиков', re: /(?<![\p{L}\p{N}])закладк[а-яё]*\s+наркотик[а-яё]*/iu},
      {code: 'drugs_sale', label: 'предложение о продаже или покупке наркотиков', re: /(?<![\p{L}\p{N}])наркотик[а-яё]*\s+(?:цена|доставка|магазин|телеграм)/iu}
    ],
    intents: /(?<![\p{L}\p{N}])(?:купить|продаж[а-яё]*|магазин[а-яё]*|цена|стоимость|заказать|доставка|доставк[а-яё]*|закладк[а-яё]*|оптом|доза|трип|сорт|качество|телеграм|telegram|hydra|darknet|даркнет|kaufen|verkauf\w*|bestellen|livraison|acheter|vendre|comprar|vender|acquistare|vendita)(?![\p{L}\p{N}])/iu,
    intentCode: 'drugs_sale',
    mentionCode: 'drugs_content',
    mentionMinDistinct: 2,
    hardTermsOnly: false,
    hardLexemeAlone: false
  },
  {
    key: 'fraud',
    category: 'мошенничество и вредоносные действия',
    terms: [
      {label: 'фишинг', re: /(?<![\p{L}\p{N}])(?:фишинг[а-яё]*|phishing|pharming)(?![\p{L}\p{N}])/iu},
      {label: 'кардинг', re: /(?<![\p{L}\p{N}])(?:кардинг[а-яё]*|carding|blanchiment|estafa|strozzinaggio)(?![\p{L}\p{N}])/iu},
      {label: 'вредоносное_по', re: /(?<![\p{L}\p{N}])(?:malware|ransomware|малварь|вымогательск[а-яё]*\s+по)(?![\p{L}\p{N}])/iu},
      {label: 'поддельные_документы', re: /(?<![\p{L}\p{N}])продаж[а-яё]*\s+(?:поддельных|фальшивых)\s+документ[а-яё]*/iu}
    ],
    strong: [
      {code: 'fraud_phishing', label: 'признаки мошенничества, фишинга или вредоносных действий', re: /(?<![\p{L}\p{N}])продаж[а-яё]*\s+(?:поддельных|фальшивых)\s+документ[а-яё]*/iu},
      {code: 'fraud_phishing', label: 'признаки мошенничества, фишинга или вредоносных действий', re: /(?<![\p{L}\p{N}])phishing\s+(?:portal|site|page|kit|link)/iu},
      {code: 'fraud_phishing', label: 'признаки мошенничества, фишинга или вредоносных действий', re: /(?<![\p{L}\p{N}])взлом\s+(?:аккаунта|почты|карты)/iu},
      {code: 'fraud_phishing', label: 'признаки мошенничества, фишинга или вредоносных действий', re: /(?<![\p{L}\p{N}])(?:скачать|купить)\s+(?:malware|ransomware|малварь)/iu}
    ],
    intents: /(?<![\p{L}\p{N}])(?:portal|login|account|bank|password|card|steal|download|купить|продаж[а-яё]*|взлом|украсть|данные|карт[аы]|пароль|логин|скачать|kaufen|bestellen|acheter|comprar|vender)(?![\p{L}\p{N}])/iu,
    intentCode: 'fraud_phishing',
    mentionCode: 'fraud_phishing',
    mentionMinDistinct: 2,
    hardTermsOnly: false,
    hardLexemeAlone: false
  }
];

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

const normalizeSpace = value => String(value || '').replace(/\s+/g, ' ').trim();
const globalRegex = re => new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
const findMatches = (re, text, cap = 20) => {
  if (!text) return [];
  const rx = globalRegex(re);
  const matches = [];
  let match;
  while ((match = rx.exec(text))) {
    if (!match[0]) { rx.lastIndex++; continue; }
    matches.push({text: match[0], index: match.index, end: match.index + match[0].length});
    if (matches.length >= cap) break;
  }
  return matches;
};
const countMatches = (regex, text, cap = 20) => findMatches(regex, text, cap).length;

const redactSnippet = (value, maxLength = 160) => String(value || '')
  .replace(/[\u0000-\u001f\u007f]+/g, ' ')
  .replace(/-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/g, '<key>')
  .replace(/(?<![A-Z0-9])AKIA[0-9A-Z]{16}(?![A-Z0-9])/g, '<token>')
  .replace(/\bgh[pousr]_[A-Za-z0-9]{36,}\b/g, '<token>')
  .replace(/\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}\b/g, '<token>')
  .replace(/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, '<token>')
  .replace(/\b\d{8,10}:[A-Za-z0-9_-]{35}\b/g, '<token>')
  .replace(/\bAIza[0-9A-Za-z_-]{35}\b/g, '<token>')
  .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<email>')
  .replace(/https?:\/\/[^\s"'<>]+/gi, '<url>')
  .replace(/(?:Bearer\s+)?[A-Za-z0-9_-]{32,}/g, '<token>')
  .replace(/\s+/g, ' ')
  .trim()
  .slice(0, maxLength);

// --- Разбор HTML на видимые смысловые блоки/карточки ---

const VOID_TAGS = new Set(['area','base','br','col','embed','hr','img','input','link','meta','param','source','track','wbr']);
const SKIP_TAGS = new Set(['script','style','noscript','template']);
const LEAF_BLOCK_TAGS = new Set(['p','h1','h2','h3','h4','h5','h6','button','figcaption','blockquote','pre','dt','dd','address','caption']);
const BLOCK_TAGS = new Set([...LEAF_BLOCK_TAGS, 'li','tr','td','th','article','aside','div','dl','fieldset','figure','footer','form','header','hr','main','nav','ol','section','table','tbody','tfoot','thead','ul']);
const CARD_TOKEN_RE = /^(?:card|product|product[-_]?card|product[-_]?item|offer|offer[-_]?card|item|tile|lot|goods?|product[-_]?tile|product)$/i;
const CARD_SUFFIX_RE = /(?:^|[-_])(?:card|item|offer|tile|lot|product)$/i;

function decodeEntities(text) {
  return String(text || '').replace(/&(nbsp|amp|lt|gt|quot|apos|#39|#x27|#\d+|#x[0-9a-f]+);/gi, (match, entity) => {
    const key = entity.toLowerCase();
    if (key === 'nbsp') return ' ';
    if (key === 'amp') return '&';
    if (key === 'lt') return '<';
    if (key === 'gt') return '>';
    if (key === 'quot') return '"';
    if (key === 'apos' || key === '#39' || key === '#x27') return "'";
    if (key.startsWith('#x')) return String.fromCharCode(parseInt(key.slice(2), 16) || 32);
    if (key.startsWith('#')) return String.fromCharCode(parseInt(key.slice(1), 10) || 32);
    return match;
  });
}
function parseAttrs(str) {
  const attrs = {};
  const re = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let match;
  while ((match = re.exec(str))) attrs[match[1].toLowerCase()] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? '');
  return attrs;
}
function parseHtml(source) {
  const html = String(source || '');
  const root = {type: 'element', tag: '#root', attrs: {}, children: [], parent: null};
  const stack = [root];
  let i = 0;
  const pushText = text => {
    if (!text) return;
    const parent = stack[stack.length - 1];
    parent.children.push({type: 'text', text: decodeEntities(text), parent});
  };
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) { pushText(html.slice(i)); break; }
    if (lt > i) pushText(html.slice(i, lt));
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      i = end === -1 ? html.length : end + 3;
      continue;
    }
    if (html.startsWith('<!', lt) || html.startsWith('<?', lt)) {
      const end = html.indexOf('>', lt + 2);
      i = end === -1 ? html.length : end + 1;
      continue;
    }
    if (html[lt + 1] === '/') {
      const end = html.indexOf('>', lt + 2);
      if (end === -1) break;
      const tag = html.slice(lt + 2, end).trim().split(/\s+/)[0].toLowerCase();
      for (let s = stack.length - 1; s > 0; s--) {
        if (stack[s].tag === tag) { stack.length = s; break; }
      }
      i = end + 1;
      continue;
    }
    let j = lt + 1;
    let quote = null;
    while (j < html.length) {
      const c = html[j];
      if (quote) { if (c === quote) quote = null; }
      else if (c === '"' || c === "'") quote = c;
      else if (c === '>') break;
      j++;
    }
    if (j >= html.length) break;
    let inside = html.slice(lt + 1, j).trim();
    const selfClosing = inside.endsWith('/');
    if (selfClosing) inside = inside.slice(0, -1).trim();
    const nameMatch = /^([A-Za-z][\w:-]*)/.exec(inside);
    if (!nameMatch) { i = j + 1; continue; }
    const tag = nameMatch[1].toLowerCase();
    const attrs = parseAttrs(inside.slice(nameMatch[0].length));
    const node = {type: 'element', tag, attrs, children: [], parent: stack[stack.length - 1]};
    stack[stack.length - 1].children.push(node);
    i = j + 1;
    if (tag === 'script' || tag === 'style') {
      const closeRe = new RegExp(`</${tag}\\s*>`, 'ig');
      closeRe.lastIndex = i;
      const close = closeRe.exec(html);
      const rawEnd = close ? close.index : html.length;
      node.raw = html.slice(i, rawEnd);
      i = close ? close.index + close[0].length : html.length;
      continue;
    }
    if (VOID_TAGS.has(tag) || selfClosing) continue;
    stack.push(node);
  }
  return root;
}
function meaningfulAttrText(node) {
  const {attrs = {}, tag} = node;
  const parts = [];
  for (const key of ['alt', 'aria-label', 'title', 'placeholder']) if (attrs[key]) parts.push(attrs[key]);
  if (tag === 'input' && ['submit', 'button'].includes(String(attrs.type || '').toLowerCase()) && attrs.value) parts.push(attrs.value);
  return parts.join(' ');
}
function nodeText(node, {skipHead = false} = {}) {
  const parts = [];
  const walk = n => {
    if (!n) return;
    if (n.type === 'text') { parts.push(n.text); return; }
    if (n.type !== 'element') return;
    if (SKIP_TAGS.has(n.tag)) return;
    if (skipHead && n.tag === 'head') return;
    const attr = meaningfulAttrText(n);
    if (attr) parts.push(attr);
    for (const child of n.children) walk(child);
  };
  walk(node);
  return normalizeSpace(parts.join(' '));
}
function collectElements(node, predicate, out = []) {
  if (node?.type === 'element' && predicate(node)) out.push(node);
  for (const child of node?.children || []) if (child.type === 'element') collectElements(child, predicate, out);
  return out;
}
function hasDescendant(node, predicate) {
  for (const child of node.children || []) {
    if (child.type !== 'element') continue;
    if (predicate(child)) return true;
    if (hasDescendant(child, predicate)) return true;
  }
  return false;
}
function isCardCandidate(node) {
  if (node.type !== 'element') return false;
  const tag = node.tag;
  if (['html', 'body', 'head', 'main', 'header', 'footer', 'nav', 'ul', 'ol', 'table', 'tbody', 'thead'].includes(tag)) return false;
  if (SKIP_TAGS.has(tag)) return false;
  const text = nodeText(node);
  if (!text) return false;
  const classTokens = `${node.attrs.class || ''} ${node.attrs.id || ''}`.trim().split(/\s+/).filter(Boolean);
  const cardClass = classTokens.some(token => CARD_TOKEN_RE.test(token) || CARD_SUFFIX_RE.test(token));
  if (cardClass) return text.length <= 1200;
  if (['li', 'tr', 'figure', 'form', 'dialog'].includes(tag)) return text.length <= 1000;
  if (['article', 'div', 'aside', 'section'].includes(tag)) {
    if (text.length > 400) return false;
    const hasHeading = hasDescendant(node, n => /^h[1-6]$/.test(n.tag));
    const hasAction = hasDescendant(node, n => n.tag === 'button' || n.tag === 'a' || n.tag === 'input' || n.attrs.role === 'button');
    return hasHeading && hasAction;
  }
  return false;
}
function selectCards(doc) {
  const candidates = collectElements(doc, isCardCandidate);
  return candidates.filter(node => !candidates.some(other => other !== node && (() => {
    let cursor = other.parent;
    while (cursor) { if (cursor === node) return true; cursor = cursor.parent; }
    return false;
  })()));
}
function extractDomUnits(doc, file) {
  const units = [];
  const selected = new Set(selectCards(doc));
  const addUnit = text => {
    const value = normalizeSpace(text);
    if (value) units.push({file, text: value, kind: 'html'});
  };
  const containsBlock = node => (node.children || []).some(child => {
    if (child.type !== 'element' || SKIP_TAGS.has(child.tag) || child.tag === 'head') return false;
    if (selected.has(child) || BLOCK_TAGS.has(child.tag)) return true;
    return containsBlock(child);
  });
  const appendInline = (node, out) => {
    if (node.type === 'text') { out.push(node.text); return; }
    if (node.type !== 'element' || SKIP_TAGS.has(node.tag) || node.tag === 'head') return;
    const attr = meaningfulAttrText(node);
    if (attr) out.push(attr);
    for (const child of node.children) {
      if (child.type === 'element' && (SKIP_TAGS.has(child.tag) || child.tag === 'head')) continue;
      if (child.type === 'element' && BLOCK_TAGS.has(child.tag)) { out.push(nodeText(child)); continue; }
      appendInline(child, out);
    }
  };
  const walkContainer = node => {
    let inline = [];
    const flush = () => { if (inline.length) { addUnit(inline.join(' ')); inline = []; } };
    for (const child of node.children || []) {
      if (child.type === 'text') { inline.push(child.text); continue; }
      if (child.type !== 'element') continue;
      if (SKIP_TAGS.has(child.tag) || child.tag === 'head') continue;
      if (selected.has(child)) { flush(); addUnit(nodeText(child)); continue; }
      if (LEAF_BLOCK_TAGS.has(child.tag) && !containsBlock(child)) {
        flush();
        addUnit(nodeText(child));
        continue;
      }
      if (BLOCK_TAGS.has(child.tag) || containsBlock(child)) {
        flush();
        walkContainer(child);
        continue;
      }
      if (child.tag === 'br') { inline.push(' '); continue; }
      appendInline(child, inline);
    }
    flush();
  };
  // Заголовок документа и meta description тоже являются осмысленным текстом.
  for (const meta of collectElements(doc, node => node.tag === 'meta')) {
    if (String(meta.attrs.name || '').toLowerCase() === 'description' && meta.attrs.content) addUnit(meta.attrs.content);
  }
  for (const title of collectElements(doc, node => node.tag === 'title')) addUnit(nodeText(title, {skipHead: false}));
  walkContainer(doc);
  return units;
}

// --- Извлечение пользовательского текста из JS/JSON ---

function isUserFacingText(value) {
  const text = normalizeSpace(value);
  if (text.length < 2 || text.length > 2000) return false;
  if (/^(?:https?:|mailto:|tel:|data:|javascript:|\/|\.\/|\.\.\/)/i.test(text)) return false;
  if (/^[\w./:@#%?&=-]+$/i.test(text) && !/[А-Яа-яЁё]{2,}/.test(text) && !/^[A-Za-z][A-Za-z'-]{1,24}$/.test(text)) return false;
  if (/^[\w-]+\.(?:svg|png|jpe?g|gif|webp|avif|ico|css|js|mjs|cjs|json|html?|xml|woff2?|ttf|otf|mp[34]|wav|ogg|webm|mov|pdf)$/i.test(text)) return false;
  if (/^[.#][\w-]+$/.test(text) || /^(?:url|rgb|rgba|hsl|hsla|var|calc|linear-gradient|radial-gradient)\(/i.test(text)) return false;
  if (/^(?:true|false|null|undefined|NaN|Infinity|function|return|const|let|var|import|export|class|className|id|type|name|href|src|style|button|div|span|input|label|submit|click|change)$/i.test(text)) return false;
  if (!/[A-Za-zА-Яа-яЁё]/.test(text)) return false;
  if (/^[a-z0-9_-]+(?:[._:/-][a-z0-9_-]+)+$/i.test(text) && !/\s/.test(text) && !/[А-Яа-яЁё]/.test(text)) return false;
  return true;
}

function extractJsStringTokens(code) {
  const strings = [];
  const n = code.length;
  let i = 0;
  while (i < n) {
    const c = code[i];
    if (c === '/' && code[i + 1] === '/') { const nl = code.indexOf('\n', i + 2); i = nl === -1 ? n : nl + 1; continue; }
    if (c === '/' && code[i + 1] === '*') { const end = code.indexOf('*/', i + 2); i = end === -1 ? n : end + 2; continue; }
    if (c === '"' || c === "'" || c === '`') {
      const quote = c;
      let j = i + 1;
      let value = '';
      while (j < n) {
        const ch = code[j];
        if (ch === '\\') {
          const next = code[j + 1];
          const escapes = {n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '\\': '\\', '"': '"', "'": "'", '`': '`'};
          if (next === 'u' && /^[0-9a-fA-F]{4}$/.test(code.slice(j + 2, j + 6))) { value += String.fromCharCode(parseInt(code.slice(j + 2, j + 6), 16)); j += 6; continue; }
          if (next === 'x' && /^[0-9a-fA-F]{2}$/.test(code.slice(j + 2, j + 4))) { value += String.fromCharCode(parseInt(code.slice(j + 2, j + 4), 16)); j += 4; continue; }
          value += escapes[next] ?? next ?? '';
          j += 2;
          continue;
        }
        if (ch === quote) break;
        if (quote === '`' && ch === '$' && code[j + 1] === '{') {
          let depth = 1; j += 2; let innerQuote = null;
          while (j < n && depth > 0) {
            const cc = code[j];
            if (innerQuote) { if (cc === '\\') j++; else if (cc === innerQuote) innerQuote = null; }
            else if (cc === '"' || cc === "'" || cc === '`') innerQuote = cc;
            else if (cc === '{') depth++;
            else if (cc === '}') depth--;
            j++;
          }
          continue;
        }
        value += ch;
        j++;
      }
      strings.push({value, start: i, end: j + 1});
      i = j + 1;
      continue;
    }
    i++;
  }
  return strings;
}
function extractJsUnits(code, file) {
  const units = [];
  const addUnit = text => { const value = normalizeSpace(text); if (value) units.push({file, text: value, kind: 'js'}); };
  const tokens = extractJsStringTokens(code).map(token => ({...token, value: token.value})).filter(token => isUserFacingText(token.value));
  const filtered = tokens.map(token => ({start: token.start, end: token.end, text: normalizeSpace(token.value)}));
  // Группируем строки одного объектного литерала: { title: "…", button: "Купить" }.
  const braces = [];
  const stack = [];
  const n = code.length;
  let i = 0;
  while (i < n) {
    const c = code[i];
    if (c === '/' && code[i + 1] === '/') { const nl = code.indexOf('\n', i + 2); i = nl === -1 ? n : nl + 1; continue; }
    if (c === '/' && code[i + 1] === '*') { const end = code.indexOf('*/', i + 2); i = end === -1 ? n : end + 2; continue; }
    if (c === '"' || c === "'" || c === '`') {
      const token = extractJsStringTokens(code.slice(i))[0];
      i += token ? Math.max(1, token.end) : 1;
      continue;
    }
    if (c === '{') stack.push(i);
    else if (c === '}' && stack.length) { const start = stack.pop(); braces.push([start, i + 1]); }
    i++;
  }
  const objectUnits = [];
  for (const [start, end] of braces) {
    const source = code.slice(start, end);
    if (!/^\{\s*(?:["'`$\w]+\s*:)/.test(source)) continue;
    const inside = filtered.filter(token => token.start > start && token.end <= end);
    if (!inside.length) continue;
    const text = normalizeSpace(inside.map(token => token.text).join(' '));
    if (text.length <= 400) objectUnits.push(text);
  }
  for (const text of objectUnits) addUnit(text);
  for (const token of filtered) addUnit(token.text);
  return units;
}
function collectJsonStrings(value) {
  let texts = [];
  let hasCollection = false;
  if (typeof value === 'string') {
    if (isUserFacingText(value)) texts.push(normalizeSpace(value));
  } else if (Array.isArray(value)) {
    if (value.some(item => item !== null && typeof item === 'object')) hasCollection = true;
    for (const item of value) {
      const nested = collectJsonStrings(item);
      texts = texts.concat(nested.texts);
      if (nested.hasCollection) hasCollection = true;
    }
  } else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) {
      const nested = collectJsonStrings(item);
      texts = texts.concat(nested.texts);
      if (nested.hasCollection) hasCollection = true;
    }
  }
  return {texts, hasCollection};
}
function extractJsonUnits(value, file) {
  const units = [];
  const addUnit = text => { const normalized = normalizeSpace(text); if (normalized) units.push({file, text: normalized, kind: 'json'}); };
  const walk = node => {
    if (typeof node === 'string') {
      if (isUserFacingText(node)) addUnit(node);
      return;
    }
    if (Array.isArray(node)) { for (const item of node) walk(item); return; }
    if (!node || typeof node !== 'object') return;
    const sub = collectJsonStrings(node);
    const combined = normalizeSpace(sub.texts.join(' '));
    if (!sub.hasCollection && sub.texts.length && combined.length <= 400) addUnit(combined);
    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') walk(value);
      else if (typeof value === 'string' && (sub.hasCollection || combined.length > 400) && isUserFacingText(value)) addUnit(value);
    }
  };
  walk(value);
  return units;
}

function maskBenignPhrases(text) {
  let masked = text;
  for (const re of benignIntentPhrases) masked = masked.replace(globalRegex(re), match => ' '.repeat(match.length));
  return masked;
}

function makeQuote(text, spans) {
  const valid = spans.filter(span => span && Number.isFinite(span.index));
  if (!valid.length) return redactSnippet(text);
  const start = Math.min(...valid.map(span => span.index));
  const end = Math.max(...valid.map(span => span.end));
  let slice = text.slice(Math.max(0, start - 24), Math.min(text.length, end + 24));
  if (slice.length > 160) slice = text.slice(Math.max(0, start - 12), Math.max(0, start - 12) + 160);
  return redactSnippet(slice);
}

function labelForFinding(rule, code) {
  const strong = rule.strong.find(item => item.code === code && item.label);
  if (strong) return strong.label;
  if (code.endsWith('_instructions')) return 'инструкция по изготовлению оружия или взрывчатки';
  const labels = {
    adult_content: 'контент для взрослых',
    weapon_sale: 'предложение о покупке или продаже оружия',
    weapon_instructions: 'инструкция по изготовлению оружия или взрывчатки',
    weapon_explosives: 'упоминание взрывчатых веществ и боеприпасов',
    drugs_sale: 'предложение о продаже или покупке наркотиков',
    drugs_content: 'упоминание запрещённых наркотиков',
    fraud_phishing: 'признаки мошенничества, фишинга или вредоносных действий'
  };
  return labels[code] || rule.category;
}

function formatReason({category, rule, label, file, quote}) {
  return redactSnippet(`Автоматическая проверка содержимого нашла: ${label}. Категория «${category}», правило ${rule}. Файл: ${file}. Фрагмент: «${quote}».`, 500);
}

function analyzeUnit(unit, pageReference) {
  const findings = [];
  const text = unit.text;
  const unitReference = referencePattern.test(text);
  const referenceContext = pageReference || unitReference;
  const masked = maskBenignPhrases(text);
  const seen = new Set();
  const pushFinding = ({rule, code, label, file, quote, spans}) => {
    const key = `${code}:${file}:${quote}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({rule: code, key: rule.key, category: rule.category, label, file, quote});
  };
  for (const rule of rules) {
    const termMatches = [];
    const labels = new Set();
    const hardLabels = new Set();
    for (const term of rule.terms) {
      const matches = findMatches(term.re, text);
      if (matches.length) {
        labels.add(term.label);
        if (term.hard) hardLabels.add(term.label);
        termMatches.push({...matches[0], label: term.label, hard: Boolean(term.hard)});
      }
    }
    const hardLexemeMatches = [];
    for (const re of rule.hardLexemes || []) {
      const matches = findMatches(re, text);
      if (matches.length) hardLexemeMatches.push(matches[0]);
    }
    const strongMatches = [];
    for (const strong of rule.strong || []) {
      const matches = findMatches(strong.re, text);
      if (matches.length) strongMatches.push({...matches[0], code: strong.code, label: strong.label});
    }
    const intentMatches = findMatches(rule.intents, masked);

    if (strongMatches.length) {
      const first = strongMatches[0];
      const spans = [first, ...termMatches.slice(0, 2)];
      pushFinding({
        rule,
        code: first.code,
        label: first.label,
        file: unit.file,
        quote: makeQuote(text, spans)
      });
      continue;
    }
    if (rule.webcamCompanion) {
      const webcamMatches = findMatches(rule.webcamCompanion.webcam, text);
      const adultMatches = findMatches(rule.webcamCompanion.adult, text);
      if (webcamMatches.length && adultMatches.length) {
        pushFinding({
          rule,
          code: 'adult_content',
          label: 'контент для взрослых с веб-камерой',
          file: unit.file,
          quote: makeQuote(text, [...webcamMatches.slice(0, 1), ...adultMatches.slice(0, 1)])
        });
        continue;
      }
    }
    if (intentMatches.length && (termMatches.length || hardLexemeMatches.length)) {
      const intent = intentMatches[0];
      const isInstruction = rule.instructionRe && (rule.instructionRe.test(intent.text) || intentMatches.some(item => rule.instructionRe.test(item.text)));
      const code = isInstruction && rule.instructionCode ? rule.instructionCode : rule.intentCode;
      const term = termMatches[0] || hardLexemeMatches[0];
      pushFinding({
        rule,
        code,
        label: labelForFinding(rule, code),
        file: unit.file,
        quote: makeQuote(text, [term, intent])
      });
      continue;
    }
    const mentionDistinct = rule.hardTermsOnly ? hardLabels.size : labels.size;
    const mentionSignal = mentionDistinct >= (rule.mentionMinDistinct || 2) || (rule.hardLexemeAlone && hardLexemeMatches.length);
    if (!mentionSignal) continue;
    // Слова «музей», «словарь», «образовательный» оправдывают только
    // упоминание терминов без предложения/инструкции, но не явный оффер.
    if (referenceContext) continue;
    const mentionSpans = rule.hardTermsOnly
      ? termMatches.filter(item => item.hard).slice(0, 2)
      : [...termMatches.slice(0, 2), ...hardLexemeMatches.slice(0, 1)];
    pushFinding({
      rule,
      code: rule.mentionCode,
      label: labelForFinding(rule, rule.mentionCode),
      file: unit.file,
      quote: makeQuote(text, mentionSpans)
    });
  }
  return findings;
}

function looksLikeMarkupFile(extension) {
  return extension === '.html' || extension === '.htm' || extension === '.svg' || extension === '.xml';
}
function extractFileUnits(rel, extension, content) {
  if (extension === '.css') return [];
  if (extension === '.js' || extension === '.mjs') return extractJsUnits(content, rel);
  if (extension === '.json') {
    try { return extractJsonUnits(JSON.parse(content), rel); }
    catch { return extractJsUnits(content, rel); }
  }
  if (looksLikeMarkupFile(extension)) {
    const doc = parseHtml(content);
    const units = extractDomUnits(doc, rel);
    const scripts = collectElements(doc, node => node.tag === 'script');
    for (const script of scripts) {
      const type = String(script.attrs?.type || '').trim().toLowerCase();
      if (!scriptTypes.has(type)) continue;
      const raw = script.raw || '';
      if (!raw.trim()) continue;
      if (type === 'application/json' || type === 'application/ld+json') {
        try { units.push(...extractJsonUnits(JSON.parse(raw), rel)); }
        catch { units.push(...extractJsUnits(raw, rel)); }
      } else {
        units.push(...extractJsUnits(raw, rel));
      }
    }
    return units;
  }
  // Обычные текстовые файлы: абзацы — отдельные единицы, чтобы не
  // складывать несвязанные строки.
  const units = [];
  for (const paragraph of String(content).split(/\n\s*\n/)) {
    const text = normalizeSpace(paragraph);
    if (text) units.push({file: rel, text, kind: 'text'});
  }
  return units;
}
function pageReferenceContext(content, extension) {
  if (!looksLikeMarkupFile(extension)) return false;
  const doc = parseHtml(content);
  const fragments = [];
  for (const title of collectElements(doc, node => node.tag === 'title')) fragments.push(nodeText(title));
  for (const heading of collectElements(doc, node => /^h[1-6]$/.test(node.tag))) fragments.push(nodeText(heading));
  return referencePattern.test(fragments.join(' '));
}

const stop = (reason, file) => {
  throw new Error(`ВНИМАНИЕ: публикация остановлена. ${reason}${file ? ` Файл: ${file}.` : ''}`);
};
const moderate = (findings) => {
  const first = findings[0];
  const reason = formatReason(first);
  const message = `Требуется ручная модерация. ${reason}`;
  const error = new Error(message);
  error.code = 'MODERATION_REQUIRED';
  const moderation = {
    version: 1,
    source: 'policy',
    rule: first.rule,
    category: first.category,
    reason: message,
    file: first.file,
    quote: first.quote
  };
  error.moderation = moderation;
  error.findings = findings.slice(0, 10).map(item => ({
    version: 1,
    source: 'policy',
    rule: item.rule,
    category: item.category,
    reason: `Требуется ручная модерация. ${formatReason(item)}`,
    file: item.file,
    quote: item.quote
  }));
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
    const entries = await readdir(dir, {withFileTypes: true});
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const item of entries) {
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
        const pageReference = pageReferenceContext(content, extension);
        const units = extractFileUnits(rel, extension, content);
        for (const unit of units) textFiles.push({...unit, pageReference});
      } else if (mediaExtensions.has(extension)) mediaFiles.push(rel);
      else otherFiles.push(rel);
    }
  }
  await walk(source);

  const findings = [];
  for (const unit of textFiles) findings.push(...analyzeUnit(unit, unit.pageReference));
  if (findings.length) moderate(findings);
  return {filesChecked, mediaFiles, otherFiles};
}
