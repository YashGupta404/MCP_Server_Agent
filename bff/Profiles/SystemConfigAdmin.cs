using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

// Content systems screen: builds the UCEB system-config bodies and turns MCP tool replies into BFF results.
// Only the CFS section is exposed; the OnBase direct section (with its client secret) is never returned.
static class SystemConfigAdmin
{
    public sealed record SaveRequest(
        string? FriendlyName, string? Description, string? SystemType, bool Active, bool Default,
        string? BaseUrl, string? SystemIntegrationId);

    private static readonly string[] Types = { "CIC", "OnBase", "Alfresco", "Nuxeo", "Perceptive" };
    private static readonly Regex NamePattern = new(@"^[a-zA-Z0-9 _\-]+$", RegexOptions.Compiled, TimeSpan.FromMilliseconds(100));
    private static readonly Regex DescriptionPattern = new(@"^[\w\s.,\-_()]*$", RegexOptions.Compiled, TimeSpan.FromMilliseconds(100));
    private static readonly Regex StatusPattern = new(@"status (\d{3})|\((\d{3})\)", RegexOptions.Compiled, TimeSpan.FromMilliseconds(100));

    public static string? NormalizeType(string? systemType) =>
        Types.FirstOrDefault(t => string.Equals(t, systemType?.Trim(), StringComparison.OrdinalIgnoreCase));

    public static bool IsCic(string systemType) => string.Equals(systemType, "CIC", StringComparison.OrdinalIgnoreCase);

    // Same rules UCEB applies, so the panel gets field errors before the round trip.
    public static Dictionary<string, string> Validate(SaveRequest req, string? systemType, bool isCreate)
    {
        var fields = new Dictionary<string, string>();
        if (isCreate)
        {
            var name = req.FriendlyName?.Trim() ?? "";
            if (name.Length == 0) fields["friendlyName"] = "required";
            else if (name.Length > 50 || !NamePattern.IsMatch(name)) fields["friendlyName"] = "pattern";
        }
        if (systemType is null) fields["systemType"] = "required";
        var description = req.Description ?? "";
        if (description.Length > 255 || !DescriptionPattern.IsMatch(description)) fields["description"] = "pattern";
        if (systemType is not null && !IsCic(systemType))
        {
            if (string.IsNullOrWhiteSpace(req.SystemIntegrationId)) fields["systemIntegrationId"] = "required";
            else if (!Guid.TryParse(req.SystemIntegrationId, out var g) || g == Guid.Empty) fields["systemIntegrationId"] = "guid";
            if (string.IsNullOrWhiteSpace(req.BaseUrl)) fields["baseUrl"] = "required";
            else if (!Uri.TryCreate(req.BaseUrl.Trim(), UriKind.Absolute, out var u) || u.Scheme != Uri.UriSchemeHttps) fields["baseUrl"] = "url";
        }
        if (!req.Active && req.Default) fields["active"] = "defaultMustBeActive";
        return fields;
    }

    public static string CreateBody(SaveRequest req, string systemType) =>
        new JsonObject
        {
            ["configurations"] = new JsonObject
            {
                ["friendlyName"] = req.FriendlyName!.Trim(),
                ["description"] = req.Description?.Trim() ?? "",
                ["active"] = req.Active,
                ["default"] = req.Default,
                ["configurations"] = new JsonObject { ["configurations"] = TypedSection(null, req, systemType) },
                ["configVersion"] = "1",
            },
        }.ToJsonString();

    // Starts from the stored typed section so fields the screen doesn't show (e.g. the OnBase direct section) are kept.
    public static string UpdateBody(SaveRequest req, string systemType, string storedText)
    {
        JsonObject? stored = null;
        try
        {
            stored = FindTypedSection(JsonNode.Parse(storedText));
        }
        catch (JsonException) { }
        return new JsonObject
        {
            ["configurations"] = new JsonObject
            {
                ["description"] = req.Description?.Trim() ?? "",
                ["active"] = req.Active,
                ["default"] = req.Default,
                ["configurations"] = new JsonObject { ["configurations"] = TypedSection(stored, req, systemType) },
            },
        }.ToJsonString();
    }

    private static JsonObject TypedSection(JsonObject? stored, SaveRequest req, string systemType)
    {
        var section = stored?.DeepClone().AsObject() ?? new JsonObject();
        section["systemType"] = systemType;
        if (!IsCic(systemType))
            section["cfs"] = new JsonObject
            {
                ["baseUrl"] = req.BaseUrl!.Trim(),
                ["systemIntegrationId"] = req.SystemIntegrationId!.Trim(),
            };
        return section;
    }

    private static JsonObject? FindTypedSection(JsonNode? node)
    {
        if (node is not JsonObject obj) return null;
        if (obj["systemType"] is JsonValue && (obj.ContainsKey("cfs") || obj.ContainsKey("onBase") || !obj.ContainsKey("friendlyName")))
            return obj;
        foreach (var (_, child) in obj)
            if (FindTypedSection(child) is { } found) return found;
        return null;
    }

    // The safe projection of GET /system-config/{type}/{id} for the form.
    public static object? Detail(string text, string systemType, string systemConfigId)
    {
        JsonNode? root;
        try { root = JsonNode.Parse(text); }
        catch (JsonException) { return null; }
        var model = FindModel(root);
        if (model is null) return null;
        var typed = FindTypedSection(model);
        var cfs = typed?["cfs"] as JsonObject;
        return new
        {
            systemConfigId = Str(model["systemConfigId"]) ?? systemConfigId,
            friendlyName = Str(model["friendlyName"]) ?? "",
            description = Str(model["description"]) ?? "",
            systemType = NormalizeType(Str(typed?["systemType"])) ?? systemType,
            active = Bool(model["active"]),
            @default = Bool(model["default"]),
            baseUrl = Str(cfs?["baseUrl"]) ?? "",
            systemIntegrationId = Str(cfs?["systemIntegrationId"]) ?? "",
        };
    }

    public static string? FriendlyName(string text)
    {
        try { return Str(FindModel(JsonNode.Parse(text))?["friendlyName"]); }
        catch (JsonException) { return null; }
    }

    private static string? Str(JsonNode? n) => n is JsonValue v && v.TryGetValue<string>(out var s) ? s : null;

    private static bool Bool(JsonNode? n) => n is JsonValue v && v.TryGetValue<bool>(out var b) && b;

    private static JsonObject? FindModel(JsonNode? node)
    {
        if (node is not JsonObject obj) return null;
        if (obj.ContainsKey("friendlyName")) return obj;
        foreach (var (_, child) in obj)
            if (FindModel(child) is { } found) return found;
        return null;
    }

    // MCP tools report UCEB failures as text ("Failed to ...: Request to X failed with status 409 (Conflict). Body: {...}").
    public static IResult? Failure(string text, bool isError, string error)
    {
        var failed = isError
            || text.StartsWith("Failed to", StringComparison.OrdinalIgnoreCase)
            || text.StartsWith("Please provide", StringComparison.OrdinalIgnoreCase);
        if (!failed)
        {
            // A rejected write can also come back as { data: false, error: {...} }.
            try
            {
                using var doc = JsonDocument.Parse(text);
                if (doc.RootElement.ValueKind == JsonValueKind.Object
                    && doc.RootElement.TryGetProperty("data", out var data) && data.ValueKind == JsonValueKind.False)
                    return Results.Json(new { error, detail = Message(doc.RootElement) ?? "UCEB rejected the change." }, statusCode: 400);
            }
            catch (JsonException) { }
            return null;
        }

        var match = StatusPattern.Match(text);
        var status = match.Success ? int.Parse(match.Groups[1].Success ? match.Groups[1].Value : match.Groups[2].Value) : 502;
        if (status < 400 || status > 599) status = 502;
        if (status == 401) status = 403; // UCEB 401 is the MCP's token, not the panel session.

        string? detail = null;
        var fields = new Dictionary<string, string>();
        var bodyAt = text.IndexOf('{');
        if (bodyAt >= 0)
        {
            try
            {
                using var doc = JsonDocument.Parse(text[bodyAt..]);
                detail = Message(doc.RootElement);
                if (doc.RootElement.TryGetProperty("errors", out var errs) && errs.ValueKind == JsonValueKind.Object)
                    foreach (var e in errs.EnumerateObject())
                        if (FieldFor(e.Name) is { } field && e.Value.ValueKind == JsonValueKind.Array && e.Value.GetArrayLength() > 0)
                            fields[field] = e.Value[0].GetString() ?? "";
            }
            catch (JsonException) { }
        }
        if (status == 409 && detail is not null) fields.TryAdd("friendlyName", detail);
        return Results.Json(new { error, detail = detail ?? text, fields }, statusCode: status);
    }

    private static string? Message(JsonElement root)
    {
        if (root.ValueKind != JsonValueKind.Object) return null;
        if (root.TryGetProperty("error", out var err) && err.ValueKind == JsonValueKind.Object
            && err.TryGetProperty("message", out var m) && m.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(m.GetString()))
            return m.GetString();
        if (root.TryGetProperty("errors", out var errs) && errs.ValueKind == JsonValueKind.Object)
        {
            var all = errs.EnumerateObject()
                .SelectMany(e => e.Value.ValueKind == JsonValueKind.Array ? e.Value.EnumerateArray().Select(v => v.GetString()) : Array.Empty<string?>())
                .Where(s => !string.IsNullOrWhiteSpace(s));
            var joined = string.Join(" ", all);
            if (joined.Length > 0) return joined;
        }
        foreach (var name in new[] { "detail", "title", "message" })
            if (root.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(v.GetString()))
                return v.GetString();
        return null;
    }

    private static string? FieldFor(string key)
    {
        var k = key.ToLowerInvariant();
        if (k.Contains("systemintegrationid")) return "systemIntegrationId";
        if (k.Contains("baseurl")) return "baseUrl";
        if (k.Contains("friendlyname")) return "friendlyName";
        if (k.Contains("description")) return "description";
        if (k.Contains("systemtype")) return "systemType";
        return null;
    }
}
