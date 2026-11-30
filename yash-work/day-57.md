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
