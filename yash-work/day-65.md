# Day 65 — 2026-12-23

## New task: system config setup screen in HIX (research first)

### What a system config is
- A record in UCEB that says WHICH content system (ECM) to talk to and HOW to reach it.
- Model: `Hyland.Experience.UCEB.Core/Models/Configs/PlatformSystemConfigModel.cs`
  - `systemConfigId` (Guid, server-generated), `friendlyName` (unique name, used at runtime), `description`,
    `active`, `default`, `configVersion`, `configurations.configurations` = the per-type payload.
  - `systemType` (enum `ECMPlatformType`): CIC, OnBase, Alfresco, Nuxeo, Perceptive.
  - CIC payload: empty (`CicPlatformSystemConfig`).
  - OnBase payload (`OnBasePlatformSystemConfig`):
    - `cfs` { `baseUrl`, `systemIntegrationId` } — required (CFS = the hybrid route to OnBase).
    - `onBase` { `authParameters` { idpIssuerUrl, idpTokenUrl, clientId, clientSecret }, `apiServerConfig`
      { onbaseUrl, onbaseGraphUrl }, `isTechnicalUserBasedLicense` } — optional direct settings, holds a secret.
  - Alfresco / Nuxeo / Perceptive: same `cfs` section as OnBase (`NativePlatformSystemConfig`), no direct section.
- Stored in the CIC content repository as content type `uceb-system-config-ct` (one folder per system type,
  folder ACLs = who can read). Cached 5 min per friendlyName.

### UCEB API (`PlatformSystemConfigurationController`, base `/api/config/system-config`)
| Method | Route | Notes |
|---|---|---|
| GET | `/api/config/system-config` | list (metadata only), filtered by what the caller can read |
| GET | `/{systemType}` | list of one type |
| GET | `/{systemType}/{systemConfigId}` | full body incl. secrets, admin only |
| POST | `/{systemType}` | create; no systemConfigId in body |
| PUT | `/{systemType}/{systemConfigId}` | update; friendlyName + systemType can't change |
| DELETE | `/{systemType}/{systemConfigId}` | delete |

### Rules (validator + `PlatformSystemConfigService`)
- friendlyName: max 50, letters/digits/space/_/-, unique (409), never changes.
- description: max 255, letters/digits/space and `. , - _ ( )`.
- systemType in route = systemType in body; can't change on update.
- OnBase: `cfs.baseUrl` and `cfs.systemIntegrationId` (non-empty Guid) required.
- Exactly one default. Default must be active; the default can't be deactivated.
- Unsetting/deleting the default makes CIC the default again. CIC can't be deleted.
- No configs at all -> UCEB returns a virtual CIC (id `0000...`) as default (legacy mode).
- All writes + read-by-id need UCEB admin access; per-type rights `uceb.<type>_configuration.read/write`.

### How it is used at runtime
- Every UCEB content call can carry `?systemFriendlyName=` (or `systemConfigId` / `system_config_id`).
  None -> the default system.
- Solution configs are saved WITH a `SystemConfigId` -> a solution config belongs to one system.
- Order: system config -> solution config (HIX integration profile) -> end user uses it.

### What HIX has today
- MCP tools: `list_system_configurations`, `get_system_configuration`, `create_system_configuration`,
  `get/set_active_system_configuration`. No update / delete tools.
- BFF: `GET /api/system-configs` (list + active), `POST /api/system-config` (set active).
- Panel: profile wizard step 1 picks from existing systems; ecm-picker auto-enters the profile's default system.
- Systems were created by hand through Copilot + MCP (day 55/57: `OnBase9714_HIX_ServiceNow` copied from
  `OnBase9714_Integrations_Agent`).
- Gap: MCP appsettings `CfsIntegrationIds` / `CfsEnvKeyOverrides` are hardcoded per system name (used for the
  viewer URL). A system created from a screen would not open in the viewer until appsettings is edited.

### Plan (draft, to confirm)
1. MCP: add `update_system_configuration` + `delete_system_configuration`; viewer reads `systemIntegrationId`
   from the system config instead of appsettings (appsettings only as fallback).
2. BFF: admin endpoints for list / get / create / update / delete; never return `clientSecret` to the panel.
3. Panel: Admin -> "Content systems" screen (list, add/edit form, delete confirm), linked from wizard step 1.

### Reference: Hyland for Salesforce (HFS) System Configurations page
- Layout: left "Existing Configurations" list + Quick Find; right form; Create / Save / Delete at top.
- General: Friendly Name*, Description, System Type* (Content Innovation Cloud, OnBase / Nuxeo / Alfresco via
  Content Federation Services), Active, Is Default; helper text to the right of each field.
- CFS section (non-CIC only): System Integration ID, Base URL (e.g. `https://api.cfs.app.hyland.com`).
  The System Integration is created first in the CIC Administration Portal (CFS docs).
- Edit: Friendly Name and System Type are locked; Description, Active, Is Default, CFS fields can change.
- Before upgrade only a virtual CIC config shows; it can't be edited until the first real system config is
  created (that create migrates the deployment to the system-config model).
- User Groups and Roles must be set up first.
- HFS never asks for the OnBase direct section (no client secret) -> HIX: CFS only.

### Open questions
- Env key for the viewer (`CfsEnvKeyOverrides`): ask the admin on the form, or derive it?
- Types: DECIDED - show all four like HFS (CIC, OnBase, Nuxeo, Alfresco via CFS).
- Viewer: integration id can come from the system config's `cfs.systemIntegrationId` (drop the appsettings map).
  Only the env key has no home in UCEB (needed when the CFS connection lives in another env, e.g. OnBase9714).
- Env key: DECIDED - no form field. Taken from the signed-in token's environment (Nucleus
  `/environments/{envId}` -> `key`), i.e. `appintel-staging-test` for the current token;
  appsettings `CfsEnvKeyOverrides` stays only as a fallback.
- Who counts as a HIX admin (UCEB admin rights are already enforced by UCEB)?
  DECIDED - show the screen to everyone for now; UCEB returns 403 to non-admins.

### Built
- MCP: `update_system_configuration` / `delete_system_configuration` tools; viewer reads the CFS
  integration id from the system config (cached, appsettings fallback).
- BFF: `GET/POST/PUT/DELETE /api/admin/system-configs[/{type}/{id}]` with field validation and
  UCEB error mapping (`{error, detail, fields}`; 401 -> 403).
- Panel: Admin > Content systems (`#/admin/systems`): list (find, default/inactive tags, delete
  dialog, built-in CIC note) and add/edit form (General + Content Federation Services sections).
- All three build.
