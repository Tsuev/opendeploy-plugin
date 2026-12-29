# Архитектура opendeploy-plugin

## Назначение

Канонический плагин OpenDeploy для ИИ-агентов: обучает агента сценарию публикации статического сайта (подключение аккаунта, выбор поддомена, SEO-проверка, проверка контента, подтверждение, деплой) и даёт локальный CLI, который выполняет запросы к OpenDeploy API.

## Состав

- **Скилл** `skills/opendeploy/SKILL.md` — пошаговый сценарий для агента, обязательные проверки и ограничения (контент, плашка Free, тарифы только из API, подтверждение пользователя, никаких паролей в чате). `references/agent-client.md` — команды/флаги CLI; `references/project-metadata.md` — схема категория/теги/описание.
- **CLI** `client/bin/opendeploy.mjs` — Node ESM скрипт (запускается как `opendeploy-agent` или через `node`), команды: `login`, `projects`, `domains`, `account`, `check`, `create`, `review`, `deploy`, `validate-metadata`. Вспомогательные модули:
  - `project-metadata.mjs` — `normalizeMetadata` (категория из фиксированного списка, ≤10 тегов, описание ≤280 символов).
  - `content-policy.mjs` — `reviewSiteContent`: проверка текста/имён файлов по контент-политике (контекст, границы слов), поиск секретов и попыток скрыть плашку (`opendeploy-free-badge`), возвращает статус `ok`/`requires_moderation`/`blocked`.
  - `preview.mjs` — `capturePreview`: локальный Chrome/Chromium/Edge делают квадратный скриншот 1200×1200 главной страницы; при отсутствии браузера — предупреждение без остановки.
  - `client/vendor/` — вендоренные `yazl` и `buffer-crc32` (без `npm install`).
- **Манифесты**: `plugin.json` (Codex/ChatGPT-плагин, интерфейс, версия), `.claude-plugin/plugin.json` + `marketplace.json`, `.agents/plugins/marketplace.json`.
- **Упаковка**: `docs/scripts/build-submission-zip.py` собирает `dist/opendeploy-<version>.zip` из списка файлов; CI `.github/workflows/ci.yml`.

## Поток публикации

1. `login` → device flow: CLI получает код, выводит ссылку на `/connect` (с UTM-атрибуцией), ждёт подтверждения, сохраняет токен в `~/.opendeploy/<hash>.json` (права 600).
2. Агент проверяет проект/сборку, проводит SEO-проверку, предлагает поддомен, формирует метаданные.
3. `review <buildDir>` — проверка контента/секретов/плашки и (если доступно) лимитов (`GET /v1/agent/limits`).
4. `deploy <projectId> <subdomain> <buildDir> --content-reviewed [--metadata ...] [--preview ...]` — валидация, ZIP, потоковая загрузка multipart на `/v1/agent/projects/:id/deploy` (таймаут 10 мин, `OPENDEPLOY_DEPLOY_TIMEOUT_MS`), автоматический `manual_review=true` при `requires_moderation`.
5. Ошибки сети/диагностика обезличиваются и складываются в `~/.opendeploy/diagnostics-*.json`, отправляются на `/v1/agent/diagnostics` при следующем успешном запуске. Токены/пароли не логируются и не запрашиваются в чате.

## Границы

- Плагин не имеет собственного сервера/БД; всё состояние — локальные файлы `~/.opendeploy/` и API OpenDeploy (`https://app.opendeploy.ru`, для тестов допустим localhost).
- Лимиты, цены, тарифы, сроки приходят только из API; в `SKILL.md` намеренно нет статических цен/лимитов.
- Локальная контент-проверка — дополнительный барьер; при сигнале публикация не блокируется навсегда, а уходит на ручную модерацию (`pending_moderation`, `hidden=true`).
- `client/` — часть плагина; отдельный серверный `opendeploy-app/client` — старый вариант CLI (не путать).

## Документация

`README.md` (установка Codex/Claude Code/OpenCode, пользовательский сценарий), `skills/opendeploy/SKILL.md` (канон поведения агента), `.ai/modules/cli.md`, `.ai/modules/tests.md`, `.ai/modules/packaging.md`, `.ai/integrations.md`.
