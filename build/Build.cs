using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using Nuke.Common;
using Nuke.Common.IO;
using Nuke.Common.Tooling;
using Nuke.Common.Tools.DotNet;
using Serilog;
using static Nuke.Common.Tools.DotNet.DotNetTasks;

class Build : NukeBuild
{
    public static int Main() => Execute<Build>(x => x.Test);

    [Parameter("Configuration to build - Default is 'Release'")]
    readonly string Configuration = "Release";

    // Playwright and Aspire tests need browsers and a container runtime; they are marked [TestCategory("Integration")]
    [Parameter("Also run the integration tests (category 'Integration') - Default is false")]
    readonly bool IntegrationTests;

    [Parameter("Runtime identifiers for the ZIP downloads - Default is win-x64 and linux-x64")]
    readonly string[] Runtimes = ["win-x64", "linux-x64"];

    [Parameter("Container registry including owner - Default is 'ghcr.io/e-netze'")]
    readonly string ContainerRegistry = "ghcr.io/e-netze";

    // also read from the environment variable NUKE_CONTAINER_CLI (e.g. set it to 'wslc' on your machine once)
    [Parameter("Container CLI with docker compatible build/push commands (e.g. 'wslc', 'podman') - Default is 'docker'")]
    readonly string ContainerCli = "docker";

    [Parameter("NuGet feed to push packages to - Default is nuget.org")]
    readonly string NuGetSource = "https://api.nuget.org/v3/index.json";

    [Parameter("NuGet API key (in CI a short-lived key from NuGet trusted publishing)"), Secret]
    readonly string NuGetApiKey;


    AbsolutePath SolutionFile => RootDirectory / "src" / "Datalinq.sln";
    AbsolutePath DeployDirectory => RootDirectory / "deploy";
    AbsolutePath ArtifactsDirectory => RootDirectory / "artifacts";
    AbsolutePath PackagesDirectory => ArtifactsDirectory / "packages";
    AbsolutePath ZipDirectory => ArtifactsDirectory / "zip";
    AbsolutePath DockerDirectory => ArtifactsDirectory / "docker";
    AbsolutePath TestResultsDirectory => ArtifactsDirectory / "test-results";
    AbsolutePath ReleaseNotesFile => ArtifactsDirectory / "release-notes.md";

    // projects with a libman.json, restored one after the other in Restore
    AbsolutePath[] LibManProjects =>
    [
        RootDirectory / "src" / "nuget" / "E.DataLinq.Web" / "E.DataLinq.Web.csproj",
        RootDirectory / "src" / "nuget" / "E.DataLinq.Code" / "E.DataLinq.Code.csproj",
    ];

    // any project that gets MinVer through Directory.Build.props
    AbsolutePath VersionProject => RootDirectory / "src" / "nuget" / "E.DataLinq.Core" / "E.DataLinq.Core.csproj";

    // Folder = path inside {Version}/ of the ZIP; Console apps are published as single file
    (AbsolutePath Project, string Folder, bool Console)[] ZipApps =>
    [
        (RootDirectory / "src" / "web" / "DataLinq.Api" / "DataLinq.Api.csproj", "api", false),
        (RootDirectory / "src" / "web" / "DataLinq.Code" / "DataLinq.Code.csproj", "code", false),
    ];

    // Name = folder below deploy/docker (Dockerfile + override/), Image = image name without registry
    // glibc (not Alpine/musl): System.Data.SQLite.Core has no native linux-musl-x64 library
    const string DockerRuntime = "linux-x64";

    (string Name, AbsolutePath Project, string Image)[] DockerImages =>
    [
        ("datalinq-api", RootDirectory / "src" / "web" / "DataLinq.Api" / "DataLinq.Api.csproj", "datalinq-api"),
        ("datalinq-code", RootDirectory / "src" / "web" / "DataLinq.Code" / "DataLinq.Code.csproj", "datalinq-code"),
    ];

    const string RepositoryUrl = "https://github.com/e-netze/datalinq";

    Tool _containerTool;
    Tool Docker => _containerTool ??= ToolResolver.GetPathTool(ContainerCli);

    string _version;

    // single source of truth: MinVer (git tag v*), the same value the projects are built with
    string Version => _version ??= DotNet(
            $"msbuild {VersionProject} -t:MinVer -getProperty:MinVerVersion -p:Configuration={Configuration} -nologo",
            logOutput: false)
        .StdToText()
        .Trim();

    bool IsPreRelease => Version.Contains('-');

    Target Clean => _ => _
        .Before(Restore)
        .Executes(() =>
        {
            ArtifactsDirectory.CreateOrCleanDirectory();
        });

    Target Restore => _ => _
        .Executes(() =>
        {
            DotNetRestore(s => s
                .SetProjectFile(SolutionFile));

            // E.DataLinq.Web and E.DataLinq.Code both restore client libraries with libman (e.g. jquery@3.6.0)
            // into the shared libman cache. In a parallel build with an empty cache (CI) both write the same
            // cache file at once and one fails (LIB003). Restoring them one after the other fills the cache first.
            foreach (var project in LibManProjects)
            {
                DotNet($"msbuild {project} -t:LibraryManagerRestore -p:Configuration={Configuration} -nologo");
            }
        });

    Target PrintVersion => _ => _
        .DependsOn(Restore)
        .Executes(() =>
        {
            Log.Information("Version: {Version}", Version);
        });

    Target Compile => _ => _
        .DependsOn(Restore)
        .Executes(() =>
        {
            DotNetBuild(s => s
                .SetProjectFile(SolutionFile)
                .SetConfiguration(Configuration)
                .EnableNoRestore());
        });

    Target Test => _ => _
        .DependsOn(Compile)
        .Produces(TestResultsDirectory / "*.trx")
        .Executes(() =>
        {
            // global.json opts in to the Microsoft.Testing.Platform mode of 'dotnet test' (MSTest runner)
            var filter = IntegrationTests ? "" : " --filter \"TestCategory!=Integration\"";
            DotNet($"test --solution {SolutionFile} --configuration {Configuration} --no-build " +
                   $"--results-directory {TestResultsDirectory} --report-trx{filter:nq}");
        });

    // Section "## [x.y.z]" of CHANGELOG.md for the current version (pre-releases use x.y.z).
    // Used for the GitHub release and as PackageReleaseNotes (see Directory.Build.props).
    // No section => no file; the release workflow then falls back to --generate-notes.
    Target ReleaseNotes => _ => _
        .DependsOn(Restore)
        .Executes(() =>
        {
            ReleaseNotesFile.DeleteFile();

            var changelogFile = RootDirectory / "CHANGELOG.md";
            if (!changelogFile.FileExists())
            {
                Log.Warning("No CHANGELOG.md, no release notes");
                return;
            }

            var releaseVersion = Version.Split('-')[0];
            var match = Regex.Match(
                changelogFile.ReadAllText(),
                $@"^## \[{Regex.Escape(releaseVersion)}\][^\n]*\n(?<notes>.*?)(?=^## |\z)",
                RegexOptions.Multiline | RegexOptions.Singleline);

            if (!match.Success || string.IsNullOrWhiteSpace(match.Groups["notes"].Value))
            {
                Log.Warning("CHANGELOG.md has no section [{Version}], no release notes", releaseVersion);
                return;
            }

            ArtifactsDirectory.CreateDirectory();
            ReleaseNotesFile.WriteAllText(match.Groups["notes"].Value.Trim() + Environment.NewLine);
        });

    Target Pack => _ => _
        .DependsOn(Compile, ReleaseNotes)
        .After(Test)
        .Produces(PackagesDirectory / "*.nupkg", PackagesDirectory / "*.snupkg")
        .Executes(() =>
        {
            PackagesDirectory.CreateOrCleanDirectory();

            DotNetPack(s => s
                .SetProject(SolutionFile)
                .SetConfiguration(Configuration)
                .EnableNoRestore()
                .EnableNoBuild()
                .SetOutputDirectory(PackagesDirectory));
        });

    Target NuGetPush => _ => _
        .DependsOn(Pack)
        .After(Test)
        .Requires(() => NuGetApiKey)
        .Executes(() =>
        {
            foreach (var package in PackagesDirectory.GlobFiles("*.nupkg"))
            {
                // the matching .snupkg next to the .nupkg is pushed automatically
                DotNetNuGetPush(s => s
                    .SetTargetPath(package)
                    .SetSource(NuGetSource)
                    .SetApiKey(NuGetApiKey)
                    .EnableSkipDuplicate());
            }
        });

    Target Zip => _ => _
        .DependsOn(Restore)
        .After(Test)
        .Produces(ZipDirectory / "*.zip")
        .Executes(() =>
        {
            ZipDirectory.CreateOrCleanDirectory();

            foreach (var runtime in Runtimes)
            {
                var stagingDirectory = ArtifactsDirectory / "zip-staging" / runtime;
                var root = stagingDirectory / Version;
                stagingDirectory.CreateOrCleanDirectory();

                foreach (var (project, folder, console) in ZipApps)
                {
                    if (console)
                    {
                        PublishConsoleApp(project, runtime, root / folder);
                        (root / folder).GlobFiles("*.pdb").DeleteFiles();
                    }
                    else
                    {
                        PublishWebApp(project, runtime, root / folder);
                    }
                }

                // start scripts: deploy/zip/*.bat for Windows, *.sh for Linux
                var startScripts = runtime.StartsWith("win") ? "*.bat" : "*.sh";
                if ((DeployDirectory / "zip").DirectoryExists())
                {
                    foreach (var script in (DeployDirectory / "zip").GlobFiles(startScripts))
                    {
                        script.CopyToDirectory(root);
                    }
                }

                stagingDirectory.ZipTo(ZipDirectory / $"datalinq_{Version}_{runtime}.zip");
                stagingDirectory.DeleteDirectory();
            }

            (ArtifactsDirectory / "zip-staging").DeleteDirectory();
        });

    IEnumerable<string> ImageTags(string image)
    {
        var repository = $"{ContainerRegistry.TrimEnd('/')}/{image}";

        yield return $"{repository}:{Version}";

        if (!IsPreRelease)
        {
            var majorMinor = string.Join('.', Version.Split('.').Take(2));
            yield return $"{repository}:{majorMinor}";
            yield return $"{repository}:latest";
        }
    }

    Target DockerBuild => _ => _
        .DependsOn(Restore)
        .After(Test)
        .Executes(() =>
        {
            foreach (var (name, project, image) in DockerImages)
            {
                var context = DockerDirectory / name;
                context.CreateOrCleanDirectory();

                CopyDirectory(DeployDirectory / "docker" / name, context);
                (context / "override").CreateDirectory();
                PublishWebApp(project, DockerRuntime, context / "app");

                var tags = ImageTags(image).ToList();
                // local pre-release builds also get 'latest' so docker-compose files run them; never pushed
                var latest = $"{ContainerRegistry.TrimEnd('/')}/{image}:latest";
                if (IsLocalBuild && !tags.Contains(latest))
                {
                    tags.Add(latest);
                }

                var tagArgs = string.Join(' ', tags.Select(t => $"--tag {t}"));
                // image.source links the package on ghcr.io to the repository (shown in the repository's sidebar)
                Docker($"build --pull --label org.opencontainers.image.source={RepositoryUrl} --label org.opencontainers.image.version={Version} {tagArgs:nq} {context}", logger: LogContainerOutput);
                Log.Information("Built {Tags}", tags);
            }
        });

    Target DockerPush => _ => _
        .DependsOn(DockerBuild)
        .Executes(() =>
        {
            foreach (var tag in DockerImages.SelectMany(i => ImageTags(i.Image)))
            {
                Docker($"push {tag}", logger: LogContainerOutput);
            }
        });

    // docker/wslc write build progress to stderr; real failures are reported via the exit code
    static void LogContainerOutput(OutputType type, string text) => Log.Information(text);


    void PublishWebApp(AbsolutePath project, string runtime, AbsolutePath output)
    {
        DotNetPublish(s => s
            .SetProject(project)
            .SetConfiguration(Configuration)
            .SetRuntime(runtime)
            .DisableSelfContained()
            .SetPublishReadyToRun(true)
            .SetOutput(output));

        // never ship the developer configuration (subfolders are kept)
        if ((output / "_config").DirectoryExists())
        {
            (output / "_config").GlobFiles("*").DeleteFiles();
        }
    }

    void PublishConsoleApp(AbsolutePath project, string runtime, AbsolutePath output)
    {
        DotNetPublish(s => s
            .SetProject(project)
            .SetConfiguration(Configuration)
            .SetRuntime(runtime)
            .DisableSelfContained()
            .SetPublishSingleFile(true)
            .SetPublishReadyToRun(true)
            .SetOutput(output));
    }

    static void CopyDirectory(AbsolutePath source, AbsolutePath target)
    {
        foreach (var file in Directory.EnumerateFiles(source, "*", SearchOption.AllDirectories))
        {
            var destination = target / Path.GetRelativePath(source, file);
            destination.Parent.CreateDirectory();
            File.Copy(file, destination, overwrite: true);
        }
    }
}
