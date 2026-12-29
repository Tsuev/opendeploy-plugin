# Инфраструктура и поставка

## Репозиторий и распространение

- GitHub-репозиторий `Tsuev/opendeploy-plugin` (ветка `main`) — одновременно маркетплейс-источник для Codex/ChatGPT desktop, Claude Code и локальная папка скилла для OpenCode.
- Манифесты: `plugin.json` (Codex, `extensions.com.openai`), `.claude-plugin/plugin.json` и `.claude-plugin/marketplace.json`, `.agents/plugins/marketplace.json`.
- Плагин не требует сервера/сборки: пользователь подключает репозиторий или папку `skills/`; CLI запускается Node 22+ из `client/bin/opendeploy.mjs`.

## CI/CD (`.github/workflows/ci.yml`)

- Триггеры: push, pull_request.
- Шаги: checkout, Node 22, `npm test --prefix client`, `python3 docs/scripts/build-submission-zip.py`, upload artifact `opendeploy-plugin-submission` (`dist/*.zip`).
- Секретов/деплоя на сервер нет; релиз — обновление версии в манифестах и отправка/публикация архива при необходимости.

## Сборка submission ZIP

```bash
python3 docs/scripts/build-submission-zip.py
# → dist/opendeploy-<version>.zip
```
Скрипт проверяет наличие всех файлов из списка `FILES` (без симлинков), собирает ZIP с относительными путями `ROOT`. При добавлении нового обязательного файла (CLI/скилл/vendor) обновить `FILES` и версию в `plugin.json`.

## Локальная среда и состояние

- Локальное состояние CLI: `~/.opendeploy/` — `<apiHash>.json` (токен), `pending-<apiHash>.json` (device flow), `diagnostics-<apiHash>.json` (очередь диагностики); права 600.
- API по умолчанию `https://app.opendeploy.ru`, переопределяется `OPENDEPLOY_API` (только https, http — только localhost).
- Для скриншота требуется локальный Chrome/Chromium/Edge; при отсутствии сайт публикуется без превью.
- `dist/` — генерируемый артефакт (в `.gitignore`), `client/vendor/` — коммитится.

## Ограничения

- Не добавлять постоянно работающие процессы и серверные компоненты.
- Не хранить секреты/токены в репозитории; не включать в ZIP лишние файлы/логи.
- Не менять публичные контракты API без согласования с `opendeploy-app`; версия плагина должна соответствовать манифестам.
