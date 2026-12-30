# Внешние интеграции

## OpenDeploy API

Базовый URL: `OPENDEPLOY_API` (по умолчанию `https://app.opendeploy.ru`), проверка схемы (https; http только localhost/127.0.0.1). Авторизация агента — `Authorization: Bearer <token>` из `~/.opendeploy/<hash>.json`.

Используемые endpoint'ы (`opendeploy-app`):

| Метод и путь | Назначение |
| --- | --- |
| `POST /v1/auth/device` | Начать device flow (client_name, device_hash) |
| `POST /v1/auth/device/token` | Обменять подтверждённый код на токен |
| `GET /v1/agent/projects` | Список проектов аккаунта |
| `GET /v1/agent/account` | Тариф/аккаунт/лимиты |
| `GET /v1/agent/domains` | Домены аккаунта |
| `GET /v1/agent/limits` | Актуальные лимиты (с `project_id`) |
| `GET /v1/agent/subdomains/check?name=` | Проверка поддомена |
| `POST /v1/agent/projects` | Создать проект (name + metadata) |
| `POST /v1/agent/projects/:id/deploy` | Multipart-деплой ZIP (+ `preview`, `metadata`, `manual_review`, `manual_review_reason`, `manual_review_details`) |
| `POST /v1/agent/diagnostics` | Обезличенная диагностика CLI (до 20 событий) |

Контракт и лимиты принадлежат серверу (`opendeploy-app`), плагин получает их динамически из ответов; при кодах `PLAN_*`, `FREE_*`, `SITE_*`, `DOMAIN_REQUIRES_PAID_PLAN`, `INSUFFICIENT_SERVER_STORAGE` агент показывает пользователю фактические цифры и ссылку `upgrade`.

## Локальные инструменты

- **Браузер (Chrome/Chromium/Edge)** — `preview.mjs` запускает headless-браузер для скриншота 1200×1200; при отсутствии браузера публикация продолжается без превью. Можно передать готовый `--preview <file>` (PNG/JPEG/WebP до 5 МБ).
- **Файловая система** — чтение проекта/сборки, упаковка ZIP, локальные файлы состояния в `~/.opendeploy/`.
- **Node.js** — единственная обязательная среда выполнения (≥22.13), без установки зависимостей.

## Контент-политика и модерация

- Локальная проверка (`content-policy.mjs`) ищет секреты, попытки тампера плашки `opendeploy-free-badge`, признаки запрещённого контента с учётом смысла и контекста; результат — остановка (секреты/тампер/лимиты), `MODERATION_REQUIRED` с `moderation` (`source`, `rule`, `category`, `reason`, `file`, `quote`) или `ok`.
- Проверка оценивает видимый текст HTML, заголовки, осмысленные подписи, связанные элементы одной карточки/блока и пользовательские строки JS/JSON; CSS, имена файлов, пути, классы и технические идентификаторы не считаются текстом. Сигналы из разных карточек/страниц/подвала не суммируются; слова «музей», «образовательный», «словарь» оправдывают только упоминание без оффера/инструкции.
- При сигнале клиент передаёт `manual_review=true`, `manual_review_reason` и `manual_review_details` (тот же `moderation`), сервер публикует сайт скрыто (`hidden=true`, `pending_moderation`), сохраняет основание у версии публикации и уведомляет администратора; статус и основание видны в кабинете `https://app.opendeploy.ru/` (или `/?project=<ID>`) и в админке. Явная отправка агентом: `--manual-review --manual-review-reason "..."` (`source=agent`).

## Внешние ссылки

- Ссылка подключения `/connect` формируется из `verification_uri` ответа device flow + `code` + UTM (`utm_source`, `utm_medium=plugin`, `utm_campaign=connect`, `utm_content`) для атрибуции источника агента (определение ChatGPT/Claude/Codex/Cursor/OpenCode/Gravity).
- Кабинет/оплата/домены — ссылки из ответов API (`upgrade.url`), не хардкодить.

## Ограничения

- Плагин не отправляет исходники сайта во внешние сервисы, кроме OpenDeploy API при явном подтверждении пользователя.
- Секреты/токены не пишутся в логи/диагностику/чат; диагностика обезличивается.
- Не автоматизировать обход CAPTCHA/лимитов площадок; не обещать индексацию/сроки.
