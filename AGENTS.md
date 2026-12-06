# Misskey – AI Agent Guide

This file is the single source of truth for AI coding agents (Claude Code / OpenAI Codex / GitHub Copilot etc.) operating in the Misskey repository. It collects **absolute prohibitions and minimum checks** shared across all three ingestion paths:

- **Claude Code**: pulled in via `@AGENTS.md` from the root `CLAUDE.md`. Detailed procedures and conventions live in `.claude/skills/` (auto-indexed by description).
- **OpenAI Codex**: reads the root `AGENTS.md` directly (skill entries are in `.agents/skills/`, pointing to `.claude/skills/`).
- **GitHub Copilot**: ingested via `.github/copilot-instructions.md` (a mirror of this file's rules for Copilot code review).

General contributor conventions (how to file Issues / PRs, ActivityPub extensions, etc.) are in [CONTRIBUTING.md](CONTRIBUTING.md). This file is scoped to what an AI must **not** get wrong when writing, fixing, or shipping code.

---

## Absolute Prohibitions

Violations will cause CI failures / production incidents / shared-environment corruption. Comply strictly.

### Code & Data

1. **Never add a new file to an AGPL-controlled directory without the SPDX header.**
   - Targets: new `.ts` / `.js` / `.cjs` / `.mjs` / `.vue` / `.scss` / `.html` files.
   - CI scope is determined by the `directories` array in [.github/workflows/check-spdx-license-id.yml](.github/workflows/check-spdx-license-id.yml) (`*.config.{ts,js,cjs,mjs}` and `*eslint*` are excluded).
   - Missing headers will fail the CI `spdx` job.
   - `packages/misskey-js` is an MIT-licensed sub-package; do **not** stamp the AGPL header on it (follow the sub-package's own `package.json` / `LICENSE` / existing file headers).

   `.ts` / `.js` / `.cjs` / `.mjs` / `.scss`:

   ```text
   /*
    * SPDX-FileCopyrightText: syuilo and misskey-project
    * SPDX-License-Identifier: AGPL-3.0-only
    */
   ```

   `.vue` / `.html` (HTML comment form):

   ```text
   <!--
   SPDX-FileCopyrightText: syuilo and misskey-project
   SPDX-License-Identifier: AGPL-3.0-only
   -->
   ```

2. **Do not manually edit any locale YAML other than `locales/ja-JP.yml`.**
   - All other language files (`en-US.yml` and everything except `ja-JP.yml`) are Crowdin auto-delivery targets. Manual edits will be overwritten on the next sync.
   - Basis: [locales/README.md](locales/README.md) and [crowdin.yml](crowdin.yml) (`ja-JP.yml` → `locales/%locale%.yml` sync config).

3. **Do not edit merged migration files.**
   - Target: `packages/backend/migration/{unixMs}-{name}.js` already merged into `develop` / `master`.
   - Altering history in production causes severe data inconsistency.
   - If a schema change is needed, create a **new file with a new timestamp** (`node -e "console.log(Date.now())"` to generate one).
   - New migrations must implement both `up()` and `down()`, and pass `pnpm --filter backend check-migrations` (TypeORM schema builder pending DDL check).

### Git / Repository Operations

4. **Do not `git push --force` / `--force-with-lease` to `main` / `develop` / `master`** (may destroy others' work).
5. **Do not bypass hooks with `git commit --no-verify`** (defeats lint / format / SPDX checks).
6. **Do not `git commit --amend` already-merged or already-pushed commits** (breaks history integrity).
7. **Do not `git reset --hard` / `git branch -D` someone else's branch.**
8. **Do not change `git config` without the user's explicit consent** (especially `user.name` / `user.email` / `commit.gpgsign`).

### Issues / PRs / External Communication

9. **Do not merge / close / force-push a PR without the user's explicit instruction.**
10. **Do not send to any external service (GitHub comments / Slack / email, etc.) without the user's explicit instruction.**
11. **Do not commit secrets or credentials** (production values in `.config/*.yml`, `.env` files, API tokens, private keys, etc.).
12. **Do not file vulnerability reports through normal Issues / PRs** (refer to the `creating-issues-and-prs` skill for the correct process).

### Skill Invocation

These are not waived by upstream skill execution, prior knowledge, or memory contents.

13. **Do not edit or add files under `packages/backend/` without consulting the `working-on-backend` skill.**
14. **Do not edit or add files under `packages/frontend/` without consulting the `working-on-frontend` skill.**
15. **Do not commit / create a PR / hand work back to the user without consulting the `shipping-misskey-change` skill.**
16. **Do not file an Issue / PR without consulting the `creating-issues-and-prs` skill** (includes vulnerability report rules).

### CaptRAW Fork-Specific Rules

17. **Use Docker Compose for CaptRAW deployment; keep production, development and rehearsal projects, networks, secrets and data isolated. Do not add Kubernetes charts.**
18. **Do not manually edit any locale YAML other than `locales/ja-JP.yml` and `locales/zh-CN.yml`.**
19. **If a phone-number-required registration flow is enabled, maintain consistency of dependent UI / API.**
20. **Record OIDC / SMS feature changes in CHANGELOG.md.**

---

## Minimum Checks Before Shipping

Each agent should consult the [shipping-misskey-change skill](.claude/skills/shipping-misskey-change/SKILL.md). Even when the skill is unavailable, the following checks are mandatory:

1. **Lint**: `pnpm lint` passes (typecheck + eslint, all packages).
2. **Backend API changes**: run `pnpm build-misskey-js-with-types` and include the diff under `packages/misskey-js/src/autogen/` in the commit.
3. **Entity / migration changes**: `pnpm --filter backend check-migrations` passes with 0 pending DDL; new migrations implement both `up()` and `down()`.
4. **New files**: SPDX header added (`.vue` / `.html` use HTML comment form; everything else uses TS comment form).
5. **User-facing changes**: add a line `- <Feat|Enhance|Fix>: <summary>` under the appropriate subsection (`### General` / `### Client` / `### Server`) in `## Unreleased` of `CHANGELOG.md`.
6. **Locale safety**: after editing `locales/`, verify `git diff --name-only develop -- 'locales/*.yml' | grep -v '^locales/ja-JP\.yml$'` is empty (no diff outside ja-JP.yml).

### Validation Commands

Use the most specific command first; widen to full-build if needed.

| Purpose | Command |
| --- | --- |
| Full lint (typecheck + eslint) | `pnpm lint` |
| Backend unit test | `pnpm --filter backend test` |
| Backend e2e test | `pnpm --filter backend test:e2e` |
| Backend federation test | `pnpm --filter backend test:fed` |
| Frontend unit test | `pnpm --filter frontend test` |
| Migration diff check (pending DDL) | `pnpm --filter backend check-migrations` |
| `misskey-js` regeneration (required after API changes) | `pnpm build-misskey-js-with-types` |
| Full build | `pnpm build` |
| Dev server (backend + frontend watch, HMR) | `pnpm dev` |

**Note:** Backend tests (`test` / `test:e2e` / `test:fed`) require `.config/test.yml`. Create it with `ncp .github/misskey/test.yml .config/test.yml` (or `cp .github/misskey/test.yml .config/test.yml`) before running. Configuration YAML is loaded at runtime; no separate compile-config step is required.

## CaptRAW Container Operations

The authoritative deployment guide is [deployment/README.md](deployment/README.md). The deployment root is C:\Service\CaptRAW; source, production, development, rehearsal and backup/data are colocated there.

Use node scripts/stack.mjs <production|development|rehearsal> <infrastructure|migrate|start|stop|status|logs|backup>. Every command fixes both the Compose project and its configuration path. stop affects only the selected environment's gateway and app. Never use global port cleanup or Docker prune for this project.

- Production ingress: EasyTier 10.126.126.168:2999, preserving the remote Nginx upstream. Development: localhost:3000; rehearsal: localhost:3001.
- App containers run an explicitly pinned local image ID; production never mounts source. Migrations run explicitly before app startup, against the selected database only.
- PostgreSQL17 and Redis8 data, credentials and networks are independent per environment. Database and Redis ports are not published. Development/rehearsal app networks are internal; an Nginx gateway exposes only HTTP/WebSocket ingress.
- Configurations and secrets remain outside source and Git. The source .config directory is for isolated tests, not production. Never copy production third-party credentials into development.
- The backup-manager service owns the new15-minute schedule, persistent queue and resticprofile lock. CLI and Admin GUI use its same API. Keep production and development repositories separate. Local snapshots use the configured tiered retention (7 days full, 30 daily and 12 monthly by default) and always retain the newest managed snapshot; failed plaintext checkpoints expire after 14 days only when a newer managed snapshot exists. Cleanup pauses when the newest managed snapshot is more than 24 hours old. Legacy SQL/checkpoints and the old backup service were explicitly retired by the user on2026-10-24; do not recreate them. Real R2/offsite verification is still incomplete and must remain visible. Never start the legacy Windows backup task or host daemon. See deployment/RECOVERY.md for recovery without the GUI.
- No old production stack or upgrade rollback copies remain after the authorized cleanup. Disaster recovery uses retained daily snapshots and the current release via deployment/RECOVERY.md; never overwrite new writes with a stale snapshot.
- Run resource-intensive validation serially. The frontend typecheck needs a 2560MB Node heap; do not run broad builds/tests concurrently with production without adequate isolation and resource limits.
- Old host supervisors, deploy/reset scripts, post-commit port cleanup and duplicate Compose files were removed. Do not recreate their commands.
