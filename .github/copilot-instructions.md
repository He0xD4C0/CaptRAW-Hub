# Copilot Instructions for Misskey

This file serves as the repository-wide instructions for GitHub Copilot. Because `AGENTS.md` may not be available in some Copilot code-review environments, this file alone must contain all rules needed for review and light implementation decisions.

The repository is a pnpm workspace monorepo. The primary implementations are in `packages/backend` (NestJS / TypeORM) and `packages/frontend` (Vue 3). A more detailed guide exists at the repository root in `AGENTS.md` — you may consult it, but you must not omit this file's requirements in favor of simply pointing there.

## Absolute Prohibitions

Violations will cause CI failures / production incidents.

### Code & Data

- **SPDX header required**: when adding new `.ts` / `.js` / `.cjs` / `.mjs` / `.scss` / `.vue` / `.html` files to AGPL-controlled, SPDX CI-targeted directories, the header is mandatory. See `.github/workflows/check-spdx-license-id.yml` for exact scope.

  ```text
  /*
   * SPDX-FileCopyrightText: syuilo and misskey-project
   * SPDX-License-Identifier: AGPL-3.0-only
   */
  ```

  New `.vue` / `.html` files use HTML comment form:

  ```text
  <!--
  SPDX-FileCopyrightText: syuilo and misskey-project
  SPDX-License-Identifier: AGPL-3.0-only
  -->
  ```

  `packages/misskey-js` is an MIT-licensed sub-package; do **not** stamp the AGPL header on it (follow the sub-package's own `package.json` / `LICENSE` / existing file headers).

- **Do not edit any locale YAML other than `locales/ja-JP.yml`.** All other language files are Crowdin auto-delivery targets; manual edits will be overwritten on the next sync.
- **Do not edit merged migrations.** Files under `packages/backend/migration/{timestamp}-*.js` that have already entered `develop` / `master` must never be altered. If a schema change is needed, add a new file with a new timestamp and implement both `up()` and `down()`.
- **Do not commit secrets or credentials** (production values in `.config/*.yml`, `.env` files, API tokens, private keys, etc.).

### Git / Repository Operations

- Do not `git push --force` / `--force-with-lease` to `main` / `develop` / `master`.
- Do not bypass hooks with `git commit --no-verify`.
- Do not `git commit --amend` already-merged or already-pushed commits.
- Do not `git reset --hard` / `git branch -D` someone else's branch.
- Do not change `git config` without the user's explicit consent (especially `user.name` / `user.email` / `commit.gpgsign`).

### Issues / PRs / External Communication

- Do not merge / close / force-push a PR without the user's explicit instruction.
- Do not send to any external service (GitHub comments / Slack / email, etc.) without the user's explicit instruction.

## Minimum Checks Before Shipping

1. `pnpm lint` passes (typecheck + eslint, all packages).
2. If you changed `meta` / `paramDef` / `res` in the backend → run `pnpm build-misskey-js-with-types` and include the diff under `packages/misskey-js/src/autogen/` in the commit.
3. If you changed entities / migrations → `pnpm --filter backend check-migrations` passes with 0 pending DDL; new migrations implement both `up()` and `down()`.
4. New `.ts` / `.js` / `.cjs` / `.mjs` / `.vue` / `.scss` / `.html` files → SPDX header added.
5. User-facing changes → add a line `- <Feat|Enhance|Fix>: <summary>` under the appropriate subsection (`### General` / `### Client` / `### Server`) in `## Unreleased` of `CHANGELOG.md`.
6. If you edited `locales/`, verify `git diff --name-only develop -- 'locales/*.yml' | grep -v '^locales/ja-JP\.yml$'` is empty (no diff outside ja-JP.yml).

## Validation Commands

- Full build: `pnpm build`
- Full lint / typecheck: `pnpm lint`
- Backend unit test: `pnpm --filter backend test`
- Backend e2e test: `pnpm --filter backend test:e2e`
- Backend federation test: `pnpm --filter backend test:fed`
- Frontend test: `pnpm --filter frontend test`
- Migration diff check: `pnpm --filter backend check-migrations`
- `misskey-js` regeneration (required after API changes): `pnpm build-misskey-js-with-types`


Use the most specific command first; widen to full-build if needed.

## CaptRAW Container Operations

The authoritative deployment guide is [deployment/README.md](deployment/README.md). The deployment root is C:\Service\CaptRAW; source, production, development, rehearsal and backup/data are colocated there.

Use node scripts/stack.mjs <production|development|rehearsal> <infrastructure|migrate|start|stop|status|logs|backup>. Every command fixes both the Compose project and its configuration path. stop affects only the selected environment's gateway and app. Never use global port cleanup or Docker prune for this project.

- Production ingress: EasyTier 10.126.126.168:2999, preserving the remote Nginx upstream. Development: localhost:3000; rehearsal: localhost:3001.
- App containers run an explicitly pinned local image ID; production never mounts source. Migrations run explicitly before app startup, against the selected database only.
- PostgreSQL17 and Redis8 data, credentials and networks are independent per environment. Database and Redis ports are not published. Development/rehearsal app networks are internal; an Nginx gateway exposes only HTTP/WebSocket ingress.
- Configurations and secrets remain outside source and Git. The source .config directory is for isolated tests, not production. Never copy production third-party credentials into development.
- The backup Compose service is the only scheduled backup daemon. It dumps every15 minutes to the shared backup/data folder with environment-specific names; preserve distinct backups and protected checkpoints. Do not start the legacy Windows backup task or host daemon.
- Production rollback uses the preserved old database and files. The reconciliation migration's down deliberately keeps preexisting token columns and their data, restoring only prior comments/defaults.
- Run resource-intensive validation serially. The frontend typecheck needs a 2560MB Node heap; do not run broad builds/tests concurrently with production without adequate isolation and resource limits.
- Old host supervisors, deploy/reset scripts, post-commit port cleanup and duplicate Compose files were removed. Do not recreate their commands.

## Editing Hints

Read AGENTS.md and the relevant backend/frontend skills before editing.
