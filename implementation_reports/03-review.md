# REVIEW CONTRACT_03_DUCKDUCKGO

Дата: 2026-11-18.
Коммит: `d67e6cfcdbd667fed29c55b9512b38ead7f5a5e3`.
Вердикт: **ACCEPTED**.
Роль: REVIEWER. Реализация и отчёт IMPLEMENTER не изменялись; обновлены это ревью и STATE.

## Результат

Контракт 03 принят. Проверены production adapter/decoder, bootstrap, изменение extractedCount в facade, fixtures, live-скрипт и свидетельства. Блокирующих замечаний не выявлено. Зависимость 02 принята по `9e93767`; регрессии C02-R1–R3 и контракта 01 продолжают проходить.

Адаптер использует один интерфейс DDG, фиксированный DOM-парсер и данные query через URLSearchParams. Limit, карточечные snippets, provenance, direct/decoded/unresolved, ручной lifecycle и cleanup соответствуют этапу. Статьи, Google, reader и полный skill в принятие 03 не входят.

## Проверка критериев

| ID | Основание принятия |
|---|---|
| D00 | `03-live.json`: два успешных обычных RU/EN-запроса, соответственно 10/9 извлечённых карточек, по 3 возвращённые ссылки с sourceId и occurrences. RU использует ранее открытую собственную диагностическую вкладку без второго запроса; EN проходит production navigation. Это различие отражено в отчёте и `checkObservedRu`, а не скрыто как два одинаковых сквозных прогона. |
| D01 | Один `extractDdgDocument` для live и Chromium fixtures; выбор главного заголовка и snippet внутри карточки, исключение известных ad-маркеров. `03-fixtures.json` подтверждает органику, отсутствие смешивания snippets и отдельного rank для меню/sitelinks. Unit и дополнительные проверки REVIEWER подтверждают limit, extractedCount до limit, dedup и occurrences. |
| D02 | Явный empty-маркер и malformed/unknown различаются. Chromium fixtures IMPLEMENTER и повторённые unit подтверждают empty/markup_changed. Наблюдение текущей реальной пустой DDG-выдачи не заявляется. |
| D03 | URLSearchParams, roundtrip с кавычками/Unicode/похожим на JS текстом; локальные fixtures и реальные RU/EN-запросы. Query не вставляется в исполняемую строку DOM-программы. |
| D04 | Consent/challenge дают needs_user_action, без автокликов. Ранний resume сохраняет паузу; после изменения страницы выполняется чтение текущего DOM. Production engine повторно не отправляет query и не вызывает submit/goto. |
| D05 | Navigation/extraction имеют конечные таймауты и общий stage deadline; автоматических повторов нет. Unit, Chromium timeout fixture IMPLEMENTER и дополнительные проверки REVIEWER подтверждают cleanup, сохранение pending-вкладки и повтор результата без браузерных действий. |

## Независимые проверки REVIEWER

- HEAD соответствует коммиту; рабочее дерево перед ревью чистое.
- `node --test --test-isolation=none browser-search/test/*.test.js`: **65 tests, 65 pass, 0 fail**, включая 59 прежних и 6 DDG-тестов.
- Дополнительные проверки через реальные facade/browser adapter/DDG adapter с `createFakeBrowser`, без сети: режимы duckduckgo/both; Unicode и кавычки; повторяющиеся URL с occurrences ranks 1/2; раздельные unresolved для opaque и unsafe; extractedCount до merge; один goto; сохранение чужой вкладки.
- Независимые сценарии изменённого origin, query и path возвращают failed/page_changed без результатов и закрывают собственную вкладку.
- Challenge на `/anomaly` → ранний resume → снятие challenge в fake → правильная выдача либо выдача другого query. Правильный query завершается ok, другой — page_changed. Replay повторяет итог без browser-вызовов; goto остаётся 1, чужая вкладка сохраняется. Это симуляция продолжения, не ручная CAPTCHA.
- Дополнительные decoder-сценарии: private IPv4 в сокращённой форме, credentials, двойное percent-encoding, нестандартный порт wrapper и назначение на сам DDG остаются unresolved.
- `git diff 8d5f758^ 8d5f758 --check`: PASS. `node --check` для duckduckgo.js, duckduckgo-url.js, testing/live-duckduckgo.js: PASS.
- Граф обновлён до коммита; связь createDuckDuckGoAdapter → execute проверена графом и чтением исходников. Изменение facade ограничивает extractedCount числом 64, сохраняя число возвращённых карточек как нижнюю границу.

## Live-свидетельства и ограничения

Изучены `03-duckduckgo.md`, `evidence/03-live.json`, `03-fixtures.json`, `03-tests.txt` и `testing/live-duckduckgo.js`. Live DDG и локальные HTML-fixtures в Chromium явно разделены. Дополнительных реальных запросов REVIEWER не делал; лимит двух обычных запросов не расширял.

Независимое исполнение DOM-парсера в OMP/Chromium/Qwen, live RU/EN и ручной ввод в этом ревью — **NOT_RUN**. Приёмка опирается на live/Chromium-свидетельства IMPLEMENTER, чтение парсера и независимые детерминированные проверки REVIEWER. Fake-проверки адаптера не считаются повторным исполнением DOM-парсера в настоящем браузере.

Сохранены документированные ограничения: empty/consent/challenge/decoder проверены fixtures, реальная CAPTCHA и live wrapper-resolution не выполнялись; нестандартная разметка даёт диагностический исход. Лимиты query 2000 и абсолютного URL 2048 действуют одновременно: длинный percent-encoded query может быть отклонён URL-policy. В поставляемом both результат DDG с отсутствующим Google — partial/not_attempted. Прежние ограничения GPU, host allowlist/DNS rebinding, popup ownership и TTL остаются в силе.

Следующий этап — `implementation_contracts/CONTRACT_04_GOOGLE.md`, по отдельному назначению IMPLEMENTER. Контракт 04 в этом ревью не начат.
