using System.Collections.Concurrent;
using System.Text.Json.Nodes;

// "Let AI prepare the configuration": for every (system, business object) pair the admin selected, A2 picks the
// document types, A3 creates each type's import mapping and A4 its view mapping. Pairs that already have document
// types (the admin's edits) are kept as they are. Progress is reported as events so the wizard can show it live.
static class ProfilePreparer
{
    public sealed record PairResult(string System, string BusinessObject, int DocumentTypes, int ImportConfidence, int ViewConfidence, List<string> Notes);

    public sealed record Result(
        Dictionary<string, SystemSolution> Solutions, List<PairResult> Pairs,
        int ImportConfidence, int ViewConfidence, List<string> Errors);

    // Phase: catalog | match | import | view. Status: start | done | warn | error.
    public sealed record PrepareEvent(
        string Phase, string Status, string? System = null, string? BusinessObject = null, string? ObjectLabel = null,
        string? DocumentType = null, string? Name = null, int? Count = null, int? Confidence = null, string? Detail = null);

    private const int MaxParallelAgentCalls = 8;

    // Shared context for agent calls: concurrency gate, progress sink and collected errors.
    public sealed class Runner : IDisposable
    {
        private readonly SemaphoreSlim _gate = new(MaxParallelAgentCalls);
        private readonly Func<PrepareEvent, Task>? _emit;

        public Runner(HixAgentCalls agents, string token, string lob, Func<PrepareEvent, Task>? emit, CancellationToken ct)
        {
            Agents = agents;
            Token = token;
            Lob = lob;
            _emit = emit;
            Ct = ct;
        }

        public HixAgentCalls Agents { get; }
        public string Token { get; }
        public string Lob { get; }
        public CancellationToken Ct { get; }
        public ConcurrentBag<string> Errors { get; } = new();

        public Task Emit(PrepareEvent e) => _emit is null ? Task.CompletedTask : _emit(e);

        public async Task<T> Gated<T>(Func<Task<T>> call)
        {
            await _gate.WaitAsync(Ct);
            try { return await call(); }
            finally { _gate.Release(); }
        }

        public void Dispose() => _gate.Dispose();

        // A3 (import) and/or A4 (view) for one document type; A4 uses the mapping's record keyword.
        public async Task<DocTypeMapping> MapDocTypeAsync(
            string system, BusinessObjectRef obj, HixAgentCalls.DocTypeInput doc, IReadOnlyList<HixAgentCalls.QueryInput> queries,
            DocTypeMapping mapping, bool import, bool view, ConcurrentQueue<string>? notes = null)
        {
            var label = string.IsNullOrWhiteSpace(obj.Label) ? obj.Value : obj.Label;
            if (import)
            {
                await Emit(new("import", "start", system, obj.Value, label, doc.Name));
                var (result, error) = await Gated(() => Agents.CreateImportMappingAsync(Token, Lob, obj, doc, Ct));
                if (error is not null || result is null)
                {
                    Errors.Add($"{system} / {label} / {doc.Name}: import mapping failed ({error?.Detail})");
                    mapping.Keywords = doc.Keywords.Select(k => new KeywordMapping
                    {
                        KeywordId = k.Id, Name = k.Label, DataType = k.DataType, Required = k.Required, Source = "manual", Confidence = 0,
                    }).ToList();
                    mapping.RecordKeywordId = null;
                    mapping.ImportConfidence = 0;
                    mapping.ViewConfidence = 0;
                    await Emit(new("import", "error", system, obj.Value, label, doc.Name, Detail: error?.Detail));
                    return mapping;
                }
                mapping.Keywords = result.Keywords;
                mapping.RecordKeywordId = result.RecordKeywordId;
                mapping.ImportConfidence = result.Confidence;
                if (result.RecordKeywordId is null) notes?.Enqueue($"{doc.Name}: no keyword stores the {label} id.");
                await Emit(new("import", result.RecordKeywordId is null ? "warn" : "done", system, obj.Value, label, doc.Name,
                    Count: result.Keywords.Count, Confidence: result.Confidence));
            }

            if (view)
            {
                var record = mapping.Keywords.FirstOrDefault(k => string.Equals(k.KeywordId, mapping.RecordKeywordId, StringComparison.OrdinalIgnoreCase));
                await Emit(new("view", "start", system, obj.Value, label, doc.Name));
                var (result, error) = await Gated(() => Agents.CreateViewMappingAsync(Token, Lob, obj, doc.Name, (record?.KeywordId, record?.Name), queries, Ct));
                if (error is not null) Errors.Add($"{system} / {label} / {doc.Name}: view mapping failed ({error.Detail})");
                mapping.QueryId = result?.QueryId;
                mapping.QueryName = result?.QueryName;
                mapping.QueryFilterInputId = result?.FilterInputId;
                mapping.ViewConfidence = result?.Confidence ?? 0;
                if (error is null && result?.QueryId is null) notes?.Enqueue($"{doc.Name}: no saved query filters by {record?.Name ?? "the record id"}.");
                await Emit(error is not null
                    ? new("view", "error", system, obj.Value, label, doc.Name, Detail: error.Detail)
                    : result?.QueryId is null
                        ? new("view", "warn", system, obj.Value, label, doc.Name, Name: record?.Name)
                        : new("view", "done", system, obj.Value, label, doc.Name, Name: result.QueryName, Confidence: result.Confidence));
            }
            return mapping;
        }
    }

    public static List<HixAgentCalls.DocTypeInput> DocInputs(SystemCatalog catalog) =>
        catalog.Doctypes.Doctypes.Select(d => new HixAgentCalls.DocTypeInput(d.ContentTypeId, d.ContentTypeName, d.Keywords)).ToList();

    public static List<HixAgentCalls.QueryInput> QueryInputs(SystemCatalog catalog) =>
        catalog.Queries.OfType<JsonObject>().Select(ToQueryInput).Where(q => q is not null).Select(q => q!).ToList();

    public static async Task<Result> PrepareAsync(
        HixAgentCalls agents, string token, string lob, IReadOnlyList<BusinessObjectRef> objects,
        IReadOnlyDictionary<string, SystemCatalog> catalogs, Dictionary<string, SystemSolution>? existing, CancellationToken ct,
        Func<PrepareEvent, Task>? emit = null)
    {
        var solutions = existing is null ? new Dictionary<string, SystemSolution>() : new Dictionary<string, SystemSolution>(existing);
        var pairs = new ConcurrentBag<PairResult>();
        var sync = new object();
        using var run = new Runner(agents, token, lob, emit, ct);

        var work = new List<Task>();
        foreach (var (system, catalog) in catalogs)
        {
            if (!solutions.TryGetValue(system, out var solution)) solutions[system] = solution = new SystemSolution();
            var docInputs = DocInputs(catalog);
            var queries = QueryInputs(catalog);

            foreach (var obj in objects)
            {
                if (solution.BusinessObjects.TryGetValue(obj.Value, out var kept) && kept.DocumentTypes.Count > 0)
                {
                    pairs.Add(Score(system, obj.Value, kept.DocumentTypes, new List<string> { "Kept your configuration." }));
                    continue;
                }
                work.Add(PreparePairAsync(system, obj, solution, docInputs, queries));
            }
        }
        await Task.WhenAll(work);

        var all = pairs.ToList();
        return new Result(solutions, all,
            all.Count == 0 ? 0 : all.Min(p => p.ImportConfidence),
            all.Count == 0 ? 0 : all.Min(p => p.ViewConfidence),
            run.Errors.ToList());

        async Task PreparePairAsync(string system, BusinessObjectRef obj, SystemSolution solution,
            List<HixAgentCalls.DocTypeInput> docInputs, List<HixAgentCalls.QueryInput> queries)
        {
            var notes = new ConcurrentQueue<string>();
            var label = string.IsNullOrWhiteSpace(obj.Label) ? obj.Value : obj.Label;
            await run.Emit(new("match", "start", system, obj.Value, label));
            var (matches, matchError) = await run.Gated(() => agents.MatchDoctypesAsync(token, lob, obj, docInputs, ct));
            if (matchError is not null)
            {
                run.Errors.Add($"{system} / {label}: document type matching failed ({matchError.Detail})");
                await run.Emit(new("match", "error", system, obj.Value, label, Detail: matchError.Detail));
            }
            else
            {
                await run.Emit(new("match", matches!.Count == 0 ? "warn" : "done", system, obj.Value, label,
                    Name: string.Join(", ", matches.Select(m => m.DocumentTypeName)), Count: matches.Count));
            }
            if (matches is not { Count: > 0 }) notes.Enqueue($"No document type in {system} matches {label}. Add one manually.");

            var mappings = await Task.WhenAll((matches ?? new()).Select(match =>
            {
                var doc = docInputs.First(d => string.Equals(d.Id, match.DocumentTypeId, StringComparison.OrdinalIgnoreCase));
                var mapping = new DocTypeMapping { DocumentTypeId = doc.Id, DocumentTypeName = doc.Name, MatchConfidence = match.Confidence };
                return run.MapDocTypeAsync(system, obj, doc, queries, mapping, import: true, view: true, notes);
            }));

            var ordered = mappings.OrderByDescending(m => m.MatchConfidence ?? 0).ToList();
            lock (sync) solution.BusinessObjects[obj.Value] = new ObjectSolution { DocumentTypes = ordered };
            pairs.Add(Score(system, obj.Value, ordered, notes.ToList()));
        }
    }

    private static PairResult Score(string system, string businessObject, List<DocTypeMapping> docs, List<string> notes) =>
        docs.Count == 0
            ? new PairResult(system, businessObject, 0, 0, 0, notes)
            : new PairResult(system, businessObject, docs.Count,
                docs.Min(d => Math.Min(d.MatchConfidence ?? 100, d.ImportConfidence ?? 100)),
                docs.Min(d => d.ViewConfidence ?? 100),
                notes);

    private static HixAgentCalls.QueryInput? ToQueryInput(JsonObject q)
    {
        var id = q["id"]?.ToString();
        if (string.IsNullOrWhiteSpace(id)) return null;
        var inputs = (q["inputs"] as JsonArray)?.OfType<JsonObject>()
            .Select(i => new HixAgentCalls.QueryField(i["id"]?.ToString() ?? "", i["name"]?.ToString() ?? ""))
            .Where(i => i.Id.Length > 0).ToList() ?? new();
        var columns = (q["resultColumns"] as JsonArray)?.OfType<JsonObject>()
            .Select(c => c["name"]?.ToString() ?? c["id"]?.ToString() ?? "").Where(c => c.Length > 0).ToList() ?? new();
        return new HixAgentCalls.QueryInput(id, q["name"]?.ToString() ?? id, inputs, columns);
    }
}
