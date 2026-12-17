# glibc based image (not Alpine): System.Data.SQLite.Core has no native linux-musl library
FROM mcr.microsoft.com/dotnet/aspnet:10.0

# Built by the NUKE target DockerBuild: the context is artifacts/docker/datalinq-api, where
# app/ is the published app (linux-x64) and override/ holds this folder's override/ files
# (e.g. _config/datalinq.api.json). Works with docker, wslc and podman (no SDK, no multi-stage).

# not 80 => errors with RunAsNonRoot
EXPOSE 8080
ENV ASPNETCORE_URLS=http://*:8080
# readOnlyRootFilesystem = true works with this:
ENV DOTNET_EnableDiagnostics=0

# storage (endpoints, queries, views) and token cache; mount a volume on /data
ENV DataLinq.Api__StoragePath=/data/storage
ENV TokenCache__StorageType=File
ENV TokenCache__FilePath=/data/tokens
RUN mkdir -p /data/storage /data/tokens && chown -R $APP_UID /data
VOLUME /data

WORKDIR /app
COPY app/ .
# optional files (e.g. _config/*.json) that override the published app
COPY override/ .

USER $APP_UID

ENTRYPOINT ["dotnet", "DataLinq.Api.dll"]
