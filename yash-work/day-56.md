# Day 56 — 2026-11-27

## HIX PoC (continued)

### Mentor decision — business object tiles (wizard step 2)
- Known (gallery) LOBs: the business object list is **prepopulated inside the app** (Salesforce has several
  objects, the others a handful).
- **No LOB-side API calls** to fetch object definitions.
- Unknown LOBs: the **admin creates the business objects** (label + API name); their admin knows them.
- Later (not now): an agent could find a LOB's business objects via web search.
- Note: the panel's context detector sends the business object in **lowercase** (`account`, `change_request`,
  `employee`) and existing solution configs use lowercase `busObject` -> the built-in list uses lowercase API
  names (the Step 8 test profile used `Account`).

### Step 9a — admin UI: gear, profile list, wizard steps 1-2 (built, panel rebuilt)
- Gear button (Satori `gear` icon) in the system picker and documents headers -> `#/admin`.
- New lazy module `agent-ng/src/app/views/admin/` (`admin.module.ts`, routes `''` list, `new`, `:id` edit):
  - `profile-list.view.*`: profile cards (name, app tag, host/path/query, systems + default, objects, updated,
    apply status tag Applied / Apply failed / Not applied), Edit (primary, last) + Delete (confirm dialog,
    `panelClass: 'satori'`, 4s snackbar). States: loading ghost cards / loaded / empty / error with Retry.
  - `profile-wizard.view.*`: stepper (Content systems, Business objects, Review & save).
    Step 1: system checkboxes + Set as default; A1 identifies the tenant from the current tab when a new
    profile opens (app, host, confidence tag; Identify again). Step 2: built-in tiles for the identified app,
    "Suggested" on the object of the current page, More dropdown, Add business object dialog (display name +
    API name, inline errors: required / pattern / duplicate, stored lowercase), chips for extra/custom objects;
    unknown app -> info banner, only Add business object. Validation errors inline (focused alert).
    Step 3 is a placeholder until 9b.
  - `lob-objects.ts` (built-in list: Salesforce account/contact/opportunity/case + lead/campaign/contract;
    ServiceNow incident/change_request/problem + sc_req_item; Workday employee), `lob-label.ts`,
    `admin.shared.scss` (MD3 tokens only, no hex, no ::ng-deep).
- `services/profile-admin.service.ts` (list/get/delete profiles, identify tenant),
  `types/integration-profile.model.ts`, `BffApiService.delete`, `ContextDetectorService.getActiveTab`.
- i18n: new `admin.*` block in `public/i18n/en.json` (incl. `admin.catalog.<lob>.<value>` labels).
- Build: OK, admin chunk 79 kB (15 kB gzipped); only the old NG8107 warnings in the documents view.
- Services restarted (machine was rebooted): MCP :5200 (salesforce-staging, hfs, silent sign-in) and BFF :5010.
  `GET /api/admin/profiles` and `GET /api/system-configs` answer through the dev session.

### Step 9b — review & save + "live" UX (user: review/save not working; make it feel interactive like the mockup)
- BFF:
  - `ProfilePreparer`: `PrepareEvent(phase catalog|match|import|view, status start|done|warn|error, ...)` and a
    reusable `Runner` (gate of 4 parallel agent calls, progress sink, errors) with `MapDocTypeAsync` (A3 and/or A4
    for one document type).
  - `POST /api/admin/prepare/stream`: same as prepare, streamed as NDJSON (one line per agent step, then
    `{"phase":"result",...}`); response buffering off, flush per line, cancelled when the panel goes back.
  - `POST /api/admin/mapping/suggest {lob, system, businessObject, parts[import|view], mappings[]}`: backs
    "Suggest sources" (A3), "Suggest queries" (A4) and "Add document type" (A3+A4 for the new types);
    unknown document type id -> 400.
  - `ProfileCatalog`: one in-flight read per system (wizard prefetch + prepare share the slow OnBase read).
- Panel:
  - Step 2 "Next" is now **Prepare with AI**: step 3 shows a live activity feed (animated dots -> check, confidence
    chips), progress bar, elapsed seconds, "Configuration ready in Ns", then the review.
  - Review (`profile-review.component.*`, rules in `review-model.ts`): hero card + metrics (solution configs,
    mappings, queries), notes for gaps (pair without document types, no record keyword, no query), "Review now"
    callout, 5 accordion sections with confidence + status (Auto-configured / Review required / Reviewed):
    tenant (name, hostname, path, query, Identify with AI), systems / objects (Change -> back to the step),
    import (per document type: keyword source select, app field for lob keywords, Record ID tag, confidences,
    remove, Suggest sources, Add document type dialog with search), view (query select per type, filter hint,
    Suggest queries). Confidence < 85 must be marked reviewed; a review is tied to a signature of the section
    data + confidence, so later edits invalidate it. Hand edits count as 100%.
  - Save: client checks (name, hostname, a document type per pair, pending reviews -> opens that section),
    saving overlay ("Writing the configuration to <systems>. A backup is kept."), toast, back to the list;
    BFF validation errors shown inline.
  - Feel: stage slide-in per step, tile hover/press + check pop, AI icon "thinking" while working, shimmer on
    document cards being re-mapped, staggered card entrance, toasts after actions, "Unsaved changes" marker and
    a discard dialog on leaving, catalog prefetch when a system is ticked (and on edit). `prefers-reduced-motion`
    respected. All MD3 tokens, `panelClass: 'satori'` on dialogs/selects/snackbars.
- Tests (BFF restarted, cache cold):
  | Test | Result |
  |---|---|
  | `prepare/stream` Salesforce Account | 200 `application/x-ndjson`; 21 lines arriving live; catalog 97.6s (OnBase broker stall + retry), then A2 3.2s, A3/A4 per type 2-5s, total 116s |
  | Result | Invoices m85/i75/Docs by sObjectId 85; SCH - Schedule A m80/i60/115 85; Installation Invoice m75/i45/115 85; **Invoice m80/i50/no query** (A4 picked "Invoices" by Vendor Name 228 -> guardrail rejected -> view warn line) |
  | `mapping/suggest` parts=view for Invoice | again no query (40) in 3.4s -> admin picks the query by hand in the View section |
  | `mapping/suggest` add 206 COM - Application | record 223, 4 keywords, import 85, query Docs by sObjectId 85, 5.3s |
  | `mapping/suggest` unknown id 99999 | 400 |
  | Panel build | OK (admin chunk 145 kB / 25 kB gzipped), only the old NG8107 warnings |
- Known: A4 is inconsistent for "Invoice" (Step 8 picked 115, today 228 twice) -> the guardrail + manual query
  select cover it; consider an A4 prompt tweak later.
- User feedback: name each mapping like the mockup -> cards in Import/View now read
  `<Business object>-<Document type>` (e.g. "Account-Invoices"), subtitle "N keywords · ✦ AI suggested"
  (Satori category tag) or "Added by you"; notes and toasts use the same name. One mapping per selected
  document type (already the data model: one DocTypeMapping per type per object per system).
- Question raised: "From the Salesforce record" label -> it's the template "From the {{lob}} record" filled
  with the identified app (generic; stored as source=lob + field). Offered "From the record" / "From the
  <object> record"; no answer yet, kept as is.

### Step 10 — end-user gate + profile-driven system list (mentor rule 4)
- User: with no integration profile the system list must not show; show "create an integration profile first".
  With a profile, the end user sees only the systems the admin chose in it.
- BFF `POST /api/profiles/match`: no profiles at all -> `allowed:false, no_profile` at once (no AI call);
  a stored identifier that matches the URL as-is -> allowed without a new A1 call (A1 created that identifier
  for the admin); otherwise A1 (cached per host 10 min) + match, as before.
- Panel:
  - `services/profile-gate.service.ts`: checks the current tab against `/api/profiles/match` (60s cache per URL,
    cleared when the admin saves/deletes a profile).
  - System picker (`ecm-picker.view.*`): states checking (AI icon + ghosts) / blocked ("Create an integration
    profile first" for <host>, Create integration profile -> wizard, Check again) / noPage ("Open your business
    app") / error / ready = only the profile's systems, the profile's default first and marked default,
    "Content systems your admin set up for <profile>", note for systems in the profile that UCEB doesn't list.
    Re-checks on tab switch / navigation (quietly when it stays on the same host).
  - Sign-in auto-resume (dev remembered system) only when the page's profile still offers that system.
  - Documents view: on a tab change to a page without a profile -> picker (`?resume=1`, returns to the documents
    automatically when the user comes back to an allowed page); active system not in the page's profile ->
    picker.
- Tests (BFF restarted):
  | Test | Result |
  |---|---|
  | No profiles, Salesforce URL | allowed=false, no_profile, 1.3s, no AI call |
  | Temp local-only profile (`?apply=false`, 2 systems, default ServiceNow one), Salesforce URL | allowed, systems filtered to the 2, default kept, tenant Salesforce/100 via stored identifier, 1.4s |
  | Jira URL | A1 -> jira / acme.atlassian.net -> no_profile, 4.2s |
  | Temp profile deleted | deleted:true (profiles.json empty again) |
  | Builds | BFF 0 errors; panel OK (ecm-picker chunk 16 kB) |
- Not covered: the BFF document APIs are not gated server-side yet (the gate is in the panel); enforcing it in
  the BFF needs the page URL on every call.
- User: the check was slow -> no AI for it, just look up the local profiles JSON, and say "no integration
  profile, contact your admin". Causes found: the BFF called A1 when no stored identifier matched, and the
  picker waited for the full UCEB system list before showing the result.
  - `POST /api/profiles/match` is now only a lookup in `data/profiles.json` (host + optional path/query), no A1
    (A1 is used only by the admin wizard). Timed: 129 ms first call, then 1-4 ms.
  - Picker decides from the lookup first; the system list is loaded only for an allowed page.
  - Message: "No integration profile found — There is no integration profile for <host>. If one has not been
    created yet, contact your admin." + Check again (the create button was removed; admins use the gear).

### A1 timeout in the wizard ("TenantIdentifier timed out.")
- User asked to keep tenant identification AI-only (a URL shortcut I tried was reverted) and find out why it
  timed out.
- Cause: the BFF log shows the A1 request was sent and Agent Builder never returned response headers; the BFF
  gave up after its 60s limit. It is an occasional hang on the Agent Builder side, not a slow prompt:
  | Measurement | Result |
  |---|---|
  | 5 calls right after | 1.7-3.0s |
  | 10 calls (`latest`) | 1.6-2.3s, first call 3.8s |
  | 10 calls pinned to v1 `a021b1e9-...` | avg 1.94s (1.57-2.99s) -> pinning gives nothing |
  | Token usage | Agent Builder returns no `usage` block |
- Fixes:
  - `TaskAgentClient`: per-attempt timeout (`HixAgents:Agents:<key>:AttemptTimeoutSeconds`, default 30s,
    A1 = 8s) + one automatic retry when an attempt hangs, the connection fails or Agent Builder answers 5xx;
    every call logs `[agent] <key> <status> in <ms> ms (attempt n)` (+ usage if ever returned).
  - Wizard: A1 starts immediately when the wizard opens (in parallel with the system list) instead of after it.
- Agent Builder side (for the user to check in Studio): no tools / knowledge attached, reasoning/thinking off,
  temperature 0, low max output tokens; a shorter prompt can save a few hundred ms at most (~1.5s is the floor
  for an Agent Builder + Haiku round trip).

### A2 vs A3 (user question): keep both
- A2 decides WHICH document types belong to an object (whole catalog, 1 call per object x system); A3 decides HOW
  each keyword of one type is filled (1 call per type, in parallel). Merging = one long slow answer, less
  reliable prompt (A2 needed 4 versions), one failure loses everything, and Suggest sources / Add document type
  need A3 alone.

### System configs + integration profile (user questions, mentor to confirm)
- UCEB can hold many system configs per customer, but each has ONE solution config and UCEB doesn't know which app
  tenant (Salesforce org / ServiceNow instance) uses it; the integration profile recognises the app tenant by URL
  and links it to its own system configs. Two profiles on one system config overwrite each other's solution
  config. Message drafted for the mentor: who creates system configs (assumed pre-provisioned), how to handle a
  shared system config (warn / "create a copy for this profile" / admin creates beforehand), UCEB app-tenant plans.

### Step 11 — end-user flow, part 1: E1 record context (user's design)
- E1 `hix_record_context` (to be created in Studio): inputs pageUrl, pageTitle, pageText; outcome `record`
  {objectType, recordId, confidence}. Only object + id (other "from the record" keywords are typed by the user
  in review).
- BFF: `HixAgentCalls.DetectRecordAsync` (an id that appears nowhere in URL/title/text -> confidence capped at 40),
  `POST /api/record/detect {pageUrl, pageTitle, pageText}` -> profile of the page (lookup) -> E1 -> object matched
  to the profile's objects (case/punctuation-insensitive: Account = account, change_request = Change request)
  -> {allowed, objectType, recordId, confidence, businessObject|null, profileObjects}. Config slot
  `HixAgents:Agents:RecordContext` (AgentId empty until created; 15s attempt timeout).
- Panel:
  - `ContextDetectorService.capturePageText()` (visible text incl. same-origin frames / shadow roots, 12k chars).
  - `services/record-context.service.ts`: E1 once per page URL (cached, in-flight shared), manual choice per URL
    overrides the AI until "Detect again"; on agent failure the profile's objects are still offered.
  - Documents view: the record comes from E1 / manual choice (URL parsing no longer used); a page without a usable
    record clears the previous list.
  - Record bar (`views/documents/record-bar.component.*`) in the system card: "Account · <id>" + "AI 95%" /
    "Set by you" + edit (pencil). Low confidence (< 70) -> "AI isn't sure about this record (N%)..." + form open.
    Not in profile -> "<type> isn't set up in the integration profile. Contact your admin to add it, or choose a
    business object and enter its record ID." Not found / error -> same choice. Form: business object (profile's
    objects) + record ID + Detect again / Cancel / Use this record.
- Checks: BFF builds, panel builds; `/api/record/detect` -> 500 "HixAgents:RecordContext is not configured." (as
  expected before the agent exists). Current profile (created by the user): "orgfarm-478ec77104-dev-ed ·
  Salesforce", account -> OnBase9714_Integrations_Agent, applied OK.
- E1 created by the user in Studio (Haiku 4.5): agentId `911ab5d5-0be3-425f-8d59-7a00fbbfd61c` (v1
  `5ac019d6-8d6b-4a14-a88d-2580a3a8a1af`); set in `bff/appsettings.json` (VersionId latest), BFF restarted.
- Tests via `/api/record/detect` (ServiceNow cases used a temporary, non-applied profile for
  `dev-hixtest.service-now.com`, deleted afterwards; only the user's Salesforce profile remains):

  | # | Page | E1 result | Profile object | Time |
  |---|---|---|---|---|
  | 1 | Salesforce Account record | Account · 001gK00001KbuonQAB · 95 | account | 4.8 s |
  | 2 | Salesforce Contact record | Contact · 003gK00000AbCdEQAV · 95 | none -> "contact your admin / choose" | 4.1 s |
  | 3 | Salesforce Account list view | no record (0) | -> not found | 1.6 s |
  | 4 | Salesforce home | no record (0) | -> not found | 1.7 s |
  | 5 | ServiceNow change request (classic form, sys_id) | change_request · a1b2…8f90 · 95 | change_request | 5.8 s |
  | 6 | ServiceNow incident (Next Experience, encoded URL) | incident · 9d38…c371 · 95 | incident | 3.8 s |
  | 7 | ServiceNow change request list | no record (0) | -> not found | 1.6 s |
  | 8 | Jira (no profile) | not called | allowed=false, no_profile | 2 ms |
- Q&A: E1 runs once per page URL; the result is cached in memory in the panel (`RecordContextService.cache`,
  keyed by URL, incl. manual edits) until the panel closes. Going back to a record = no AI call. Known gap
  (fix offered, not done): for ~4-5 s after navigating, the previous record + its list are still shown.

### Step 12 — end-user upload: E2 doc type + keyword selector (study, user asked "study and tell me what to do")
- Mockup upload flow (`Downloads/Hyland-Integration-Extension`, `dashboard.js` / `upload-tiles.js` /
  `dashboard-model.js`): Upload tab with a queue of tiles (thumbnail, format, doc type, status, lowest
  document-keyword confidence on a key button, inspect button, remove); background extraction; keyword panel
  (doc type select + keyword form with source chip LOB / Document / Manual + confidence line + inline errors);
  human review = viewer (page image + highlight box of the focused keyword, zoom, Highlights toggle, source note
  "Page 1 · Original: ...") + keyword form; LOB/manual values shown by source without a location; < 85 % =
  "Low confidence" (advice only, no gate); Upload selected / Upload all. Mockup highlights only work for its
  bundled samples (hand-made boxes).
- KE Data Curation already gives positions: `markdown.output` has `<!-- LOC: page, (x1,y1,x2,y2) -->` per text
  block. Verified on the mockup samples (copies in `ke-poc/samples/mockup-invoice-1042.pdf`,
  `mockup-scan-1045.jpg`, results `*.datacuration.full.json`):
  - PDF: LOC units = 96 dpi (PDF points x 4/3); "Invoice number INV-2026-1042" block (557,121,680,157) = mockup
    box (415,101) pt x 4/3. Born-digital PDFs give paragraph blocks (label + value together). No page size in
    the result -> take it from the PDF itself when rendering.
  - Image (1224x1584 px, 144 dpi scan): LOC units = image pixels (`json.metadata` "Dimensions"); OCR gives line
    blocks, e.g. "INV-2026-1045" (837,213,1020,231) = mockup box x2.
  - So we can highlight the real source of a value for ANY uploaded PDF/image (better than the mockup).
- Satori viewer (`@hylandsoftware/satori-viewer` 0.5.3, already installed, unused so far) has an image
  projection + highlight-block layer (`sat-viewer-highlight-block-layer`) -> review pane; PDF pages need to be
  rendered to images in the panel (pdf.js) - mentor rule 3 (image + PDF rendering, no HxTS).
- Doc types + keywords for the agent come from the integration profile (what was written to the solution
  config): profile.solutions[system].businessObjects[object].documentTypes -> no UCEB call.
- E2 spec given to the user: `hix_document_indexer` (Task, Haiku 4.5); inputs fileName, documentText (numbered
  blocks "[b<n> p<page>] text"), pageText, recordContext, documentTypes (JSON); outcomes `documentType`
  {documentTypeId, confidence, reason} and `keywords` (multiple) {keywordId, value, confidence, source
  document|page|none, blockId, evidence}. Record-id keyword filled by code from E1; manual keywords left to the
  user; values not found in the text -> no box + confidence capped (same guard as E1).
- E2 CREATED BY ME VIA THE AGENT BUILDER API (user: "yes, try"): dev-only BFF routes
  `bff/Agents/AgentBuilderDevEndpoints.cs` (`GET /api/dev/agents[?name=]`, `GET /api/dev/agents/{id}/versions/{v}`,
  `POST /api/dev/agents`, `POST /api/dev/agents/{id}/versions`, `POST .../versions/{v}/invoke-task`; mapped only when
  DevTools is enabled, loopback + X-BFF-Dev key, forwards with the user's token). Read E1/A2 (Studio-made) to copy
  the exact format, wrote `bff/Agents/definitions/hix_document_indexer.json`, POST -> 201.
  - `hix_document_indexer` agentId `8741b6dd-5690-449f-8af8-1f3d0125509c`, v1 `b9852f5d-2d61-46ab-a8a7-8e0391e5171f`;
    appsettings `HixAgents:Agents:DocumentIndexer` (30 s attempt timeout).
  - Gotchas: the gateway returns an HTML 403 without a User-Agent header; a minimal-API lambda with only HttpContext
    bound as RequestDelegate and returned an empty 200 (fixed with a cast).
- E2 first test (mockup invoice INV-2026-1042 via its KE text = 31 blocks; Salesforce profile account doc types:
  205 Invoices, 152 SCH - Schedule A, 119 Invoice, 214 Installation Invoice; page text with "Account Owner Yash
  Gupta"): 5.7 s.

  | Result | Value | Conf | Source / block |
  |---|---|---|---|
  | Document type | 205 Invoices ("explicitly labeled INVOICE ...") | 95 | |
  | 228 Vendor Name | NORTHSTAR MEDICAL SUPPLY | 92 | document b1 |
  | 229 Invoice # | INV-2026-1042 | 98 | document b11 |
  | 227 Invoice Total | 12480.00 | 98 | document b29 |
  | 226 Invoice Date | 2026-11-20 | 98 | document b12 |
  | 224 hfs_sObject_owner | Yash Gupta | 85 | page |
  | 234 currency_type (OnBase type Currency) | USD | 95 | document b28 -> not a number; review must flag it |

### Step 12 build (user: "yes yes" = Upload tab replaces the old upload card; pdf.js OK)
- 12a BFF `POST /api/upload/analyze` {pageUrl, pageText, system, businessObject, recordId, fileName, dataBase64 |
  fileKey, documentTypeId?} (`Profiles/HixEndpoints.cs`, logic in `Profiles/DocumentIndexer.cs`):
  profile lookup -> the profile's document types for (system, object) -> KE Data Curation once per file (SHA-256
  key, cached 1 h in memory; `DataCurationClient` now also returns image Dimensions) -> markdown split into blocks
  `[b<n> p<page>] text` with their LOC boxes -> E2 (`HixAgentCalls.IndexDocumentAsync`) -> only a configured type
  counts -> every keyword of that type: record keyword = record id (100), manual = empty, document values anchored
  to the block(s) holding the value/evidence (1-3 neighbouring blocks), not in the text -> confidence capped 40;
  page values checked against the page text (or = record id) -> {fileKey, image, candidates (all types + keyword
  defs), documentType, keywords [value, confidence, origin, evidence, page, boxes], error, seconds}.
  `documentTypeId` + `fileKey` = re-run E2 for a type the user picked, no KE call (409 if the text expired).
- E2 v2 (saved via API): first decide the document's kind from its title; "a purchase order is not an invoice".
- 12a tests (Salesforce profile, account; 4 types: 205 Invoices, 152 SCH - Schedule A, 119 Invoice, 214
  Installation Invoice):

  | File | KE read | Agent | Result |
  |---|---|---|---|
  | Invoice PDF INV-2026-1042 | 17.4 s | 3.0 s | 205 Invoices 95; Vendor, Invoice #, Total 12480.00, Date located (5 boxes) |
  | Scanned JPG INV-2026-1045 (1224x1584) | 20.0 s | 3.5 s | 205 Invoices 95; line-level boxes, e.g. Invoice # (837,213,1020,231) |
  | Same JPG, forced 119 Invoice (cached text) | 0 s | 2.8 s | 119's keywords: Name, Date, Batch Amount 9150.00 located |
  | PO-2026-0817 (no PO type) | 5.9 s | 3.2 s | v1: wrongly 119 Invoice 95 -> v2: no type (correct) |
  | ServiceNow risk assessment | 3.6 s | 1.7 s | no type (correct) |

- 12d real upload test (same call the panel makes, `/api/upload` with keyword ids as additionalAttributes):
  `HIX-test-Account-Invoice-INV-2026-1042.pdf` -> Invoices on account 001gK00001KbuonQAB, documentId **441**,
  7.7 s; OnBase accepted the 5 AI keyword fields (228/229/227/226/224); listed on the record with hfs_sObject_Id.
  (No query on this system returns those keywords, so the values themselves couldn't be read back.)
- Panel (`agent-ng`), builds clean:
  - `services/upload-queue.service.ts`: queue per record (system|object|id), 2 reads / 3 uploads in parallel, page
    text captured at drop, `changeType` (re-run E2, keeps values the user typed), `score` (lowest document
    keyword, < 85 = low, advice only), `errors` (required / number / YYYY-MM-DD), `upload` via
    `DocumentService.upload` (record keyword stamped by UCEB), `retry`.
  - `services/page-render.service.ts`: pdf.js 6.5 (`pdfjs-dist`, worker copied to `ng/pdf.worker.min.mjs`, no
    wasm) renders PDF pages at KE units (pt x 4/3) x2; images as they are; thumbnails.
  - `views/documents/upload-queue.component.*` (Upload tab: drop zone + Select files, tiles with thumbnail,
    format, type, status tag, key button with lowest confidence, review, retry, remove; keyword panel; sticky
    "Upload selected" / "Upload all"; snackbar 4 s), `keyword-form.component.*` (document type select with AI %
    and reason, one field per keyword with source suffix, confidence hint, mat-error), `upload-review.component.*`
    (MatDialog full panel, panelClass satori: Satori viewer `SatVrtlSmoothScrollProjection` + image projection +
    `sat-viewer-highlight-block-layer` with the focused keyword's boxes, toolbar zoom/fit width, Highlights toggle,
    source note "Name · Page 1 · Original: ...", "Mark as reviewed").
  - Documents view: tabs Documents | Upload (count) | Talk with agent; old upload card hidden (`legacyUpload`).
  - Viewer theme in `styles.scss` (path import; the package doesn't export its scss); viewer i18n files copied to
    `ng/i18n/satori-viewer/` and merged when review opens; new `queue.*` / `review.*` keys in `en.json`.
- Known: for ~4-5 s after opening another record the panel still shows the previous one (E1 running), so a file
  dropped in that window would go to the previous record (fix offered earlier, not done yet).
- User: the API-created E2 opens and is editable in Studio -> future agents can be created via the API.
- User: a value OnBase won't accept (e.g. "USD" in the Currency keyword currency_type) -> flag it and the user
  changes it by hand. Already the behaviour (error under the field, tile "Check keyword values", not uploaded until
  fixed); message reworded: "This keyword takes numbers only. Enter a number, such as 12480.00, or clear the value."
