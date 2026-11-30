using System.Text;
using System.Text.Json;

// Invokes an Agent Builder Task agent (POST .../invoke-task) with the signed-in user's token and returns the
// named outcome as JSON. Shared by every HIX agent.
static class TaskAgentClient
{
    public sealed record Result(bool Ok, int Status, JsonElement? Outcome, string? Error, string Raw);

    public static async Task<Result> InvokeAsync(
        IHttpClientFactory httpFactory, HixAgentsOptions hix, string agentKey, string accessToken,
        object inputs, string outcomeName, ILogger log, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(hix.ApiBaseUrl) || !hix.Agents.TryGetValue(agentKey, out var agent) || string.IsNullOrWhiteSpace(agent.AgentId))
            return new Result(false, 500, null, $"HixAgents:{agentKey} is not configured.", "");

        var url = $"{hix.ApiBaseUrl.TrimEnd('/')}/v1/agents/{agent.AgentId}/versions/{agent.VersionId}/invoke-task";
        var payload = JsonSerializer.Serialize(new { inputs });
        var http = httpFactory.CreateClient();
        http.Timeout = Timeout.InfiniteTimeSpan;

        HttpRequestMessage Build()
        {
            var r = new HttpRequestMessage(HttpMethod.Post, url);
            r.Headers.TryAddWithoutValidation("Authorization", $"Bearer {accessToken}");
            // Agent Builder rejects a non-UUID X-Session-ID with 400.
            r.Headers.TryAddWithoutValidation("X-Session-ID", Guid.NewGuid().ToString());
            r.Headers.TryAddWithoutValidation("User-Agent", "UcebAgentBff/0.1");
            r.Headers.TryAddWithoutValidation("Accept", "application/json");
            r.Content = new StringContent(payload, Encoding.UTF8, "application/json");
            return r;
        }

        // Agent Builder occasionally never answers a call that normally takes ~2s, so a stuck attempt is
        // abandoned and retried once instead of waiting for the caller's whole timeout.
        var attemptTimeout = TimeSpan.FromSeconds(agent.AttemptTimeoutSeconds > 0 ? agent.AttemptTimeoutSeconds : 30);
        const int maxAttempts = 2;
        for (var attempt = 1; ; attempt++)
        {
            var watch = System.Diagnostics.Stopwatch.StartNew();
            using var attemptCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            attemptCts.CancelAfter(attemptTimeout);
            int status;
            string body;
            try
            {
                using var resp = await http.SendAsync(Build(), attemptCts.Token);
                status = (int)resp.StatusCode;
                body = await resp.Content.ReadAsStringAsync(attemptCts.Token);
            }
            catch (OperationCanceledException) when (!ct.IsCancellationRequested && attempt < maxAttempts)
            {
                log.LogWarning("[agent] {Agent} gave no answer within {Seconds}s (attempt {Attempt}); retrying", agentKey, attemptTimeout.TotalSeconds, attempt);
                continue;
            }
            catch (OperationCanceledException)
            {
                log.LogWarning("[agent] {Agent} timed out after {Ms} ms (attempt {Attempt})", agentKey, watch.ElapsedMilliseconds, attempt);
                return new Result(false, 504, null, $"{agentKey} timed out.", "");
            }
            catch (HttpRequestException ex) when (ex.StatusCode is null && attempt < maxAttempts)
            {
                log.LogWarning(ex, "[agent] {Agent} connection failed (attempt {Attempt}); retrying", agentKey, attempt);
                await Task.Delay(TimeSpan.FromSeconds(1), ct);
                continue;
            }
            catch (HttpRequestException ex)
            {
                return new Result(false, 502, null, $"Could not reach Agent Builder: {ex.InnerException?.Message ?? ex.Message}", "");
            }

            log.LogInformation("[agent] {Agent} {Status} in {Ms} ms (attempt {Attempt}){Usage}", agentKey, status, watch.ElapsedMilliseconds, attempt, Usage(body));
            if (status >= 500 && attempt < maxAttempts) continue;
            if (status is < 200 or >= 300)
            {
                log.LogError("TaskAgentClient: {Agent} failed {Status}: {Body}", agentKey, status, body);
                return new Result(false, status, null, body, body);
            }
            var outcome = ExtractOutcome(body, outcomeName);
            return outcome is null
                ? new Result(false, 502, null, $"{agentKey} returned no '{outcomeName}' outcome.", body)
                : new Result(true, 200, outcome, null, body);
        }
    }

    // " · usage {...}" when the response reports token usage (shows where the time goes).
    private static string Usage(string body)
    {
        try
        {
            using var doc = JsonDocument.Parse(body);
            return doc.RootElement.ValueKind == JsonValueKind.Object && doc.RootElement.TryGetProperty("usage", out var usage)
                ? $" · usage {usage.GetRawText()}"
                : "";
        }
        catch (JsonException)
        {
            return "";
        }
    }

    // The outcome may arrive as { name: {...} }, { outcomes: { name } }, an output_text JSON string, or
    // choices[0].message.content; Task outputs are wrapped by the outcome name.
    public static JsonElement? ExtractOutcome(string json, string name)
    {
        try
        {
            using var doc = JsonDocument.Parse(json);
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object) return null;
            if (root.TryGetProperty(name, out var direct)) return direct.Clone();
            if (root.TryGetProperty("outcomes", out var outcomes) && outcomes.ValueKind == JsonValueKind.Object
                && outcomes.TryGetProperty(name, out var named)) return named.Clone();

            foreach (var text in Texts(root))
            {
                var unwrapped = Unwrap(text, name);
                if (unwrapped is not null) return unwrapped;
            }
        }
        catch (JsonException) { }
        return null;
    }

    private static IEnumerable<string> Texts(JsonElement root)
    {
        if (root.TryGetProperty("output", out var output) && output.ValueKind == JsonValueKind.Array)
            foreach (var item in output.EnumerateArray())
                if (item.TryGetProperty("content", out var content) && content.ValueKind == JsonValueKind.Array)
                    foreach (var part in content.EnumerateArray())
                        if (part.TryGetProperty("text", out var t) && t.ValueKind == JsonValueKind.String)
                            yield return t.GetString()!;

        if (root.TryGetProperty("response", out var response)) root = response;
        if (root.TryGetProperty("choices", out var choices) && choices.ValueKind == JsonValueKind.Array)
            foreach (var choice in choices.EnumerateArray())
                if (choice.TryGetProperty("message", out var m) && m.TryGetProperty("content", out var c) && c.ValueKind == JsonValueKind.String)
                    yield return c.GetString()!;
    }

    private static JsonElement? Unwrap(string text, string name)
    {
        var trimmed = text.Trim();
        if (trimmed.StartsWith("```"))
            trimmed = trimmed.Trim('`').TrimStart("json".ToCharArray()).Trim();
        if (!trimmed.StartsWith('{')) return null;
        try
        {
            using var inner = JsonDocument.Parse(trimmed);
            return inner.RootElement.TryGetProperty(name, out var named) ? named.Clone() : inner.RootElement.Clone();
        }
        catch (JsonException) { return null; }
    }
}
