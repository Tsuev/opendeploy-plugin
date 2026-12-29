# Модуль: packaging

## Назначение

Сборка self-contained submission ZIP для OpenAI Platform / маркетплейсов и CI-проверка репозитория.

## Файлы

- `docs/scripts/build-submission-zip.py` — Python 3 скрипт: читает версию из `plugin.json`, проверяет наличие всех файлов из списка `FILES` (запрет симлинков/отсутствующих), собирает `dist/opendeploy-<version>.zip` с относительными путями (ZIP_DEFLATED). Включает: `plugin.json`, `README.md`, логотип, SVG-схемы, `SKILL.md` и references, `client/bin/*.mjs`, `project-metadata`, `client/package*.json`, `client/vendor/*`.
- `.github/workflows/ci.yml` — CI на push/PR: checkout, Node 22, `npm test --prefix client`, сборка ZIP, upload artifact `opendeploy-plugin-submission`.
- Манифесты `plugin.json`, `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `.agents/plugins/marketplace.json` — описывают плагин/маркетплейс и версию (должны совпадать).

## Правила и ограничения

- При добавлении нового файла, нужного плагину в поставке (CLI/скилл/vendor), обязательно добавить его в `FILES` и синхронизировать версию в манифестах (`plugin.json`, `.claude-plugin/plugin.json`, при необходимости `client/package.json`).
- Не включать в ZIP: `node_modules`, `dist`, `.git`, `.ai`, тесты, скриншоты, секреты/`.env`.
- Скрипт должен оставаться без сторонних Python-зависимостей (только stdlib) и работать на CI (ubuntu-latest, Python 3).
- CI не деплоит на серверы; не добавлять секреты/деплой без необходимости.

## Где искать код для изменений

- Состав поставки/формат ZIP → `docs/scripts/build-submission-zip.py` (`FILES`, `OUTPUT`).
- Версия/описание/интерфейс плагина → `plugin.json`, `.claude-plugin/plugin.json`.
- Шаги CI → `.github/workflows/ci.yml`.

## Тесты

Проверка упаковки выполняется в CI (`python3 docs/scripts/build-submission-zip.py` + artifact); локально — запустить скрипт и убедиться, что `dist/opendeploy-<version>.zip` содержит полный список файлов.
