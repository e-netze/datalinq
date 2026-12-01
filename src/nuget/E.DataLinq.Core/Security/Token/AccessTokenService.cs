using E.DataLinq.Core.Security.Token.Models;
using E.DataLinq.Core.Services.Crypto;
using Microsoft.Extensions.Options;
using System;
using System.Security.Cryptography;
using System.Text;

namespace E.DataLinq.Core.Security.Token;

public class AccessTokenService
{
    private readonly CryptoServiceOptions _options;

    private byte[] _signingKey;

    public AccessTokenService(IOptionsMonitor<CryptoServiceOptions> optionsMonitor)
    {
        _options = optionsMonitor.CurrentValue;
    }

    // purpose-bound key: the default password is also used for AES encryption,
    // so never use it directly as the token signing key
    private byte[] SigningKey => _signingKey ??= HKDF.DeriveKey(
        HashAlgorithmName.SHA512,
        Encoding.UTF8.GetBytes(_options.DefaultPassword ?? throw new InvalidOperationException("DataLinq crypto DefaultPassword is not configured")),
        64,
        salt: null,
        info: Encoding.UTF8.GetBytes("E.DataLinq.CodeAccessToken.v1"));

    #region Properties

    public Header Header { get; private set; }
    public Payload Payload { get; private set; }

    #endregion

    public AccessToken CreateAccessToken(Header header, Payload payload)
    {
        return new AccessToken(this,
            header ?? throw new ArgumentNullException(nameof(header)),
            payload ?? throw new ArgumentNullException(nameof(payload)));
    }

    public AccessToken CreateAccessToken(string token)
    {
        var accessToken = new AccessToken(this, token);

        return accessToken;
    }

    internal byte[] CalcSignuature(string headerBase64, string payloadBase64)
    {
        using (var hmacSha512 = new HMACSHA512(SigningKey))
        {
            return hmacSha512.ComputeHash(Combine(Convert.FromBase64String(headerBase64), Convert.FromBase64String(payloadBase64)));
        }
    }

    private byte[] Combine(byte[] array1, byte[] array2)
    {
        byte[] ret = new byte[array1.Length + array2.Length];
        Buffer.BlockCopy(array1, 0, ret, 0, array1.Length);
        Buffer.BlockCopy(array2, 0, ret, array1.Length, array2.Length);
        return ret;
    }
}
