# dsh-vv-spec-guard

Порт SpecGuardPlugin из vv-opencode: детерминированная проверка `.vvoc` spec/plan XML-артефактов кодом, а не дисциплиной модели. Плюс три хост-инструмента из hive-контракта: digest-одобрения (§K), byte-evidence checker (§M) и классификатор риска плана (§N); проверка verification-receipts (§L) встроена в линт.

## Что делает

- **Линтер** (`lib/lint.js`, чистый, без зависимостей): well-formed XML, статусы `draft|approved|applied`, уникальные идентичности `<COMPONENT-UPPER-KEBAB>` / `<TASK-T-NNN>` / `<WAVE-N>`, ссылки волн и `depends_on`, циклы зависимостей, полнота approved-документов, правило «компоненты плана ⊆ компонентам спеки».
  - **§K**: для артефакта в статусе `approved` сверяет записанный digest с текущими байтами — error `stale-approval` (правка после одобрения) или warning `approval-unverified` (записи нет; backward-compatible для старых пакетов). Статус `applied` digest не проверяет: переход approved→applied — собственный флип executor'а (mark-applied), исполнение потребило clearance, а контентные правки applied-пакета вне окна guard'а (пакет терминален и сразу архивируется).
  - **§L**: для applied-плана (или при `checkReceipts: true`) требует, чтобы последний запуск (без учёта baseline и мутаций) каждой verification-команды имел `exit_code: 0` — error `receipt-missing` / `receipt-failed`.
- **§N risk-классификатор** (`classifyPlanRisk`, `lib/lint.js`): по сырому тексту plan.xml выдаёт `standard | mandatory` + причины; хост печатает строку `risk: standard` или `risk: mandatory (<category>: <evidence>)` после вердикта plan.xml.
- **Тул `spec_guard_lint`** для модели: путь к `spec.xml`/`plan.xml` или к пакету `.vvoc/specs/YYYY-MM-DD-<slug>/` — вердикт (для plan.xml подхватывается sibling spec.xml, sidecar-файлы пакета читаются хостом). Путь можно давать абсолютным или относительным: относительный разрешается от текущего рабочего каталога сессии (`fs.resolve(path, { cwd })`).
- **Тул `spec_guard_approve`** (§K): хост сам считает SHA-256 сырых байтов approved-артефакта и пишет запись в `<package>/approvals.json`. Принимает файл или директорию пакета (тогда одобряются оба существующих артефакта). При одобрении plan.xml пинит digest каждого `<verification><scenario>` (`scenario:<path>`; отсутствующий файл сценария — отказ). Переодобрение изменённой spec.xml требует `<amendments><AMD-NNN>` с `<spec-before>` = прежний digest (иначе отказ), прежняя запись уходит в `superseded`. **Lint-гейт:** digest не записывается поверх ошибок `spec_guard_lint` (кроме правил самой записи одобрения: `stale-approval`, `scenario-stale-approval`, `scenario-unpinned`, `amendment-unrecorded`) — отказ перечисляет ошибки. Первое одобрение артефакта (в approvals.json ещё нет записи) проверяется как новый пакет при любой дате: старый формат и гейты регрессий — ошибки; освобождение по дате действует только для переодобрения уже одобренных пакетов. Отключается `approveRequiresCleanLint: false`.
- **Тул `spec_guard_state`**: read-only состояние vv-пайплайна блоком `<vv_state>` для vv-handoff и Phase 0 vv-spec — статусы spec/plan и актуальность digest, tier, профиль, узел программы, число поправок, прогресс задач по receipts (статус задач в plan.xml закреплён digest-ом и прогресс не несёт), текущая волна, падающие задачи, открытые addenda, непройденные сценарии. Без `path` — все незавершённые пакеты `.vvoc/specs/` (без archive).
- **Тул `spec_guard_metrics`**: read-only метрики по пакетам `.vvoc/specs/` и `archive/` — красные receipts по месту поимки (e2e, probe, test, typecheck, lint, build, overlay, other), actor-прогоны, impact-addenda по authority, строки GRANT / AMEND-GRANT, поправки спеки, длительность исполнения (от первого до последнего receipt), и сводки по tier и по census fan-out (`consumer-scopes`) — данные для калибровки `crossScopeFanoutThreshold` вместо догадки. Красный receipt — не обязательно дефект (окружение, опечатка в команде), поэтому счёт ведётся «где поймано», а не «сколько багов». `scope: all | live | archive`, `path` — один пакет, `format: summary | jsonl`.
- **Тул `spec_guard_evidence`** (§M): побайтовая проверка evidence anchor (`path`, `start_line`, `end_line`, `excerpt`) с вердиктами `MATCH | MISMATCH | OUT_OF_RANGE | UNREADABLE` и `anchor_digest`.
- **Лог-вердикты** при наблюдении spec-файлов через `fs/observed` (событие уведомительное: результат тула оно менять не может, поэтому явные тулы — основной канал).

## Claude Code (и другие MCP-клиенты)

`bin/mcp.mjs` — stdio MCP-мост без зависимостей: поднимает этот же плагин из `lib/` и отдаёт все `spec_guard_*` как MCP-инструменты (`mcp__spec-guard__spec_guard_lint` и т.д.). Вердикты и digest-ы в `approvals.json` те же, что в dsh, поэтому spec/plan можно вести в Claude Code, а исполнять (`vv-execute`) в dsh.

```bash
claude mcp add spec-guard --scope user -- node ~/projects/dsh-plugins/dsh-vv-spec-guard/bin/mcp.mjs
```

- Корень репозитория — рабочая директория клиента (`SPEC_GUARD_CWD` переопределяет); конфиг плагина — JSON в `SPEC_GUARD_CONFIG`.
- stdout — только JSON-RPC, логи в stderr; boot-маркер пишется в `$SPEC_GUARD_HOME` (по умолчанию `$TMPDIR/spec-guard-mcp`), а не в `~/.dsh`.
- После `tsc` (пересборки `lib/`) перезапусти сессию клиента — мост читает `lib/` при старте.
- Скиллы `vv-spec`, `vv-plan`, `vv-review`, `vv-reflect` несут блок `<host_claude_code>` с соответствием инструментов; подключаются симлинками в `~/.claude/skills/`.
- Рекомендуемое правило permissions: `"ask": ["mcp__spec-guard__spec_guard_approve"]` — одобрение digest-а требует клика человека.

## Гейты против регрессий (`<vv-quality-gates>`)

Включаются секцией `<vv-quality-gates>` в overlay репозитория (`overlayPath`); без неё молчат. Повод — пакет, сломавший два критических сценария (выбор актора не переживал reload, холодный deep link на приватную страницу уходил на `/dashboard`) при зелёных unit-тестах и при уже существующем e2e-сценарии на это поведение.

```xml
<vv-quality-gates>
<v2-since>2026-12-07</v2-since>                      <!-- пакеты с этой даты: v2 и гейты — ошибки -->
<scenario-dirs>.agents/e2e/scenarios</scenario-dirs>
<lifecycle-surfaces>                                  <!-- client state, роутинг, guard'ы, сессия -->
**/src/frontend/entities/session/**
</lifecycle-surfaces>
<lifecycle-variants>reload, deep-link, new-tab, relogin, history, token-expiry</lifecycle-variants>
<persisted-state-apis>localStorage, sessionStorage, indexedDB, document.cookie</persisted-state-apis>
</vv-quality-gates>
```

- **Grandfathering по дате, а не по форме.** Пакет с датой ≥ `v2-since` не может уйти от v2-правил, написав `<tier>formal</tier>` без REQ (`spec-v2-required`, остальные v2-правила — ошибки). Старые пакеты получают новые правила предупреждениями — но только при переодобрении: первое одобрение строгое всегда.
- **Шапка сценария** `<scenario-guards>` в `.md` сценария: `<paths>` (globs охраняемого кода), `<critical>yes</critical>`, `<lifecycle>` (какие варианты сценарий реально выполняет), `<regression-of>` (пакет, чью утёкшую регрессию он ловит).
- **`scenario-carry`**: план, чьи `<file>` или пути спеки попадают в `<paths>` сценария, обязан его запускать — сценарий пинится при approve и требует receipt на закрытии.
- **`lifecycle-matrix`**: спека на lifecycle-поверхности (glob или REQ `<surface>` client-state/routing/session/auth) отвечает на каждый вариант в `<lifecycle><LC-reload>…`: `<covered-by>` сценарий или `<excluded>` с причиной (её одобряет оператор вместе со спекой). `scenario-unplanned`: эти сценарии есть в плане.
- **`persisted-state`**: хост ищет вызовы storage-API в файлах `<paths>`; спека объявляет ключи `PS-NNN` (`<key>`, `<store>`, `<format-change>`). Смена формата — миграция: `<compat>` (как читаются значения прошлой сборки) и сценарий, стартующий со storage в старом формате.
- **Закрытие**: каждый сценарий плана — receipt `kind e2e|probe` со `scenario` на HEAD (`scenario-unrun`, `scenario-red`); прогон на `baseline_oid` одобрения отличает регрессию от старой поломки: зелёный на baseline и красный на HEAD — `scenario-regression`, не снимается ничем. Оговорки в evidence («no hard reload», «not tested», «skipped»…) — `evidence-gap-unrecorded`, пока не записаны `GAP-NNN` в `reviews/coverage-gaps.xml` с `<accepted-by>`. Прозаический e2e-отчёт без actor-receipts — `e2e-report-unreceipted`.
- **Исключения без доказательства не принимаются** (`lifecycle-exclusion-unproven`): `<excluded>` варианта несёт `<proof>` (тест или probe, показывающий, что вариант не меняет исход; план обязан его запускать — `lifecycle-proof-unplanned`) или принятый риск: `<accepted-by>` и `<revisit>`.
- **Конкретный актор** (`scenario-vague-actor`): шаги сценария плана не оставляют выбор актора исполнителю («any actor», «a suitable user», «the kind that can see it»). Для critical — ошибка, иначе предупреждение.
- **Регрессионный сценарий доказывает, что ловит** (`regression-baseline-missing`, `regression-not-reproduced`): у сценария с `<regression-of>` пакета, который чинит спека, есть baseline-прогон на непочиненном коде, и он красный.
- **Слепой повтор** (`scenario-replay-missing`, `scenario-replay-mismatch`): critical-сценарий, доказывающий собственное утверждение пакета (`<covered-by>` спеки или регрессионный), повторяет ревьюер, получив только сценарий, URL и аккаунт; receipt `"replay": true` с `"observed"` сравнивается с прогоном исполнителя по вердикту и по каждому общему ключу.
- **Инварианты каждого браузерного прогона** (`e2e-receipt-incomplete`, `e2e-run-noise`): e2e-receipt несёт `console_errors` и `unexpected_http` (включая 0); зелёный прогон с ненулевыми счётчиками без `noise_accepted` — ошибка.
- **Уроки и регрессии**: `<guard-scenario>` в файле урока — план с этим уроком запускает сценарий (`lesson-guard-unplanned`); спека с `<regression-of>` ссылается на урок и запускает сценарий с тем же `<regression-of>`. `spec_guard_metrics` считает утёкшие регрессии по пакетам и покрытие индекса сценариев.

## Sidecar-файлы пакета

### `approvals.json` (§K)

Пишется только хост-тулом `spec_guard_approve`; последняя запись на артефакт побеждает (история других артефактов сохраняется). Записи `scenario:<path>` — пины сценариев плана; массив `superseded` — одобренные digest-ы spec.xml, заменённые поправкой (вход правила `amendment-unrecorded`):

```json
{
  "approvals": [
    {
      "artifact": "plan.xml",
      "sha256": "<hex64>",
      "status_at_approval": "approved",
      "approved_at": "<ISO-8601>"
    }
  ]
}
```

- Тул пишет digest только если top-level status артефакта — `approved`; иначе типизированный отказ `status must be approved, found X` и файл не меняется.
- `spec_guard_lint` (в режиме пакета и одиночного файла): status `approved` + digest совпал → ok; digest не совпал → **error `stale-approval`**; записи нет → **warning `approval-unverified`**. Статус `applied` сверкой digest не считается устаревшим: approved→applied — легальный флип executor'а, исполнение потребило очистку (см. §K выше).
- `stale-approval` — жёсткий стоп для vv-execute: артефакт менялся после одобрения, нужно повторное `spec_guard_approve`.

### `receipts.jsonl` (§L)

Одна JSON-строка на каждую выполненную verification-команду; пишет executor-сессия (не плагин). Поля контракта: `ts`, `task_id`, `ac_id`, `command`, `exit_code`, `output_digest`, `output_tail`, `head_oid`, `provenance`.

```json
{"ts":"<ISO-8601>","task_id":"T-001","ac_id":"AC-002","command":"pnpm test","exit_code":0,"output_digest":"<sha256 hex>","output_tail":"...","head_oid":"<git rev-parse HEAD>","provenance":"executor"}
```

- Линт читает файл, если он есть; битые строки пропускаются с warning `receipt-malformed`.
- Проверка включается для плана в статусе `applied` (или при явном `checkReceipts: true`): каждая команда из `<verification><command>` (unique-tag план) и legacy `<verify><command>` должна иметь строку с тем же `command` (trim) и `exit_code: 0`. Строки с `baseline: true` и `kind: "mutation"` (намеренно сломанный код) не учитываются. Нет строки вообще → error `receipt-missing`; последняя по порядку строка не с exit 0 → error `receipt-failed`, даже если раньше команда проходила. Более ранние красные запуски не мешают.
- Для draft/approved без явного запроса receipts не проверяются.

## Форматы артефактов

Плагин встречает два поколения vv-артефактов:

- **legacy (атрибутный)**: `status` — атрибут корневого элемента, идентичности `COMPONENT-UPPER-KEBAB` / `TASK-T-NNN` / `WAVE-N`. Для него работают все структурные правила линтера (well-formed, идентичности, ссылки, циклы, полнота).
- **unique-tag (текущие шаблоны preset'ов)**: `status` — прямой дочерний элемент `<status>`, идентичности `C-*` / `T-NNN` / `wave-N`, `<verification><command>` вместо `<verify><command>`. Его структуру валидирует preset, поэтому legacy-правила полноты на нём молчат (иначе — только ложные срабатывания); при этом формат-независимые §K (approval digest), §L (receipts) и §N (risk) применяются к обоим форматам.

`spec_guard_approve` принимает `status` в обоих видах. §L-требование receipts для applied-планов действует и на legacy-пакеты: если у старого applied-плана нет `receipts.jsonl`, линт покажет `receipt-missing` (это и есть цель контракта — «applied» без доказательств больше не считается закрытым).

## Классификатор риска плана (§N)

`classifyPlanRisk(text)` — чистая функция в `lib/lint.js`; хост вызывает её для plan.xml и печатает дополнительную строку после вердикта:

```
risk: mandatory (auth_secrets_permissions: src/auth/guard.ts)
risk: standard
```

Категории (порядок фиксирован): `auth_secrets_permissions`, `destructive_data_schema`, `public_compatibility`, `concurrency_recovery_ownership`, `deployment_release_supply_chain`.

Сигналы:
- объявленные `<file>`/`<path>` и path-подобные токены против защищённых glob'ов: migrations (`*migration*`, `*.sql`, `drizzle/*`), auth/secret (`**/auth**`, `**/secret**`, `**/*permission*`, `.env*`), CI (`.github/workflows/*`, `.gitlab-ci.yml`), lockfiles (`pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`, `Gemfile.lock`), deploy/release (`Dockerfile`, `*deploy*`, `*release*`);
- ключевые слова категорий по всему тексту (auth/authenticate/authorize/permission/role/token/password/credential; drop/delete/truncate/migrate/schema change/data loss; breaking change/public API/deprecate/export change; race/lock/mutex/queue/retry/ownership/lease; dependency/upgrade package/publish/release/supply chain);
- литеральные секреты где угодно: `AKIA[0-9A-Z]{16}`, `ghp_[A-Za-z0-9]{20,}`, `-----BEGIN … PRIVATE KEY-----`.

Один подтверждённый сигнал → `mandatory` (обязателен adversarial-lens по §H, triage-биас по умолчанию `safetyist`), ноль сигналов → `standard`. Неразборчивый XML деградирует в `standard` с note.

Негация (v1): если в той же строке перед ключевым словом стоит `no`, `not`, `without`, `zero` или `never` — сигнал не срабатывает. Ограничение: нет разбора предложений и negация с другой строки не учитывается; negация в предыдущей клаузе той же строки может подавить реальный сигнал. Это документированное упрощение, а не полноценный NLP.

## Конфиг

Патч `cordis.patch.yml` (patch replaces the whole row config, поэтому все ключи перечислены):

```yaml
- insert:
  - id: vv-spec-guard
    name: "dsh-vv-spec-guard"
    config:
      enabled: true
      probeTool: true       # spec_guard_lint
      approveTool: true     # spec_guard_approve (§K)
      approveRequiresCleanLint: true  # approve отказывает при ошибках lint
      evidenceTool: true    # spec_guard_evidence (§M)
      stateTool: true       # spec_guard_state (vv_state для handoff)
      metricsTool: true     # spec_guard_metrics (метрики пакетов, калибровка порогов)
      verdictMaxChars: 200  # cap одной лог-строки вердикта
```

## Установка

```bash
dsh plugin --profile web add ~/projects/dsh-plugins/dsh-vv-spec-guard   # + перезапуск dsh web
```

## Тест

```bash
pnpm install --store-dir ../.pnpm-store   # общий кэш репозитория; первый раз скачает devDeps из npm
pnpm run build
node activation.test.mjs   # 70+ юнит-кейсов линтера/риск-классификатора/receipts/approval/evidence + активация и все три тула
```

`e2e-relative-path.mjs` — отдельный end-to-end прогон `spec_guard_lint` по реальным пакетам `.vvoc/specs` (нужен путь `~/projects/foundation`, указан внутри скрипта).

Движок доступен только через тулы: отдельного CLI в комплекте нет (пакет `vvoc` с `vvoc lint` удалён из репозитория — линтер встроен в плагин).
