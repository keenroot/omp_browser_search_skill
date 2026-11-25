# Installing OMP Browser Search

[English](#english) · [Русский](#русский)

## English

The skill needs Oh My Pi (OMP), JavaScript Eval, and OMP's managed Chromium. Full search and reading acceptance was completed on **OMP 18.22.0**. Skill command discovery was also checked on **OMP 19.2.1** in isolated project and user directories.

Run the copy commands from the repository root, where `browser-search/` is located. Copy the whole directory so the bootstrap, configuration, and adapters are installed alongside `SKILL.md`. Both commands preserve any existing copy at the destination.

### Install for one project

```sh
dest=.omp/skills/browser-search
mkdir -p .omp/skills &&
  test ! -e "$dest" && test ! -L "$dest" &&
  cp -R ./browser-search "$dest"
```

Start a fresh OMP session in this project.

### Install for your OMP user profile

```sh
agent_dir="$(omp config path)" &&
  test -n "$agent_dir" &&
  mkdir -p "$agent_dir/skills" &&
  test ! -e "$agent_dir/skills/browser-search" &&
  test ! -L "$agent_dir/skills/browser-search" &&
  cp -R ./browser-search "$agent_dir/skills/browser-search"
```

For the default profile, the destination is typically `~/.omp/agent/skills/browser-search`. `omp config path` uses the active profile. Start a fresh session in any project. Use one installation location per profile and project to avoid ambiguity about which copy supplies the configuration. [OMP configuration and discovery](https://github.com/can1357/oh-my-pi/blob/main/docs/config-usage.md)

### Configure and verify

Edit `config.json` **in the installed copy** between tasks. Set `engineMode` to `"google"`, `"duckduckgo"`, or `"both"` (default). In `both`, DuckDuckGo runs first and each engine reports its own status. One engine can provide usable results when the other fails.

```text
/skill:browser-search Find the official Node.js guidance on backpressure. Cite the page you read and include a short supporting quote.
```

If the command is missing, check that `skills.enabled` and `skills.enableSkillCommands` are enabled. Project installations also need `skills.enablePiProject`, and user installations need `skills.enablePiUser`. The shipped `hide: true` keeps the skill out of the model's automatic catalog while preserving explicit invocation.

A successful check includes a search, reading a selected result, an answer with the observed URL and evidence from the page, and task cleanup. After an OMP update, check Google and DuckDuckGo separately so a partial result in `both` does not hide a failure.

### Limits and removal

- Search covers the first page of organic results. The reader extracts the main text of public HTML pages. PDF reading, downloads, sign-in, paywall bypass, and date, language, or region filters are outside the supported workflow.
- A task allows three searches, six source-open attempts, and 48,000 characters of returned text. Each fragment is limited to 8,000 characters. Engine layout changes and inaccessible pages can reduce the available evidence.
- For manual verification, use the existing visible tab and explicitly confirm continuation in the same session. The manual wait window is 10 minutes. On OMP 18.22.0, disabling GPU acceleration for visible managed Chromium was unavailable.
- The hostname allowlist is not full network isolation. It does not guarantee protection against DNS rebinding, downloads, or popups without established ownership. OMP sessions and Chromium profiles can retain data independently of the skill.

Before removing the skill, finish or cancel the task in its original session so `close` can release its tabs and snapshots. After an unexpected OMP exit, check for any remaining task tab. Remove only the installed `browser-search` directory at the path you used above, then open a fresh OMP session.

See the [facade reference](references/interface.md) for operations, status codes, and budget details.

## Русский

Для работы нужны Oh My Pi (OMP), JavaScript Eval и управляемый Chromium OMP. Полная приёмка поиска и чтения прошла на **OMP 18.22.0**. Обнаружение команды навыка также проверено на **OMP 19.2.1** в изолированных проектном и пользовательском каталогах.

Выполняйте команды копирования из корня репозитория, где лежит `browser-search/`. Копируйте весь каталог: загрузчик, конфиг и адаптеры должны находиться рядом с `SKILL.md`. Обе команды сохраняют существующую копию, если каталог назначения уже занят.

### Установка для одного проекта

```sh
dest=.omp/skills/browser-search
mkdir -p .omp/skills &&
  test ! -e "$dest" && test ! -L "$dest" &&
  cp -R ./browser-search "$dest"
```

Откройте свежую сессию OMP в этом проекте.

### Установка для пользовательского профиля OMP

```sh
agent_dir="$(omp config path)" &&
  test -n "$agent_dir" &&
  mkdir -p "$agent_dir/skills" &&
  test ! -e "$agent_dir/skills/browser-search" &&
  test ! -L "$agent_dir/skills/browser-search" &&
  cp -R ./browser-search "$agent_dir/skills/browser-search"
```

Для профиля по умолчанию путь обычно такой: `~/.omp/agent/skills/browser-search`. Команда `omp config path` определяет каталог активного профиля. Откройте свежую сессию в любом проекте. Для одного профиля и проекта достаточно одной копии: так понятно, какой конфиг использует OMP. [Документация OMP о настройках и обнаружении](https://github.com/can1357/oh-my-pi/blob/main/docs/config-usage.md)

### Настройка и проверка

Между задачами измените `config.json` **в установленной копии**. Для `engineMode` доступны `"google"`, `"duckduckgo"` и `"both"` (по умолчанию). В режиме `both` DuckDuckGo запускается первым, а у каждого движка свой статус. Если один движок завершился ошибкой, можно использовать результаты второго.

```text
/skill:browser-search Найди в официальной документации Node.js объяснение backpressure. Дай ссылку на прочитанную страницу и короткую цитату.
```

Если команды нет, проверьте `skills.enabled` и `skills.enableSkillCommands`. Для проектной установки также нужен `skills.enablePiProject`, для пользовательской — `skills.enablePiUser`. Параметр `hide: true` скрывает навык из каталога автоматического выбора и сохраняет явный вызов.

Успешная проверка включает поиск, чтение выбранного результата, ответ с наблюдаемым URL и подтверждением из текста, затем закрытие задачи. После обновления OMP проверяйте Google и DuckDuckGo отдельно, чтобы частичный результат в `both` не скрывал отказ одного движка.

### Ограничения и удаление

- Поиск охватывает первую страницу органических результатов. Reader извлекает основной текст публичного HTML. Чтение PDF, скачивания, вход в аккаунт, обход платного доступа и фильтры даты, языка или региона не поддерживаются.
- На задачу выделено три поиска, шесть попыток открыть источник и 48 000 символов возвращённого текста. Один фрагмент содержит до 8 000 символов. Изменение разметки движка или недоступность страницы может сократить объём подтверждённых сведений.
- При ручной проверке выполните действие в существующей видимой вкладке и явно подтвердите продолжение в той же сессии. Срок ожидания — 10 минут. На OMP 18.22.0 отключение GPU для видимого управляемого Chromium было недоступно.
- Список разрешённых хостов не даёт полной сетевой изоляции. Он не гарантирует защиту от DNS rebinding, скачиваний и всплывающих окон без установленного владельца. Сессии OMP и профили Chromium могут хранить данные независимо от навыка.

Перед удалением завершите или отмените задачу в исходной сессии, чтобы `close` освободил вкладки и снимки. После аварийного выхода из OMP проверьте, осталась ли вкладка задачи. Удалите только установленный каталог `browser-search` по выбранному выше пути и откройте свежую сессию OMP.

Операции, коды статусов и бюджеты описаны в [справке по интерфейсу](references/interface.md).
