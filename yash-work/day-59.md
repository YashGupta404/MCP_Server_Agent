# Day 59 — 2026-12-11

## Mentor questions (from day 58 follow-up)
- MCP server identity: no service user. It signs in as a person (Authorization Code + PKCE) on the VM:
  `yash.gupta+appintel-staging@hyland.com` (IAM `sub` `0256992c-61c6-4541-942d-72ca4e496f81`), client
  `wsc-f3ec0fd9-47a3-4f03-a67f-28b70100141b` (staging IAM Salesforce-staging confidential client, app key `hfs`).
  This is the username the mentor registers in OnBase.
- Token renewal: access token ~15 min; renewed silently on the next UCEB call with the refresh token saved
  (encrypted) on the VM, also after restarts. Manual sign-in on the VM only if the refresh token expires or is revoked.

## VM health check
- From the laptop: `/hix/gateway-health` 200, BFF 401 (no login, expected), MCP 401 without key, `get_my_identity` with
  key OK.
- On the VM: scheduled tasks "HIX MCP" and "HIX BFF" Running; `mcp.log` shows a silent token refresh (200, 900 s),
  `bff.log` shows normal calls to the MCP. Nothing had stopped.
- Restart commands if needed (VM, admin PowerShell): `Start-ScheduledTask "HIX MCP"`, `Start-ScheduledTask "HIX BFF"`,
  `Start-WebAppPool HixGateway`; logs `C:\hix\logs\{mcp,bff}.log`.

## Record detection on any app (Figma test)
Goal: the extension must detect the open record on any app, from the URL or the page, with no app-specific logic.

Test page: Figma Make prototype
`https://www.figma.com/make/UK7TtGliT89TTN6aCzoR0U/Hyland-Integration-Agent---Chrome-ext?...` -> expected record
`make · UK7TtGliT89TTN6aCzoR0U`.

### Why it failed
1. The extension could only read pages of the sites listed in `host_permissions`; figma.com was not one, so the
   agent got the URL only. Text in frames from other sites was never read.
2. Main cause: the E1 record-context agent prompt (Studio, agent `911ab5d5…`) started with "is a single record
   open?" and only had app-specific examples and id formats. On an unknown app the model stopped at that step and
   returned empty values. BFF log: `[E1] https://www.figma.com/make/UK7T… ->   (0)`; Studio test of v2 also empty.

### Changes
- Extension (`browser-extension/manifest.json`): `https://*/*` and `http://*/*` in `host_permissions`, so the panel
  always reads the page (URL + text of every frame) on any site. No runtime "Allow" prompt (user: no prompt wanted).
  First version used `optional_host_permissions` + a one-time Allow on "Detect again" - removed.
- Panel (`agent-ng`): `capturePageText()` reads every frame it may access (`allFrames: true`) and merges the text.
- E1 prompt (Studio, new version): generic. Find the id in the URL first (id-like segment or id/key parameter,
  tracking/view parameters ignored), object type = the word before the id, fall back to the page text, "no record"
  only when nothing is found. Works for every app.
- Tried and reverted: sending the profile's business objects to E1 (user: detection must not depend on them).
- No VM change: the BFF calls E1 with version `latest`; the extension change is client-side.

### Result
- Figma page detected after the new prompt: `make · UK7TtGliT89TTN6aCzoR0U`.

### Notes
- `npm run build` in `agent-ng` overwrites `browser-extension/ng/configs.json` (back to `https://localhost:5010`,
  `idpEnabled: true`). After every build, set the dev copy back to `https://oifsdev.hyland.com/hix` and
  `idpEnabled: false`. `package-extension.ps1` sets the zip copy by itself.
- New share zip built: `browser-extension\dist\hix-extension.zip` (BFF `https://oifsdev.hyland.com/hix`, extension ID
  `njbngijloecjdkicdokhljhikafoahig`, unchanged redirect URI).

## Claude test (claude.ai)
- `claude.ai/artifacts` (library list) -> no record (correct, list page). Chat page
  `claude.ai/chat/53843fee-78ed-4e5c-b2fa-4d5e1f4cff2c` -> `chat · 53843fee-…` detected; profile only had
  `artifact` -> "chat isn't set up". Added custom object `chat` in the profile.
- `chat` -> "No document type yet": A2 decides include/exclude per OnBase document type and the BFF keeps only
  included types with confidence >= 50. No type in `OnBase9714_Integrations_Agent` fits a chat (`artifact` passed with
  Invoice 50, a weak match). The object's description is sent to A2 (`Label (value) - description`), so a description
  that names the filed documents (e.g. invoices shared in the chat) can lead to a match. Proper fix: OnBase document
  type + `Chat ID` keyword + query + rights, then Prepare with AI again.
- Fix: a new custom business object appeared late in the wizard (the click from the dialog ran outside Angular's zone,
  so the view only refreshed on the next event). `profile-wizard.view.ts` `addObject` / `removeObject` now re-render,
  and `openCustom` / `submitCustom` run inside `NgZone` so the dialog open/close animation finishes at once.
- Profiles (incl. custom objects + descriptions) are kept in the panel as a draft until Save, then stored by the BFF in
  `bff/data/profiles.json` on the VM; read back via `/api/profiles` (admin) and `/api/profiles/match` (end user).

## Root cause: panel only updates after a click (everywhere)
- `agent-ng` is on Angular 22. Since Angular 21, `bootstrapModule` starts the app **zoneless** by default
  (`provideZonelessChangeDetectionInternal()` in `core.mjs`); the old `{ ngZoneEventCoalescing: true }` option was
  ignored. In zoneless mode the view only re-renders on template events (a click in the panel) or explicit
  `detectChanges()` - so every async result (detection, document list, chips, dialogs...) appeared only after a click.
  That is why the code had many `zone.run(...)` / `cdr.detectChanges()` patches.
- Fix (`agent-ng/src/main.ts`): `bootstrapModule(AppModule, { applicationProviders: [provideZoneChangeDetection({ eventCoalescing: true })] })`
  -> zone.js (already in polyfills) drives change detection again for every async task, app-wide.

## POC: detection hints for E1 (mentor)
Mentor: don't tune the prompt per app; let the admin give hints (what the app is + which business objects to expect)
and make the generic prompt follow hints when present. "Detection" = context detection = business object type + record
id (E1). A2 (business object -> document types) already gets the business object description.
- Profile: new optional `appDescription` (BFF `IntegrationProfile.AppDescription`, panel model). Wizard step 2: textarea
  "About this app (optional)" above the business objects (max 400 chars).
- BFF: E1 gets a new input `hints` (`HixAgentCalls.DetectionHints`):
  `App: <tenant> - <app description>` + `Business objects expected in this app:` + `- Label (value) - description`.
- Studio (E1): optional input `hints` + prompt section "use hints first, else generic rules".
- Built: BFF OK, panel OK, zip rebuilt. Deploy order: Studio input first, then BFF on the VM.

## Rename + HIX-57 (one HIX panel per browser tab)
- Rename: "Hyland Integrations Agent" -> "Hyland Integrations Extension" (manifest name/title, panel headers, page title,
  sign-in logo alt, in-page launcher button, old popup).
- HIX-57 (each browser tab has its own isolated HIX session/state):
  - `background.js`: the side panel is disabled window-wide (`sidePanel.setOptions({ enabled: false })`); opening it from
    a tab enables a tab-specific panel `ng/index.html?tabId=<id>` and opens it. Other tabs don't show it; opening HIX on
    another tab starts a new panel with its own state. `UCEB_GET_ACTIVE_CONTEXT` accepts the panel's `tabId`.
  - Panel `services/panel-tab.ts`: `panelTabId` (from the URL) + `panelState.system`.
  - `ContextDetectorService`: reads only its own tab (`tabs.get(panelTabId)`) and ignores tab events / content messages
    from other tabs.
  - Content system per tab: the panel sends `X-Hix-System` on every BFF call; BFF middleware prefers it over the
    session's last pick, and `/api/system-configs` returns it as `active`. A new tab's panel starts without a system
    (profile default is entered), never inheriting another tab's.
  - Sign-in stays shared across tabs (same user).

## How others test
1. Get the new `hix-extension.zip`, unzip it over the old `hix-extension` folder (or Load unpacked with Developer
   mode on), then Reload in `chrome://extensions`.
2. Open the Figma link (or any app page that has an integration profile), open the side panel, sign in.
3. The record shows `make · UK7TtGliT89TTN6aCzoR0U` (no prompt; "Detect again" re-runs it).
- Still needed per user: dev environment access + group "Agent Studio Solution Consumers"; for a new app, an
  integration profile for that site (admin wizard).

## Uncommitted
- `browser-extension/manifest.json`, `agent-ng/src/app/services/context-detector.service.ts`,
  `browser-extension/ng/*` (build), this file.
