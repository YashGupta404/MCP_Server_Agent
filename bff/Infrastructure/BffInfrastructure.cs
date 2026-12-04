using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.DataProtection;

// PKCE helpers + in-memory stores used by the BFF: user session tokens and the Workday access-token
// cache. Moved out of Program.cs; behavior is unchanged.

static class Pkce
{
    public static string RandomToken()
    {
        var bytes = RandomNumberGenerator.GetBytes(32);
        return Base64Url(bytes);
    }

    public static string Challenge(string verifier)
    {
        var hash = SHA256.HashData(Encoding.ASCII.GetBytes(verifier));
        return Base64Url(hash);
    }

    private static string Base64Url(byte[] bytes) =>
        Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');
}

sealed class SessionStore
{
    private readonly ConcurrentDictionary<string, UserSession> _sessions = new();
    private IDataProtector? _protector;
    private string? _path;
    private readonly object _fileLock = new();

    public string? LastSessionId { get; private set; }

    // DEV ONLY: keep sessions across BFF restarts, encrypted with ASP.NET Data Protection (per Windows user).
    public void EnablePersistence(IDataProtector protector, string path)
    {
        _protector = protector;
        _path = path;
        if (!File.Exists(path)) return;
        try
        {
            var state = System.Text.Json.JsonSerializer.Deserialize<PersistedSessions>(protector.Unprotect(File.ReadAllText(path)));
            foreach (var (id, s) in state?.Sessions ?? new()) _sessions[id] = s;
            LastSessionId = state?.LastSessionId;
        }
        catch (Exception) { File.Delete(path); }
    }

    public UserSession Save(string id, TokenResponse token)
    {
        var session = new UserSession
        {
            AccessToken = token.access_token,
            RefreshToken = token.refresh_token,
            // 60s safety buffer so we refresh slightly early.
            ExpiresAt = DateTimeOffset.UtcNow.AddSeconds(Math.Max(0, token.expires_in - 60)),
            // A token refresh keeps the content system the user picked.
            ActiveSystem = _sessions.TryGetValue(id, out var previous) ? previous.ActiveSystem : null,
        };
        _sessions[id] = session;
        LastSessionId = id;
        Persist();
        return session;
    }

    public void SetActiveSystem(string id, string system)
    {
        if (!_sessions.TryGetValue(id, out var session)) return;
        session.ActiveSystem = system;
        Persist();
    }

    public bool TryGet(string id, out UserSession? session) => _sessions.TryGetValue(id, out session);
    public void Remove(string id)
    {
        _sessions.TryRemove(id, out _);
        if (LastSessionId == id) LastSessionId = null;
        Persist();
    }

    private void Persist()
    {
        if (_protector is null || _path is null) return;
        lock (_fileLock)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(_path)!);
            var state = new PersistedSessions { Sessions = new(_sessions), LastSessionId = LastSessionId };
            File.WriteAllText(_path, _protector.Protect(System.Text.Json.JsonSerializer.Serialize(state)));
        }
    }

    private sealed class PersistedSessions
    {
        public Dictionary<string, UserSession> Sessions { get; set; } = new();
        public string? LastSessionId { get; set; }
    }
}

sealed class UserSession
{
    public string AccessToken { get; set; } = "";
    public string? RefreshToken { get; set; }
    public DateTimeOffset ExpiresAt { get; set; }
    // The content system (systemFriendlyName) this user picked; sent to the MCP on each of their calls.
    public string? ActiveSystem { get; set; }
}

// Small thread-safe cache for the Workday access token so we don't re-auth on every lookup.
sealed class WorkdayTokenCache
{
    private readonly object _lock = new();
    private string? _token;
    private DateTimeOffset _expiresAt;

    public bool TryGet(out string? token)
    {
        lock (_lock)
        {
            token = _token;
            return _token is not null && DateTimeOffset.UtcNow < _expiresAt;
        }
    }

    public void Set(string token, int expiresInSeconds)
    {
        lock (_lock)
        {
            _token = token;
            // 60s safety buffer; never cache for less than 30s.
            _expiresAt = DateTimeOffset.UtcNow.AddSeconds(Math.Max(30, expiresInSeconds - 60));
        }
    }
}
