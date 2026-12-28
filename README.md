# dsh-plugins

Набор бандл-плагинов для DeepSeek Harness (`dsh`) и порт [vv-opencode](https://github.com/osovv/vv-opencode). Каждый бандл объявляет `dsh.bundle.patch`, поэтому устанавливается командой `dsh plugin add`. Собранные артефакты `lib/` уже закоммичены — **сборка не нужна**.

## Плагины

| Пакет | Что делает |
| --- | --- |
| `dsh-peak-hours` | Одна поверхность пиковых часов DeepSeek: индикатор в шапке сессии с поповером и переключателем «Разрешить работу в peak hours» + хост-гейт вызовов модели (`soft` — warn, `hard` — `PEAK_HOURS_BLOCK`). Расписание одно на оба: его рендерит пилюля и по нему решает `llm/stream`. Переключатель сохраняется в `$DSH_HOME/peak-hours.json`. Пришёл на смену `dsh-peak-indicator` + `dsh-vv-peak-hours`. |
| `hello-world` | Пример-песочница: `/hello` (host) + кнопка 👋 в строке действий сообщения. |
| `scope-router` | Автоподстановка файлов инструкций проекта по обнаруженной области (проект / домен / слой). |
| `dsh-vv-guardian` | Guardian-lite из vv-opencode: авто-одобрение рутинных низкорисковых песочниц-эскалаций (`workspace-write`); рискованное (`danger-full-access`) остаётся в ручном approval-флоу. |
| `dsh-vv-context` | `/context`-инспектор vv-opencode: кнопка в шапке сессии → панель с честной статистикой контекстного окна (токены по корзинам, давление на окно, разбивка состава). |
| `dsh-vv-spec-guard` | SpecGuardPlugin vv-opencode: детерминированный линтер `.vvoc` spec/plan XML (идентичности, зависимости, статусы) + вердикты при чтении файлов. Hive-волна 2026-11: тул `spec_guard_approve` (digest-bound одобрения — host пишет SHA-256 артефакта в `approvals.json`, линт ловит `stale-approval` после правки одобренного файла), тул `spec_guard_evidence` (байт-сверка evidence-анкеров ревью-находок: MATCH/MISMATCH/OUT_OF_RANGE/UNREADABLE + anchor_digest), receipt-гейт (`receipts.jsonl` — `receipt-missing`/`receipt-failed` для applied-планов) и детерминированный классификатор риска плана (`risk: standard|mandatory`, 5 категорий, negation-guard) — строка риска в выводе `spec_guard_lint`. |
| `dsh-managed-sessions` | Модельные инструменты для создания и ведения настоящих managed-сессий в workspace (`session_spawn` / `session_send` / `session_status` / `session_cancel`): самостоятельные root-сессии в сайдбаре с собственным жизненным циклом, а не субагенты. Рядом едет скилл `managed-sessions` — политика выбора между `subagent` и managed-сессией. |
| [`dsh-session-transfer`](dsh-session-transfer/README.md) | Переносит по SSH обычную сессию без активного хода вместе с логами субагентов и вложениями. **После подтверждения приёма удаляет сессию с исходной машины.** На обеих машинах нужен активный плагин, на принимающей — рабочая область с тем же путём. |
| [`dsh-subagent-model-badge`](dsh-subagent-model-badge/README.md) | Под полем ввода в сессии субагента показывает провайдера и модель последнего запроса, а также уровень рассуждения, если он задан. Если для следующего запроса выбрана другая модель, она помечена словом «далее». |
| `dsh-provider-retry` | Хост-надстройка над `agent/request-error`: ловит ошибки лимита/квоты провайдера (Z.ai 429 `code 1308/1310…`, `Retry-After`, OpenRouter `resets_at`, DeepSeek `QUOTA`) и вместо in-turn ретрая ставит один durable `schedule`-повтор на время сброса лимита; в момент сброса сессия получает промпт «продолжи с проверки состояния». Naive-штампы Z.ai читаются в UTC+8, терминальные ошибки (недостаток баланса, `openrouter_credits`) не ретраятся, дубли задач не копятся. Host-only, без своего UI. |
| `dsh-cursor-context` | Записывает реальный объём контекста для моделей Cursor, которые в каталоге его не публикуют: находит на `llm.adapters` уже зарегистрированный адаптер провайдера и оборачивает его собственный `resolveModel`, подменяя `context.contextWindow` по таблице «точная запись по id модели → значение по умолчанию для остальных беспаспортных моделей». Без этого `cursor-to-dsh` подставляет плоские `200000` для `deepseek-v41-flash-1017` (реально ~1 МиБ), из-за чего сжатие истории начинается на ~134k токенах и процент заполнения в интерфейсе врёт. Регистрацию не трогает: `DUPLICATE_ADAPTER` невозможен, `replayState` сохраняется, при выключении исходный метод восстанавливается. |
| `dsh-halt-jobs` | Пилюля «остановить все фоновые задачи» в шапке сессии: показывает число живых задач сессии и гасит все `running`-задачи одним кликом. |
| `dsh-plugin-workspace-policy` | Per-workspace политика маршрута LLM: `.dsh/workspace.yaml` в корне воркспейса задаёт модель мастер-сессий, модель всех дочерних агентов, per-preset маршруты (`model.presets`, например `cursor/vv-controller`) и цепочку деградации; применяется на шве `agent.model.select()` при создании агента, не трогая глобальный `agent-default-model`. |
| `dsh-task-scheduler` | Persistent-планировщик задач: панель в Настройках, AI-задачи из `.md`, скрипты (`bun run`), cron с тикером 15 с и тул `task_trigger`. |
| `dsh-vv-panel` | Панель управления vv-циклом в Web-GUI: шесть кнопок `vv-spec`/`vv-plan`/`vv-execute`/`vv-review`/`vv-reflect`/`vv-handoff` в тулбаре композера между селектором доступа и Vision. Клик сразу отправляет жест скилла `/vv-<name>` (набранный в поле текст дописывается контекстом); видна только в сессиях с пресетом `vv-controller` или `cursor/vv-controller`. Седьмой чип — live operational-состояние активного `.vvoc/specs/`-пакета (draft-spec → spec-approved → draft-plan → ready-to-execute → executing → applied; `stale-approval` перекрывает всё) через host-мост `workspaceFiles` (read-only, host читает байты, клиент выводит состояние; клик отправляет контекстно-правильный жест). Без моста — честный fallback-чип `state` с self-contained промптом для `spec_guard_lint`; состояние никогда не выдумывается. Чистый web-client плагин, host-половина — no-op. |

Для проверки разметки GRACE вне DSH есть отдельный пакет [`@alexquidditch/dsh-spec-guard`](packages/dsh-spec-guard/README.md).

## Пресеты

| Директория | Что это |
| --- | --- |
| `agent-presets` | Бандл с тремя пользовательскими агент-пресетами: `vv-controller` (порт [vv-opencode](https://github.com/osovv/vv-opencode) — spec → plan → execute с review-гейтами, скиллы `vv-spec`/`vv-plan`/`vv-execute`/`vv-review`/`vv-reflect`/`vv-handoff`, `.vvoc`-артефакты), `cursor/vv-controller` (тот же цикл на моделях Cursor через плагин [cursor-to-dsh](https://github.com/lukeinx/cursor-to-dsh); маршруты — `model.presets` в workspace-policy) и `standard-browser` (штатный `standard` + браузерные субагенты через `subagent_browser`), плюс служебные дочерние пресеты `vv-worker` / `cursor/vv-worker` / `browser-subagent` для их субагентов. Hive-волна 2026-11: скиллы несут контракты из [hive](https://github.com/ivankuznetsov/hive) — двухосевая классификация находок (severity × decision authority), evidence anchors с байт-сверкой, бюджеты конвергенции ревью + reason codes + grants, статус-конверт и headless-контракт субагентов, stale-artifact rule, retry-fingerprints, nonce-обёртки untrusted-контента, adversarial-линза + coverage ledger, split reviser/verifier, triage bias с decision dossiers, digest-bound одобрения, verification receipts, pre-commit diff guardrail (норматив: `hive-research/vv-contract-vocabulary.md`, разбор: `hive-research/hive-practices-analysis.md`). |
| `browser-harness-preset` | Бандл с одним пресетом `browser-harness` для **субагентов** других агентов. Весь инструментарий ребёнка — MCP-сервер [browser-harness](https://github.com/browser-use/browser-harness) (движок [browser-use](https://github.com/browser-use/browser-use)): 29 тулов `mcp__browser_harness__browser_*` над вашим обычным Chrome, плюс персона-контракт, `time-context`, `send_message` родителю и компакция. Ни `bash`, ни `fs`, ни web-тулов — файлы ребёнку нечем редактировать. Строка `@deepseek-ai/dsh-mcp-client` монтируется agent-scoped внутри пресета (как `mcp-linear` в `standard-linear`), а не host-global, поэтому остальные агенты не платят за 29 схем. Выбирается родителем через `agentPreset: browser-harness`; модель ребёнка должна принимать изображения. Требует `uv tool install --python 3.13 'browser-harness[mcp]'` и разового разрешения Chrome — см. `browser-harness-preset/README.md`. |

Пресет в 0.2 — это declaration-строка `@deepseek-ai/dsh-agent-preset` в патче бандла, а не каталог. Ставится как обычный бандл:

```bash
dsh plugin --profile web add ./agent-presets
# затем перезапуск dsh web: строка пресета грузится на старте процесса
```

Проверка: в списке пресетов все шесть карточек без бейджа «Failed to load»; новая сессия с пресетом `vv-controller` должна показать шесть `vv-*` скиллов в каталоге; сессия с `standard-browser` — инструмент `subagent_browser`; сессия с `cursor/vv-controller` — те же шесть `vv-*` скиллов и старт на `cursor`-маршруте в workspace с `model.presets` (требуется плагин cursor-to-dsh и Cursor API Key).

Состав:

- `cordis.patch.yml` — шесть строк-деклараций: три пользовательских пресета (`vv-controller`, `cursor/vv-controller`, `standard-browser`) и три служебных дочерних (`vv-worker`, `cursor/vv-worker`, `browser-subagent`), которые субагент-строки выбирают через `agentPreset` (в DSH 0.2.1 персона и тулсет ребёнка задаются только отдельным пресетом — `persona`/`toolFilter` в `tool-subagent` больше не принимаются); каждая список `plugins` — это текущий shipped-пресет того же семейства (`cordis` / `standard`) плюс дельты, поэтому имена пакетов не устаревают вместе с бандлом;
- `skills/*/SKILL.md` — шесть vv-скиллов; роли ревьюеров и имплементера живут как самодостаточные промпты суб-агентов внутри `vv-execute`/`vv-review` (в DSH нет реестра именованных агентов — роли spawn'ятся через `subagent`);
- артефакты совместимы с vv-opencode: `.vvoc/specs/YYYY-MM-DD-<slug>/{spec,plan,design-context}.xml`, `archive/`, `.vvoc/lessons`, `.vvoc/runbooks`, `.vvoc/handoff` — те же пути и XML-формат, так что один проект можно вести и из OpenCode, и из DSH.

Подробности миграции с 0.1 (старый `~/.dsh/.agent-presets/<id>/` больше не читается) — в `agent-presets/README.md`.

## Установка у коллеги

```bash
git clone https://github.com/AlexQuidditch/dsh-plugins.git
cd dsh-plugins

# бандлы (все или выборочно; `dsh plugin add` принимает путь к локальному пакету):
dsh plugin --profile web add ./dsh-peak-hours
dsh plugin --profile web add ./hello-world
dsh plugin --profile web add ./scope-router
dsh plugin --profile web add ./dsh-vv-guardian
dsh plugin --profile web add ./dsh-vv-context
dsh plugin --profile web add ./dsh-vv-spec-guard
dsh plugin --profile web add ./dsh-managed-sessions
dsh plugin --profile web add ./dsh-session-transfer   # установить на обеих машинах и настроить SSH
dsh plugin --profile web add ./dsh-subagent-model-badge
dsh plugin --profile web add ./dsh-provider-retry
dsh plugin --profile web add ./dsh-halt-jobs
dsh plugin --profile web add ./dsh-plugin-workspace-policy
dsh plugin --profile web add ./dsh-task-scheduler
dsh plugin --profile web add ./dsh-vv-panel
dsh plugin --profile web add ./dsh-cursor-context   # требует cursor-to-dsh в том же профиле
dsh plugin --profile web add ./agent-presets     # пресеты vv-controller, cursor/vv-controller и standard-browser
dsh plugin --profile web add ./browser-harness-preset   # пресет browser-harness (сначала: uv tool install --python 3.13 'browser-harness[mcp]')

dsh web --host 127.0.0.1 --port 3080 --no-open   # перезапуск, чтобы подхватить бандлы
```

Примечания:

- `dsh plugin add` сам добавляет пакет в `dsh.profile.bundles` (ручная запись в `cordis.patch.yml` профиля не нужна). Аргументы после `add` уходят в pnpm, поэтому путь `./<dir>` — это локальный пакет, а голое имя — пакет из реестра (эти пакеты в npm не публикуются).
- Если `dsh` не на PATH — запустите через `pnpm dlx @deepseek-ai/dsh@0.2.1-rc.2 plugin --profile web add ...` или `node <путь-к-репо-deepseek-harness>/apps/cli/lib/bin.js plugin --profile web add ...`.
- После установки обязателен **один перезапуск** `dsh web`. Если на порту уже висит старый `dsh web`, сначала остановите его (Ctrl+C / `kill <PID>`), иначе порт занят.
- Имя профиля (`--profile web`) подставьте своё, если ваша установка использует другое.

## Пересборка (необязательно)

`lib/` закоммичены, поэтому на обычной установке сборка не нужна. Пересобрать можно не всё: исходники (`src/` + `tsconfig.json`) есть только у части пакетов.

- Клиентские бандлы (`hello-world`, `dsh-halt-jobs`, `dsh-vv-context`) требуют чекаут исходников DSH, лежащий сестринской папкой: их `tsdown.config.ts` импортирует `../../deepseek-harness/packages/client/tsdown.client.ts`.
- Серверные `scope-router`, `dsh-vv-guardian`, `dsh-vv-spec-guard` собираются обычным `tsc`; `dsh-plugin-workspace-policy` — `tsdown` (+ тесты `vitest`).
Остальные бандлы не объявляют скрипт `build`. Плагины поставляются с готовым JavaScript, пресеты описаны в `cordis.patch.yml`, а инструкции для агентов находятся в `agent-presets/skills/`.

```bash
# клиентские (нужен сестринский чекаут DSH):
cd hello-world        && pnpm install && pnpm run build
cd ../dsh-halt-jobs   && pnpm install && pnpm run build
cd ../dsh-vv-context  && pnpm install && pnpm run build

# серверные:
cd ../scope-router && pnpm install && pnpm run build   # и так же dsh-vv-guardian, dsh-vv-spec-guard
cd ../dsh-plugin-workspace-policy && pnpm install && pnpm run build && pnpm test
```
