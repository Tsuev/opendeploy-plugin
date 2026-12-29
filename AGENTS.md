# AGENTS.md — OpenDeploy Plugin

Плагин для ИИ-агентов (Codex/ChatGPT, Claude Code, OpenCode): скилл-инструкции и CLI без локальных зависимостей (vendored `yazl`/`buffer-crc32`) для проверки и публикации статических сайтов через OpenDeploy API (`https://app.opendeploy.ru`).

## Стек и команды

- CLI: Node.js ≥22.13, ESM, `client/bin/opendeploy.mjs` (bin `opendeploy-agent`), хелперы `content-policy.mjs`, `preview.mjs`, `project-metadata.mjs`; vendor в `client/vendor/`.
- Скилл: `skills/opendeploy/SKILL.md` + `references/agent-client.md`, `project-metadata.md`; манифесты `plugin.json`, `.claude-plugin/*`, `.agents/plugins/marketplace.json`.
- Сборка/CI: `python3 docs/scripts/build-submission-zip.py` → `dist/opendeploy-<version>.zip`; CI `.github/workflows/ci.yml` (тесты + архив).
- Тесты: `npm test --prefix client` (`node --test test/*.test.mjs`).
- Контекст-индекс: `npm run ai:index`, `ai:update`, `ai:search "<q>"`, `ai:deps <module|file>`, `ai:refs <symbol>`, `ai:map`, `ai:validate`.

## Карта модулей

| Модуль | Документ | Ключевые файлы |
| --- | --- | --- |
| CLI | `.ai/modules/cli.md` | `client/bin/opendeploy.mjs`, `content-policy.mjs`, `preview.mjs`, `project-metadata.mjs` |
| Тесты | `.ai/modules/tests.md` | `client/test/*.test.mjs` |
| Упаковка и CI | `.ai/modules/packaging.md` | `docs/scripts/build-submission-zip.py`, `.github/workflows/ci.yml` |
| Скилл для агентов | `skills/opendeploy/SKILL.md` | инструкции UX/публикации, references |

Обзор: `.ai/architecture.md`; интеграции/API: `.ai/integrations.md`; инфраструктура: `.ai/infrastructure.md`; соглашения: `.ai/conventions.md`; решения: `.ai/decisions.md`. Установка/пользовательское описание — `README.md`.

## Правила работы с контекстом

1. Сначала определи модуль (CLI / скилл / упаковка) и открой только его документ.
2. Не сканируй репозиторий целиком; используй `npm run ai:search`, `ai:refs`, `ai:deps`.
3. Не загружай целиком `client/vendor/`, `dist/`, lock-файлы и медиа без необходимости.
4. Большие файлы (`SKILL.md`, `opendeploy.mjs`) читай по структуре/нужным участкам; не перечитывай неизменённые файлы в сессии.
5. Проверяй свои изменения через `git diff`; при расхождении документации и кода источник истины — код.
6. Ограничивай вывод команд; расширяй область поиска постепенно.
7. Экономия токенов не должна снижать качество проверки и тестирования.

## Актуализация

- После изменения команд CLI, правил контента/лимитов, формата метаданных, манифестов или упаковки обновляй затронутые `.ai/`/`.ai/modules/` и при необходимости `SKILL.md`/`README.md`.
- Технические решения — в `.ai/decisions.md` (контекст, решение, ограничения, альтернативы, последствия), без changelog.
- После задачи: `npm run ai:update && npm run ai:validate`; полный `npm run ai:index` при повреждении индекса/смене формата.
- Документацию хранить в Git; `.ai/index/`, `dist/`, `node_modules/` не коммитить; секреты/токены не индексировать и не писать в репозиторий.
- Не добавлять production-зависимости (vendor обязателен); не менять контракт API/лимиты без синхронизации с `opendeploy-app`; существующую бизнес-логику не менять без явной задачи.
