# Day 62 — 2026-12-16

## Production repo: HylandExperience/hix-ui (studied, not changed)
- Cloned to `C:\Users\ygupta\OneDrive - Hyland\hix-ui`. State: walking skeleton (HIX-39) + CODEOWNERS (HIX-37);
  branch `feature/HIX-40-ci-quality-gates` adds the CI.
- Frontend: Nx monorepo, Angular 20.3 standalone (`src/app/app.config.ts`), Satori UI 0.2.0, ngx-translate 17,
  Jest, ESLint/Stylelint/Prettier, Tailwind. Shared Nx libs `libs/shared/auth` (BFF auth service, guard, CSRF
  interceptor) and `libs/shared/core` (runtime config), imported as `@hix-ui/shared/*`.
- BFF: `server/` .NET 10 ASP.NET Core WebHost, Duende BFF + YARP (OIDC login against Hyland IAM, tokens stay on the
  server, browser only has an HTTP-only cookie, `X-CSRF: 1` header), sessions + Data Protection keys in Valkey,
  LaunchDarkly feature flags, Serilog/OpenTelemetry/Dynatrace, CSP + security headers, serves Angular from `wwwroot`.
  Unit + integration test projects.
- Packages only from Hyland Cloudsmith (`cic-unified-shared-libs`, `CLOUDSMITH_API_KEY`); `.npmrc` save-exact,
  audit-level high.
- Git rules: husky pre-commit `lint-staged`, commit-msg `commitlint` (conventional commits; scopes app, lib-shared,
  server, deploy, deps; e.g. `feat(app): [HIX-123] ...`); CODEOWNERS `@HylandExperience/hix` reviews every PR.
- CI (HIX-40 branch): on PR to main -> Helm lint, `dotnet format`, npm lint, unit/integration tests, SonarCloud,
  CodeQL (C# + TS), Docker build + image scan, Dependabot; Cloudsmith via GitHub OIDC (no stored secret).
- Deploy: Dockerfile (chiseled, non-root) + Helm chart -> EKS namespaces `hix-ui-{sandbox,dev,staging,prod}`;
  dev host `integrations-extension.dev.app.hyland.com`. Release workflow / Terraform come in later stories.
- Gap vs POC: POC = Angular 22 NgModule, chrome.identity PKCE + `X-BFF-Session`, .NET 8 minimal API, in-memory
  sessions, profiles in a JSON file, hosted on the VM. Production = port feature by feature into Nx libs + BFF
  services with tests, not copy.
- Open questions for the manager: meaning of "module concept" (Nx libs?), how the Chrome extension relates to this
  web UI (iframe/hosted panel? separate repo?), where MCP server + agent IDs live, first feature to port, Cloudsmith key.
