# GRACE DoD delivery: publishable engine + ESLint + CLI + foundation gate

Дата: 2026-11-26. Ветка dsh-plugins: `main`.

## 1. Что теперь есть

Один движок и три потребителя:

```
@alexquidditch/dsh-spec-guard@0.2.1
  ./grace   — auditGraceFile / scanMarkers / baseline v2 (pure engine)
  ./eslint  — ESLint plugin: unpaired-marker, complexity-blocks, complexity-missing
  bin       — dsh-spec-guard grace audit ... (repo-wide gate, --fail-on, --baseline, --json)
```

- Engine вынесен из `dsh-vv-spec-guard/src/grace.ts` в новый пакет
  `packages/dsh-spec-guard/src/grace.ts`.
- ESLint-правила не дублируют логику: каждое вызывает `auditGraceFile`; результат кэшируется
  на `SourceCode` (WeakMap), поэтому N правил на файл = один парс.
- `GraceFinding.displayLine` заполняется для `unpaired-marker` (строка маркера) и
  `complexity-*` (строка `START_CONTRACT`) — редактор подсвечивает нужную строку, а не файл.
- CLI: `--repo-root`, повторяемые `--scope`/`--exclude`, `--fail-on`, `--baseline`,
  `--accept`, `--json`, exit 0/1/2. Baseline v2, ratchet.
- Тесты пакета: `test/eslint.test.mjs` (RuleTester) + `test/cli.test.mjs` (exit codes,
  baseline, JSON). `pnpm test` пакета зелёный.

## 2. Публикация

GitHub Packages требует scope владельца репозитория, поэтому пакет опубликован как
**`@alexquidditch/dsh-spec-guard@0.2.1`** (bin/CLI называется `dsh-spec-guard`; unscoped
имя `dsh-spec-guard` GitHub Packages не принимает).

- Коммиты dsh-plugins (запушены в `origin/main`):
  - `3c9c791` feat(grace): extract publishable dsh-spec-guard package
  - `4e67e21` ci(grace): pin pnpm in the publish workflow
- Workflow: `.github/workflows/publish-dsh-spec-guard.yml` (`workflow_dispatch` или тег
  `dsh-spec-guard-v*`), `packages: write`, `setup-node` с registry/scope.
- Успешный run: **45811004908**; лог:
  `📦 @alexquidditch/dsh-spec-guard@0.2.1 → https://npm.pkg.github.com/`
  `✅ Published package @alexquidditch/dsh-spec-guard@0.2.1`.
- Локальный `npm publish` из этой машины невозможен: токен в `~/.npmrc` даёт 401
  (`User cannot be authenticated`), а `gh auth token` не имеет `write:packages/read:packages`.
  Публикация выполнена через GITHUB_TOKEN workflow — это штатный путь.

## 3. Foundation

Коммит **`a2ac27ba`** `chore(grace): gate structural GRACE and wire the spec-guard toolchain`
(14 файлов).

- `packages/eslint-configs/eslint.config.mjs`: блок `graceMarkup` для `**/*.{ts,tsx,vue}`;
  три правила — `error`. Это даёт подсветку в редакторе и ошибки в `pnpm lint`; правила
  применяются и в CI `test-all`, и в `test-products` (domain-only PR).
- `pnpm grace:audit`: `dsh-spec-guard grace audit --repo-root . --scope packages --scope
  eslint.config.ts --fail-on unpaired-marker,complexity-blocks,complexity-missing`.
- `scripts/verify-overlay.sh`: `run_gate grace pnpm grace:audit` добавлен в baseline
  (после typecheck/lint/test).
- `.github/workflows/ci.yml`: новый job `grace` + paths-filter `grace` на `packages/**`,
  `scripts/**`, `eslint.config.ts`, `.vvoc/grace-baseline.json`, workflow; ставит зависимости
  с `NODE_AUTH_TOKEN` (packages:read) и запускает `pnpm grace:audit`.
- Docs: `tests/test_guide.md` (4-й шаг DoD + раздел GRACE), `.agents/skills/mode-qa/SKILL.md`,
  `.agents/shared/gate-integrity-catalog.md` (eslint-disable GRACE-правил и рост baseline —
  признаки ослабления гейта, GI-8/GI-10).
- `.npmrc`: scope registry; зависимость сейчас `file:vendor/dsh-spec-guard-0.2.1.tgz`.
- Причина tarball: локальный токен не может читать GitHub Packages (401), поэтому
  registry-зависимость сломала бы локальный `pnpm install`. Код в tarball — тот же 0.2.1
  (в опубликованном пакете дополнительно поле `packageManager`; на поведение не влияет).
- Переключение на registry (после токена с `read:packages`):
  1. `gh auth refresh -s read:packages` (или PAT с read:packages);
  2. в `package.json` и `packages/eslint-configs/package.json` заменить `file:...` на `"0.2.1"`;
  3. удалить `vendor/dsh-spec-guard-0.2.1.tgz`; `pnpm install`.
- В коммит также попали три EOF-newline фикса (`events-feed` barrels, `users.module.ts`),
  без которых `pnpm lint` не был зелёным.

## 4. Проверки (все выполнены)

| проверка | результат |
|---|---|
| `packages/dsh-spec-guard: pnpm test` | ESLint RuleTester + CLI tests — passed |
| `dsh-vv-spec-guard: pnpm test` (движок через re-export) | **185 passed, 0 failed** |
| `dsh-spec-guard grace audit` в foundation | 2 686 файлов / 2 218 graced; структурных 0; 346 use-case + 318 invariant (не гейтятся); exit 0 |
| `pnpm lint` в foundation | exit 0, 41 pre-existing warning, 0 errors |
| `pnpm install --frozen-lockfile` | OK (tarball + lock) |
| ESLint probe (`--stdin`, unpaired START_BLOCK) | error `@alexquidditch/dsh-spec-guard/unpaired-marker` на строке маркера |
| `pnpm exec eslint --print-config` | три GRACE-правила присутствуют |
| YAML (`ci.yml`, publish workflow) | Ruby YAML parse OK |
| `bash -n scripts/verify-overlay.sh` | OK |
| publish workflow | run 45811004908 success; package 0.2.1 published |

## 5. Что осталось

1. **Registry-зависимость в foundation** — переключить после появления токена с
   `read:packages` (шаги выше). Пока foundation ставится из vendor tarball; CI работает.
2. **`dsh-vv-spec-guard` миграция** (re-export `src/grace.ts`, `package.json` dependency,
   `pnpm-lock`, `lib/grace.*`) лежит в рабочем дереве, **не закоммичена**: в этом репозитории
   остаются незакоммиченными изменения предыдущей сессии, и коммитить их частично нельзя без
   риска смешать несвязанную работу. Локально DSH-плагин уже использует новый пакет и проходит
   185 тестов. Когда рабочее дерево будет готово к коммиту — stage эти 5 файлов.
3. Prose-долг (`use-case-shape` 346, `invariant-multi-rule` 318) остаётся вне гейта; baseline
   v2 untracked (664 записи) по-прежнему можно использовать через `--baseline`.

## 6. Быстрый старт в редакторе

VS Code / JetBrains ESLint подхватят правила из `packages/eslint-configs/eslint.config.mjs`.
Проверка вручную:

```bash
cd foundation
pnpm exec eslint packages/platform/frontend/src/composables/timezone.ts   # clean
pnpm grace:audit                                                           # repo gate
```

Для проверки ошибки без правки файлов:

```bash
printf '// START_MODULE_CONTRACT:\n//   PURPOSE: probe\n// END_MODULE_CONTRACT\n// START_BLOCK_PROBE\n' \
  | pnpm exec eslint --stdin --stdin-filename packages/platform/backend/src/__grace_probe.ts
```
