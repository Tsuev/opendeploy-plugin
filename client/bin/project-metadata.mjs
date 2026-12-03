// Keep this contract aligned with the API OpenAPI specification and plugin client.
export const PROJECT_CATEGORIES = ['landing', 'corporate', 'portfolio', 'blog', 'documentation', 'ecommerce', 'web_app', 'education', 'other'];

export const MAX_DESCRIPTION = 280;

/** A short plain-text paragraph; the agent writes it as one factual sentence. */
export function normalizeDescription(value) {
  if (value === null) return null;
  if (typeof value !== 'string') throw Object.assign(new Error('Описание должно быть строкой или null.'), { code: 'INVALID_DESCRIPTION' });
  const text = value.replace(/\s+/g, ' ').trim();
  if (Array.from(text).length > MAX_DESCRIPTION || /[\p{Cc}\p{Cf}]/u.test(text)) {
    throw Object.assign(new Error(`Описание должно быть не длиннее ${MAX_DESCRIPTION} символов, без управляющих символов.`), { code: 'INVALID_DESCRIPTION' });
  }
  return text || null;
}

/** Validate a partial update. Omitted fields preserve their current values. */
export function normalizeMetadata(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Метаданные должны быть объектом.');
  const result = {};
  if (Object.hasOwn(input, 'description')) result.description = normalizeDescription(input.description);
  if (Object.hasOwn(input, 'category')) {
    if (input.category !== null && !PROJECT_CATEGORIES.includes(input.category)) throw new Error('Неизвестная категория проекта.');
    result.category = input.category;
  }
  if (Object.hasOwn(input, 'tags')) {
    if (!Array.isArray(input.tags) || input.tags.length > 10) throw new Error('Укажите массив не более чем из 10 тегов.');
    result.tags = [...new Set(input.tags.map(value => {
      if (typeof value !== 'string' || /[\p{Cc}\p{Cf}]/u.test(value)) throw new Error('Теги должны быть строками без управляющих символов.');
      const tag = value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
      if (!tag || Array.from(tag).length > 32 || /[<>]/.test(tag)) throw new Error('Длина тега должна быть от 1 до 32 символов, без HTML.');
      return tag;
    }))];
  }
  return result;
}
