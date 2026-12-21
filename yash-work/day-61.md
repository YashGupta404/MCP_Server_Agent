# Day 61 — 2026-12-15

## Research (mentor): publishing HIX on the Chrome Web Store + OTA
Sources: developer.chrome.com/docs/webstore (register, publish, update, review-process, using-api,
cws-dashboard-distribution), extensions/reference/api/runtime, extensions/develop/migrate/remote-hosted-code.

What it takes:
- Developer account: register in the CWS Developer Dashboard, accept the developer agreement, one-time registration
  fee; email can't be changed later (use a team/shared Google account); 2-step verification needed for API publishing.
- Package: zip of the extension; version must increase on every upload. All code bundled (no remotely hosted code).
- Listing: Store listing (description, icon, screenshots), Privacy tab (single purpose, permission justifications,
  data use; privacy policy if user data is handled), Distribution tab (visibility, regions), optional test
  instructions/credentials for reviewers.
- Visibility: Public / Unlisted (installable by link) / Private (trusted testers, Google Groups, or domain publishing
  for Google Workspace domains). Same review for all.
- Review: usually a few days, up to a few weeks; every update is reviewed. Broad host permissions
  (`https://*/*`, `http://*/*`), `tabs`, `cookies`, `scripting` and lots of code make reviews longer.
- New publishers: max 2 published items.

OTA:
- Yes. Chrome auto-updates installed CWS extensions (checks every few hours); `runtime.onUpdateAvailable` +
  `runtime.reload()` apply it; `runtime.requestUpdateCheck()` can force a check when our backend says the client is
  too old. New permissions in an update prompt the user (or disable the extension until accepted).
- CI: Chrome Web Store API v2 (`upload` + `publish` + `fetchStatus`, OAuth or service account); the first version
  must be created in the dashboard. Updates still go through review; deferred publishing, rollback, % rollout (10k+ users).
- Not instant: push -> review (days) -> users updated within hours.

HIX impact:
- Store assigns the extension ID -> new `chromiumapp.org` redirect URI in IAM client `wsc-5906caef` and the BFF CORS
  allow-list; the `key` in our manifest is for the self-distributed zip.
- Review will look closely at `https://*/*` + `http://*/*` (generic record detection) -> justify in the Privacy tab.
- Hyland approval needed (who owns the publisher account, privacy policy, listing).
- Alternative without the store: self-hosted CRX + `update_url`, force-installed by Hyland IT policy.
