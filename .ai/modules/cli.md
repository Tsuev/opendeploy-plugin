# Модуль: cli

## Назначение

Локальный CLI плагина, который выполняет подключение агента к OpenDeploy и публикацию статических сайтов: проверка сборки/контента, SEO/метаданные, упаковка ZIP, загрузка на API, скриншот превью и диагностика.

## Файлы и точки входа

- `client/bin/opendeploy.mjs` — entrypoint (bin `opendeploy-agent`, `#!/usr/bin/env node`); разбирает `process.argv`, команды:
  - `login` — device flow (`readPending/writePending/clearPending/saveCredential`, `buildConnectLink`, `attributionPayload`, `detectAgentIdentity`), вывод ссылки и ожидание подтверждения.
  - `projects` / `account` / `domains` — `GET /v1/agent/projects|account|domains`.
  - `check <name>` — `GET /v1/agent/subdomains/check`.
  - `validate-metadata <file>` — `normalizeMetadata` (через `project-metadata.mjs`).
  - `review <buildDir>` — `zipDirectory`/размеры (`sizeReport`), `reviewSiteContent`, `fetchLimits`; выводит статус/проблемы/лимиты (`limits_checked`).
  - `create "<name>"` + `--metadata` — `POST /v1/agent/projects`.
  - `deploy <projectId> <subdomain> <buildDir> --content-reviewed` + опции `--metadata`, `--preview`, `--manual-review`, `--manual-review-reason <текст>` — проверка, упаковка ZIP, потоковая загрузка `POST /v1/agent/projects/:id/deploy` (`call`, `fetchLimits`, `parseArgs`), таймаут `OPENDEPLOY_DEPLOY_TIMEOUT_MS` (10 мин). При автопроверке передаёт `manual_review_details` (source=policy, rule/category/reason/file/quote) и `manual_review_reason`; явная отправка — source=agent.
- `client/bin/content-policy.mjs` — `reviewSiteContent` (см. `.ai/integrations.md`): секреты, тампер плашки, лимиты/файлы; контентная проверка по видимым блокам/карточкам и JS/JSON-строкам, правила с кодами (`weapon_sale`, `weapon_instructions`, `weapon_explosives`, `adult_content`, `drugs_sale`, `drugs_content`, `fraud_phishing`), `error.moderation` с файлом и цитатой.
- `client/bin/preview.mjs` — `capturePreview`: поиск локального Chrome/Chromium/Edge, headless-скриншот 1200×1200, запуск локального статического сервера.
- `client/bin/project-metadata.mjs` — `normalizeMetadata`: категория (фиксированный список), теги (≤10), описание (≤280 символов), обрезка/нормализация.
- `client/vendor/` — vendored `yazl` (ZIP) и `buffer-crc32` (не индексируется).

## Состояние и конфигурация

- `OPENDEPLOY_API` — базовый URL (по умолчанию `https://app.opendeploy.ru`); `OPENDEPLOY_DEPLOY_TIMEOUT_MS`; `OPENDEPLOY_AGENT_NAME`/UTM-переменные.
- Файлы в `~/.opendeploy/` (права 600): `<apiHash>.json` — токен/аккаунт; `pending-<apiHash>.json` — device-код; `diagnostics-<apiHash>.json` — очередь обезличенных ошибок.
- Внешние API: см. `.ai/integrations.md`.

## Бизнес-правила и ограничения

- `deploy` требует `--content-reviewed`; без него — ошибка (защита от непроверенной публикации).
- Лимиты (ZIP/файл/файлы/сборка/хранилище) проверяются локально до отправки по значениям из `GET /v1/agent/limits`; при превышении — понятная ошибка с фактическими цифрами/рекомендацией, без обхода.
- ZIP: только статическая сборка с `index.html` в корне; запрещены скрытые файлы, симлинки, пути выхода; лимиты по умолчанию — см. `DEFAULT_LIMITS` в `opendeploy.mjs` (сверять с сервером).
- При `review` → `requires_moderation` или срабатывании политики во время `deploy` клиент автоматически ставит `manual_review=true` и передаёт структурированное основание (скрытая публикация `pending_moderation`), не блокируя пользователя навсегда; при секретах/тампере плашки — остановка. Явная отправка агентом с основанием — `--manual-review --manual-review-reason`.
- Токены/пароли/email/UUID/URL/пути не попадают в диагностику (`diagnosticMessage`); запросы к API только HTTPS (кроме localhost); при сетевых ошибках — ретраи/очередь диагностики при следующем запуске.
- Никаких паролей/кодов из письма в чате; подключение только через ссылку `/connect`.

## Где искать код для изменений

- Новые команды/флаги/HTTP-вызовы → `client/bin/opendeploy.mjs` (блок `if (command === ...)` и `parseArgs`).
- Правила контент-политики/плашки/секретов → `content-policy.mjs`.
- Превью/браузер → `preview.mjs`; метаданные → `project-metadata.mjs` (синхронно с серверной схемой `opendeploy-app/backend/src/project-metadata.js`).
- Тексты/сценарий для агента → `skills/opendeploy/SKILL.md` и `references/agent-client.md`.

## Тесты

См. `.ai/modules/tests.md` (`client/test/cli.test.mjs`, `content-policy.test.mjs`, `preview.test.mjs`, `project-metadata.test.mjs`).
