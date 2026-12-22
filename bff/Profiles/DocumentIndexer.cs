using System.Collections.Concurrent;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

// End-user upload (E2): the document's KE text as numbered blocks with their page boxes, and each keyword value the
// agent returns checked against that text and anchored to the block(s) it came from, so the panel can highlight it.
static class DocumentIndexer
{
    // Box = x1, y1, x2, y2 as KE reports it: image pixels for images, 96-dpi units (PDF points x 4/3) for PDFs.
    public sealed record Block(string Id, int Page, int[]? Box, string Text);

    public sealed record ReadDocument(List<Block> Blocks, string? FileType, int? PageCount, int? ImageWidth, int? ImageHeight);

    public sealed record KeywordValue(
        string Id, string Name, string DataType, bool Required, string Source, bool IsRecord,
        string Value, int? Confidence, string Origin, string Evidence, int? Page, List<int[]> Boxes);

    private static readonly ConcurrentDictionary<string, (DateTimeOffset At, ReadDocument Doc)> Cache = new();
    private static readonly TimeSpan CacheFor = TimeSpan.FromHours(1);

    private static readonly Regex Loc = new(@"<!--\s*LOC:\s*(\d+)\s*,\s*\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)\s*-->", RegexOptions.Compiled);

    public static string FileKey(byte[] bytes) => Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();

    public static bool TryGetCached(string key, out ReadDocument doc)
    {
        if (Cache.TryGetValue(key, out var hit) && DateTimeOffset.UtcNow - hit.At < CacheFor)
        {
            doc = hit.Doc;
            return true;
        }
        doc = null!;
        return false;
    }

    public static void Remember(string key, ReadDocument doc)
    {
        foreach (var old in Cache.Where(c => DateTimeOffset.UtcNow - c.Value.At >= CacheFor).Select(c => c.Key).ToList())
            Cache.TryRemove(old, out _);
        Cache[key] = (DateTimeOffset.UtcNow, doc);
    }

    // Each "<!-- LOC: page, (x1,y1,x2,y2) -->" starts a block; text before the first one has no position.
    public static List<Block> ParseBlocks(string markdown)
    {
        var blocks = new List<Block>();
        void Add(int page, int[]? box, string raw)
        {
            var text = Clean(raw);
            if (text.Length > 0) blocks.Add(new Block($"b{blocks.Count + 1}", page, box, text));
        }

        var matches = Loc.Matches(markdown);
        Add(1, null, matches.Count > 0 ? markdown[..matches[0].Index] : markdown);
        for (var i = 0; i < matches.Count; i++)
        {
            var g = matches[i].Groups;
            var start = matches[i].Index + matches[i].Length;
            var end = i + 1 < matches.Count ? matches[i + 1].Index : markdown.Length;
            Add(int.Parse(g[1].Value), new[] { int.Parse(g[2].Value), int.Parse(g[3].Value), int.Parse(g[4].Value), int.Parse(g[5].Value) },
                markdown[start..end]);
        }
        return blocks;
    }

    private static string Clean(string raw)
    {
        var text = Regex.Replace(raw, @"!\[[^\]]*\]\([^)]*\)", "");
        text = Regex.Replace(text, @"\\([#()\[\]*_`>\-+.!|])", "$1");
        text = Regex.Replace(text.Replace("**", ""), @"(?m)^\s*#+\s*", "");
        return Regex.Replace(text, @"\s+", " ").Trim();
    }

    // "[b12 p1] text" per line, cut on a whole line at maxChars.
    public static string AgentText(List<Block> blocks, int maxChars)
    {
        var sb = new StringBuilder();
        foreach (var b in blocks)
        {
            var line = $"[{b.Id} p{b.Page}] {b.Text}";
            if (sb.Length + line.Length + 1 > maxChars) break;
            sb.Append(line).Append('\n');
        }
        return sb.ToString();
    }

    // The record page as numbered lines, so E2 can read record values from the page the same way it reads a document.
    public static string PageAsDocument(string pageText) =>
        string.Join('\n', pageText.Split('\n').Select(l => l.Trim()).Where(l => l.Length > 0).Select((l, i) => $"[b{i + 1} p1] {l}"));

    // Letters and digits only, lower case: "$12,480.00" ~ "12480.00", "Invoice #: INV-1" ~ "invoice inv 1".
    private static string Norm(string? s) =>
        s is null ? "" : new string(s.Where(char.IsLetterOrDigit).Select(char.ToLowerInvariant).ToArray());

    // The block(s) a value was read from: the agent's block if it holds the value (or the quoted evidence), else any
    // block; then 2-3 neighbouring blocks on one page for a value split over lines. Empty = not in the document.
    public static List<Block> Anchor(List<Block> blocks, string value, string? blockId, string? evidence)
    {
        var start = blocks.FindIndex(b => b.Id == blockId);
        foreach (var key in new[] { Norm(value), Norm(evidence) }.Where(k => k.Length >= 2).Distinct())
            for (var size = 1; size <= 3; size++)
            {
                if (start >= 0 && Window(blocks, start, size, key) is { } own) return own;
                for (var i = 0; i < blocks.Count; i++)
                    if (Window(blocks, i, size, key) is { } hit) return hit;
            }
        return new List<Block>();
    }

    private static List<Block>? Window(List<Block> blocks, int start, int size, string key)
    {
        if (start + size > blocks.Count) return null;
        var run = blocks.GetRange(start, size);
        if (run.Any(b => b.Page != run[0].Page)) return null;
        return Norm(string.Concat(run.Select(b => b.Text))).Contains(key, StringComparison.Ordinal) ? run : null;
    }

    // Every keyword of the chosen type: the record keyword from the record, manual ones empty, "lob" ones from the page
    // pass only (dropped when not on the page), "document" ones from the document pass (capped at 40 when not in the text).
    public static List<KeywordValue> Values(
        DocTypeMapping type, IReadOnlyList<HixAgentCalls.IndexedKeyword> found, IReadOnlyList<HixAgentCalls.IndexedKeyword> fromPage,
        ReadDocument? doc, string pageText, string recordId)
    {
        static Dictionary<string, HixAgentCalls.IndexedKeyword> ById(IEnumerable<HixAgentCalls.IndexedKeyword> list) =>
            list.Where(k => k.KeywordId.Length > 0).GroupBy(k => k.KeywordId, StringComparer.OrdinalIgnoreCase)
                .ToDictionary(g => g.Key, g => g.First(), StringComparer.OrdinalIgnoreCase);
        var docById = ById(found);
        var pageById = ById(fromPage);
        var page = Norm(pageText);
        return type.Keywords.Select(k =>
        {
            var source = k.Source.ToLowerInvariant();
            KeywordValue Empty(int? confidence) =>
                new(k.KeywordId, k.Name, k.DataType, k.Required, source, false, "", confidence, "none", "", null, new List<int[]>());

            if (string.Equals(k.KeywordId, type.RecordKeywordId, StringComparison.OrdinalIgnoreCase))
                return new KeywordValue(k.KeywordId, k.Name, k.DataType, k.Required, source, true, recordId, 100, "record", "", null, new List<int[]>());
            if (source == "manual") return Empty(null);
            if (!(source == "lob" ? pageById : docById).TryGetValue(k.KeywordId, out var f) || f.Value.Length == 0) return Empty(0);

            var value = FormatValue(k.DataType, f.Value);
            // The profile decides the source: a record (lob) keyword only takes a value the record page shows.
            if (source == "lob")
            {
                var onPage = Norm(f.Value) is { Length: > 0 } v && (page.Contains(v, StringComparison.Ordinal) || v == Norm(recordId));
                return onPage
                    ? new KeywordValue(k.KeywordId, k.Name, k.DataType, k.Required, source, false, value, f.Confidence, "page", f.Evidence, null, new List<int[]>())
                    : Empty(0);
            }
            var anchor = doc is null ? new List<Block>() : Anchor(doc.Blocks, f.Value, f.BlockId, f.Evidence);
            return new KeywordValue(k.KeywordId, k.Name, k.DataType, k.Required, source, false, value,
                anchor.Count > 0 ? f.Confidence : Math.Min(f.Confidence, 40), "document", f.Evidence,
                anchor.FirstOrDefault()?.Page, anchor.Where(b => b.Box is not null).Select(b => b.Box!).ToList());
        }).ToList();
    }

    // Numbers without symbols or separators, dates as yyyy-MM-dd; anything that can't be read that way is kept as is
    // for the user to fix in review.
    private static string FormatValue(string dataType, string value)
    {
        var type = dataType.ToLowerInvariant();
        value = value.Trim();
        if (type.Contains("date"))
            return DateTime.TryParse(value, CultureInfo.InvariantCulture, DateTimeStyles.AllowWhiteSpaces, out var d) ? d.ToString("yyyy-MM-dd") : value;
        if (new[] { "currency", "numeric", "decimal", "float", "int", "number" }.Any(type.Contains))
        {
            var number = Regex.Replace(value, @"[^\d.\-]", "");
            return decimal.TryParse(number, NumberStyles.Number, CultureInfo.InvariantCulture, out _) ? number : value;
        }
        return value;
    }
}
