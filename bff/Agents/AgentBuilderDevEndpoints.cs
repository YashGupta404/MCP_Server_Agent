using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

// DEV ONLY: read, create and test-invoke Agent Builder agents with the signed-in user's token from a local script.
// Mapped only when DevTools is enabled; every call must come from loopback with the X-BFF-Dev key.
static class AgentBuilderDevEndpoints
{
    public static void MapAgentBuilderDevEndpoints(
        this WebApplication app,
        SessionStore sessions,
        Func<string, UserSession, Task<UserSession?>> ensureFreshSession,
        IHttpClientFactory httpFactory,
        HixAgentsOptions hix,
        DevToolsOptions devTools)
    {
        var devKey = Encoding.UTF8.GetBytes(devTools.Key);
        var baseUrl = hix.ApiBaseUrl.TrimEnd('/');
        static bool IsVersion(string v) => v == "latest" || Guid.TryParse(v, out _);

        // Cast: a lambda taking only HttpContext would bind as a RequestDelegate and drop the IResult (empty 200).
        app.MapGet("/api/dev/agents", (Func<HttpContext, Task<IResult>>)(ctx =>
            ForwardAsync(ctx, HttpMethod.Get, "/v1/agents" + ctx.Request.QueryString, null)));

        app.MapGet("/api/dev/agents/{id:guid}", (HttpContext ctx, Guid id) =>
            ForwardAsync(ctx, HttpMethod.Get, $"/v1/agents/{id}", null));

        app.MapGet("/api/dev/agents/{id:guid}/versions/{version}", (HttpContext ctx, Guid id, string version) =>
            IsVersion(version) ? ForwardAsync(ctx, HttpMethod.Get, $"/v1/agents/{id}/versions/{version}", null) : Task.FromResult(Results.NotFound()));

        app.MapPost("/api/dev/agents", (Func<HttpContext, Task<IResult>>)(async ctx =>
            await ForwardAsync(ctx, HttpMethod.Post, "/v1/agents", await new StreamReader(ctx.Request.Body).ReadToEndAsync())));

        app.MapPost("/api/dev/agents/{id:guid}/versions", async (HttpContext ctx, Guid id) =>
            await ForwardAsync(ctx, HttpMethod.Post, $"/v1/agents/{id}/versions", await new StreamReader(ctx.Request.Body).ReadToEndAsync()));

        app.MapPost("/api/dev/agents/{id:guid}/versions/{version}/invoke-task", async (HttpContext ctx, Guid id, string version) =>
            IsVersion(version)
                ? await ForwardAsync(ctx, HttpMethod.Post, $"/v1/agents/{id}/versions/{version}/invoke-task", await new StreamReader(ctx.Request.Body).ReadToEndAsync())
                : Results.NotFound());

        async Task<IResult> ForwardAsync(HttpContext ctx, HttpMethod method, string path, string? body)
        {
            var header = ctx.Request.Headers["X-BFF-Dev"].ToString();
            if (header.Length == 0 || ctx.Connection.RemoteIpAddress is not { } ip || !System.Net.IPAddress.IsLoopback(ip)
                || !CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(header), devKey))
                return Results.NotFound();

            var sessionId = ctx.Request.Headers["X-BFF-Session"].ToString();
            if (string.IsNullOrEmpty(sessionId) || !sessions.TryGet(sessionId, out var session) || session is null)
                return Results.Json(new { error = "not_authenticated" }, statusCode: 401);
            var fresh = await ensureFreshSession(sessionId, session);
            if (fresh is null) return Results.Json(new { error = "session_expired" }, statusCode: 401);

            using var req = new HttpRequestMessage(method, baseUrl + path);
            req.Headers.TryAddWithoutValidation("Authorization", $"Bearer {fresh.AccessToken}");
            req.Headers.TryAddWithoutValidation("Accept", "application/json");
            // The gateway answers 403 to requests without a User-Agent.
            req.Headers.TryAddWithoutValidation("User-Agent", "UcebAgentBff/0.1");
            req.Headers.TryAddWithoutValidation("X-Session-ID", Guid.NewGuid().ToString());
            if (body is not null) req.Content = new StringContent(body, Encoding.UTF8, "application/json");
            var http = httpFactory.CreateClient();
            http.Timeout = TimeSpan.FromSeconds(120);
            using var resp = await http.SendAsync(req, ctx.RequestAborted);
            var text = await resp.Content.ReadAsStringAsync(ctx.RequestAborted);
            if (text.Length == 0) text = JsonSerializer.Serialize(new { status = (int)resp.StatusCode, location = resp.Headers.Location?.ToString() });
            return Results.Content(text, "application/json", statusCode: (int)resp.StatusCode);
        }
    }
}
