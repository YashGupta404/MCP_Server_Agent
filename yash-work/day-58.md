# Day 58 — 2026-12-04

## Pushed
- `MCP_Server_Agent` 6171f6a (main) and `Hyland.Experience.UCEB.Api` 98fc058 (feature/uceb-mcp-server-poc).

## Hosting the demo on the RDV9714 VM (mentor: everyone can use it, no dev tunnels)
- RDV9714 = `RDV-009714.hylandqa.net` (internal) = **`https://oifsdev.hyland.com`** (public IP 199.91.145.5, public DNS,
  80/443 open from the internet, IIS "Default Web Site", GlobalSign certificate valid to 2027-03-17). VM owner: Amit Gupta.
- VM check: Windows Server 2022, I am admin; IIS hosts ~18 apps of other teams (OnBase App Server, MCA, connectors…);
  URL Rewrite/ARR not installed; ASP.NET Core Module + .NET 8.0.34 runtime installed; no .NET SDK, no Git;
  ports 5005/5010/5200 free; all Hyland services reachable, no proxy.
- Approach: a small gateway app in IIS at `/hix` forwards `/hix/mcp` -> MCP (localhost:5200) and `/hix/*` -> BFF
  (localhost:5010). BFF + MCP run as normal processes under my account. Nothing else in IIS changes. IDP not used.

## Phase A (code) — done and tested locally
- `gateway/` (new, YARP 2.3.0): IIS app; strips `X-Uceb-System` (MCP route) and `X-BFF-Dev` (BFF route); 10-min
  timeouts; 64 MB uploads; `/gateway-health`.
- BFF: listen address from `ASPNETCORE_URLS` (default stays `https://localhost:5010`); each session keeps its own
  content system (sent as `X-Uceb-System` on all its MCP calls, kept across token refresh); CORS only for extension origins.
- Extension: fixed ID for the shared package via `browser-extension/extension-key.txt` (public key; private key in
  `%USERPROFILE%\.hix\hix-extension-key.pem`, not in the repo). `package-extension.ps1` -> `dist\hix-extension.zip` with
  BFF `https://oifsdev.hyland.com/hix`, IDP off. Shared extension ID `njbngijloecjdkicdokhljhikafoahig`
  -> IAM redirect URI `https://njbngijloecjdkicdokhljhikafoahig.chromiumapp.org/`. My dev copy keeps its own ID.
- `mcp-admin.ps1 -Endpoint <url>` to call the MCP through the gateway.
- Tests: gateway health ok; gateway -> BFF (401 without session) and -> MCP ok; `X-Uceb-System` ignored through the
  gateway; CORS refuses web origins, allows `chrome-extension://`; after another "user" switched the shared system,
  my session's UCEB calls still used `OnBase9714_HIX_ServiceNow`; BFF listens on `ASPNETCORE_URLS`; zip has `/` paths.

## Next (Phase B, on the VM)
Tell Amit; install .NET 8 SDK + Git; clone both repos to `C:\hix`; copy user-secrets (without `DevTools:*`/`Idp:*`);
MCP one-time sign-in (hosts entry + certificate + first run in RDP).

## Phase B + C on the VM — done
- .NET SDK 8.0.428 (the MCP repo's `global.json` needs 8.0.4xx; 8.0.134 was installed first) + Git. Repos in `C:\hix`
  (GitHub sign-in worked with `git config --global credential.gitHubAuthModes device`).
- User-secrets copied from the laptop; `DevTools:*` and `Idp:PublicBaseUrl` removed on the VM.
- MCP sign-in: hosts entry + self-signed certificate for `uceb-mcp-local.dev.hyland.com`, one interactive sign-in;
  later starts sign in silently.
- Build: MCP restored with `--source https://api.nuget.org/v3/index.json` (the repo's `nuget.config` adds the private
  `github-hx` feed). Gateway published to `C:\hix\gateway-site`.
- Scheduled tasks `HIX MCP` and `HIX BFF` (at startup, as ONBASE\ygupta; logs in `C:\hix\logs`).
- IIS: app `Default Web Site/hix` -> `C:\hix\gateway-site`, app pool `HixGateway` (no managed code, always running).
- Tests from the laptop over the public IP: `/hix/gateway-health` ok; `/hix/api/profile` 401 (no login);
  `/hix/mcp` 401 without the API key, 200 with it; `list_system_configurations` through the gateway returned the systems.
