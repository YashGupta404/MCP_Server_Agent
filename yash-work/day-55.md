# Day 55 — 2026-11-26

## New PoC: HIX (Hyland Integrations Extension) — integration profiles + AI-driven capture

### Context gathered
- Re-studied the whole project (UCEB API, old Copilot/stdio MCP PoC, current MCP server, BFF, agent-ng, browser
  extension, day logs 1–54, docs) as the base for the new, larger PoC.
- Mentor diagrams:
  - **Flow**: Browser (URL, DOM) -> agent "extract context + LOB properties" -> LOB properties JSON;
    Document -> KE document extraction -> markdown; UCEB -> document types + keywords; UCEB import config
    processor -> import metadata mapping (optional). All feed agent "keyword extraction" -> keyword/value map ->
    HIX upload processor.
  - **Integration profile**: the LOB site URL identifies a profile; a profile links 1..n UCEB system configs
    (one default), each with its own solution config, ideally grouped under a "UCEB LOB tenant".
- Mentor: UCEB has no LOB-tenant concept yet, so HIX stores one solution config per system config. To demo
  Salesforce + ServiceNow, create two system configs and use one per integration profile.
- UCEB `inputSource` values (lookup.uceb.hfs.v1.json): 1 object property, 2 literal, 3 LOB user name,
  4 file name, 5 file type, 6 manual entry. There is no "extracted from the document" source.

### Mockup studied (ChatGPT site source: `Downloads/Hyland-Integration-Extension`)
- Buildless JS prototype, everything simulated (no IAM/UCEB/AI), profiles in localStorage.
- Admin (gear): integration profile list (one per LOB tenant), 3-step wizard (content systems + default,
  business objects incl. custom, review & save with 5 sections: tenant / systems / objects / import / view,
  each with a confidence; < 85% must be marked reviewed; edits invalidate the review).
- Per system x business object: document types, a population source per keyword (LOB / document / manual),
  one view query per document type (all filtered by the business object id, results combined).
- End user: profile matched by hostname (+ optional path/query), system picker limited to the profile,
  Documents tab (combined queries, search, pagination, preview/download/delete), Upload tab (multi-file
  tiles, background extraction, lowest keyword confidence per tile, keyword panel, human review with the
  document next to the form and source highlights, upload one/all). No chat tab.

### Decisions
- Build everything in the mockup except the hix-sandbox / hix-prod environment dropdown.
- Keep our Satori UI and the chat tab. Removed the AI context / Auto-map PoC cards from the system picker.
- Use the **hfs app key** (no HIX app key yet). Profiles stored locally in `bff/data/profiles.json`.
- On profile save, write the real solution config into each selected system config (backup first).
- Multiple single-purpose agents (human in the loop); I write prompts + IO schemas, I create them in Studio.
- Mentor rules (15:23):
  1. Demo both Salesforce and ServiceNow.
  2. Context extraction and everything else via AI only — solution configuration and end user.
  3. Review uses the current image + PDF rendering only (no HxTS).
  4. No integration profile -> the integration must not work for the end user.
- Work step by step, one step at a time.

### Started (kept, not wired or compiled yet)
- `bff/Profiles/`: `ProfileModels.cs`, `ProfileStore.cs` (JSON store), `ProfileCatalog.cs` (tenant from URL,
  profile match, MCP active-system scope, per-system catalog cache), `ProfileSuggester.cs` (rule-based
  suggestions — to be replaced by agents per mentor rule 2), `ProfileApplier.cs` (profile -> solution config).
- `EcmKeyword.Required` parsed from `isRequired`.

### Step 1 — agent lineup (CONFIRMED)
Agent lineup — admin: A1 tenant identifier, A2 document type matcher, A3 keyword source assigner,
A4 query selector; end user: E1 record context + LOB properties, E2 document classifier, E3 keyword extractor.
Answers:
- AI only, including tenant identification and record detection.
- KE returns coordinates for highlights (mentor) — verify when the review step comes.
- I create the two system configs (Salesforce, ServiceNow) when that step comes.
- Model: Claude Haiku 4.5 for every agent.

### Step 2 — create agent A1 (tenant identifier) in Agent Builder Studio (DONE)
- Task agent `hix_tenant_identifier`, Claude Haiku 4.5.
  agentId `9280bfde-7c74-4cd6-b344-7668395f844d`, v1 versionId `a021b1e9-e6e7-4ecc-bc9a-d8001c8c4b28`.
- Inputs (kept minimal): `pageUrl`, `pageTitle`. Outcome `tenant` (Object, required):
  `lob`, `hostName`, `pathParam`, `queryParam`, `confidence`. Tenant name / LOB label are built in code;
  the record-id property moves to A3.
- Generalized prompt (any LOB): tenancy patterns A subdomain, B custom domain, C shared host + path,
  D shared host + query; never record/route/session parts; confidence bands; SSO/IdP pages < 50.
- Studio limit: input / field descriptions max 200 characters.
- Tests passed: Salesforce Account URL -> salesforce + full lightning host (1.6–4.4s); ServiceNow
  change_request URL -> servicenow + dev12345.service-now.com; Jira -> jira + acme.atlassian.net. All 95.

### Step 3 — A1 wired into the BFF
- `appsettings.json` `HixAgents` section (shared ApiBaseUrl + `Agents` keyed by role; `TenantIdentifier` ->
  9280bfde…, version `latest`). `HixAgentsOptions` / `HixAgentRef` in `BffOptions.cs`.
- `bff/Agents/TaskAgentClient.cs`: one reusable invoke-task helper for every HIX agent (user token, UUID
  X-Session-ID, one connect retry, outcome unwrapped by name from any of the known response shapes).
- `bff/Profiles/HixEndpoints.cs`: `POST /api/admin/tenant/identify {pageUrl, pageTitle}` ->
  `{lob, lobLabel, hostName, pathParam, queryParam, confidence, tenantName}`; lobLabel/tenantName built in code.
  Registered via `app.MapHixEndpoints(...)`. BFF builds with 0 errors / 0 warnings in the new files.
- Self-testing (so I can test without manual session copying): DEV-ONLY `DevTools` options (user-secrets
  `DevTools:Enabled` + random `DevTools:Key`). When on, the BFF keeps sessions across restarts, encrypted with
  ASP.NET Data Protection in `%LOCALAPPDATA%\UcebBff\dev-sessions.bin`, and a loopback request with header
  `X-BFF-Dev: <key>` uses the latest signed-in session. `bff/dev-call.ps1 -Path <route> -Body @{...}` calls
  any endpoint that way. Needs one sign-in through the extension after the BFF starts.
- Tested through the BFF (signed-in session):
  | Page | lob | hostName | confidence | tenantName | time |
  |---|---|---|---|---|---|
  | Salesforce Account | salesforce | orgfarm-478ec77104-dev-ed.develop.lightning.force.com | 95 | orgfarm-478ec77104-dev-ed · Salesforce | 4.6s |
  | ServiceNow change_request | servicenow | dev12345.service-now.com | 95 | dev12345 · ServiceNow | 3.2s |
  | Jira issue | jira | acme.atlassian.net | 95 | acme · Jira | 2.7s |
- The PoC-card removal in `ecm-picker.view.html` had been lost before the commit; removed again, also removed
  the unused PoC code from `ecm-picker.view.ts`, rebuilt the panel (bundle no longer contains the PoC cards).

### Step 4 — agent A2 (document type matcher)
- Task agent `hix_doctype_matcher`, Haiku 4.5. agentId `8e989693-a826-4a02-b131-39a7fa7a95d4`,
  v1 `4f857036-2631-423a-8a73-f85082ba0751`. Inputs `lob`, `businessObject` ("Label (apiName)"),
  `documentTypes` (JSON [{id,name,keywords}]). Outcome `matches` (Object, allow multiple, not required):
  `documentTypeId`, `confidence`.
- BFF `POST /api/admin/doctypes/match {lob, businessObject{label,value}, documentTypes[]}` ->
  `{businessObject, matches[{documentTypeId, documentTypeName, confidence}]}`; ids validated against the
  catalog, name taken from the catalog, sorted, matches below 50 dropped.
- v1 test results (5-type sample catalog: Invoices, COM - Application, ChangeRequests, Incidents, hfs-base-type):
  | Object | Result | Verdict |
  |---|---|---|
  | ServiceNow Change Request | ChangeRequests 95, COM - Application 78 | COM - Application is wrong |
  | ServiceNow Incident | Incidents 95, ChangeRequests 60 | ChangeRequests is wrong |
  | Salesforce Account | Invoices 82, COM - Application 75, hfs-base-type 0 | base type should never appear |
  | Salesforce Insurance Claim (custom) | Invoices 78, hfs-base-type 65 | too generous |
  -> v1 prompt too loose (cross-object / cross-LOB types and base types picked). Prompt v2 written.
- Prompt v2 (precision over recall; ordered EXCLUDE -> SCORE -> RETURN; excludes base/technical types, types
  named for another object, types whose record keyword belongs to another object/LOB, unrelated domains;
  custom objects only match on explicit mention). Fixed a BFF crash when the agent returns an empty (null) list.
  | Object | v2 result | time |
  |---|---|---|
  | ServiceNow Change Request | ChangeRequests 95 | 3.4s |
  | ServiceNow Incident | Incidents 95 | 3.2s |
  | Salesforce Account | Invoices 75 | 3.0s |
  | Salesforce Insurance Claim (custom) | (none) | 2.8s |
  All four correct.

### Step 5 — agent A3 (import mapping creator)
- Task agent `hix_import_mapping_creator`, Haiku 4.5. agentId `4b9deda3-4c96-453b-9816-b4fbd5cff4b0`,
  v1 `c67c5f79-6db7-4937-9541-1b187afb4761`. Inputs `lob`, `businessObject`, `documentType`
  (JSON {name, keywords[{id,name,dataType}]}). Outcomes: `keywords` (Object, multiple: keywordId, source,
  lobProperty, confidence) + `recordKeywordId` (String).
- Decision (option b): A3 also returns the LOB API field (`lobProperty`) for every lob keyword, so EVERY lob
  keyword is written to UCEB as import `inputSource 1` with that field; document + manual -> `6` (HIX fills
  document values at upload). `recordIdProperty` = the record keyword's lobProperty (no separate outcome).
- BFF `POST /api/admin/import-mapping` -> `{recordKeywordId, recordIdProperty, keywords[{keywordId, name,
  dataType, required, source, lobProperty, confidence}], confidence (lowest)}`. Every input keyword gets an
  entry (skipped ones -> manual, 0), invalid sources -> manual, record keyword forced to lob.
  `ProfileApplier` now writes inputSource 1 + lobProperty for all lob keywords.
- Tests:
  | Document type | Record keyword / property | Mapping |
  |---|---|---|
  | ServiceNow ChangeRequests | 321 / number | CR Number lob:number 95, Priority lob:priority 90, Plan Reference document 75, Document Date document 85, Reviewer Notes manual 80 |
  | Salesforce Invoices | 223 / Id | hfs_sObject_Id lob:Id 95, Invoice #/Date/Total document 90, Vendor Name document 85, Account Name lob:Name 90, Cost Center manual 50 |
  | ServiceNow Incidents | 401 / number | Number lob:number 95, Priority lob:priority 90, Assignment Group lob:assignment_group 90, Report Date lob:opened_at 85, Root Cause manual 60 |
  All sensible; the judgement calls (Cost Center, Root Cause) come back below 85 -> admin review.

### Step 6 — agent A4 (view mapping creator)
- Task agent `hix_view_mapping_creator`, Haiku 4.5. agentId `28cf5707-4d4c-4e5f-bcbd-b3a99cc7ac88`,
  v1 `d1543799-49c1-458b-ad84-83be981981a1`. Inputs `lob`, `businessObject`, `documentType`
  (JSON {name, recordKeyword{id,name}}), `queries` (JSON [{id,name,inputs[{id,name}],resultColumns[]}]).
  Outcome `view` (Object): `queryId`, `filterInputId`, `confidence`.
- Queries are NOT hardcoded: at wizard time the BFF reads the selected system's live catalog through the MCP
  (`list_queries` + `get_query_metadata`); queries themselves are authored in the ECM (OnBase custom queries).
  To verify on the live system: ServiceNow needs a query with Change Request Number as input.
- BFF `POST /api/admin/view-mapping` -> `{queryId, queryName, filterInputId, filterInputName, confidence}`.
  Guardrail: the chosen query must exist and its filter input must BE the record keyword (same id or name),
  otherwise nothing is selected (confidence capped at 40).
- Tests (sample queries 109 Invoices/vendor, 110 Commercial Lending/entity, 115 Docs by sObjectId/223,
  120 Change Requests by Number/321):
  | Document type | Result |
  |---|---|
  | Salesforce Invoices (record 223) | 115 Docs by sObjectId, input 223, 85 |
  | ServiceNow ChangeRequests (record 321) | 120 Change Requests by Number, input 321, 95 |
  | ServiceNow Incidents (record 401, no query has it) | first run: agent picked 115/223 (78) - wrong; after the guardrail: none, 40 |
- All four admin agents (A1-A4) are built and tested.

### Step 7 — system configs
- Decision: Salesforce profile keeps the existing `OnBase9714_Integrations_Agent`; ServiceNow gets a new one.
- MCP started via `switch-lob.ps1 -Lob salesforce-staging -NoRun` + background `dotnet run -- --http`
  (signed in silently from the saved session, app key hfs).
- New read-only MCP tool `get_system_configuration(systemType, systemConfigId)` ->
  `GET /api/config/system-config/{type}/{id}` (the list endpoint only returns metadata).
- Created `OnBase9714_HIX_ServiceNow` (systemConfigId `d9c11e4b-7e58-4066-a2af-949aa236a13a`) with
  `create_system_configuration` as a copy of `OnBase9714_Integrations_Agent`: same CFS
  `https://api.cfs.staging.app.hyland.com`, systemIntegrationId `4873af36-dd9a-4e90-9b54-962dc4079fb1`,
  default false. UCEB returned `data: true`; it shows in `list_system_configurations`.
- MCP appsettings: added the new name to `CfsIntegrationIds` and `CfsEnvKeyOverrides` (appintel-staging-test).
- Its solution config is the hfs default (operationConfig, endUserGroupConfig, contextParams boContext
  Id -> hfs_sObject_Id, no additionalConfig/queryConfig). `ProfileApplier.EnsureContextParams` now replaces a
  boContext that points at a keyword the profile doesn't use (so ServiceNow gets its own record keyword).
- Live catalog of the system (same OnBase): groups 117 Commercial Lending, 118 Network, 119 Patient Records
  New, 111 Schedule, 125 ServiceNow2, 116 Vendor Documents, 102 Vendors. ServiceNow2 has only
  `ChangeRequests` (228: 321 Change Request Number, 322 Change Request Priority) - no Incidents type.
  Queries: 111, 110, 115 Docs by sObjectId (input 223), 102, 109 Invoices (input 228 Vendor Name), 112, 118,
  120, 121, 119 - NONE takes Change Request Number (321) -> a ServiceNow query must be created in OnBase.
  User deferred it (build the generalized PoC first; remind at ServiceNow testing).

### Step 8 — profile backend (live catalog -> agents -> save -> end-user gate)
- `bff/Profiles/HixAgentCalls.cs`: typed wrappers for A1-A4 (inputs, invoke, validation); the four test
  endpoints now use them.
- `bff/Profiles/ProfilePreparer.cs`: for every selected (system, business object) pair: A2 -> per document type
  A3 then A4 (max 4 agent calls in parallel); pairs that already have document types are kept; one retry
  when A2 returns nothing. Per-mapping confidences (match/import/view) and the query filter input are stored.
- New endpoints: `POST /api/admin/catalog`, `POST /api/admin/prepare`, `GET/POST/DELETE /api/admin/profiles`,
  `POST /api/profiles/match` (A1 + match; `allowed:false, reason:no_profile` when no profile -> end user
  blocked). Save validates (name, hostname, unique identifier, systems/default, a document type per pair,
  valid sources; missing record keyword / view query are warnings) and writes each system's solution config.
- Live catalog `OnBase9714_Integrations_Agent`: 15 document types, 10 queries, boContext 223/Id
  (full fetchMetadata call 408s after 20s -> per-doctype fallback; ~45-60s uncached).
- Prepare Salesforce/Account on the live system: run 1 -> Invoices 75, Installation Invoice 72; A3 mapped
  hfs_sObject_Id lob:Id, owner lob:OwnerId, invoice fields document; A4 -> Docs by sObjectId (223) 85 for both.
  Runs 2-3 -> A2 returned `{"matches":null}`: prompt v2 is too strict when every type only carries the
  LOB-generic record keyword (hfs_sObject_Id) and no type is named after the object -> prompt v3 needed.
- A2 v3 (object-specific vs LOB-generic record keywords): real Account consistent 3/3, but the samples leaked
  (Change Request + Invoices, Incident + ChangeRequests/Invoices, custom Insurance Claim + Invoices/COM):
  when Haiku only lists what it picks, it skips the exclusion rules.
- A2 v4: returns a decision for EVERY type (`include` Boolean, `rule` 1a-1d/2a-2d, confidence). BFF keeps
  `include=true` and confidence >= 50 (no `include` field = included); the retry moved into the call and only
  fires when the agent returns no decisions (an all-excluded answer is valid). Decisions are logged per type.

  | Case | v4 result |
  |---|---|
  | ServiceNow / Change Request (sample) | ChangeRequests 95 |
  | ServiceNow / Incident (sample) | Incidents 95 |
  | Salesforce / Account (sample) | COM - Application 85, Invoices 75 |
  | Salesforce / Insurance Claim (custom, sample) | none (correct) |
  | Salesforce / Account (real, 3 runs) | Invoices 85, SCH - Schedule A 80, Invoice 80, Installation Invoice 75 — identical 3/3 |

- Mockup check: AI is mostly per-action (Identify with AI = A1, Suggest sources = A3, Suggest queries = A4,
  Add document type = A3+A4 for that type). Only wizard "Next" on step 2 runs A2 -> A3 -> A4 together
  (= `/api/admin/prepare`); A3 needs A2's doctype and A4 needs A3's record keyword. Saved profiles hold all
  outcomes, so the end user never runs A2-A4.

#### Step 8 tests (all passed)
| Test | Result |
|---|---|
| Prepare Salesforce / Account on `OnBase9714_Integrations_Agent` | 60s (catalog uncached ~50s). 4 mappings: Invoices m85/i75, SCH - Schedule A m80/i50, Invoice m80/i50, Installation Invoice m75/i45; all record keyword 223, view = Docs by sObjectId (115) / input 223 at 85. Sections: import 45 (lowest keyword, e.g. Contact Integer manual 45 -> review required), view 85 |
| A3 mappings | hfs_sObject_Id lob:Id, hfs_sObject_owner lob:OwnerId, Customer Name / Name lob:Name, Customer Number / Account No lob:AccountNumber, invoice fields document, cfsTest* / folder levels manual |
| Save + apply (`POST /api/admin/profiles`) | 25s, applied ok, backup `config-backups/profiles/OnBase9714_Integrations_Agent-20261126-125735.json` |
| Written UCEB config | 4 additionalConfig entries with group ids (116/111/102/118), import mappings lob -> inputSource 1 (Id, OwnerId, Name, AccountNumber), others 6, defaultListQuery 115; queryConfig Account -> 115 filter hfs_sObject_Id/223 src 1 = Id |
| Restore | original hfs default written back from the backup (additionalConfig/queryConfig null, boContext Id -> 223) — verified |
| End-user gate `POST /api/profiles/match` | Salesforce org URL -> allowed, profile "Salesforce - Step 8 test" (4.2s); Jira URL -> allowed:false, reason no_profile (2.9s) |

Test profile "Salesforce - Step 8 test" stays in `bff/data/profiles.json` (local only) for the UI step.
