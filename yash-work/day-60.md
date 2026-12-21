# Day 60 — 2026-12-14

## Sign-in stuck on "Opening Hyland sign-in…" (manager Sagnik, Mario Romano)
- Screenshots: panel header still "Hyland Integrations Agent" -> they run the Dec 04 build, linked as `hix-extension.zip`
  on the Confluence page "How to install and configure HIX POC in your system" (published Dec 04, Debojit Kundu).
- Cause: that build bootstraps Angular zoneless (fixed Dec 11 in `main.ts`), so after the login window any result -
  window closed, IAM access denied, token exchange error - sets `error` / `busy` but the panel never redraws. The
  button stays on "Opening Hyland sign-in…" and the real error is hidden.
- Likely real error for new users: no rights in the dev environment (`environment_authorization` scope -> IAM needs
  the Agent Builder Consumer role, e.g. via group CIN Users in the account's environment).
- Change: `sign-in.view.ts` maps errors to clear messages (`signIn.cancelled`, `signIn.denied`, `signIn.unreachable`
  in `en.json`). Panel rebuilt, zip rebuilt, Desktop copy updated.
- To do: replace the zip on the Confluence page with the latest `browser-extension\dist\hix-extension.zip`.
- Sagnik with the new build: login popup closes after Continue (IAM redirect OK), panel still stuck -> the next step,
  `POST <bff>/auth/exchange`, is hanging (first call to the VM). Likely the VM (oifsdev.hyland.com) is not reachable
  from his network/VPN. Change: `agent-auth.service.ts` exchange has a 30 s timeout and reports `server_unreachable`
  -> panel shows "Signed in, but the HIX server can't be reached…" (`signIn.serverUnreachable`).
  Check: open `https://oifsdev.hyland.com/hix/gateway-health` in his browser (expect `ok`).
- Reproduced on Yash's Chrome: `POST https://oifsdev.hyland.com/hix/auth/exchange` -> `net::ERR_CONNECTION_RESET`.
  From the laptop shell (Hyland network, DNS -> internal 192.168.1.186): health 200, exchange 400 (expected for `{}`).
  Forced to the PUBLIC IP 199.91.145.5 (`curl --resolve`): TLS reset immediately (curl exit 35) for every path, incl.
  health. => the VM and BFF are fine; the public route to oifsdev:443 resets (at least from inside the Hyland network,
  possibly for everyone). Chrome reached the public IP (Secure DNS / DoH bypasses the internal DNS).
  Next: test from mobile data (off Hyland network) to see if the public route is down for everyone (-> VM owner /
  network team) or only hairpin from inside (-> Chrome Secure DNS off / use the internal address on VPN).
- VM check: IIS binding `https *:443:oifsdev.hyland.com` OK, Windows firewall allows 443, local request 200. IIS logs
  (client IPs outside 192.168/10/127): 2026-12-09 = many internet IPs (incl. scanners, e.g. 34.77.170.221 x576,
  92.118.39.160 x126, a Tor exit) -> public route open. From 2026-12-10 only 172.26.x.x (Hyland VPN clients).
  => public access to 199.91.145.5:443 was closed at the perimeter around 2026-12-09/10 (probably on purpose, given
  the scanning). VPN users still work. Escalate to the VM owner / network team; workaround for VPN users: Chrome
  "Use secure DNS" off so oifsdev resolves to 192.168.1.186.
- Confirmed: with Hyland VPN on, sign-in works again.

## Agent Builder access check (Admin Portal, Appintel-DEV Prod environment)
- Agent Builder Studio: Administrator = CIN Admins; Solution Builder = CIN Users, CIN Admins; Consumer = CIN Users.
- Agent Builder: same + WorkdayCompareAgent (incl. Governance Officer).
- Yash is not in those groups (has Account Administrators, Salesforce/Guidewire groups, Viewer-HXTS); open: which
  environment the extension uses (appintel-dev-test) and where Yash's role comes from (check `[auth-diag]` in bff.log).

## OTA updates card (mentor)
- Scope agreed: OTA only (no CI/CD, Docker, EKS for now). BFF serves the Angular build at `/hix/ui/`; extension side
  panel = thin shell with an iframe to the BFF-hosted UI (Chrome MV3 can't point the side panel at a URL or run
  downloaded JS); postMessage bridge for tabs / page text / sign-in / storage / viewer; `/hix/api/version` +
  "update the extension" prompt when the shell is older than `minShellVersion`.
- Asked mentor to confirm the iframe approach before building.
