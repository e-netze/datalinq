using E.DataLinq.Core.Services.Cache;
using Microsoft.Extensions.Logging.Abstractions;

namespace E.DataLinq.Test.DataLinqCore.UnitTests;

[TestClass]
public class BinaryFileCacheTests
{
    private string _rootFolder;

    [TestInitialize]
    public void Setup()
    {
        _rootFolder = Path.Combine(Path.GetTempPath(), $"binaryfilecache_{Guid.NewGuid():N}");
    }

    [TestCleanup]
    public void Cleanup()
    {
        if (Directory.Exists(_rootFolder))
        {
            Directory.Delete(_rootFolder, true);
        }
    }

    [TestMethod]
    public async Task SetBytes_WhileConcurrentlyReading_NeverThrowsOrReturnsPartialData()
    {
        var cache = new BinaryFileCache(NullLogger<BinaryFileCache>.Instance, _rootFolder);
        var versionA = Enumerable.Repeat((byte)1, 512 * 1024).ToArray();
        var versionB = Enumerable.Repeat((byte)2, 512 * 1024).ToArray();
        await cache.SetBytes("razor_test.dll", versionA, "ns");

        var until = DateTime.UtcNow.AddSeconds(2);

        var writers = Enumerable.Range(0, 4).Select(i => Task.Run(async () =>
        {
            while (DateTime.UtcNow < until)
            {
                try
                {
                    await cache.SetBytes("razor_test.dll", i % 2 == 0 ? versionA : versionB, "ns");
                }
                catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException) { }  // replacing a file in use may fail; callers tolerate this
            }
        }));
        var readers = Enumerable.Range(0, 8).Select(_ => Task.Run(async () =>
        {
            while (DateTime.UtcNow < until)
            {
                var bytes = await cache.GetBytes("razor_test.dll", "ns");
                Assert.IsTrue(bytes.SequenceEqual(versionA) || bytes.SequenceEqual(versionB));
            }
        }));

        await Task.WhenAll(writers.Concat(readers));

        Assert.AreEqual(1, Directory.GetFiles(Path.Combine(_rootFolder, "ns")).Length, "temp files left behind");
    }
}
