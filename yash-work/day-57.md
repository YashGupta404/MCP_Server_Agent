# Day 57 — 2026-11-30

## Mentor feedback on the HIX PoC demo
1. Integration profiles list shows ALL profiles (one HIX solution admin for everything, no LOB-specific admins).
2. Custom business object dialog: fields "Display name" and "Business object type ID" (ID must be unique) +
   a description for custom business object types.
3. Only one integration profile per LOB tenant: opening the config screen from a LOB tenant that already has a
   profile must open that profile.
4. Review is mandatory only when AI is less confident in a section: below 80 = low.
5. End user: one system config in the profile -> enter it directly. The default system is selected
   automatically; with several systems, a dropdown at the top right switches (default used by default).
6. Demo: the review phase is shown at a glance only (mapping overview, no details) to show how quick and easy
   the configuration is.
7. Fix the config saving delay: we will not spend more than 20 seconds on the config screen.
- Demo also for ServiceNow and Jira: create one OnBase document type with good keywords + a search query for each.

## Incident: files reverted this morning (restored)
- At 10:34–10:35 nine files were overwritten with older versions (most likely an "undo" of an older chat's
  edits), which removed Nov 27 work: the profile-gated system picker, lookup-only `/api/profiles/match`,
  `prepare/stream`, `mapping/suggest`, `/api/record/detect`, `/api/upload/analyze`, A1 timeout/retry, etc.
- Restored the newest pre-10:30 version of each from VS Code local history (`%APPDATA%\Code\User\History`):
  `bff/Program.cs`, `bff/appsettings.json`, `bff/Configuration/BffOptions.cs`, `bff/Agents/TaskAgentClient.cs`,
  `bff/Profiles/HixEndpoints.cs`, `bff/Profiles/ProfileCatalog.cs`,
  `agent-ng/src/app/services/context-detector.service.ts`, `agent-ng/src/app/views/ecm-picker/ecm-picker.view.{ts,html}`.
  The overwritten versions are kept in `%TEMP%\hix-before-restore-20261130-104447`. BFF + panel build OK.
- Lesson: commit at the end of every day.

## What was done per feedback item
1. All profiles: already the case (`store.All()`), no change.
2. Custom object dialog: "Display name", "Business object type ID" (unique against the selected and the built-in
   objects, an error is shown under the field), new "Description" (max 200 chars). The description is shown on the chip,
   saved in the profile (`BusinessObjectRef.Description`) and sent to the agents ("Label - Description").
3. One profile per LOB tenant: the wizard checks the gate on open (`ProfileGateService`) and again after A1 identifies
   the tenant; if a profile exists it opens it (`/admin/:id`) with a toast.
4. Low confidence threshold = 80 everywhere (`REVIEW_THRESHOLD`, tenant tag, upload keywords, record context).
   Sections at or above 80 do not need a review.
5. End user: the system picker enters the system directly (resumed system if still in the profile, else the default,
   else the first). Documents view: the system name is static with one system; with several, a dropdown at the top right
   (default selected) switches the system and reloads documents + document types.
6. Review: new "Mapping at a glance" card (per business object: document type -> query + confidence, low ones tagged).
   Details sit behind "Show details".
7. Save delay:
   - Catalog (doc types + queries) cached on disk (`bff/data/catalog-cache/{system}.json`, served up to 7 days old,
     refreshed in the background after 10 min) and warmed up at BFF start for every system used in a profile.
   - Agent parallelism 4 -> 8.
   - Save returns at once; the UCEB write runs in the background (`Applied[sys].Pending`), the profile list shows
     "Applying…" and polls every 3 s. `?wait=true` keeps the old blocking behaviour.
- Also: Jira business objects (Issue, Project, Sprint) in the catalog; extension host permission `https://*.atlassian.net/*`.
- `bff/dev-call.ps1`: body is now sent as UTF-8 (PowerShell 5.1 sent "·" as Latin-1 -> 400). New `bff/dev-timing.ps1`.

## Test results (Salesforce, OnBase9714_Integrations_Agent)
| Step | Before | Now |
|---|---|---|
| Catalog (cold, at BFF start) | ~2 min on first open | warmed at start, written to disk |
| Catalog (cached / after BFF restart) | — | 1.5 s (mostly script overhead) |
| A1 identify tenant | — | 3.8 s (95%) |
| Prepare Account (A2 -> A3/A4) | — | 7.3 s in the BFF |
| Save profile | ~35 s (waited for UCEB) | 1.4 s, UCEB write finished in background in ~35 s (ok) |
| `/api/profiles/match` Salesforce | — | allowed, 1.4 s |
| `/api/profiles/match` Jira (no profile) | — | blocked `no_profile` |
Total admin wait on the config screen: about 15 s with a warm catalog (under the 20 s target).

## How to set up OnBase for the ServiceNow and Jira demo (OnBase Configuration client)
1. **Keyword types** (Keywords > Keyword Types). Use clear names; the agents match on names.
   - ServiceNow: reuse `Change Request Number` (321) and `Change Request Priority` (322); add `Short Description`,
     `Assignment Group`, `Change State`, `Risk Level`, `Planned Start Date` (Date).
   - Jira: `Issue Key` (record key), `Issue Summary`, `Project Name`, `Issue Type`, `Issue Priority`, `Assignee`,
     `Fix Version`.
   - Shared (reuse if they exist): `Document Reference`, `Document Date` (Date), `Reviewer Notes`.
2. **Document type group** (Document > Document Type Groups): ServiceNow uses `ServiceNow2` (125); create `Jira`.
3. **Document types** (Document > Document Types):
   - `ServiceNow Change Documents` in ServiceNow2 with the ServiceNow + shared keywords.
   - `Jira Issue Documents` in Jira with the Jira + shared keywords.
   - User groups / rights: same as `ChangeRequests` (228) so the CFS integration user can see and create them.
4. **Custom queries** (Custom Queries > Custom Queries, type "Keyword"):
   - `SN Change Documents by Change Request Number`: doc type `ServiceNow Change Documents`, input keyword
     `Change Request Number`, display columns document name / date / type + keywords.
   - `Jira Documents by Issue Key`: doc type `Jira Issue Documents`, input keyword `Issue Key`, same columns.
   - Assign both to the same user group.
5. Import 2–3 sample documents per type (with the record key filled) so the panel shows data.
6. Then (Copilot): check with `list_document_types` / `list_queries`, create system config `OnBase9714_HIX_Jira`
   (copy of `OnBase9714_Integrations_Agent`; ServiceNow already has `OnBase9714_HIX_ServiceNow`), add it to the MCP
   `CfsIntegrationIds` / `CfsEnvKeyOverrides`, and create the ServiceNow + Jira profiles from the panel.
