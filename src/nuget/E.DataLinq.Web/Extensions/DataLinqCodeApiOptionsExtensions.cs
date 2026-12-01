using E.DataLinq.Web.Services;
using System;
using System.Linq;

namespace E.DataLinq.Web.Extensions;

static class DataLinqCodeApiOptionsExtensions
{
    static public void CheckDataLinqCodeClientUrl(this DataLinqCodeApiOptions options, string redirectUrl, string hostAppRootUrl)
    {
        if (!Uri.TryCreate(redirectUrl, UriKind.Absolute, out var redirectUri) ||
            (redirectUri.Scheme != Uri.UriSchemeHttp && redirectUri.Scheme != Uri.UriSchemeHttps))
        {
            throw new Exception($"Invalid client {redirectUrl}");
        }

        var clients = options?.DataLinqCodeClients?
            .Where(c => !String.IsNullOrWhiteSpace(c))
            .ToArray();

        bool allowed = clients != null && clients.Length > 0
            ? clients.Any(c => IsClientUrl(redirectUri, c))
            : IsSameOrigin(redirectUri, hostAppRootUrl);  // no clients configured: only the host app itself

        if (!allowed)
        {
            throw new Exception($"Invalid client {redirectUrl}");
        }
    }

    static private bool IsClientUrl(Uri redirectUri, string clientUrl)
    {
        if (!Uri.TryCreate(clientUrl.Trim(), UriKind.Absolute, out var clientUri) ||
            !IsSameOrigin(redirectUri, clientUri))
        {
            return false;
        }

        // path must match on segment boundaries: /app must not match /application
        var clientPath = clientUri.AbsolutePath.TrimEnd('/');
        if (clientPath.Length == 0)
        {
            return true;
        }

        var redirectPath = redirectUri.AbsolutePath;

        return redirectPath.Equals(clientPath, StringComparison.OrdinalIgnoreCase) ||
               redirectPath.StartsWith($"{clientPath}/", StringComparison.OrdinalIgnoreCase);
    }

    static private bool IsSameOrigin(Uri redirectUri, string url)
        => Uri.TryCreate(url, UriKind.Absolute, out var uri) && IsSameOrigin(redirectUri, uri);

    // loopback on both sides (local development, e.g. Aspire with dynamic ports): ignore the port
    static private bool IsSameOrigin(Uri a, Uri b)
        => a.Scheme.Equals(b.Scheme, StringComparison.OrdinalIgnoreCase) &&
           (a.IsLoopback && b.IsLoopback ||
            a.Host.Equals(b.Host, StringComparison.OrdinalIgnoreCase) && a.Port == b.Port);
}
