// Public entry point on the hosting VM. IIS runs this app at https://oifsdev.hyland.com/hix and it forwards
// /mcp to the MCP server and everything else to the BFF (routes and targets in appsettings.json).
var builder = WebApplication.CreateBuilder(args);

// Same limit as the BFF, so file uploads pass through.
const long MaxBody = 64L * 1024 * 1024;
builder.Services.Configure<IISServerOptions>(o => o.MaxRequestBodySize = MaxBody);
builder.WebHost.ConfigureKestrel(o => o.Limits.MaxRequestBodySize = MaxBody);

builder.Services.AddReverseProxy().LoadFromConfig(builder.Configuration.GetSection("ReverseProxy"));

var app = builder.Build();
app.MapGet("/gateway-health", () => "ok");
app.MapReverseProxy();
app.Run();
