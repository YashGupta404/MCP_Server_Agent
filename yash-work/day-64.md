# Day 64 — 2026-12-22 (includes work from 2026-12-21)

## Done
### Context re-detection fix (pushed)
- Fix from day 63 tested and working (Jira story -> epic switches right away).
- Committed + pushed to POC repo `main`: `c11d10b` "Fix: re-detect record immediately on page change (any app);
  clear sign-in error messages" (also includes sign-in error messages and day 60-63 notes).
- Jira bug moved to Ready for Acceptance: needed Defect Severity (Medium) + Defect Category (Code / functional).
- Nothing from this is in production hix-ui yet; `feature/hix-poc-module` there is still local only.

### Ellucian
- Partner Portal access works. Our environment: `HYLAN_Colleague_Dedicated_001` (Colleague, Dedicated / On Prem,
  entitlements Ethos, Experience, Data Connect, Active). Contact: Karen Thomas.
- No app links yet (Ethos Tenant, Tenant ID, index pages empty, "No files uploaded") -> can't open Colleague.
- Sent manager a message asking for Colleague UI / Self-Service / Experience URLs, credentials, VPN/Citrix need.
- Research notes: Colleague IDs are 7-digit Person IDs (0012345), terms like 2026FA. Main objects: Student/Person,
  Admissions Applicant, Financial Aid Student (aid year), Course Section. In Colleague UI the ID is on screen,
  not in the URL; Self-Service advisor pages may have the ID in the URL.

### Mentor questions (sent, waiting for reply)
- Will POC move into hix-ui (full / partial) or be used as reference? Which features first? Stay a Chrome side
  panel? Move BFF endpoints into prod .NET BFF? Will I raise PRs / take Jira tickets in hix-ui? Wait for the
  package.json upgrade or start on something else?

### ServiceNow HRSD (manager ask: customers interested in HRSD, e.g. Sanford HR files -> OnBase)
- New PDI: `dev536731.service-now.com` (old profile is for dev456505).
- Application Manager -> Available for you -> search `sn_hr_core` -> Family plugins ->
  "Human Resources Scoped App: Core" (`com.sn_hr_core`) -> Install (for-fee notice is normal on a PDI).
- Quick Actions -> Load demo data -> ~170 HR cases (HRC0000102...).
- admin already has `sn_hr_core.admin` (inherited). "Assign HR Roles" is blocked unless you elevate to security_admin.
- Menu: All -> type `hr` -> HR Case Management -> All HR Cases (log out/in if the menu doesn't show).
- Tables: HR Case `sn_hr_core_case` (HRC + 7 digits), HR Task `sn_hr_core_task` (HRT + 7 digits).
- HIX showed "no integration profile" -> profiles match by exact host, so created a new profile for dev536731:
  content system OnBase9714_HIX_ServiceNow, business objects HR Case (`sn_hr_core_case`) and HR Task
  (`sn_hr_core_task`), "About this app" = ServiceNow HR Service Delivery.
- AI prepared the mapping (view query suggested "Docs by sObjectId" on an existing doc type).
- Told manager: HRSD works like Change Request / any other ServiceNow object; enabling it = plugin + demo data in
  ServiceNow, an `HRCases` doc type + "Docs by HR Case Number" query in OnBase, and HR Case in the HIX profile.

## Plan for today
1. OnBase: creating the `HRCases` document type myself + custom query "Docs by HR Case Number" (filtered by the
   HR case number keyword).
2. Re-run the HIX profile for dev536731 so the AI maps HR Case to `HRCases` / the new query; save + apply.
3. Test on HR cases (e.g. HRC0000106): detection shows "HR Case · HRC0000106", document list, upload,
   switching between cases re-detects right away. Try HR Task too.
4. Share HRSD test results with the manager.
5. Follow up on Ellucian Colleague access (URLs + credentials) and the mentor's reply on POC vs hix-ui.
6. Pending: replace the zip on the Confluence install page with the latest build.
