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
   - Jira (final, all Alphanumeric): `Issue Key` 40 (record ID, e.g. HIX-12), `Issue Summary` 250, `Issue Type` 40,
     `Issue Status` 40, `Issue Priority` 40, `Issue Assignee` 100, `Project Name` 100.
   - Shared (reuse if they exist): `Document Reference`, `Document Date` (Date), `Reviewer Notes`.
   - Text keyword settings (e.g. `Change Request Short Description`): Alphanumeric, Maximum Length 250, Single Table,
     Mixed Case Values, no data set / drop-down, Usage None, Display / Advanced / Classification all off, AutoFill None;
     not required on the document type.
2. **Document type group** (Document > Document Type Groups): ServiceNow uses `ServiceNow2` (125); create `Jira`.
3. **Document types** (Document > Document Types):
   - `ServiceNow Change Documents` in ServiceNow2 with the ServiceNow + shared keywords.
   - `Jira Issues` in Jira with the 7 Jira keywords (settings as ChangeRequests: Default File Format PDF,
     Default Disk Group = same as 205 Invoices, rest default).
   - User groups / rights: same as `ChangeRequests` (228) so the CFS integration user can see and create them.
4. **Custom queries** (Queries > Custom Queries > name > Create -> "Custom Query Options"):
   - Options (same pattern as 115 Docs by sObjectId, whose only input is the record keyword):
     By Document Type (Sort / Restrict by Rights off), Keyword Edit Fields ON (select list / value / binary operators
     off), Text Search / HTML Form off, Minimize Duplicates off, Usage all off, Retrieval = View Documents,
     Date = No Date (a date option adds a date input). Save.
   - Then on the Custom Query list: Document Types = the doc type; Keywords = the record keyword only;
     Display Columns = Document Type, Document Name, Document Date + the keywords; User Groups = same as 115.
   - ServiceNow: `Docs by Change Request Number` (user's name), doc type ChangeRequests, keyword `Change Request Number`.
   - Jira: `Docs by Issue Key`, doc type `Jira Issues`, keyword `Issue Key`; columns Document Type, Document Name,
     Document Date, Issue Key, Issue Summary, Issue Status, Issue Priority.
5. Import 2–3 sample documents per type (with the record key filled) so the panel shows data.
6. Then (Copilot): check with `list_document_types` / `list_queries`, create system config `OnBase9714_HIX_Jira`
   (copy of `OnBase9714_Integrations_Agent`; ServiceNow already has `OnBase9714_HIX_ServiceNow`), add it to the MCP
   `CfsIntegrationIds` / `CfsEnvKeyOverrides`, and create the ServiceNow + Jira profiles from the panel.

### Check 1 via UCEB (11:37, integration user, OnBase9714_Integrations_Agent) — new items NOT visible
- Groups: 117, 118, 119, 111, 125 ServiceNow2, 116, 102 — no Jira group.
- ServiceNow2 (125): only 228 ChangeRequests with 321 + 322 (no Short Description, no new doc type).
- Queries: the same 10 as before (111, 110, 115, 102, 109, 112, 118, 120, 121, 119) — no new queries.
- The Configuration client lists more queries than UCEB returns, so UCEB only sees items assigned to the
  integration user's group. Fix: User Groups / Rights -> that group (the one with Invoices 205 / Docs by
  sObjectId 115) -> add the new document types, keyword types and custom queries; then re-check.

### Check 2 (11:40–11:50) — OnBase not answering
- Every UCEB call to OnBase9714 failed (3 runs, 4 retries each): document types / groups -> 500 "An unexpected
  error occurred at the broker", queries -> 503 "Request timeout. Job ... still processing". Worked at 11:37,
  so the OnBase side (app server / broker agent) went down or restarted after the rights changes.
- 11:48–11:51 re-check: document type list still 500 / 503; even the unchanged query 115 metadata times out
  (26 s) -> the whole OnBase connection is unhealthy, not the new document types.

### Check 3 (12:34–12:36) — OnBase back; doc types and groups visible, queries still missing
- 12:14–12:27 still failing (503 / 500 / 504) after the MCA app pool recycle + broker restart; working again at 12:34.
- Groups (8): new 126 Jira. 125 ServiceNow2 -> 228 ChangeRequests; 126 Jira -> 229 Story.
- 228 ChangeRequests: 321 Change Request Number, 322 Change Request Priority, 326 Change Request Short Description (new).
- 229 Story: 324 Story Number, 325 Story Description.
- Queries: still the same 10 — no ServiceNow or Jira custom query. Create them and add them to the integration
  user's group rights, then re-check `list_queries`.

### Check 4 (12:54) — new queries visible
- 122 `Docs by Change Request Number` (input 321 Change Request Number), 123 `Docs by Story ID` (input 324 Story Number).
- BFF catalog cache of `OnBase9714_HIX_ServiceNow` force-refreshed at 12:57 (`/api/admin/catalog` refresh=true); it had
  been cached at 12:38, before the queries existed, so the wizard showed no view query (0%).

### ServiceNow upload 3422 (13:23) — fixed
- Upload of `Change-Request-CHG0040019.pdf` failed: `No matching business object configuration found for change_request`,
  sent with `systemFriendlyName=OnBase9714_Integrations_Agent` although the panel showed `OnBase9714_HIX_ServiceNow`.
- Cause: the MCP has one shared active system. The catalog refresh after the profile save switched it to HIX_ServiceNow
  and back; the panel opened during the refresh, saw HIX_ServiceNow already active and skipped selecting it, then the
  refresh switched back to Integrations_Agent before the upload.
- Fix: MCP reads an optional `X-Uceb-System` header (per-request system, `LobRoutingContext.SetRequestSystem`;
  solution-config cache now per system and cleared after config writes). BFF admin work (`McpSystemScope`) sends the
  header instead of switching, and fails if the MCP resolves another system. `mcp-admin.ps1 -System <name>` added.
- Verified: header -> HIX_ServiceNow, no header -> active system unchanged; HIX_ServiceNow config has `change_request`
  with query 122; `list_documents` change_request/5b3530a9… on HIX_ServiceNow -> 1 doc (447); 0 switches after restart.
