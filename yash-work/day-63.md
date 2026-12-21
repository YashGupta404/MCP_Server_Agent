# Day 63 — 2026-12-18

## Goal
Put the whole POC into production repo `hix-ui` as ONE module (frontend Nx lib + backend .NET project), plug it in,
then run hix-ui locally to see it work. POC repo stays unchanged (copy, not move).

## Status checks
- hix-ui `origin/main` unchanged (HIX-39 skeleton): still Angular 20.3.34, Satori 0.2.0, TypeScript 5.8.3 -> the
  mentor's package.json upgrade (yash-work/hix-ui-package-json-changes.txt) is not in yet. `feature/HIX-40-ci-quality-gates`
  got a new commit (d41421f).
- Local prerequisites still missing: Docker Desktop not running, .NET SDK 10.0.4xx (have 10.0.302; global.json needs
  10.0.401+), `CLOUDSMITH_API_KEY` not set, `web.test` hosts entry missing, ghcr.io login unknown.
  -> nothing in hix-ui can be installed/built/run yet.

## Step 1 — frontend module (done, not built yet)
- Branch `feature/hix-poc-module` in `C:\Users\ygupta\OneDrive - Hyland\hix-ui` (local only, not pushed; rename to the
  Jira key when we have one).
- New Nx lib `libs/hix-poc` (same layout as `libs/shared/auth`): `project.json` (name `hix-poc`, prefix `agent`, tags
  `type:feature`, `scope:hix-poc`), `tsconfig*.json`, `jest.config.ts`, `eslint.config.js` (selector prefix `agent`, the
  POC's prefix), `src/test-setup.ts`, `README.md`, `src/index.ts`.
- Copied unchanged from `agent-ng`: `src/app/{services,types,utils,views}` -> `libs/hix-poc/src/lib/`, global styles ->
  `src/lib/hix-poc.styles.scss` (not wired yet), `public/{i18n,hyland-agent-logo.png,configs.json}` -> `src/assets/`.
- New `src/lib/hix-poc.module.ts` = `HixPocModule`: the POC routes (`sign-in`, `systems`, `documents`, `admin`) under a
  parent route that loads `configs.json` once (the POC did that in `main.ts`), ngx-translate http loader (`i18n/`,
  `extend: true`), `ThemeService.init()` (was in AppComponent).
- Plug-in (production side, 3 small edits):
  - `tsconfig.base.json`: path `@hix-ui/hix-poc` -> `libs/hix-poc/src/index.ts`.
  - `src/app/app.routes.ts`: `{ path: '', canActivate: [authenticationGuard], loadChildren: HixPocModule }` before `**`
    (mounted at root so the POC's absolute navigations `/systems`, `/documents`, `/admin` keep working).
  - `project.json` build assets: `libs/hix-poc/src/assets` -> web root (dev + production configs).
- Lib `configs.json` set to web mode: `bffBaseUrl` "" (same origin as the hix-ui BFF), `idpEnabled` false, no login hint.

## Known gaps (to fix when it builds)
- Versions: lib code needs Angular 22 / Satori 0.4.2 / satori-viewer / pdfjs-dist / ngx-translate http-loader (mentor's
  package.json change). After Satori 0.4.2, hix-ui `app.config.ts` imports `provideSatori` from `.../providers`.
- Login: POC `AgentAuthService` uses `chrome.identity` + `X-BFF-Session`; in hix-ui the user is already logged in by
  Duende (cookie + `X-CSRF: 1`). `BffApiService` needs a web mode (no session header, CSRF header).
- Chrome APIs (tab, page text, side panel) are not available in a web page: detection / per-tab features need the
  extension (bridge) or stay off.
- Global Satori theme styles of the POC are not wired (check hix-ui `src/styles.scss`).
- Build budget `anyComponentStyle` max 4 kB in hix-ui production config; several POC component SCSS files are bigger.
- Backend: POC BFF endpoints (`/api/...`) don't exist in hix-ui yet -> step 2 (backend module).

## Bug fix — context not re-detected right away on page change (any app)
Example: Jira story -> epic in the same tab; panel kept showing the old record / old documents.
Causes:
1. SPAs change the URL before the new record is drawn -> page text read too early -> old record or "not found".
2. "Not found" was cached per URL -> never retried on that page.
3. Title-only changes didn't trigger a check.
4. Old record + documents stayed on screen during re-detection; a slow old answer could overwrite a newer one.
Fix (POC repo, agent-ng):
- `context-detector.service.ts`: `captureSettledPageText()` reads the page again every 400 ms until the text stops
  changing (max 2.5 s). Tab `title` changes now also trigger a check.
- `record-context.service.ts`: uses the settled read; drops the result if the tab moved to another URL meanwhile;
  "not found" is no longer cached.
- `documents.view.ts`: on a new URL the old record/documents are cleared at once and "Detecting" shows; debounce
  350 -> 200 ms; sequence guard so only the latest detection is applied.
Built, configs.json re-pointed to oifsdev, packaged, unzipped to Desktop\hix-extension.
