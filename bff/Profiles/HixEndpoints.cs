using System.Text.Json;

// HIX PoC endpoints (integration profiles + agents).
static class HixEndpoints
{
    public sealed record TenantIdentifyRequest(string? PageUrl, string? PageTitle);

    public sealed record CatalogDocType(string Id, string Name, string[]? Keywords);

    public sealed record DoctypeMatchRequest(string? Lob, BusinessObjectRef? BusinessObject, CatalogDocType[]? DocumentTypes);

    public sealed record CatalogKeyword(string Id, string? Name, string? DataType, bool? Required);

    public sealed record ImportDocType(string? Id, string? Name, CatalogKeyword[]? Keywords);

    public sealed record ImportMappingRequest(string? Lob, BusinessObjectRef? BusinessObject, ImportDocType? DocumentType);

    public sealed record KeywordRef(string? Id, string? Name);

    public sealed record ViewDocType(string? Name, KeywordRef? RecordKeyword);

    public sealed record CatalogQuery(string Id, string? Name, KeywordRef[]? Inputs, string[]? ResultColumns);

    public sealed record ViewMappingRequest(string? Lob, BusinessObjectRef? BusinessObject, ViewDocType? DocumentType, CatalogQuery[]? Queries);

    // Re-run A3 ("import") and/or A4 ("view") for document types of one (system, business object) pair.
    public sealed record MappingSuggestRequest(string? Lob, string? System, BusinessObjectRef? BusinessObject, string[]? Parts, DocTypeMapping[]? Mappings);

    public sealed record RecordDetectRequest(string? PageUrl, string? PageTitle, string? PageText);

    // A file for the record (object + id) of the open page. FileKey (from an earlier answer) reuses the cached KE text
    // instead of the bytes; DocumentTypeId limits E2 to that type (the user changed it in review).
    public sealed record UploadAnalyzeRequest(
        string? PageUrl, string? PageText, string? System, string? BusinessObject, string? RecordId,
        string? FileName, string? DataBase64, string? FileKey, string? DocumentTypeId);

    // "Account", "account" and "Change Request" / "change_request" are the same object.
    private static BusinessObjectRef? MatchObject(IEnumerable<BusinessObjectRef> objects, string objectType)
    {
        static string Key(string s) => new string(s.Where(char.IsLetterOrDigit).ToArray()).ToLowerInvariant();
        var key = Key(objectType);
        return key.Length == 0 ? null : objects.FirstOrDefault(o => Key(o.Value) == key || Key(o.Label) == key);
    }

    private static readonly JsonSerializerOptions StreamJson = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull,
    };

    private static readonly System.Text.RegularExpressions.Regex HostName =
        new(@"^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$", System.Text.RegularExpressions.RegexOptions.IgnoreCase);

    private static readonly HashSet<string> Sources = new(StringComparer.OrdinalIgnoreCase) { "lob", "document", "manual" };

    public static void MapHixEndpoints(
        this WebApplication app,
        SessionStore sessions,
        Func<string, UserSession, Task<UserSession?>> ensureFreshSession,
        IHttpClientFactory httpFactory,
        HixAgentsOptions hix,
        McpOptions mcp,
        DataCurationOptions dataCuration,
        ProfileStore store,
        ILogger log)
    {
        var agents = new HixAgentCalls(httpFactory, hix, log);
        static IResult AgentFailed(string error, HixAgentCalls.AgentError e) => Results.Json(new { error, detail = e.Detail }, statusCode: e.Status);

        ProfileCatalog.Configure(Path.Combine(app.Environment.ContentRootPath, "data", "catalog-cache"), httpFactory, mcp, log);
        // Give the MCP a moment after start-up, then refresh the catalogs of the systems the profiles use.
        _ = Task.Delay(TimeSpan.FromSeconds(5)).ContinueWith(_ => ProfileCatalog.Warmup(store.All().SelectMany(p => p.Systems)));

        // A1 tenant identifier: page URL + title -> LOB, tenant hostname (+ optional path/query) and confidence.
        app.MapPost("/api/admin/tenant/identify", async (HttpContext ctx, TenantIdentifyRequest req) =>
        {
            var (session, denied) = await AuthorizeAsync(ctx);
            if (denied is not null) return denied;
            if (string.IsNullOrWhiteSpace(req.PageUrl))
                return Results.Json(new { error = "missing_fields", detail = "pageUrl is required." }, statusCode: 400);

            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(60));
            var (tenant, error) = await agents.IdentifyTenantAsync(session!.AccessToken, req.PageUrl, req.PageTitle, cts.Token);
            if (error is not null) return AgentFailed("tenant_identify_failed", error);
            log.LogInformation("[/api/admin/tenant/identify] {Url} -> {Lob} {Host} ({Confidence})", req.PageUrl, tenant!.Lob, tenant.HostName, tenant.Confidence);
            return Results.Json(tenant);
        });

        // A2 document type matcher: business object + the system's document types -> the types filed against it.
        app.MapPost("/api/admin/doctypes/match", async (HttpContext ctx, DoctypeMatchRequest req) =>
        {
            var (session, denied) = await AuthorizeAsync(ctx);
            if (denied is not null) return denied;
            if (req.BusinessObject is null || string.IsNullOrWhiteSpace(req.BusinessObject.Value) || req.DocumentTypes is not { Length: > 0 })
                return Results.Json(new { error = "missing_fields", detail = "businessObject and documentTypes are required." }, statusCode: 400);

            var docs = req.DocumentTypes.Select(d => new HixAgentCalls.DocTypeInput(d.Id, d.Name,
                (d.Keywords ?? Array.Empty<string>()).Select(k => new EcmKeyword { Id = k, Label = k }).ToList())).ToList();
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(90));
            var (matches, error) = await agents.MatchDoctypesAsync(session!.AccessToken, req.Lob ?? "", req.BusinessObject, docs, cts.Token);
            if (error is not null) return AgentFailed("doctype_match_failed", error);
            return Results.Json(new
            {
                businessObject = req.BusinessObject.Value,
                matches = matches!.Select(m => new { documentTypeId = m.DocumentTypeId, documentTypeName = m.DocumentTypeName, confidence = m.Confidence }),
            });
        });

        // A3 import mapping creator: one document type's keywords -> source (lob/document/manual), LOB field, record keyword.
        app.MapPost("/api/admin/import-mapping", async (HttpContext ctx, ImportMappingRequest req) =>
        {
            var (session, denied) = await AuthorizeAsync(ctx);
            if (denied is not null) return denied;
            if (req.BusinessObject is null || string.IsNullOrWhiteSpace(req.BusinessObject.Value) || req.DocumentType?.Keywords is not { Length: > 0 })
                return Results.Json(new { error = "missing_fields", detail = "businessObject and documentType.keywords are required." }, statusCode: 400);

            var doc = new HixAgentCalls.DocTypeInput(req.DocumentType.Id ?? "", req.DocumentType.Name ?? "",
                req.DocumentType.Keywords.Select(k => new EcmKeyword { Id = k.Id, Label = k.Name ?? k.Id, DataType = k.DataType ?? "String", Required = k.Required == true }).ToList());
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(90));
            var (mapping, error) = await agents.CreateImportMappingAsync(session!.AccessToken, req.Lob ?? "", req.BusinessObject, doc, cts.Token);
            if (error is not null) return AgentFailed("import_mapping_failed", error);
            return Results.Json(new
            {
                documentTypeId = req.DocumentType.Id,
                documentTypeName = req.DocumentType.Name,
                recordKeywordId = mapping!.RecordKeywordId,
                recordIdProperty = mapping.RecordIdProperty,
                keywords = mapping.Keywords,
                confidence = mapping.Confidence,
            });
        });

        // A4 view mapping creator: document type + record keyword + saved queries -> the query (and its record-id input).
        app.MapPost("/api/admin/view-mapping", async (HttpContext ctx, ViewMappingRequest req) =>
        {
            var (session, denied) = await AuthorizeAsync(ctx);
            if (denied is not null) return denied;
            if (req.BusinessObject is null || string.IsNullOrWhiteSpace(req.BusinessObject.Value) || req.DocumentType is null)
                return Results.Json(new { error = "missing_fields", detail = "businessObject and documentType are required." }, statusCode: 400);

            var queries = (req.Queries ?? Array.Empty<CatalogQuery>()).Select(q => new HixAgentCalls.QueryInput(q.Id, q.Name ?? q.Id,
                (q.Inputs ?? Array.Empty<KeywordRef>()).Select(i => new HixAgentCalls.QueryField(i.Id ?? "", i.Name ?? "")).ToList(),
                q.ResultColumns ?? Array.Empty<string>())).ToList();
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(90));
            var (view, error) = await agents.CreateViewMappingAsync(session!.AccessToken, req.Lob ?? "", req.BusinessObject,
                req.DocumentType.Name ?? "", (req.DocumentType.RecordKeyword?.Id, req.DocumentType.RecordKeyword?.Name), queries, cts.Token);
            if (error is not null) return AgentFailed("view_mapping_failed", error);
            return Results.Json(new
            {
                queryId = view!.QueryId,
                queryName = view.QueryName,
                filterInputId = view.FilterInputId,
                filterInputName = view.FilterInputName,
                confidence = view.Confidence,
            });
        });

        // Live ECM catalog of one system config (document types + keywords, saved queries); cached 10 minutes.
        app.MapPost("/api/admin/catalog", async (HttpContext ctx, ProfileCatalogRequest req) =>
        {
            var (_, denied) = await AuthorizeAsync(ctx);
            if (denied is not null) return denied;
            if (string.IsNullOrWhiteSpace(req.System))
                return Results.Json(new { error = "missing_fields", detail = "system is required." }, statusCode: 400);
            try
            {
                using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(180));
                var catalog = await ProfileCatalog.GetAsync(httpFactory, mcp, req.System, req.Refresh == true, log, cts.Token);
                return Results.Json(catalog.ToDto());
            }
            catch (Exception ex)
            {
                log.LogError(ex, "/api/admin/catalog failed for {System}", req.System);
                return Results.Json(new { error = "catalog_failed", detail = ex.Message }, statusCode: 502);
            }
        });

        // "Let AI prepare the configuration": A2 -> A3 -> A4 for every selected (system, business object) pair.
        app.MapPost("/api/admin/prepare", async (HttpContext ctx, ProfilePrepareRequest req) =>
        {
            var (session, denied) = await AuthorizeAsync(ctx);
            if (denied is not null) return denied;
            var objects = (req.BusinessObjects ?? Array.Empty<BusinessObjectRef>()).Where(o => !string.IsNullOrWhiteSpace(o.Value)).ToList();
            var systems = (req.Systems ?? Array.Empty<string>()).Where(s => !string.IsNullOrWhiteSpace(s)).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
            if (objects.Count == 0 || systems.Count == 0)
                return Results.Json(new { error = "missing_fields", detail = "businessObjects and systems are required." }, statusCode: 400);

            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(300));
            var watch = System.Diagnostics.Stopwatch.StartNew();
            var catalogs = new Dictionary<string, SystemCatalog>(StringComparer.OrdinalIgnoreCase);
            foreach (var system in systems)
            {
                try { catalogs[system] = await ProfileCatalog.GetAsync(httpFactory, mcp, system, false, log, cts.Token); }
                catch (Exception ex)
                {
                    log.LogError(ex, "/api/admin/prepare: catalog failed for {System}", system);
                    return Results.Json(new { error = "catalog_failed", system, detail = ex.Message }, statusCode: 502);
                }
            }

            var result = await ProfilePreparer.PrepareAsync(agents, session!.AccessToken, req.Lob ?? "", objects, catalogs, req.Solutions, cts.Token);
            log.LogInformation("[/api/admin/prepare] {Objects} x {Systems}: import {Import}, view {View}, {Seconds}s",
                string.Join(",", objects.Select(o => o.Value)), string.Join(",", systems), result.ImportConfidence, result.ViewConfidence, watch.Elapsed.TotalSeconds);
            return Results.Json(PrepareBody(result, objects, systems, catalogs, watch.Elapsed.TotalSeconds));
        });

        // Same as /api/admin/prepare, streamed as NDJSON: one progress event per line, then {"phase":"result",...}.
        app.MapPost("/api/admin/prepare/stream", async (HttpContext ctx, ProfilePrepareRequest req) =>
        {
            var (session, denied) = await AuthorizeAsync(ctx);
            if (denied is not null)
            {
                await denied.ExecuteAsync(ctx);
                return;
            }
            var objects = (req.BusinessObjects ?? Array.Empty<BusinessObjectRef>()).Where(o => !string.IsNullOrWhiteSpace(o.Value)).ToList();
            var systems = (req.Systems ?? Array.Empty<string>()).Where(s => !string.IsNullOrWhiteSpace(s)).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
            if (objects.Count == 0 || systems.Count == 0)
            {
                await Results.Json(new { error = "missing_fields", detail = "businessObjects and systems are required." }, statusCode: 400).ExecuteAsync(ctx);
                return;
            }

            ctx.Response.ContentType = "application/x-ndjson; charset=utf-8";
            ctx.Response.Headers.CacheControl = "no-cache";
            ctx.Features.Get<Microsoft.AspNetCore.Http.Features.IHttpResponseBodyFeature>()?.DisableBuffering();
            using var writeLock = new SemaphoreSlim(1, 1);
            async Task Write(object payload)
            {
                await writeLock.WaitAsync();
                try
                {
                    await ctx.Response.WriteAsync(JsonSerializer.Serialize(payload, StreamJson) + "\n");
                    await ctx.Response.Body.FlushAsync();
                }
                catch (Exception) when (ctx.RequestAborted.IsCancellationRequested) { }
                finally { writeLock.Release(); }
            }

            using var cts = CancellationTokenSource.CreateLinkedTokenSource(ctx.RequestAborted);
            cts.CancelAfter(TimeSpan.FromSeconds(300));
            var watch = System.Diagnostics.Stopwatch.StartNew();
            try
            {
                var catalogs = new Dictionary<string, SystemCatalog>(StringComparer.OrdinalIgnoreCase);
                foreach (var system in systems)
                {
                    await Write(new ProfilePreparer.PrepareEvent("catalog", "start", system));
                    var catalog = await ProfileCatalog.GetAsync(httpFactory, mcp, system, false, log, cts.Token);
                    catalogs[system] = catalog;
                    await Write(new ProfilePreparer.PrepareEvent("catalog", "done", system, Count: catalog.Doctypes.Doctypes.Count));
                }
                var result = await ProfilePreparer.PrepareAsync(agents, session!.AccessToken, req.Lob ?? "", objects, catalogs, req.Solutions, cts.Token, e => Write(e));
                log.LogInformation("[/api/admin/prepare/stream] {Objects} x {Systems}: import {Import}, view {View}, {Seconds}s",
                    string.Join(",", objects.Select(o => o.Value)), string.Join(",", systems), result.ImportConfidence, result.ViewConfidence, watch.Elapsed.TotalSeconds);
                await Write(new { phase = "result", status = "done", result = PrepareBody(result, objects, systems, catalogs, watch.Elapsed.TotalSeconds) });
            }
            catch (Exception ex) when (!ctx.RequestAborted.IsCancellationRequested)
            {
                log.LogError(ex, "/api/admin/prepare/stream failed");
                await Write(new { phase = "result", status = "error", detail = ex.Message });
            }
        });

        // "Suggest sources" / "Suggest queries" / "Add document type": A3 and/or A4 for the given document types.
        app.MapPost("/api/admin/mapping/suggest", async (HttpContext ctx, MappingSuggestRequest req) =>
        {
            var (session, denied) = await AuthorizeAsync(ctx);
            if (denied is not null) return denied;
            if (string.IsNullOrWhiteSpace(req.System) || req.BusinessObject is null || string.IsNullOrWhiteSpace(req.BusinessObject.Value) || req.Mappings is not { Length: > 0 })
                return Results.Json(new { error = "missing_fields", detail = "system, businessObject and mappings are required." }, statusCode: 400);
            var parts = (req.Parts is { Length: > 0 } ? req.Parts : new[] { "import", "view" }).Select(p => p.ToLowerInvariant()).ToHashSet();
            if (!parts.Contains("import") && !parts.Contains("view"))
                return Results.Json(new { error = "invalid_parts", detail = "parts must contain import and/or view." }, statusCode: 400);

            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(240));
            SystemCatalog catalog;
            try { catalog = await ProfileCatalog.GetAsync(httpFactory, mcp, req.System, false, log, cts.Token); }
            catch (Exception ex)
            {
                log.LogError(ex, "/api/admin/mapping/suggest: catalog failed for {System}", req.System);
                return Results.Json(new { error = "catalog_failed", detail = ex.Message }, statusCode: 502);
            }
            var docs = ProfilePreparer.DocInputs(catalog).ToDictionary(d => d.Id, StringComparer.OrdinalIgnoreCase);
            var unknown = req.Mappings.Where(m => !docs.ContainsKey(m.DocumentTypeId ?? "")).Select(m => m.DocumentTypeId).ToList();
            if (unknown.Count > 0)
                return Results.Json(new { error = "unknown_document_type", detail = $"Not in {req.System}: {string.Join(", ", unknown)}" }, statusCode: 400);

            var queries = ProfilePreparer.QueryInputs(catalog);
            using var run = new ProfilePreparer.Runner(agents, session!.AccessToken, req.Lob ?? "", null, cts.Token);
            var mappings = await Task.WhenAll(req.Mappings.Select(m =>
            {
                var doc = docs[m.DocumentTypeId];
                m.DocumentTypeName = doc.Name;
                return run.MapDocTypeAsync(req.System, req.BusinessObject, doc, queries, m, parts.Contains("import"), parts.Contains("view"));
            }));
            return Results.Json(new { mappings, errors = run.Errors.ToList() });
        });

        // Integration profiles, stored locally in bff/data/profiles.json.
        app.MapGet("/api/admin/profiles", async (HttpContext ctx) =>
        {
            var (_, denied) = await AuthorizeAsync(ctx);
            return denied ?? Results.Json(store.All().OrderBy(p => p.Name, StringComparer.OrdinalIgnoreCase));
        });

        app.MapGet("/api/admin/profiles/{id}", async (HttpContext ctx, string id) =>
        {
            var (_, denied) = await AuthorizeAsync(ctx);
            if (denied is not null) return denied;
            var profile = store.Get(id);
            return profile is null ? Results.Json(new { error = "not_found" }, statusCode: 404) : Results.Json(profile);
        });

        // Only removes the profile; the solution configs already written to UCEB stay as they are.
        app.MapDelete("/api/admin/profiles/{id}", async (HttpContext ctx, string id) =>
        {
            var (_, denied) = await AuthorizeAsync(ctx);
            if (denied is not null) return denied;
            return store.Delete(id) ? Results.Json(new { deleted = true }) : Results.Json(new { error = "not_found" }, statusCode: 404);
        });

        // Create/update a profile, then write each system's solution config to UCEB (skip with ?apply=false).
        app.MapPost("/api/admin/profiles", async (HttpContext ctx, IntegrationProfile profile) =>
        {
            var (_, denied) = await AuthorizeAsync(ctx);
            if (denied is not null) return denied;
            Normalize(profile);
            var (errors, warnings) = Validate(profile, store.All());
            if (errors.Count > 0)
                return Results.Json(new { error = "validation_failed", errors, warnings }, statusCode: 400);

            if (string.IsNullOrWhiteSpace(profile.Id)) profile.Id = Guid.NewGuid().ToString();
            profile.UpdatedAt = DateTimeOffset.UtcNow;
            store.Upsert(profile);

            if (!string.Equals(ctx.Request.Query["apply"].ToString(), "false", StringComparison.OrdinalIgnoreCase))
            {
                profile.Applied = profile.Systems.ToDictionary(s => s, _ => new ApplyResult { Pending = true, At = DateTimeOffset.UtcNow });
                store.Upsert(profile);
                var apply = ApplyAllAsync(profile.Id, profile.UpdatedAt.Value);
                // ?wait=true keeps the blocking behaviour (tests); the panel returns at once and the list shows progress.
                if (string.Equals(ctx.Request.Query["wait"].ToString(), "true", StringComparison.OrdinalIgnoreCase))
                    profile = await apply ?? profile;
            }
            return Results.Json(new { profile, warnings });
        });

        // Writes every system's solution config of the stored profile; skipped when the profile was saved again meanwhile.
        async Task<IntegrationProfile?> ApplyAllAsync(string profileId, DateTimeOffset version)
        {
            await Task.Yield();
            var profile = store.Get(profileId);
            if (profile is null || profile.UpdatedAt != version) return null;
            var watch = System.Diagnostics.Stopwatch.StartNew();
            var applied = new Dictionary<string, ApplyResult>();
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(300));
            foreach (var system in profile.Systems)
            {
                try
                {
                    var catalog = await ProfileCatalog.GetAsync(httpFactory, mcp, system, false, log, cts.Token);
                    applied[system] = await ProfileApplier.ApplyAsync(profile, system, catalog, app.Environment.ContentRootPath, httpFactory, mcp, log, cts.Token);
                }
                catch (Exception ex)
                {
                    log.LogError(ex, "Applying profile {Profile} to {System} failed", profile.Name, system);
                    applied[system] = new ApplyResult { Ok = false, Error = ex.Message, At = DateTimeOffset.UtcNow };
                }
            }
            var latest = store.Get(profileId);
            if (latest is null || latest.UpdatedAt != version) return null;
            latest.Applied = applied;
            store.Upsert(latest);
            log.LogInformation("[apply] {Profile}: {Results} in {Seconds}s", latest.Name,
                string.Join(", ", applied.Select(a => $"{a.Key}={(a.Value.Ok ? "ok" : a.Value.Error)}")), Math.Round(watch.Elapsed.TotalSeconds, 1));
            return latest;
        }

        // Content systems (UCEB system configurations). UCEB enforces the admin rights; its errors are passed through.
        app.MapGet("/api/admin/system-configs/{systemType}/{systemConfigId}", async (HttpContext ctx, string systemType, string systemConfigId) =>
        {
            var (_, denied) = await AuthorizeAsync(ctx);
            if (denied is not null) return denied;
            var type = SystemConfigAdmin.NormalizeType(systemType);
            if (type is null || !Guid.TryParse(systemConfigId, out _))
                return Results.Json(new { error = "missing_fields", detail = "A valid systemType and systemConfigId are required." }, statusCode: 400);

            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(60));
            var (text, isError) = await McpJsonRpc.CallToolWithStatusAsync(httpFactory, mcp, "get_system_configuration", new { systemType = type, systemConfigId }, log, cts.Token);
            if (SystemConfigAdmin.Failure(text, isError, "system_config_get_failed") is { } failed) return failed;
            var detail = SystemConfigAdmin.Detail(text, type, systemConfigId);
            return detail is null ? Results.Json(new { error = "not_found" }, statusCode: 404) : Results.Json(detail);
        });

        app.MapPost("/api/admin/system-configs", async (HttpContext ctx, SystemConfigAdmin.SaveRequest req) =>
        {
            var (_, denied) = await AuthorizeAsync(ctx);
            if (denied is not null) return denied;
            var type = SystemConfigAdmin.NormalizeType(req.SystemType);
            var fields = SystemConfigAdmin.Validate(req, type, isCreate: true);
            if (fields.Count > 0)
                return Results.Json(new { error = "validation_failed", fields }, statusCode: 400);

            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(90));
            var (text, isError) = await McpJsonRpc.CallToolWithStatusAsync(httpFactory, mcp, "create_system_configuration",
                new { systemType = type, configJson = SystemConfigAdmin.CreateBody(req, type!) }, log, cts.Token);
            if (SystemConfigAdmin.Failure(text, isError, "system_config_create_failed") is { } failed) return failed;
            log.LogInformation("[/api/admin/system-configs] created {Type} '{Name}'", type, req.FriendlyName);
            return Results.Json(new { created = true, friendlyName = req.FriendlyName!.Trim() });
        });

        app.MapPut("/api/admin/system-configs/{systemType}/{systemConfigId}", async (HttpContext ctx, string systemType, string systemConfigId, SystemConfigAdmin.SaveRequest req) =>
        {
            var (_, denied) = await AuthorizeAsync(ctx);
            if (denied is not null) return denied;
            var type = SystemConfigAdmin.NormalizeType(systemType);
            var fields = SystemConfigAdmin.Validate(req, type, isCreate: false);
            if (fields.Count > 0 || !Guid.TryParse(systemConfigId, out _))
                return Results.Json(new { error = "validation_failed", fields }, statusCode: 400);

            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(90));
            var (stored, storedError) = await McpJsonRpc.CallToolWithStatusAsync(httpFactory, mcp, "get_system_configuration", new { systemType = type, systemConfigId }, log, cts.Token);
            if (SystemConfigAdmin.Failure(stored, storedError, "system_config_get_failed") is { } getFailed) return getFailed;

            var (text, isError) = await McpJsonRpc.CallToolWithStatusAsync(httpFactory, mcp, "update_system_configuration",
                new { systemType = type, systemConfigId, configJson = SystemConfigAdmin.UpdateBody(req, type!, stored) }, log, cts.Token);
            if (SystemConfigAdmin.Failure(text, isError, "system_config_update_failed") is { } failed) return failed;
            log.LogInformation("[/api/admin/system-configs] updated {Type} {Id}", type, systemConfigId);
            return Results.Json(new { updated = true });
        });

        app.MapDelete("/api/admin/system-configs/{systemType}/{systemConfigId}", async (HttpContext ctx, string systemType, string systemConfigId) =>
        {
            var (_, denied) = await AuthorizeAsync(ctx);
            if (denied is not null) return denied;
            var type = SystemConfigAdmin.NormalizeType(systemType);
            if (type is null || !Guid.TryParse(systemConfigId, out _))
                return Results.Json(new { error = "missing_fields", detail = "A valid systemType and systemConfigId are required." }, statusCode: 400);

            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(120));
            var (stored, storedError) = await McpJsonRpc.CallToolWithStatusAsync(httpFactory, mcp, "get_system_configuration", new { systemType = type, systemConfigId }, log, cts.Token);
            if (SystemConfigAdmin.Failure(stored, storedError, "system_config_get_failed") is { } getFailed) return getFailed;
            var name = SystemConfigAdmin.FriendlyName(stored);
            if (string.IsNullOrWhiteSpace(name))
                return Results.Json(new { error = "system_config_get_failed", detail = "Could not read the system configuration's name." }, statusCode: 502);

            // UCEB refuses to delete a system configuration that a solution configuration still references.
            var solutionDeleted = await McpSystemScope.RunAsync(httpFactory, mcp, name, log, async () =>
            {
                var current = await McpJsonRpc.CallToolAsync(httpFactory, mcp, "get_solution_configurations", new { }, log, cts.Token);
                if (current.TrimStart().StartsWith('{'))
                {
                    var backupDir = Path.Combine(app.Environment.ContentRootPath, "config-backups", "deleted-systems");
                    Directory.CreateDirectory(backupDir);
                    var safe = string.Concat(name.Select(c => char.IsLetterOrDigit(c) ? c : '_'));
                    await File.WriteAllTextAsync(Path.Combine(backupDir, $"{safe}-{DateTime.UtcNow:yyyyMMdd-HHmmss}.json"), current, cts.Token);
                }
                var (solText, solError) = await McpJsonRpc.CallToolWithStatusAsync(httpFactory, mcp, "delete_solution_configuration", new { systemFriendlyName = name }, log, cts.Token);
                return SystemConfigAdmin.Failure(solText, solError, "solution_config_delete_failed");
            }, cts.Token);
            if (solutionDeleted is { } solFailed) return solFailed;
            ProfileCatalog.Invalidate(name);

            var (text, isError) = await McpJsonRpc.CallToolWithStatusAsync(httpFactory, mcp, "delete_system_configuration", new { systemType = type, systemConfigId }, log, cts.Token);
            if (SystemConfigAdmin.Failure(text, isError, "system_config_delete_failed") is { } failed) return failed;
            log.LogInformation("[/api/admin/system-configs] deleted {Type} {Id} ({Name}) and its solution configuration", type, systemConfigId, name);
            return Results.Json(new { deleted = true });
        });

        // End user: the page URL is looked up in the stored profiles (data/profiles.json), no AI call; without a
        // matching profile the integration is blocked.
        app.MapPost("/api/profiles/match", async (HttpContext ctx, ProfileMatchRequest req) =>
        {
            var (_, denied) = await AuthorizeAsync(ctx);
            if (denied is not null) return denied;
            if (!Uri.TryCreate(req.PageUrl, UriKind.Absolute, out var uri) || (uri.Scheme != Uri.UriSchemeHttps && uri.Scheme != Uri.UriSchemeHttp))
                return Results.Json(new { error = "missing_fields", detail = "A valid http(s) pageUrl is required." }, statusCode: 400);

            var match = TenantResolver.Match(store.All(),
                new TenantResolver.Tenant(uri.Host.ToLowerInvariant(), uri.AbsolutePath, uri.Query.TrimStart('?'), "", "", ""));
            log.LogInformation("[/api/profiles/match] {Host} -> {Profile}", uri.Host, match?.Name ?? "(no profile: blocked)");
            return Results.Json(new
            {
                allowed = match is not null,
                reason = match is null ? "no_profile" : null,
                profile = match is null ? null : new
                {
                    match.Id,
                    match.Name,
                    match.Lob,
                    match.Identifier,
                    match.BusinessObjects,
                    match.Systems,
                    match.DefaultSystem,
                },
            });
        });

        // End user: E1 finds the open record (object type + id); the object must be one of the profile's business objects.
        app.MapPost("/api/record/detect", async (HttpContext ctx, RecordDetectRequest req) =>
        {
            var (session, denied) = await AuthorizeAsync(ctx);
            if (denied is not null) return denied;
            if (!Uri.TryCreate(req.PageUrl, UriKind.Absolute, out var uri) || (uri.Scheme != Uri.UriSchemeHttps && uri.Scheme != Uri.UriSchemeHttp))
                return Results.Json(new { error = "missing_fields", detail = "A valid http(s) pageUrl is required." }, statusCode: 400);

            var profile = TenantResolver.Match(store.All(),
                new TenantResolver.Tenant(uri.Host.ToLowerInvariant(), uri.AbsolutePath, uri.Query.TrimStart('?'), "", "", ""));
            if (profile is null) return Results.Json(new { allowed = false, reason = "no_profile" });

            var text = req.PageText ?? "";
            if (text.Length > 12000) text = text[..12000];
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(60));
            var (record, error) = await agents.DetectRecordAsync(session!.AccessToken, req.PageUrl!, req.PageTitle, text, profile, cts.Token);
            if (error is not null) return AgentFailed("record_detect_failed", error);

            var businessObject = MatchObject(profile.BusinessObjects, record!.ObjectType);
            log.LogInformation("[/api/record/detect] {Host}: {Type} {Id} ({Confidence}) -> {Object}", uri.Host, record.ObjectType, record.RecordId,
                record.Confidence, businessObject?.Value ?? "(not in profile)");
            return Results.Json(new
            {
                allowed = true,
                objectType = record.ObjectType,
                recordId = record.RecordId,
                confidence = record.Confidence,
                businessObject,
                profileObjects = profile.BusinessObjects,
            });
        });

        // End user upload: KE reads the file (text + block positions, cached per file), E2 picks the document type from
        // the profile's types for this object and fills its keywords, and every value is checked against the text.
        app.MapPost("/api/upload/analyze", async (HttpContext ctx, UploadAnalyzeRequest req) =>
        {
            var (session, denied) = await AuthorizeAsync(ctx);
            if (denied is not null) return denied;
            if (!Uri.TryCreate(req.PageUrl, UriKind.Absolute, out var uri) || (uri.Scheme != Uri.UriSchemeHttps && uri.Scheme != Uri.UriSchemeHttp))
                return Results.Json(new { error = "missing_fields", detail = "A valid http(s) pageUrl is required." }, statusCode: 400);
            var profile = TenantResolver.Match(store.All(),
                new TenantResolver.Tenant(uri.Host.ToLowerInvariant(), uri.AbsolutePath, uri.Query.TrimStart('?'), "", "", ""));
            if (profile is null) return Results.Json(new { allowed = false, reason = "no_profile" });

            var system = profile.Systems.FirstOrDefault(s => string.Equals(s, req.System, StringComparison.OrdinalIgnoreCase));
            var obj = profile.BusinessObjects.FirstOrDefault(o => string.Equals(o.Value, req.BusinessObject, StringComparison.OrdinalIgnoreCase));
            if (system is null || obj is null || string.IsNullOrWhiteSpace(req.RecordId))
                return Results.Json(new { error = "not_in_profile", detail = "The record's business object or the system isn't in the integration profile." }, statusCode: 400);
            var types = profile.Solutions.TryGetValue(system, out var solution) && solution.BusinessObjects.TryGetValue(obj.Value, out var objSolution)
                ? objSolution.DocumentTypes
                : new List<DocTypeMapping>();
            if (types.Count == 0)
                return Results.Json(new { error = "no_document_types", detail = $"The integration profile has no document types for {obj.Label} in {system}. Contact your admin." }, statusCode: 400);
            var candidates = string.IsNullOrWhiteSpace(req.DocumentTypeId) ? types : types.Where(t => t.DocumentTypeId == req.DocumentTypeId).ToList();
            if (candidates.Count == 0)
                return Results.Json(new { error = "unknown_document_type", detail = $"Document type {req.DocumentTypeId} isn't configured for {obj.Label}." }, statusCode: 400);

            // 1) the document's text and block positions: KE once per file content.
            var watch = System.Diagnostics.Stopwatch.StartNew();
            var fileKey = req.FileKey;
            DocumentIndexer.ReadDocument? doc = null;
            string? readError = null;
            if (string.IsNullOrWhiteSpace(fileKey) || !DocumentIndexer.TryGetCached(fileKey, out doc))
            {
                if (string.IsNullOrWhiteSpace(req.DataBase64))
                    return Results.Json(new { error = "file_required", detail = "Send the file again; its text is no longer cached." }, statusCode: 409);
                byte[] bytes;
                try { bytes = Convert.FromBase64String(req.DataBase64); }
                catch (FormatException) { return Results.Json(new { error = "invalid_file", detail = "The file data isn't valid base64." }, statusCode: 400); }
                fileKey = DocumentIndexer.FileKey(bytes);
                if (!DocumentIndexer.TryGetCached(fileKey, out doc))
                {
                    doc = null;
                    if (!dataCuration.IsConfigured) readError = "Data Curation is not configured on the BFF.";
                    else
                        try
                        {
                            var http = httpFactory.CreateClient();
                            http.Timeout = TimeSpan.FromSeconds(dataCuration.TimeoutSeconds + 30);
                            var read = await new DataCurationClient(http, dataCuration).ExtractAsync(bytes, ctx.RequestAborted);
                            doc = new DocumentIndexer.ReadDocument(DocumentIndexer.ParseBlocks(read.Markdown), read.FileType, read.PageCount, read.ImageWidth, read.ImageHeight);
                            DocumentIndexer.Remember(fileKey, doc);
                        }
                        catch (Exception ex) when (!ctx.RequestAborted.IsCancellationRequested)
                        {
                            log.LogError(ex, "/api/upload/analyze: Data Curation failed for {File}", req.FileName);
                            readError = ex.Message;
                        }
                }
            }
            var readSeconds = watch.Elapsed.TotalSeconds;

            // 2) E2 on the document for "document" keywords and, in parallel, E2 on the record page alone for "lob"
            //    keywords, so a record value can never come from the file. No document text: the user picks the type.
            var pageText = req.PageText ?? "";
            if (pageText.Length > 12000) pageText = pageText[..12000];
            HixAgentCalls.IndexResult? indexed = null;
            string? agentError = null;
            watch.Restart();
            var recordContext = $"{TenantResolver.LobLabel(profile.Lob)} {(string.IsNullOrWhiteSpace(obj.Label) ? obj.Value : obj.Label)} {req.RecordId}";
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(ctx.RequestAborted);
            cts.CancelAfter(TimeSpan.FromSeconds(90));
            static bool IsSource(KeywordMapping k, string source) => string.Equals(k.Source, source, StringComparison.OrdinalIgnoreCase);
            var recordFields = candidates
                .SelectMany(t => t.Keywords.Where(k => IsSource(k, "lob") && !string.Equals(k.KeywordId, t.RecordKeywordId, StringComparison.OrdinalIgnoreCase)))
                .GroupBy(k => k.KeywordId, StringComparer.OrdinalIgnoreCase).Select(g => g.First()).ToList();
            var pageTask = recordFields.Count > 0 && pageText.Length > 0
                ? agents.IndexDocumentAsync(session!.AccessToken, "record page", DocumentIndexer.PageAsDocument(pageText), "", recordContext,
                    JsonSerializer.Serialize(new[]
                    {
                        new
                        {
                            documentTypeId = "record",
                            documentTypeName = $"{(string.IsNullOrWhiteSpace(obj.Label) ? obj.Value : obj.Label)} record fields",
                            keywords = recordFields.Select(k => new
                            {
                                keywordId = k.KeywordId,
                                name = string.IsNullOrWhiteSpace(k.LobProperty) ? k.Name : $"{k.Name} (field {k.LobProperty})",
                                dataType = k.DataType,
                                source = "document",
                            }),
                        },
                    }), cts.Token)
                : null;
            if (doc is not null)
            {
                var agentTypes = JsonSerializer.Serialize(candidates.Select(t => new
                {
                    documentTypeId = t.DocumentTypeId,
                    documentTypeName = t.DocumentTypeName,
                    keywords = t.Keywords
                        .Where(k => IsSource(k, "document") && !string.Equals(k.KeywordId, t.RecordKeywordId, StringComparison.OrdinalIgnoreCase))
                        .Select(k => new { keywordId = k.KeywordId, name = k.Name, dataType = k.DataType, source = "document" }),
                }));
                var (value, error) = await agents.IndexDocumentAsync(session!.AccessToken, req.FileName ?? "document",
                    DocumentIndexer.AgentText(doc.Blocks, 30000), pageText, recordContext, agentTypes, cts.Token);
                indexed = value;
                agentError = error?.Detail;
            }
            var fromPage = pageTask is null ? new List<HixAgentCalls.IndexedKeyword>() : (await pageTask).Value?.Keywords ?? new List<HixAgentCalls.IndexedKeyword>();
            var agentSeconds = watch.Elapsed.TotalSeconds;

            // 3) only a configured type counts; a forced type keeps its keyword list even when E2 says it doesn't fit.
            var chosen = indexed is null ? null : candidates.FirstOrDefault(t => t.DocumentTypeId == indexed.DocumentTypeId)
                ?? (candidates.Count == 1 && !string.IsNullOrWhiteSpace(req.DocumentTypeId) ? candidates[0] : null);
            var keywords = chosen is null
                ? new List<DocumentIndexer.KeywordValue>()
                : DocumentIndexer.Values(chosen, indexed!.Keywords, fromPage, doc, pageText, req.RecordId!);
            log.LogInformation("[E2] {File}: {Type} ({Confidence}) {Filled}/{Total} keywords, {Located} located, read {Read:0.0}s, agent {Agent:0.0}s{Error}",
                req.FileName, chosen?.DocumentTypeName ?? "(no type)", indexed?.Confidence ?? 0, keywords.Count(k => k.Value.Length > 0), keywords.Count,
                keywords.Count(k => k.Boxes.Count > 0), readSeconds, agentSeconds, (readError ?? agentError) is { } e ? $" ERROR {e}" : "");

            return Results.Json(new
            {
                allowed = true,
                fileKey,
                fileType = doc?.FileType,
                pageCount = doc?.PageCount,
                image = doc is { ImageWidth: int w, ImageHeight: int h } ? new { width = w, height = h } : null,
                candidates = types.Select(t => new
                {
                    id = t.DocumentTypeId,
                    name = t.DocumentTypeName,
                    keywords = t.Keywords.Select(k => new
                    {
                        id = k.KeywordId,
                        name = k.Name,
                        dataType = k.DataType,
                        required = k.Required,
                        source = k.Source.ToLowerInvariant(),
                        isRecord = string.Equals(k.KeywordId, t.RecordKeywordId, StringComparison.OrdinalIgnoreCase),
                    }),
                }),
                documentType = chosen is null ? null : new { id = chosen.DocumentTypeId, name = chosen.DocumentTypeName, confidence = indexed?.Confidence ?? 0, reason = indexed?.Reason ?? "" },
                keywords,
                error = readError is not null ? "read_failed" : agentError is not null ? "agent_failed" : null,
                detail = readError ?? agentError,
                seconds = new { read = Math.Round(readSeconds, 1), agent = Math.Round(agentSeconds, 1) },
            });
        });

        async Task<(UserSession? Session, IResult? Denied)> AuthorizeAsync(HttpContext ctx)
        {
            var sessionId = ctx.Request.Headers["X-BFF-Session"].ToString();
            if (string.IsNullOrEmpty(sessionId) || !sessions.TryGet(sessionId, out var session) || session is null)
                return (null, Results.Json(new { error = "not_authenticated" }, statusCode: 401));
            var fresh = await ensureFreshSession(sessionId, session);
            return fresh is null
                ? (null, Results.Json(new { error = "session_expired" }, statusCode: 401))
                : (fresh, null);
        }
    }

    // Drops solutions for systems / business objects that are no longer selected.
    private static void Normalize(IntegrationProfile p)
    {
        p.Name = p.Name.Trim();
        p.AppDescription = string.IsNullOrWhiteSpace(p.AppDescription) ? null : p.AppDescription.Trim();
        p.Identifier.HostName = p.Identifier.HostName.Trim().ToLowerInvariant();
        p.Identifier.PathParam = p.Identifier.PathParam.Trim();
        p.Identifier.QueryParam = p.Identifier.QueryParam.Trim();
        p.Systems = p.Systems.Where(s => !string.IsNullOrWhiteSpace(s)).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        foreach (var key in p.Solutions.Keys.Where(k => !p.Systems.Contains(k, StringComparer.OrdinalIgnoreCase)).ToList()) p.Solutions.Remove(key);
        foreach (var solution in p.Solutions.Values)
            foreach (var key in solution.BusinessObjects.Keys.Where(k => !p.BusinessObjects.Any(o => o.Value == k)).ToList())
                solution.BusinessObjects.Remove(key);
    }

    private static object PrepareBody(ProfilePreparer.Result result, List<BusinessObjectRef> objects, List<string> systems,
        Dictionary<string, SystemCatalog> catalogs, double seconds)
    {
        var docs = result.Solutions.Where(s => systems.Contains(s.Key, StringComparer.OrdinalIgnoreCase))
            .SelectMany(s => s.Value.BusinessObjects.Where(o => objects.Any(x => x.Value == o.Key)).SelectMany(o => o.Value.DocumentTypes)).ToList();
        return new
        {
            solutions = result.Solutions,
            sections = new
            {
                import = new
                {
                    confidence = result.ImportConfidence,
                    summary = $"Selected {docs.Count} document type mappings and assigned {docs.Sum(d => d.Keywords.Count)} keyword sources across {systems.Count} {(systems.Count == 1 ? "system" : "systems")}.",
                },
                view = new
                {
                    confidence = result.ViewConfidence,
                    summary = $"Selected {docs.Count(d => d.QueryId is not null)} of {docs.Count} saved queries using the current business object ID.",
                },
            },
            pairs = result.Pairs,
            errors = result.Errors,
            catalogs = catalogs.ToDictionary(c => c.Key, c => c.Value.ToDto()),
            seconds = Math.Round(seconds, 1),
        };
    }

    private static (List<object> Errors, List<object> Warnings) Validate(IntegrationProfile p, List<IntegrationProfile> existing)
    {
        var errors = new List<object>();
        var warnings = new List<object>();
        if (p.Name.Length == 0) errors.Add(new { field = "profile-name", message = "Enter a profile name." });
        if (!HostName.IsMatch(p.Identifier.HostName)) errors.Add(new { field = "host-name", message = "Enter a valid hostname, without https:// or a path." });
        if (existing.Any(o => o.Id != p.Id && TenantResolver.SameIdentifier(o.Identifier, p.Identifier)))
            errors.Add(new { field = "host-name", message = "This tenant identifier already belongs to another integration profile." });
        if (p.BusinessObjects.Count == 0) errors.Add(new { field = "business-objects", message = "Add at least one business object." });
        if (p.Systems.Count == 0) errors.Add(new { field = "system-list", message = "Add at least one system configuration." });
        else if (!p.Systems.Contains(p.DefaultSystem, StringComparer.OrdinalIgnoreCase))
            errors.Add(new { field = "system-list", message = "Choose a default system configuration." });

        foreach (var system in p.Systems)
            foreach (var obj in p.BusinessObjects)
            {
                var docs = p.Solutions.TryGetValue(system, out var s) && s.BusinessObjects.TryGetValue(obj.Value, out var o) ? o.DocumentTypes : new();
                if (docs.Count == 0)
                    errors.Add(new { field = "solution-config", system, businessObject = obj.Value, message = $"Configure a document type for {obj.Label} in {system}." });
                foreach (var d in docs)
                {
                    if (d.Keywords.Any(k => !Sources.Contains(k.Source)))
                        errors.Add(new { field = "solution-config", system, businessObject = obj.Value, message = $"Choose a population source for every keyword in {d.DocumentTypeName}." });
                    if (string.IsNullOrWhiteSpace(d.RecordKeywordId))
                        warnings.Add(new { field = "solution-config", system, businessObject = obj.Value, message = $"{d.DocumentTypeName} has no record keyword, so uploads cannot be linked to the {obj.Label}." });
                    if (string.IsNullOrWhiteSpace(d.QueryId))
                        warnings.Add(new { field = "view-config", system, businessObject = obj.Value, message = $"{d.DocumentTypeName} in {system} has no view query, so its documents won't be listed." });
                }
            }
        return (errors, warnings);
    }
}
