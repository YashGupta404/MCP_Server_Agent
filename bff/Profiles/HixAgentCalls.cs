using System.Text.Json;

// Typed wrappers around the HIX admin agents (A1-A4): build the agent inputs, call invoke-task, and validate the
// outcome against what was sent in (ids must exist, sources must be lob/document/manual, ...).
sealed class HixAgentCalls
{
    public sealed record AgentError(int Status, string Detail);

    public sealed record TenantResult(string Lob, string LobLabel, string HostName, string PathParam, string QueryParam, int Confidence, string TenantName);

    public sealed record RecordResult(string ObjectType, string RecordId, int Confidence);

    public sealed record IndexedKeyword(string KeywordId, string Value, int Confidence, string Source, string BlockId, string Evidence);

    public sealed record IndexResult(string DocumentTypeId, int Confidence, string Reason, List<IndexedKeyword> Keywords);

    public sealed record DoctypeMatch(string DocumentTypeId, string DocumentTypeName, int Confidence);

    public sealed record ImportMappingResult(string? RecordKeywordId, string? RecordIdProperty, List<KeywordMapping> Keywords, int Confidence);

    public sealed record ViewMappingResult(string? QueryId, string? QueryName, string? FilterInputId, string? FilterInputName, int Confidence);

    public sealed record DocTypeInput(string Id, string Name, IReadOnlyList<EcmKeyword> Keywords);

    public sealed record QueryField(string Id, string Name);

    public sealed record QueryInput(string Id, string Name, IReadOnlyList<QueryField> Inputs, IReadOnlyList<string> ResultColumns);

    private static readonly HashSet<string> Sources = new(StringComparer.OrdinalIgnoreCase) { "lob", "document", "manual" };
    private readonly IHttpClientFactory _httpFactory;
    private readonly HixAgentsOptions _hix;
    private readonly ILogger _log;

    public HixAgentCalls(IHttpClientFactory httpFactory, HixAgentsOptions hix, ILogger log)
    {
        _httpFactory = httpFactory;
        _hix = hix;
        _log = log;
    }

    private static string Label(BusinessObjectRef o) =>
        $"{(string.IsNullOrWhiteSpace(o.Label) ? o.Value : o.Label)} ({o.Value})"
        + (string.IsNullOrWhiteSpace(o.Description) ? "" : $" - {o.Description.Trim()}");

    private static string DetectionHints(IntegrationProfile p)
    {
        var app = string.IsNullOrWhiteSpace(p.LobTenantName) ? p.Lob : p.LobTenantName;
        var lines = new List<string> { $"App: {app}" + (string.IsNullOrWhiteSpace(p.AppDescription) ? "" : $" - {p.AppDescription.Trim()}") };
        if (p.BusinessObjects.Count > 0)
        {
            lines.Add("Business objects expected in this app:");
            lines.AddRange(p.BusinessObjects.Select(o => "- " + Label(o) + RecordKeyHint(p, o)));
        }
        lines.Add("Record id rule: return the value the content system files documents under. If the object above names its record id field, "
            + "return that field's value exactly as the page shows it. Otherwise prefer the record's own business key shown on the page "
            + "(a labelled number or code, e.g. 'Number', 'Case ID') over an opaque system id from the URL (GUID, long hex, internal key); "
            + "use the URL id only when the page shows no such key.");
        return string.Join("\n", lines);
    }

    // The ECM keyword(s) holding this object's record id across the profile's systems, e.g. 'HR Case Number' (app field number).
    private static string RecordKeyHint(IntegrationProfile p, BusinessObjectRef o)
    {
        var keys = p.Solutions.Values
            .SelectMany(s => s.BusinessObjects.TryGetValue(o.Value, out var obj) ? obj.DocumentTypes : new List<DocTypeMapping>())
            .Select(d => d.Keywords.FirstOrDefault(k => string.Equals(k.KeywordId, d.RecordKeywordId, StringComparison.OrdinalIgnoreCase)))
            .OfType<KeywordMapping>()
            .Where(k => !string.IsNullOrWhiteSpace(k.Name))
            .Select(k =>
            {
                var field = string.IsNullOrWhiteSpace(k.LobProperty) ? p.RecordIdProperty : k.LobProperty;
                return string.IsNullOrWhiteSpace(field) ? $"'{k.Name}'" : $"'{k.Name}' (app field {field})";
            })
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();
        return keys.Count == 0 ? "" : "; record id field: " + string.Join(" or ", keys);
    }

    private static string Str(JsonElement e, string name) =>
        e.ValueKind == JsonValueKind.Object && e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString()!.Trim() : "";

    // Like Str, but also takes a number (an id or amount the model wrote without quotes).
    private static string Scalar(JsonElement e, string name) =>
        e.ValueKind == JsonValueKind.Object && e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Number ? v.GetRawText() : Str(e, name);

    private static int Confidence(JsonElement e) =>
        e.ValueKind == JsonValueKind.Object && e.TryGetProperty("confidence", out var c) && c.TryGetDouble(out var d) ? Math.Clamp((int)Math.Round(d), 0, 100) : 0;

    private static List<JsonElement> Objects(JsonElement outcome) => outcome.ValueKind switch
    {
        JsonValueKind.Array => outcome.EnumerateArray().Where(e => e.ValueKind == JsonValueKind.Object).ToList(),
        JsonValueKind.Object => new List<JsonElement> { outcome },
        _ => new List<JsonElement>(),
    };

    private static AgentError Error(TaskAgentClient.Result r) => new(r.Status is >= 400 and < 600 ? r.Status : 502, r.Error ?? "Agent call failed.");

    // A1: page URL + title -> LOB and tenant identifier.
    public async Task<(TenantResult? Value, AgentError? Error)> IdentifyTenantAsync(string token, string pageUrl, string? pageTitle, CancellationToken ct)
    {
        var r = await TaskAgentClient.InvokeAsync(_httpFactory, _hix, "TenantIdentifier", token,
            new { pageUrl, pageTitle = pageTitle ?? "" }, "tenant", _log, ct);
        if (!r.Ok) return (null, Error(r));
        var t = r.Outcome!.Value;
        var lob = Str(t, "lob").ToLowerInvariant();
        var hostName = Str(t, "hostName").ToLowerInvariant();
        var lobLabel = TenantResolver.LobLabel(lob);
        return (new TenantResult(lob, lobLabel, hostName, Str(t, "pathParam"), Str(t, "queryParam"), Confidence(t),
            string.IsNullOrEmpty(hostName) ? lobLabel : TenantResolver.TenantName(hostName, lobLabel)), null);
    }

    // E1: page URL + title + text -> the open record's object type and id. An id that appears nowhere on the page
    // is a guess, so its confidence is capped.
    public async Task<(RecordResult? Value, AgentError? Error)> DetectRecordAsync(
        string token, string pageUrl, string? pageTitle, string pageText, IntegrationProfile profile, CancellationToken ct)
    {
        var r = await TaskAgentClient.InvokeAsync(_httpFactory, _hix, "RecordContext", token,
            new { pageUrl, pageTitle = pageTitle ?? "", pageText, hints = DetectionHints(profile) }, "record", _log, ct);
        if (!r.Ok) return (null, Error(r));
        var o = r.Outcome!.Value;
        var objectType = Str(o, "objectType");
        var recordId = Str(o, "recordId");
        var confidence = objectType.Length == 0 || recordId.Length == 0 ? 0 : Confidence(o);
        var onPage = recordId.Length > 0 && new[] { Uri.UnescapeDataString(pageUrl), pageTitle ?? "", pageText }
            .Any(s => s.Contains(recordId, StringComparison.OrdinalIgnoreCase));
        if (recordId.Length > 0 && !onPage) confidence = Math.Min(confidence, 40);
        _log.LogInformation("[E1] {Url} -> {Type} {Id} ({Confidence}){Note}", pageUrl, objectType, recordId, confidence,
            recordId.Length > 0 && !onPage ? " id not on page" : "");
        return (new RecordResult(objectType, recordId, confidence), null);
    }

    // E2: document text + page text + the allowed document types -> the type and its keyword values (checked by
    // DocumentIndexer against the text).
    public async Task<(IndexResult? Value, AgentError? Error)> IndexDocumentAsync(
        string token, string fileName, string documentText, string pageText, string recordContext, string documentTypes, CancellationToken ct)
    {
        var r = await TaskAgentClient.InvokeAsync(_httpFactory, _hix, "DocumentIndexer", token,
            new { fileName, documentText, pageText, recordContext, documentTypes }, "documentType", _log, ct);
        if (!r.Ok) return (null, Error(r));
        var t = r.Outcome!.Value;
        var keywords = TaskAgentClient.ExtractOutcome(r.Raw, "keywords") is { } k
            ? Objects(k).Select(e => new IndexedKeyword(Scalar(e, "keywordId"), Scalar(e, "value"), Confidence(e),
                Str(e, "source").ToLowerInvariant(), Str(e, "blockId"), Str(e, "evidence"))).ToList()
            : new List<IndexedKeyword>();
        return (new IndexResult(Scalar(t, "documentTypeId"), Confidence(t), Str(t, "reason"), keywords), null);
    }

    // A2: business object + document types -> one include/exclude decision per type. Only included, known ids
    // with confidence >= 50 are kept; entries without "include" (pre-v4 prompt) count as included.
    public async Task<(List<DoctypeMatch>? Value, AgentError? Error)> MatchDoctypesAsync(
        string token, string lob, BusinessObjectRef obj, IReadOnlyList<DocTypeInput> documentTypes, CancellationToken ct)
    {
        var catalog = documentTypes.Where(d => !string.IsNullOrWhiteSpace(d.Id))
            .GroupBy(d => d.Id, StringComparer.OrdinalIgnoreCase).ToDictionary(g => g.Key, g => g.First(), StringComparer.OrdinalIgnoreCase);
        if (catalog.Count == 0) return (new List<DoctypeMatch>(), null);
        var inputs = new
        {
            lob,
            businessObject = Label(obj),
            documentTypes = JsonSerializer.Serialize(catalog.Values.Select(d => new { id = d.Id, name = d.Name, keywords = d.Keywords.Select(k => k.Label) })),
        };
        TaskAgentClient.Result? r = null;
        var decisions = new List<JsonElement>();
        // The model occasionally returns no decisions at all; ask once more.
        for (var attempt = 0; attempt < 2 && decisions.Count == 0; attempt++)
        {
            r = await TaskAgentClient.InvokeAsync(_httpFactory, _hix, "DoctypeMatcher", token, inputs, "matches", _log, ct);
            if (!r.Ok) return (null, Error(r));
            decisions = Objects(r.Outcome!.Value);
        }
        _log.LogInformation("[A2] {Object} decisions: {Decisions}", obj.Value, string.Join(", ", decisions.Select(m =>
            $"{(m.TryGetProperty("documentTypeId", out var i) ? i.ToString() : "?")}={(Included(m) ? "in" : "out")}/{Str(m, "rule")}/{Confidence(m)}")));
        var matches = decisions
            .Where(Included)
            .Select(m => (Id: m.TryGetProperty("documentTypeId", out var i) ? i.ToString().Trim() : "", Confidence: Confidence(m)))
            .Where(m => catalog.ContainsKey(m.Id) && m.Confidence >= 50)
            .GroupBy(m => m.Id, StringComparer.OrdinalIgnoreCase).Select(g => g.First())
            .OrderByDescending(m => m.Confidence)
            .Select(m => new DoctypeMatch(catalog[m.Id].Id, catalog[m.Id].Name, m.Confidence))
            .ToList();
        _log.LogInformation("[A2] {Object} -> {Matches}", obj.Value, string.Join(", ", matches.Select(m => $"{m.DocumentTypeName}={m.Confidence}")));
        if (decisions.Count == 0) _log.LogInformation("[A2] {Object} no decisions; raw response: {Raw}", obj.Value, r!.Raw.Length > 3000 ? r.Raw[..3000] : r.Raw);
        return (matches, null);
    }

    private static bool Included(JsonElement m) =>
        !m.TryGetProperty("include", out var v) || v.ValueKind == JsonValueKind.True ||
        (v.ValueKind == JsonValueKind.String && bool.TryParse(v.GetString(), out var b) && b);

    // A3: one document type's keywords -> source + LOB field per keyword, and the record keyword.
    public async Task<(ImportMappingResult? Value, AgentError? Error)> CreateImportMappingAsync(
        string token, string lob, BusinessObjectRef obj, DocTypeInput documentType, CancellationToken ct)
    {
        var keywords = documentType.Keywords.Where(k => !string.IsNullOrWhiteSpace(k.Id))
            .GroupBy(k => k.Id, StringComparer.OrdinalIgnoreCase).Select(g => g.First()).ToList();
        if (keywords.Count == 0) return (new ImportMappingResult(null, null, new List<KeywordMapping>(), 0), null);
        var r = await TaskAgentClient.InvokeAsync(_httpFactory, _hix, "ImportMappingCreator", token, new
        {
            lob,
            businessObject = Label(obj),
            documentType = JsonSerializer.Serialize(new
            {
                name = documentType.Name,
                keywords = keywords.Select(k => new { id = k.Id, name = k.Label, dataType = k.DataType }),
            }),
        }, "keywords", _log, ct);
        if (!r.Ok) return (null, Error(r));

        // Both outcomes arrive in the same response; read the second one from the raw body.
        var recordOutcome = TaskAgentClient.ExtractOutcome(r.Raw, "recordKeywordId");
        var recordKeywordId = recordOutcome is { ValueKind: JsonValueKind.String } rec ? rec.GetString()?.Trim() : null;
        if (!keywords.Any(k => string.Equals(k.Id, recordKeywordId, StringComparison.OrdinalIgnoreCase))) recordKeywordId = null;

        var byId = Objects(r.Outcome!.Value)
            .Where(e => e.TryGetProperty("keywordId", out _))
            .GroupBy(e => e.GetProperty("keywordId").ToString().Trim(), StringComparer.OrdinalIgnoreCase)
            .ToDictionary(g => g.Key, g => g.First(), StringComparer.OrdinalIgnoreCase);

        // Every input keyword gets an entry; ones the agent skipped become manual with 0 confidence so the admin reviews them.
        var mapped = keywords.Select(k =>
        {
            var isRecord = string.Equals(k.Id, recordKeywordId, StringComparison.OrdinalIgnoreCase);
            byId.TryGetValue(k.Id, out var e);
            var source = Str(e, "source").ToLowerInvariant();
            if (isRecord) source = "lob";
            else if (!Sources.Contains(source)) source = "manual";
            var property = Str(e, "lobProperty");
            return new KeywordMapping
            {
                KeywordId = k.Id,
                Name = k.Label,
                DataType = k.DataType,
                Required = k.Required || isRecord,
                Source = source,
                LobProperty = source == "lob" && property.Length > 0 ? property : null,
                Confidence = Confidence(e),
            };
        }).ToList();

        var recordIdProperty = mapped.FirstOrDefault(m => string.Equals(m.KeywordId, recordKeywordId, StringComparison.OrdinalIgnoreCase))?.LobProperty;
        _log.LogInformation("[A3] {Object}/{DocType} record={Record} -> {Map}", obj.Value, documentType.Name, recordKeywordId,
            string.Join(", ", mapped.Select(m => $"{m.Name}={m.Source}{(m.LobProperty is null ? "" : ":" + m.LobProperty)}({m.Confidence})")));
        return (new ImportMappingResult(recordKeywordId, recordIdProperty, mapped, mapped.Min(m => m.Confidence ?? 0)), null);
    }

    // A4: document type + record keyword + saved queries -> the query whose filter input IS the record keyword.
    public async Task<(ViewMappingResult? Value, AgentError? Error)> CreateViewMappingAsync(
        string token, string lob, BusinessObjectRef obj, string documentTypeName, (string? Id, string? Name) recordKeyword,
        IReadOnlyList<QueryInput> queries, CancellationToken ct)
    {
        var byId = queries.Where(q => !string.IsNullOrWhiteSpace(q.Id))
            .GroupBy(q => q.Id, StringComparer.OrdinalIgnoreCase).ToDictionary(g => g.Key, g => g.First(), StringComparer.OrdinalIgnoreCase);
        var none = new ViewMappingResult(null, null, null, null, 0);
        if (byId.Count == 0 || (string.IsNullOrWhiteSpace(recordKeyword.Id) && string.IsNullOrWhiteSpace(recordKeyword.Name))) return (none, null);

        var r = await TaskAgentClient.InvokeAsync(_httpFactory, _hix, "ViewMappingCreator", token, new
        {
            lob,
            businessObject = Label(obj),
            documentType = JsonSerializer.Serialize(new { name = documentTypeName, recordKeyword = new { id = recordKeyword.Id ?? "", name = recordKeyword.Name ?? "" } }),
            queries = JsonSerializer.Serialize(byId.Values.Select(q => new
            {
                id = q.Id,
                name = q.Name,
                inputs = q.Inputs.Select(i => new { id = i.Id, name = i.Name }),
                resultColumns = q.ResultColumns,
            })),
        }, "view", _log, ct);
        if (!r.Ok) return (null, Error(r));

        var v = r.Outcome!.Value;
        var confidence = Confidence(v);
        var query = byId.TryGetValue(Str(v, "queryId"), out var q) ? q : null;
        var input = query?.Inputs.FirstOrDefault(i => string.Equals(i.Id, Str(v, "filterInputId"), StringComparison.OrdinalIgnoreCase));
        var isRecordInput = input is not null
            && ((!string.IsNullOrWhiteSpace(recordKeyword.Id) && string.Equals(input.Id, recordKeyword.Id, StringComparison.OrdinalIgnoreCase))
                || (!string.IsNullOrWhiteSpace(recordKeyword.Name) && string.Equals(input.Name?.Trim(), recordKeyword.Name.Trim(), StringComparison.OrdinalIgnoreCase)));
        _log.LogInformation("[A4] {Object}/{DocType} -> {Query} input={Input} ({Confidence}){Rejected}", obj.Value, documentTypeName,
            query?.Name ?? "(none)", input?.Id ?? "-", confidence, query is not null && !isRecordInput ? " REJECTED: filter is not the record keyword" : "");
        if (query is null || !isRecordInput) return (none with { Confidence = Math.Min(confidence, 40) }, null);
        return (new ViewMappingResult(query.Id, query.Name, input!.Id, input.Name, confidence), null);
    }
}
