FROM mcr.microsoft.com/dotnet/aspnet:10.0

# Built by the NUKE target DockerBuild: the context is artifacts/docker/datalinq-code, where
# app/ is the published app (linux-x64) and override/ holds this folder's override/ files
# (e.g. _config/datalinq.code.json). Works with docker, wslc and podman (no SDK, no multi-stage).

# not 80 => errors with RunAsNonRoot
EXPOSE 8080
ENV ASPNETCORE_URLS=http://*:8080
# readOnlyRootFilesystem = true works with this:
ENV DOTNET_EnableDiagnostics=0

WORKDIR /app
COPY app/ .
# optional files (e.g. _config/*.json) that override the published app
COPY override/ .

USER $APP_UID

ENTRYPOINT ["dotnet", "DataLinq.Code.dll"]
