# Модуль: tests

## Назначение

Автотесты CLI и вспомогательных модулей плагина (`node --test`, без внешних тестовых фреймворков и сети).

## Файлы и запуск

- `client/test/cli.test.mjs` — сценарии CLI (аргументы, ошибки, проверка команд/лимитов; см. тест).
- `client/test/content-policy.test.mjs` — контекстная проверка контента, границы слов, ложные срабатывания, секреты, тампер плашки, статусы `ok`/`requires_moderation`/`blocked`.
- `client/test/preview.test.mjs` — логика превью/скриншота и fallback при отсутствии браузера.
- `client/test/project-metadata.test.mjs` — нормализация категории/тегов/описания (лимиты 280 символов, ≤10 тегов, допустимые категории, очистка).
- Запуск: `npm test --prefix client` (из корня плагина) или `cd client && npm test` (`node --test test/*.test.mjs`).
- CI: `.github/workflows/ci.yml` запускает `npm test --prefix client` перед сборкой submission ZIP.

## Правила

- Тесты не должны обращаться к реальному API/интернету/локальному браузеру без необходимости; внешние вызовы мокать/подменять (см. существующие тесты).
- При изменении CLI/контент-политики/метаданных обновлять/добавлять тесты; проверять кроссплатформенность (Windows/macOS/Linux — пути, отсутствие браузера).
- Не удалять тесты безопасности (секреты, тампер плашки, path traversal в ZIP).
- Быстрая проверка синтаксиса: `node --check client/bin/*.mjs`.

## Где искать код для изменений

- Тесты по модулям: `cli.test.mjs` ↔ `opendeploy.mjs`; `content-policy.test.mjs` ↔ `content-policy.mjs`; `preview.test.mjs` ↔ `preview.mjs`; `project-metadata.test.mjs` ↔ `project-metadata.mjs`.
- При добавлении новой команды/флага — тест в `cli.test.mjs`; при изменении категорий/тегов/описания — тест в `project-metadata.test.mjs` и синхронизация с серверным `opendeploy-app`.
