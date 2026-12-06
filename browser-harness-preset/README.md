# dsh-browser-harness-preset

Agent preset **`browser-harness`** для DeepSeek Harness: субагент, у которого весь рабочий инструментарий — MCP-сервер [browser-harness](https://github.com/browser-use/browser-harness) (движок browser-use), то есть 29 тулов `mcp__browser_harness__browser_*` над вашим реальным Chrome. Ни `bash`, ни `fs`, ни web-тулов в пресете нет: файлы ребёнку физически нечем редактировать.

Рассчитан на то, что его выбирают **другие агенты** при спавне детей (`agentPreset: browser-harness`), а не человек в композере.

## Что внутри пресета

| Строка | Зачем |
| --- | --- |
| `persona` | Контракт ребёнка: workflow (list_tabs → new_tab/goto → wait_for_load → screenshot → click/type), обязательный скриншот перед любым утверждением о странице, запрет врать про файловые операции, эскалация setup-ошибок родителю, cleanup через `browser_close_tab`. |
| `time-context` | Дата/время сессии — браузерные задачи почти всегда про «сегодня». |
| `tool-subagent-control` (`interrupt: false`) | `send_message` родителю. У независимого дочернего пресета нет группы `delegation`, поэтому без этой строки runtime не вставляет ребёнку инструкцию «отчитайся родителю». |
| `compaction` (group) | `compaction-basic` + `command-compact` + `tool-result-pruner`: браузерные сессии длинные и со скриншотами. |
| `mcp-browser-harness` | `@deepseek-ai/dsh-mcp-client`, stdio, `~/.local/bin/browser-harness-mcp`, `serverName: browser_harness`. Монтируется **agent-scoped внутри пресета** (тот же шов, что `mcp-linear` внутри `standard-linear`), а не host-global: остальные агенты не платят за 29 схем тулов. |

Чего в пресете сознательно нет: `tool-fs`/`tool-fs-search`, `tool-bash`/`tool-pwsh`, `tool-jobs`, `tool-web`, `tool-schedule`, `plan-mode`, `delegation` (дети не плодят детей), `tool-ask-user` (ребёнок не спрашивает пользователя, он отчитывается родителю).

## Предпосылки

1. **Пакет на Host (один раз):**

   ```bash
   uv tool install --python 3.13 'browser-harness[mcp]'
   ```

   Ставит два исполняемых файла: `browser-harness` (CLI) и `browser-harness-mcp` (MCP stdio-сервер, 29 тулов). Проверка без Chrome:

   ```bash
   node scripts/probe-bh-mcp.mjs   # initialize + tools/list → 29 тулов browser_*
   ```

   `--python 3.13` — чтобы uv не подобрал старый релиз; на этой машине 3.12 нет, а 3.13.14 уже стоит (скачивать интерпретатор не нужно).

2. **Разрешение Chrome (один раз на запуск Chrome).** `browser-harness` ходит по CDP в *ваш* Chrome на 9222/9223. Если Chrome закрыт, harness сам ставит галочку в `Local State` и запускает Chrome в фоне — остаётся диалог «Allow remote debugging?». Если Chrome уже открыт:

   - `chrome://inspect/#remote-debugging` → «Allow remote debugging for this browser instance»;
   - либо, при `permission-blocked` на macOS, родитель (у него есть shell) запускает `browser-harness mac-approve`;
   - диагностика целиком: `browser-harness --doctor`.

   Это **не** задача ребёнка: у него нет shell, поэтому при `permission-blocked` / `remote-debugging-setup` он обязан отправить родителю точный текст ошибки через `send_message`. Родитель и/или пользователь доводит разрешение.

   **Отдельно нужно дисковое разрешение macOS** (проверено на этой машине, macOS 27.2): демон читает `~/Library/Application Support/Google/Chrome/DevToolsActivePort`, чтобы узнать ws-путь отладки, а macOS (TCC: на каталоге профиля висит `com.apple.macl`/`com.apple.provenance`) отдаёт его только приложению с Full Disk Access. Без него в `~/.config/browser-harness/tmp/bu-default.log` появляется `fatal: [Errno 1] Operation not permitted`, и ни один `browser_*` не работает — независимо от галочки в Chrome. Выдайте Full Disk Access приложению, из которого запущен `dsh web` (здесь — iTerm2), полностью перезапустите его и `dsh web`. После выдачи FDA `DevToolsActivePort` читается даже из-под сидбелта DSH (`ps` при этом остаётся EPERM — сидбелт профиль Chrome никогда не блокировал, это была чистая TCC-защита).

3. **Модель ребёнка должна принимать изображения**: агент обязан читать `browser_screenshot`. На этой машине подходит `deepseek-account/deepseek-flash` (vision). Маршрут задаёт *родитель* — схема пресета модель не закрепляет.

4. Записи (recordings) по умолчанию выключены; включать только по согласию пользователя: `browser-harness recordings enable`.

## Как этим пользуются другие агенты

Родительский пресет добавляет строку `tool-subagent` с `agentPreset: browser-harness`:

```yaml
          - id: tool-subagent-browser-harness
            name: '@deepseek-ai/dsh-tool-subagent'
            config:
              provider: spawn
              toolName: subagent_browser_harness
              agentPreset: browser-harness
              agentOptions:
                provider: deepseek-account
                model: deepseek-flash
                reasoningEffort: max
```

Несколько таких вызовов с `run_in_background: true` работают параллельно: сессии независимы, а общий CDP-демон browser-harness сериализует действия сам.

## Установка и проверка

```bash
dsh plugin --profile web add ~/projects/dsh-plugins/browser-harness-preset
# или plugin_manager: action=install_bundle, target=<абсолютный путь>
```

Перезапустить `dsh web` (строка пресета читается на старте процесса). Проверка:

1. `plugin_manager list_plugins` → строка `preset-browser-harness` в состоянии active, без «Failed to load»;
2. `dsh --profile web --dump-config` → в дереве виден `preset-browser-harness` с `mcp-browser-harness`;
3. новая сессия с этим пресетом (или ребёнок, которого спавнит родитель) → в каталоге тулов `mcp__browser_harness__browser_*`, первый вызов `browser_page_info`/`browser_list_tabs` и поднимает демон.

`failOnStartupError: false` намеренно: если Chrome закрыт или разрешение не выдано, строка пресета не падает на старте хоста, а ребёнок сообщает об ошибке родителю.

## Диагностика

| Симптом | Причина / что делать |
| --- | --- |
| В сессии ребёнка нет `mcp__browser_harness__*` | не установлен пакет `browser-harness[mcp]`, битый путь `~/.local/bin/browser-harness-mcp`, или MCP-сервер не стартовал (смотреть диагностику строки `mcp-browser-harness`). |
| `permission-blocked` / `remote-debugging-setup` | галочка remote debugging в Chrome 144+ или macOS Accessibility для `mac-approve`; `browser-harness --doctor`. |
| `daemon default didn't come up`; в `~/.config/browser-harness/tmp/bu-default.log` — `fatal: [Errno 1] Operation not permitted: '…/DevToolsActivePort'` | macOS TCC закрывает профиль Chrome от дерева процессов DSH. Выдать Full Disk Access приложению, которое запускает DSH (System Settings → Privacy & Security → Full Disk Access), и повторить вызов — демон поднимется сам, без правки пресета. |
| `browser_screenshot` → `Error executing tool browser_screenshot: [Errno 2] No such file or directory: '<path>'` | каталог кастомного `path` не существует, а ребёнку нечем его создать. Снимать без `path` (пишет в `~/.config/browser-harness/tmp/shot.png`, перезаписывается каждым следующим без-path снимком) или в заранее созданный каталог. |
| `--doctor` в сессии показывает `chrome running` FAIL при живом `browser_ready: true` | косметика песочницы: этот пункт доктор проверяет через листинг процессов, который сидбелт DSH режет. Смотреть на `daemon.alive` / `browser_ready` из `browser-harness doctor --json`. |
| **`daemon default didn't come up`** + в `~/.config/browser-harness/tmp/bu-default.log` строка `fatal: [Errno 1] Operation not permitted: '.../Google/Chrome/DevToolsActivePort'` | macOS-приватность, а не Chrome: процесс, запущенный из DSH (его TCC-идентичность — приложение-хост, например iTerm2), не имеет доступа к каталогу данных Chrome, поэтому демон не может узнать порт отладки. Лечится однократно: **Системные настройки → Конфиденциальность и безопасность → Полный доступ к диску** → включить для приложения, из которого запущен `dsh web` (iTerm/Terminal/DSH.app), затем полностью выйти из него и запустить `dsh web` заново. Проверка: `cat "$HOME/Library/Application Support/Google/Chrome/DevToolsActivePort"` должен печатать две строки (порт + ws-путь). |
| Демон есть, но Chrome «чужой» | dsh-plugin-chrome поднимает свой Chrome со своим `user-data-dir` и случайным портом — это отдельный браузер (и он не залогинен); browser-harness работает с вашим обычным Chrome. Если MCP-тулы падают, ребёнок обязан сообщить ошибку и остановиться, а не подменять результат окном `chrome_*`. |
| Долгие вызовы падают по таймауту | поднять `toolCallTimeoutMs` у строки `mcp-browser-harness`. |

Особенность Chrome 144+ в режиме «Allow remote debugging»: он слушает порт (например 9222), но **не отдаёт HTTP-эндпоинты** `/json/version`, `/json/list` (все 404) — ws-путь к браузеру известен только из `DevToolsActivePort`. Поэтому «пропинговать» CDP через `curl` нельзя, и без доступа к этому файлу подключиться нечем.

## Файлы

- `package.json` — манифест бандла (`dsh.bundle.patch` → `./cordis.patch.yml`).
- `cordis.patch.yml` — единственная строка `insert` с декларацией пресета `browser-harness`.
- `../scripts/probe-bh-mcp.mjs` — проверка MCP-сервера без DSH (initialize + tools/list).
- `../scripts/check-bh-preset.mjs` — разбор этого патча (`yaml`), печать структуры пресета.
