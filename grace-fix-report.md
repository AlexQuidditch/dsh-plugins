# GRACE: исправление детектора и разметки в foundation

Дата: 2026-11-26. Сессия: fix the GRACE detector and the GRACE markup debt in foundation.

Итог: детектор исправлен (5 дефектов), 228 из 229 реальных unpaired-находок закрыты в foundation
маркерным коммитом `b8370a57`; вторым коммитом `b1aaca13` закрыт `complexity-missing`
(170 → 0, добавлены `COMPLEXITY_SCORE` и сегментация двух самых сложных функций); третьим
коммитом `e1d576f2` исправлены две завышенные оценки и закрыт `complexity-blocks`
(правило стало function-scoped). Baseline v2 сокращён до 664 записей; unpaired-marker в
рабочем дереве — 0. Тесты плагина: 185; `pnpm run typecheck` — 25/25.

---

## 1. Воспроизведение дефектов (до любых изменений)

### 1.1 Прозаическое упоминание маркера считается декларацией

Файл `packages/domains/education-platform/src/backend/curriculum/curriculum.service.ts`:
настоящий блок открыт на строке 4360 (`START_BLOCK_ARCHIVE_NODE_ENROLLMENT_GUARD`) и закрыт
на 4386 (`END_BLOCK_...`), но строка 600 (PREV_CHANGE_SUMMARY) упоминает этот токен в прозе.

```
$ node /tmp/repro.mjs
=== packages/domains/education-platform/src/backend/curriculum/curriculum.service.ts
  unpaired-marker | unpaired-marker|BLOCK|ARCHIVE_NODE_ENROLLMENT_GUARD|open | ARCHIVE_NODE_ENROLLMENT_GUARD
```

После исправления: этот файл даёт 0 unpaired-находок.

### 1.2 Name-less `END_CONTRACT`

`packages/domains/education-platform/src/backend/agents-registry/org-scope-checker.test.ts`:
строка 91 `START_CONTRACT: resolvedActor`, строка 95 — `END_CONTRACT` без имени.

```
=== packages/domains/education-platform/src/backend/agents-registry/org-scope-checker.test.ts
  unpaired-marker | unpaired-marker|CONTRACT|resolvedActor|open | resolvedActor
  unpaired-marker | unpaired-marker|CONTRACT|relationRow|open | relationRow
  unpaired-marker | unpaired-marker|CONTRACT|makeFixture|open | makeFixture
```

После исправления: 0 unpaired-находок.

### 1.3 Коллизия ключей `complexity-missing`

```
education-permission-resolvers.ts:        old 8 findings / 5 distinct keys
  ["complexity-missing|onModuleInit","complexity-missing|supports","complexity-missing|loadOwnedCard",
   "complexity-missing|loadActiveSchoolRelation","complexity-missing|registerSelf"]
new 8 findings / 8 distinct keys
  ["complexity-missing|EducationStudentPermissionResolver#onModuleInit",
   "complexity-missing|EducationSchoolStaffPermissionResolver#supports", ...]

platform-owned-permission-resolvers.ts:   old 4 findings / 2 distinct keys
  ["complexity-missing|onModuleInit","complexity-missing|supports"]
new 4 findings / 4 distinct keys
  ["complexity-missing|PlatformMembershipPermissionResolver#onModuleInit",
   "complexity-missing|UserAmbientPermissionResolver#supports"]
```

Ровно 5 «схлопнутых» ключей, как и описано в задаче. Новый ключ содержит владеющий класс.

### 1.4 `COMPLEXITY_SCORE: [n]` не читался (найдено при перенастройке)

Старый regex `COMPLEXITY_SCORE:\s*(\d+)` не видел скобочную форму, которая есть в шаблоне
спеки (`COMPLEXITY_SCORE: [1-10...]`) и в 90 контрактах foundation. Из-за этого 88 контрактов
со скобочной оценкой считались «без оценки». Это отдельный баг детектора, не входивший в
исходный список.

---

## 2. Что изменено в детекторе

`dsh-vv-spec-guard/src/grace.ts`:

1. **`markerPairs` заменён на `scanMarkers` / `markerDeclarationOnLine`.** Маркер считается
   декларацией только если перед ним на строке нет ничего, кроме отступа и комментарного
   декора (`//`, `/*`, `*`, `<!--`), а после него — конец строки, `: описание` или закрыватель
   комментария. Упоминание в середине фразы — не декларация.
2. **Парная логика по стеку**, а не по мультимножеству: named END закрывает ближайший
   одноимённый START; name-less END (`END_CONTRACT`) — ближайший незакрытый START; named END
   без одноимённого START закрывает ближайший name-less START (диалект `START_CONTRACT:` +
   `END_CONTRACT: name`).
3. **Поддержаны фактические диалекты foundation:** `START_BLOCK_X: [desc]`, ` * START_BLOCK_X`,
   `<!-- START_X -->`, `/* ... */`, `START_BLOCK: NAME`, `END_BLOCK: NAME`,
   `END_FUNCTION: NAME`, description-only `START_BLOCK: Inactive student blocked state`.
   Name-less и colon-формы не удаляют смысл маркера, а читают его.
4. **`complexity-missing` ключ включает контекст объявления** (`Class#method` или имя
   top-level функции). Контекст берётся из TS AST (`declarationSites`), поэтому две
   одноимённые методы в разных классах дают два разных ключа.
5. **Baseline v2:** `GRACE_BASELINE_VERSION = 2`; `serializeGraceBaseline` всегда пишет v2;
   `parseGraceBaseline` возвращает v1 для старого файла, а `spec_guard_grace audit` считает
   v1-baseline недействительным и требует явного `mode=accept`.
6. **Скобочная оценка** `COMPLEXITY_SCORE: [n]` читается наравне с `COMPLEXITY_SCORE: n`.
7. Комментарий в коде фиксирует решение по scope (см. §4).

`dsh-vv-spec-guard/src/index.ts`: audit/accept учитывает версию baseline; при v1 печатает
`baseline: v1 format ... is INVALID ... run mode=accept once`.

Тесты: `lint.graceaudit.test.mjs` 42 → 63 (+21). Добавлены проверки:
- прозаическое упоминание START/END не является декларацией (прямой regression на
  curriculum.service.ts);
- name-less `END_CONTRACT` и обратный диалект name-less START + named END;
- неверный named END не «уравновешивает» чужой START;
- colon-формы блоков/функций, description-only блоки, HTML-comment маркеры;
- два одноимённых метода → два разных ключа + ratchet-тест: третий метод с тем же именем
  ловится как regression;
- baseline v1/v2 (сериализация, парсинг, promotion);
- скобочная `COMPLEXITY_SCORE: [3]` и `[8]` (высокая оценка по-прежнему требует блоков).

---

## 3. Честный пересчёт долга (одинаковый контент, коммит `b8370a57^`)

Прогон по тому же scope, что и старый baseline: `packages/**/*.{ts,tsx,vue}` + корневой
`eslint.config.ts` (2218 файлов с GRACE). Старый и новый детектор применены к ОДНОМУ И ТОМУ ЖЕ
контенту (`git show b8370a57^:<path>`), поэтому дельта — это эффект детектора, а не правок.

| правило | было (старый детектор) | стало (новый детектор) | дельта | проверено как реальное |
|---|---:|---:|---:|---|
| unpaired-marker | 255 | 229 | −26 | 228 исправлено вручную/детектором; 1 — чужой незакоммиченный файл |
| complexity-missing | 258 findings (253 ключа) | 170 (170 ключей) | −88 | 170 механически: в теле контракта нет `COMPLEXITY_SCORE`; выборка ~40 прочитана глазами |
| complexity-blocks | 2 | 2 | 0 | 2 реальных (billing-webhook-inbox), исправлены |
| use-case-shape | 346 | 346 | 0 | не проверялись поштучно — это advisory, не гейт |
| invariant-multi-rule | 318 | 318 | 0 | не проверялись поштучно — это advisory, не гейт |
| **итого** | **1179** | **1065** | **−114** | |

Разбор unpaired 255 → 229:
- 105 старых находок воспроизводятся и являются реальными дефектами разметки;
- 150 старых ключей больше не воспроизводятся: прозаические упоминания, name-less END-диалект,
  артефакты подсчёта (ранее триаж оценивал эту часть в ~169; измеренное значение — 150);
- 124 находки старый детектор ПРОПУСКАЛ, а новый нашёл: `// # END_FUNCTION_<name>` (19),
  `END_FUNCTION: <name>` без START-обёртки (43), перепутанные имена END в бочках
  (`REEXPORT_*`, `EXPORTS_*`), дубликаты END и блоки без END (остальное).
  
  Значит триаж «169 ложных / 86 реальных» был смещён: реальных дефектов оказалось 229, из них
  105 старый детектор видел, а 124 — нет.

`complexity-missing` 258 → 170: 88 находок были ложными из-за скобочной формы оценки
(90 контрактов с `[n]`; два из них старый regex контрактов вообще не проверял из-за закрытия
name-less END). 170 оставшихся — реальные контракты без оценки; они остаются в baseline.

---

## 4. Решение по scope `complexity-missing` (со ссылкой на спеку)

Оставляю текущее поведение: правило проверяет любой контракт с `START_FUNCTION_<name>`,
включая не-экспортируемые helper'ы и lifecycle-методы.

Цитаты из `.agents/shared/grace-markup-spec.md`:
- строка 131: «`COMPLEXITY_SCORE` applies only to functions. A score above 7 makes block
  segmentation mandatory.»
- строка 132: «The fields and their order are in `<template>`.»
- строка 127: «Every exported function, class, component, and constant has a contract. Each
  exported function also has a `START_FUNCTION_<name>` wrapper.»

Спека требует контракт для экспортируемых сущностей, но не освобождает уже написанный
функциональный контракт от обязательных полей; слова «applies only to functions» ограничивают
тип сущности, а не список функций. Явного «только экспортируемые» для оценки нет. Сужение
правила было бы изобретением правила; поэтому 154 внутренних/lifecycle-находки остаются
легитимным долгом, а не «шумом». Амбигвити: спека не говорит, обязателен ли контракт для
не-экспортируемого helper'а; если он написан — поля обязательны.

---

## 5. Baseline v2

Файл `foundation/.vvoc/grace-baseline.json` пересобран новым детектором (untracked, как просил
пользователь; не коммитился).

- version: **2**
- файлов с долгом: **321**
- записей: **835**
  - use-case-shape: 346 (147 файлов)
  - invariant-multi-rule: 318 (156 файлов)
  - complexity-missing: 170 (51 файл)
  - unpaired-marker: 1 (1 файл — чужой in-flight `examination-question-preview.vue`)
- self-check: accepted 835, regressions 0.
- Старый baseline: 431 файл / 1174 записи (v1), теперь недействителен для нового детектора.

---

## 6. Что исправлено в foundation

Коммит: **`b8370a57`** `fix(grace): repair unpaired and misnamed GRACE markers in packages`
(94 файла, +215/−94; в коммит не попали `.vvoc`, `.agents`, `src/locales/*.yml`,
`examination-question-editor/*` — это правки другой сессии; проверено `git show --name-only`).

Маркерные правки по категориям (228 находок):

| категория | найдено | что сделано |
|---|---:|---|
| BLOCK open | 63 | добавлен END_BLOCK после тела блока (eslint imports, meets handlers ×12, nested-блоки и т.д.) |
| BLOCK close | 41 | END переименован под свой START либо удалён дубликат; в бочках (`transport/index`, `frontend/core/index`, `frontend/composables/index`, `platform/backend/index`, `db/schemas/*`) имена END выровнены по START |
| CONTRACT open | 16 | добавлен END_CONTRACT (класс-контракты, mock-контракты в `users.factory.ts`, `exam.model.ts`, `policies.test.ts`) |
| CONTRACT close / duplicate | 18 | удалён второй END_CONTRACT, дублировавший уже закрытый контракт (mastra tools ×10, controllers ×2, question-bank ×2 и др.) |
| FUNCTION open | 19 | добавлен END_FUNCTION после тела функции (membership.policy ×10, assessments, storage.service, scalars.factory и др.) |
| FUNCTION close | 10 | добавлен START_FUNCTION перед контрактом (learning-event-drain, better-auth ×2, billing-webhook-controller, mailbox, document-title и др.); 1 оценка добавлена (emitGroupUpdateEvents, branch-count 6) |
| colon `END_FUNCTION: name` | 43 | добавлена недостающая обёртка `START_FUNCTION_<name>`; у всех 43 уже была COMPLEXITY_SCORE (36 в скобочной форме, остальные — обычной) |
| hash `// # END_FUNCTION_` | 19 | префикс нормализован в `// END_FUNCTION_` (meet/student/schedule api) |

Дополнительно: `BillingWebhookInboxService.processOne` и `.drain` (COMPLEXITY_SCORE 8) разбиты
на блоки `PROCESS_ONE_LOAD` / `PROCESS_ONE_EXECUTE` / `PROCESS_ONE_RETRY` и
`DRAIN_DUE_ROWS` / `DRAIN_PROCESS_ROWS`. Оценка не удалена и не понижена.

Проверка после правок: unpaired-marker = 1 (чужой файл), complexity-blocks = 0.
`pnpm run typecheck` — 25/25 успешно. Diff-фильтр не-комментарных строк показывает только одну
перенесённую строку `import { boundaryRules } ...` в `eslint.config.ts`.

### 6.1 Пофайловый список (93 файла с unpaired-находками)

| file | findings | what was wrong |
|---|---|---|
| eslint.config.ts | BLOCK open | block END missing, duplicate, or naming a different START; marker added/renamed to close its own START |
| packages/domains/education-platform/src/__tests__/schemas/student-events.nullable.test.ts | FUNCTION close; FUNCTION close; FUNCTION close; FUNCTION close; FUNCTION close | function wrapper half missing or written with a non-spec prefix/colon; wrapper added or marker normalized |
| packages/domains/education-platform/src/agents/src/mastra/agents/openui-agent.ts | CONTRACT close | contract END missing or duplicated; END added or the redundant second close removed |
| packages/domains/education-platform/src/agents/src/mastra/agents/prompts/openui-core-grammar.ts | CONTRACT close | contract END missing or duplicated; END added or the redundant second close removed |
| packages/domains/education-platform/src/agents/src/mastra/tools/exam/register-exam-answer.ts | CONTRACT close | contract END missing or duplicated; END added or the redundant second close removed |
| packages/domains/education-platform/src/agents/src/mastra/tools/exam/reveal-correct-answer.ts | CONTRACT close | contract END missing or duplicated; END added or the redundant second close removed |
| packages/domains/education-platform/src/agents/src/mastra/tools/openui/create-code-artifact.ts | CONTRACT close | contract END missing or duplicated; END added or the redundant second close removed |
| packages/domains/education-platform/src/agents/src/mastra/tools/openui/create-counter-artifact.ts | CONTRACT close | contract END missing or duplicated; END added or the redundant second close removed |
| packages/domains/education-platform/src/agents/src/mastra/tools/openui/get-stock-price.ts | CONTRACT close | contract END missing or duplicated; END added or the redundant second close removed |
| packages/domains/education-platform/src/agents/src/mastra/tools/openui/get-weather.ts | CONTRACT close | contract END missing or duplicated; END added or the redundant second close removed |
| packages/domains/education-platform/src/agents/src/mastra/tools/openui/navigate-app.ts | CONTRACT close | contract END missing or duplicated; END added or the redundant second close removed |
| packages/domains/education-platform/src/agents/src/mastra/tools/openui/set-app-theme.ts | CONTRACT close | contract END missing or duplicated; END added or the redundant second close removed |
| packages/domains/education-platform/src/backend/agents-read-models/controller.ts | CONTRACT close | contract END missing or duplicated; END added or the redundant second close removed |
| packages/domains/education-platform/src/backend/auth/ba-invitation-activation.service.ts | CONTRACT open | contract END missing or duplicated; END added or the redundant second close removed |
| packages/domains/education-platform/src/backend/conversations/controller.ts | CONTRACT close | contract END missing or duplicated; END added or the redundant second close removed |
| packages/domains/education-platform/src/backend/conversations/module.ts | BLOCK close | block END missing, duplicate, or naming a different START; marker added/renamed to close its own START |
| packages/domains/education-platform/src/backend/enrollments/enrollments.service.test.ts | BLOCK open | block END missing, duplicate, or naming a different START; marker added/renamed to close its own START |
| packages/domains/education-platform/src/backend/examinations/services/curriculum-tree.service.ts | BLOCK close | block END missing, duplicate, or naming a different START; marker added/renamed to close its own START |
| packages/domains/education-platform/src/backend/examinations/services/examination-question-bank.service.ts | CONTRACT close; CONTRACT close | contract END missing or duplicated; END added or the redundant second close removed |
| packages/domains/education-platform/src/backend/learning-ledger/learning-event-drain.service.ts | FUNCTION close | function wrapper half missing or written with a non-spec prefix/colon; wrapper added or marker normalized |
| packages/domains/education-platform/src/backend/learning-ledger/projections/rebuild.service.ts | BLOCK open | block END missing, duplicate, or naming a different START; marker added/renamed to close its own START |
| packages/domains/education-platform/src/backend/meets/controller.ts | BLOCK open; BLOCK open; BLOCK open; BLOCK open; BLOCK open; BLOCK open; BLOCK open; BLOCK open; BLOCK open; BLOCK open; BLOCK open; BLOCK open | block END missing, duplicate, or naming a different START; marker added/renamed to close its own START |
| packages/domains/education-platform/src/backend/policies/policies.tenant-scope.test.ts | BLOCK close | block END missing, duplicate, or naming a different START; marker added/renamed to close its own START |
| packages/domains/education-platform/src/backend/resources/conflict.service.ts | BLOCK open | block END missing, duplicate, or naming a different START; marker added/renamed to close its own START |
| packages/domains/education-platform/src/backend/rubrics/rubrics.service.ts | BLOCK open; BLOCK open | block END missing, duplicate, or naming a different START; marker added/renamed to close its own START |
| packages/domains/education-platform/src/backend/student-learning-groups/service.ts | FUNCTION close | function wrapper half missing or written with a non-spec prefix/colon; wrapper added or marker normalized |
| packages/domains/education-platform/src/backend/students/students.contacts-shape.test.ts | FUNCTION close | function wrapper half missing or written with a non-spec prefix/colon; wrapper added or marker normalized |
| packages/domains/education-platform/src/contracts/curriculum-versions.contracts.ts | CONTRACT close | contract END missing or duplicated; END added or the redundant second close removed |
| packages/domains/education-platform/src/db/preflight-node-id.ts | FUNCTION open | function wrapper half missing or written with a non-spec prefix/colon; wrapper added or marker normalized |
| packages/domains/education-platform/src/db/schemas/index.ts | BLOCK open; BLOCK close | block END missing, duplicate, or naming a different START; marker added/renamed to close its own START |
| packages/domains/education-platform/src/db/schemas/node-progress.ts | CONTRACT close | contract END missing or duplicated; END added or the redundant second close removed |
| packages/domains/education-platform/src/db/schemas/schedules.ts | BLOCK open; BLOCK close | block END missing, duplicate, or naming a different START; marker added/renamed to close its own START |
| packages/domains/education-platform/src/db/schemas/students.ts | BLOCK open; BLOCK close | block END missing, duplicate, or naming a different START; marker added/renamed to close its own START |
| packages/domains/education-platform/src/db/seeds/education-model.ts | FUNCTION close | function wrapper half missing or written with a non-spec prefix/colon; wrapper added or marker normalized |
| packages/domains/education-platform/src/frontend/api/organizations.api.ts | BLOCK open | block END missing, duplicate, or naming a different START; marker added/renamed to close its own START |
| packages/domains/education-platform/src/frontend/entities/exam/exam.model.ts | CONTRACT open; CONTRACT open; CONTRACT open | contract END missing or duplicated; END added or the redundant second close removed |
| packages/domains/education-platform/src/frontend/entities/meet/meet.api.ts | FUNCTION open; FUNCTION open; FUNCTION open; FUNCTION open; FUNCTION open; FUNCTION open; FUNCTION open; FUNCTION open; FUNCTION open; FUNCTION open | function wrapper half missing or written with a non-spec prefix/colon; wrapper added or marker normalized |
| packages/domains/education-platform/src/frontend/entities/rbac/membership.policy.ts | FUNCTION open; FUNCTION open; FUNCTION open; FUNCTION open; FUNCTION open; FUNCTION open; FUNCTION open; FUNCTION open; FUNCTION open; FUNCTION open | function wrapper half missing or written with a non-spec prefix/colon; wrapper added or marker normalized |
| packages/domains/education-platform/src/frontend/entities/schedule/schedule.api.ts | FUNCTION open | function wrapper half missing or written with a non-spec prefix/colon; wrapper added or marker normalized |
| packages/domains/education-platform/src/frontend/entities/student/student.api.ts | FUNCTION open; FUNCTION open; FUNCTION open; FUNCTION open; FUNCTION open; FUNCTION open; FUNCTION open; FUNCTION open; FUNCTION open; FUNCTION open | function wrapper half missing or written with a non-spec prefix/colon; wrapper added or marker normalized |
| packages/domains/education-platform/src/frontend/features/calendar/schedule-record/lib.test.ts | FUNCTION close; FUNCTION close; FUNCTION close; FUNCTION close | function wrapper half missing or written with a non-spec prefix/colon; wrapper added or marker normalized |
| packages/domains/education-platform/src/frontend/features/exam-chat/composables/use-exam-session-orchestrator.ts | CONTRACT close | contract END missing or duplicated; END added or the redundant second close removed |
| packages/domains/education-platform/src/frontend/features/exam-chat/ui/openui/ExamMcqQuestion.vue | CONTRACT open (anonymous) | contract END missing or duplicated; END added or the redundant second close removed |
| packages/domains/education-platform/src/frontend/features/rbac-overrides-admin/__tests__/operator-page-scrollports.test.ts | FUNCTION close; FUNCTION close | function wrapper half missing or written with a non-spec prefix/colon; wrapper added or marker normalized |
| packages/domains/education-platform/src/frontend/features/roles-admin/memberships-panel.vue | BLOCK open | block END missing, duplicate, or naming a different START; marker added/renamed to close its own START |
| packages/domains/education-platform/src/frontend/widgets/create-meet-dialog/ui.test.ts | FUNCTION close; FUNCTION close; FUNCTION close | function wrapper half missing or written with a non-spec prefix/colon; wrapper added or marker normalized |
| packages/domains/education-platform/src/frontend/widgets/meet/sidebar-current-call/ui.vue | FUNCTION close | function wrapper half missing or written with a non-spec prefix/colon; wrapper added or marker normalized |
| packages/domains/education-platform/src/frontend/widgets/schedule-record-panel/panel-actions.test.ts | BLOCK open | block END missing, duplicate, or naming a different START; marker added/renamed to close its own START |
| packages/domains/education-platform/src/frontend/widgets/student-calendar/ui.test.ts | FUNCTION close | function wrapper half missing or written with a non-spec prefix/colon; wrapper added or marker normalized |
| packages/domains/education-platform/src/frontend/widgets/student-enrollments/enroll-dialog.test.ts | FUNCTION close; FUNCTION close; FUNCTION close; FUNCTION close; FUNCTION close; FUNCTION close | function wrapper half missing or written with a non-spec prefix/colon; wrapper added or marker normalized |
| packages/domains/education-platform/src/locales/__tests__/calendar-locale-parity.test.ts | FUNCTION close | function wrapper half missing or written with a non-spec prefix/colon; wrapper added or marker normalized |
| packages/domains/education-platform/src/locales/__tests__/dashboards-locale-parity.test.ts | FUNCTION close; FUNCTION close; FUNCTION close; FUNCTION close; FUNCTION close; FUNCTION close | function wrapper half missing or written with a non-spec prefix/colon; wrapper added or marker normalized |
| packages/domains/education-platform/src/locales/__tests__/homework-locale-parity.test.ts | FUNCTION close | function wrapper half missing or written with a non-spec prefix/colon; wrapper added or marker normalized |
| packages/domains/education-platform/src/locales/__tests__/school-staff-dashboard-locale-parity.test.ts | FUNCTION close; FUNCTION close; FUNCTION close; FUNCTION close | function wrapper half missing or written with a non-spec prefix/colon; wrapper added or marker normalized |
| packages/domains/education-platform/src/locales/__tests__/subject-archival-locale-parity.test.ts | FUNCTION close; FUNCTION close | function wrapper half missing or written with a non-spec prefix/colon; wrapper added or marker normalized |
| packages/domains/education-platform/src/locales/__tests__/whiteboard-create-locale-parity.test.ts | FUNCTION close; FUNCTION close | function wrapper half missing or written with a non-spec prefix/colon; wrapper added or marker normalized |
| packages/domains/education-platform/src/schemas/assessments.schemas.ts | FUNCTION open; FUNCTION open; FUNCTION open | function wrapper half missing or written with a non-spec prefix/colon; wrapper added or marker normalized |
| packages/domains/education-platform/src/schemas/auth.schemas.ts | BLOCK open | block END missing, duplicate, or naming a different START; marker added/renamed to close its own START |
| packages/domains/education-platform/src/schemas/school-staff.schemas.ts | BLOCK open | block END missing, duplicate, or naming a different START; marker added/renamed to close its own START |
| packages/domains/education-platform/src/schemas/student-event-codes.schemas.ts | BLOCK open | block END missing, duplicate, or naming a different START; marker added/renamed to close its own START |
| packages/domains/education-platform/src/schemas/student-events.schemas.ts | BLOCK open (anonymous) | block END missing, duplicate, or naming a different START; marker added/renamed to close its own START |
| packages/domains/education-platform/src/utils/document-title.ts | FUNCTION close | function wrapper half missing or written with a non-spec prefix/colon; wrapper added or marker normalized |
| packages/platform/backend/src/index.ts | BLOCK open; BLOCK open; BLOCK close; BLOCK close | block END missing, duplicate, or naming a different START; marker added/renamed to close its own START |
| packages/platform/backend/src/modules/actors/actors.service.ts | BLOCK close | block END missing, duplicate, or naming a different START; marker added/renamed to close its own START |
| packages/platform/backend/src/modules/agent-runtime/__tests__/claim-cas-timezone.test.ts | BLOCK close | block END missing, duplicate, or naming a different START; marker added/renamed to close its own START |
| packages/platform/backend/src/modules/agent-runtime/materializer/ephemeral-materializer.test.ts | BLOCK open | block END missing, duplicate, or naming a different START; marker added/renamed to close its own START |
| packages/platform/backend/src/modules/agents-registry/agents-registry.service.test.ts | BLOCK open | block END missing, duplicate, or naming a different START; marker added/renamed to close its own START |
| packages/platform/backend/src/modules/agents/agents.service.ts | BLOCK open | block END missing, duplicate, or naming a different START; marker added/renamed to close its own START |
| packages/platform/backend/src/modules/auth/better-auth/better-auth.factory.ts | FUNCTION close; FUNCTION close | function wrapper half missing or written with a non-spec prefix/colon; wrapper added or marker normalized |
| packages/platform/backend/src/modules/billing/billing-webhook.controller.ts | FUNCTION close | function wrapper half missing or written with a non-spec prefix/colon; wrapper added or marker normalized |
| packages/platform/backend/src/modules/billing/services/billing-cron.service.ts | BLOCK open; BLOCK close | block END missing, duplicate, or naming a different START; marker added/renamed to close its own START |
| packages/platform/backend/src/modules/billing/services/quota-extension.service.ts | FUNCTION open; FUNCTION close | function wrapper half missing or written with a non-spec prefix/colon; wrapper added or marker normalized |
| packages/platform/backend/src/modules/cache/cache.service.ts | BLOCK close; BLOCK close | block END missing, duplicate, or naming a different START; marker added/renamed to close its own START |
| packages/platform/backend/src/modules/mailbox/mailbox.module.ts | FUNCTION close; BLOCK close | mixed marker defects; each marker repaired against the declaration it belongs to |
| packages/platform/backend/src/modules/rbac/rbac.admin.controller.test.ts | BLOCK open; BLOCK close | block END missing, duplicate, or naming a different START; marker added/renamed to close its own START |
| packages/platform/backend/src/modules/runtime-config/runtime-config.controller.ts | BLOCK close | block END missing, duplicate, or naming a different START; marker added/renamed to close its own START |
| packages/platform/backend/src/modules/storage/storage.controller.ts | BLOCK close | block END missing, duplicate, or naming a different START; marker added/renamed to close its own START |
| packages/platform/backend/src/modules/storage/storage.service.ts | FUNCTION open | function wrapper half missing or written with a non-spec prefix/colon; wrapper added or marker normalized |
| packages/platform/backend/src/modules/users/__tests__/users.roles.guard.test.ts | BLOCK open | block END missing, duplicate, or naming a different START; marker added/renamed to close its own START |
| packages/platform/core/src/scalars.factory.ts | FUNCTION open | function wrapper half missing or written with a non-spec prefix/colon; wrapper added or marker normalized |
| packages/platform/db/src/schemas/scalars.ts | BLOCK open | block END missing, duplicate, or naming a different START; marker added/renamed to close its own START |
| packages/platform/frontend/src/components/dialogs/__tests__/alert-dialog-mode.source.test.ts | FUNCTION close; FUNCTION close | function wrapper half missing or written with a non-spec prefix/colon; wrapper added or marker normalized |
| packages/platform/frontend/src/components/dialogs/__tests__/dialog-a11y.test.ts | FUNCTION close; FUNCTION close; FUNCTION close | function wrapper half missing or written with a non-spec prefix/colon; wrapper added or marker normalized |
| packages/platform/frontend/src/composables/index.ts | BLOCK open; BLOCK open; BLOCK open; BLOCK open; BLOCK open; BLOCK open; BLOCK open; BLOCK close; BLOCK close; BLOCK close; BLOCK close; BLOCK close; BLOCK close; BLOCK close | block END missing, duplicate, or naming a different START; marker added/renamed to close its own START |
| packages/platform/frontend/src/core/index.ts | BLOCK open; BLOCK open; BLOCK open; BLOCK open; BLOCK close; BLOCK close; BLOCK close; BLOCK close | block END missing, duplicate, or naming a different START; marker added/renamed to close its own START |
| packages/platform/frontend/src/index.ts | BLOCK open; BLOCK close | block END missing, duplicate, or naming a different START; marker added/renamed to close its own START |
| packages/platform/transport/src/accounts.factory.ts | BLOCK open; BLOCK open; BLOCK close | block END missing, duplicate, or naming a different START; marker added/renamed to close its own START |
| packages/platform/transport/src/feeds.factory.ts | BLOCK open; BLOCK open; BLOCK close | block END missing, duplicate, or naming a different START; marker added/renamed to close its own START |
| packages/platform/transport/src/index.ts | BLOCK open; BLOCK open; BLOCK open; BLOCK open; BLOCK open; BLOCK open; BLOCK open; BLOCK open; BLOCK close; BLOCK close; BLOCK close; BLOCK close; BLOCK close; BLOCK close; BLOCK close; BLOCK close | block END missing, duplicate, or naming a different START; marker added/renamed to close its own START |
| packages/platform/transport/src/notifications.factory.ts | BLOCK open; BLOCK close | block END missing, duplicate, or naming a different START; marker added/renamed to close its own START |
| packages/platform/transport/src/platform-contract-config.ts | CONTRACT open; CONTRACT close | contract END missing or duplicated; END added or the redundant second close removed |
| packages/platform/transport/src/users.factory.ts | CONTRACT open; CONTRACT open; CONTRACT open; CONTRACT open; CONTRACT open; CONTRACT open; CONTRACT open; CONTRACT open; CONTRACT open; CONTRACT open | contract END missing or duplicated; END added or the redundant second close removed |
| packages/platform/transport/src/webhooks.factory.ts | BLOCK open; BLOCK close | block END missing, duplicate, or naming a different START; marker added/renamed to close its own START |

Плюс `packages/platform/backend/src/modules/billing/services/billing-webhook-inbox.service.ts` —
не unpaired, а 2 `complexity-blocks` (processOne/drain), разбит на блоки.

---

## 7. Что сознательно НЕ исправлено

1. **`examination-question-preview.vue`** — другой сессией в этом же worktree уже правятся
   `examination-question-editor/*` и `src/locales/*.yml`. В их незакоммиченной версии есть
   настоящий дефект: `<!-- STOP_BLOCK_MCQ_EXPLANATION ... -->` и
   `<!-- END_BLOCK_MCQ_EXPLANATION -->` без соответствующего START_BLOCK_MCQ_EXPLANATION.
   Файл не тронут по требованию задачи; после их правки baseline автоматически сузится.
2. **`use-case-shape` (346) и `invariant-multi-rule` (318)** — это документационные advisories,
   а не гейты; массовая правка 664 текстовых блоков не делалась, они остались в baseline.
3. ~~**170 контрактов без COMPLEXITY_SCORE**~~ — закрыто в §10 (коммит `b1aaca13`).
4. **`// # END_STORE_*`, `START_COMPUTE_*` и прочие семейства `#`-маркеров**, не входящие в
   `CONTRACT/FUNCTION/BLOCK`, детектор не проверяет и я их не трогал.

---

## 8. Проверки

- Плагин: `pnpm run build` — OK; `pnpm run test` — **182 passed, 0 failed**
  (было 161; +21 новых теста: 17/11/13/7/6/17/63/18/30 по suites).
- Foundation: `pnpm run typecheck` — 25/25 tasks successful.
- Детектор на рабочем дереве: unpaired 1 (чужой файл), complexity-blocks 0,
  unpaired regressions против baseline 0.
- `dsh web`: процесс хоста держит старый загруженный плагин; чтобы `spec_guard_grace` увидел
  новый `lib/grace.js`, нужен рестарт/перезагрузка плагина. Я ничего не перезапускал.

## 9. Артефакты

- Коммит foundation: `b8370a57` (94 файла), baseline v2 — untracked
  `foundation/.vvoc/grace-baseline.json`.
- Плагин: правки в `src/grace.ts`, `src/index.ts`, `lint.graceaudit.test.mjs`, `lib/*` — как и
  просили, НЕ закоммичены (в репозитории остаются прежние незакоммиченные изменения сессии).


---

## 10. Дополнение: закрытие complexity-missing (коммит `b1aaca13`)

По запросу «фиксим пункт 2» добавлены оценки всем 170 контрактам без `COMPLEXITY_SCORE`.

- Формула: `score = 1 + число точек ветвления в теле функции` (if/else-if, for/while/do,
  case, catch, тернарник, `&&`/`||`), потолок 10. Значения не копировались из других контрактов.
- Распределение: 94×1, 33×2, 15×3, 9×4, 5×5, 4×6, 1×7, 2×8, 1×9, 6×10.
- 9 контрактов получили score > 7. У 7 из них сегментация уже была внутри тела; двум
  (`ConversationsRelayService.resolveActiveRuns`, `recallReportText`) добавлены блоки
  `RESOLVE_RUN_ROWS`/`CLASSIFY_RUN_LINKS` и `RECALL_GUARD`/`RECALL_THREAD_TAIL`/`RECALL_FAILURE`.
- Коммит: 50 файлов, +179 строк — 170 полей `COMPLEXITY_SCORE` и 9 маркеров блоков; не-комментарных
  изменений нет. `pnpm run typecheck` — 25/25.
- Детектор: `complexity-missing` 170 → 0, `complexity-blocks` 0.
- Baseline v2 пересобран: **283 файла, 665 записей** (346 use-case, 318 invariant,
  1 unpaired в чужом файле); regressions 0.

### Обнаруженное ограничение детектора (закрыто в §11)

Правило `complexity-blocks` проверяло наличие `START_BLOCK_` в ФАЙЛЕ, а не в теле
конкретной функции. Поэтому 5 контрактов с уже существовавшим score > 7 не попадали в находки:

| файл | функция | score |
|---|---|---:|
| `backend/examinations/services/examination-question-bank.service.ts` | rehomeQuestion | 8 |
| `backend/examinations/services/question-selection.service.ts` | checkAvailability | 8 |
| `backend/examinations/services/question-translation.service.ts` | translateQuestion | 9 |
| `backend/examinations/services/question-translation.service.ts` | translateMcqExplanation | 8 |
| `frontend/widgets/curriculum-nodes/editor/ui.vue` | CurriculumEditor | 9 |

Это отдельный возможный follow-up: сделать правило функционально-скоупным и добавить блоки в эти
5 функций (после этого `complexity-blocks` станет честно нулевым по всему корпусу).


---

## 11. Дополнение 2: unpaired в preview.vue и function-scoped complexity-blocks

### 11.1 `examination-question-preview.vue`

Настоящий дефект: в шаблоне стоял `<!-- STOP_BLOCK_MCQ_EXPLANATION ... -->` (опечатка
`STOP_` вместо `START_`), а закрывающий `<!-- END_BLOCK_MCQ_EXPLANATION -->` был. Исправлено
одной строкой:

```
- <!-- STOP_BLOCK_MCQ_EXPLANATION: ... -->
+ <!-- START_BLOCK_MCQ_EXPLANATION: ... -->
```

Файл принадлежит другой сессии (в нём есть её незакоммиченные правки), поэтому фикс оставлен
в рабочем дереве и **не закоммичен**: иначе в коммит попала бы вся её незавершённая работа.
Детектор на рабочем дереве: `unpaired-marker` = 0.

### 11.2 `complexity-blocks` стало function-scoped

`src/grace.ts`:
- `DeclarationSite` теперь хранит `bodyStart`/`bodyEnd`; правило проверяет `START_BLOCK` внутри
  тела конкретной функции, а не в файле.
- Учитываются обе формы маркера: `START_BLOCK_<NAME>` и `START_BLOCK: <desc>` (диалект
  colon-форм, которым размечены `translateQuestion`/`translateMcqExplanation`).
- Для файлов без AST-декларации (`.vue`) остаётся fallback на файловый scope — задокументировано.
- Тесты: 63 → 66 в `lint.graceaudit.test.mjs` (блок «в другом месте файла» больше не
  удовлетворяет правило; блок в теле и colon-форма — удовлетворяют). Всего тестов плагина: 185.

### 11.3 Разбор 5 контрактов

| контракт | score | вердикт |
|---|---:|---|
| `ExaminationQuestionBankService.rehomeQuestion` | 8 → 1 | тело линейное (0 точек ветвления); у контракта нет `START_FUNCTION`, поэтому правило его не проверяло — оценка исправлена для консистентности |
| `QuestionSelectionService.checkAvailability` | 8 → 1 | тело линейное; это была единственная function-scoped `complexity-blocks`-находка |
| `QuestionTranslationService.translateQuestion` | 9 | уже сегментирован colon-блоками `START_BLOCK: LoadAndAuthorize` и т.д. — после поддержки colon-формы правило проходит |
| `QuestionTranslationService.translateMcqExplanation` | 8 | то же (colon-блоки) |
| `curriculum-nodes/editor/ui.vue` `CurriculumEditor` | 9 | в `<script setup>` есть блоки (`START_BLOCK_EDITOR_PROPS` и др.); для `.vue` действует файловый fallback |

Коммит **`e1d576f2`** `fix(grace): correct the inflated COMPLEXITY_SCORE of two linear handlers`
— 2 файла, 2 строки. Проверки: `complexity-missing` 0, `complexity-blocks` 0,
`pnpm run typecheck` 25/25, baseline v2 — **282 файла / 664 записи** (346 use-case, 318 invariant).

Остаток долга: только `use-case-shape` (346) и `invariant-multi-rule` (318) — текстовые
advisories, плюс незакоммиченный фикс в preview.vue.
