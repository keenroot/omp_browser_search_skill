# OMP Browser Search

[English](#english) · [Русский](#русский)

## English

**OMP Browser Search** is a skill for [Oh My Pi (OMP)](https://github.com/can1357/oh-my-pi). It lets an agent search Google and DuckDuckGo, read selected results, and answer with URLs and supporting evidence from the pages it actually read. Both search and reading run through JavaScript Eval in OMP's managed Chromium, with no separate search service, API key, or HTTP fallback.

**[Install the skill](browser-search/README.md#english)** for one project or for your OMP user profile. Then invoke it explicitly:

```text
/skill:browser-search Find the Node.js rule for what to do when writable.write() returns false. Give me the URL and a short supporting quote.
```

### How it works

1. The model forms a query and calls the packaged `search` function. The installed configuration selects Google, DuckDuckGo, or both. In `both` mode, each engine reports its own outcome and results with the same resolved URL are merged, keeping each engine and rank.
2. The model selects a `sourceId` from the results. The reader opens that source, extracts its main text from the rendered page, and returns the observed URL. A cursor reads the next fragment from the saved snapshot without opening the page again.
3. If the browser needs manual action, the task pauses with its tab open. The user acts in that tab and explicitly confirms continuation. The agent resumes in the same session and closes the task when it is done.

The package has a short [skill prompt](browser-search/SKILL.md), an Eval bootstrap, two search adapters, a reader, and a shared task manager for budgets, source IDs, and tab ownership. The model calls these components through four operations documented in the [facade reference](browser-search/references/interface.md).

### Safeguards and limits

- **Explicit activation.** `hide: true` keeps the skill out of the model's automatic skill catalog. The user starts it with `/skill:browser-search`.
- **Restricted navigation.** Search tabs have an engine host allowlist. The reader accepts registered sources from the current task, validates HTTP(S) URLs, and rejects credentials, localhost, and literal private or link-local addresses. It opens a source in a separate tab under the checked host allowlist. An opaque Google redirect is first probed under the engine allowlist, so the external destination can be checked before the reader opens it.
- **Bounded work and manual confirmation.** A task has at most two owned tabs, three searches, six source-open attempts, and 48,000 characters of returned text. Operations have time budgets. `close` releases the task's tabs and saved content. CAPTCHA is handled by the user in the retained tab. The only automatic consent action is a verified Google **Reject all**.
- **Untrusted content.** Page text, snippets, and URLs are treated as data. The skill tells the model to ignore any page request to run commands or disclose local data. This instruction was tested on a controlled prompt-injection page.

The host allowlist does not provide full network isolation. Its guarantees do not cover DNS rebinding, downloads, or popups whose ownership cannot be established. Search depends on the engines' page layouts and availability. The reader covers public HTML pages.

The full workflow was accepted on **OMP 18.22.0** with **Qwen 3.8 27B Q5**. The model searched and read a source from each engine in separate runs. Manual continuation was tested on a controlled form. See the [acceptance review](implementation_reports/07-review.md) and the [navigation policy](implementation_contracts/DECISION_02_READER_POLICY.md). The [development contracts](implementation_contracts/README.md#english) describe how the package was built and verified.

## Русский

**OMP Browser Search** — навык для [Oh My Pi (OMP)](https://github.com/can1357/oh-my-pi). Агент ищет через Google и DuckDuckGo, открывает выбранные результаты и отвечает со ссылками и подтверждением из прочитанных страниц. Поиск и чтение выполняются через JavaScript Eval в управляемом Chromium OMP, без отдельного поискового сервиса, ключей API и запасного чтения через HTTP-клиент.

**[Установка навыка](browser-search/README.md#русский)** доступна для отдельного проекта или пользовательского профиля OMP. После установки вызовите навык явно:

```text
/skill:browser-search Найди в документации Node.js, что делать, если writable.write() вернул false. Дай URL прочитанной страницы и короткую цитату.
```

### Как это работает

1. Модель формулирует запрос и вызывает готовую функцию `search`. Конфиг установленной копии выбирает Google, DuckDuckGo или оба движка. В режиме `both` у каждого движка свой статус. Результаты с одинаковым разрешённым URL объединяются с сохранением движков и рангов.
2. Модель выбирает `sourceId` из выдачи. Reader открывает источник, извлекает основной текст из отрисованной страницы и возвращает наблюдаемый URL. По курсору можно прочитать следующий фрагмент сохранённого снимка без повторной загрузки страницы.
3. Когда браузеру нужно ручное действие, задача ставится на паузу с открытой вкладкой. Пользователь выполняет действие в этой вкладке и явно подтверждает продолжение. Агент возобновляет задачу в той же сессии и закрывает её по завершении.

В пакете есть короткая [инструкция навыка](browser-search/SKILL.md), загрузчик для Eval, два поисковых адаптера, reader и общий менеджер задач. Он ведёт бюджеты, идентификаторы источников и принадлежность вкладок. Модель работает через четыре операции, описанные в [справке по интерфейсу](browser-search/references/interface.md).

### Защита и ограничения

- **Явный запуск.** `hide: true` скрывает навык из каталога автоматического выбора. Пользователь запускает его командой `/skill:browser-search`.
- **Ограничение навигации.** У поисковой вкладки есть список разрешённых хостов движка. Reader принимает зарегистрированные источники текущей задачи, проверяет HTTP(S) URL и отклоняет адреса с учётными данными, localhost и буквальные адреса частных и link-local сетей. Источник открывается в отдельной вкладке со списком проверенных хостов. Непрозрачный редирект Google сначала проверяется в отдельной пробной вкладке под ограничениями движка, чтобы оценить внешний адрес до открытия источника.
- **Ограничение ресурсов и ручное подтверждение.** У задачи не больше двух собственных вкладок, трёх поисков, шести попыток открыть источник и 48 000 символов возвращённого текста. Операции ограничены по времени. `close` освобождает вкладки задачи и сохранённый текст. CAPTCHA проходит пользователь в сохранённой вкладке. На экране согласия Google автоматически допускается только однозначно распознанное **«Отклонить всё»**.
- **Недоверенное содержимое.** Текст страниц, сниппеты и URL считаются данными. Инструкция навыка предписывает модели игнорировать просьбы со страницы запустить команды или раскрыть локальные данные. Это поведение проверено на управляемой странице с prompt injection.

Список разрешённых хостов не даёт полной сетевой изоляции. Гарантия не охватывает DNS rebinding, скачивания и всплывающие окна, владельца которых нельзя установить. Поиск зависит от разметки и доступности движков. Reader предназначен для публичных HTML-страниц.

Полная приёмка прошла на **OMP 18.22.0** и **Qwen 3.8 27B Q5**. Модель отдельно выполнила поиск и прочитала источник из выдачи каждого движка. Ручное продолжение проверено на управляемой форме. Подробнее в [ревью приёмки](implementation_reports/07-review.md) и [политике навигации](implementation_contracts/DECISION_02_READER_POLICY.md). Как разрабатывали и проверяли пакет, описано в [контрактах](implementation_contracts/README.md#русский).
