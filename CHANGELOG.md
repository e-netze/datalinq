# Changelog

All notable changes to this project are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
A release is created by pushing a tag `v<version>`; the section `## [<version>]` becomes its release notes.

## [9.26.5101] - unreleased

### Added

- Build and release with NUKE (`./build.cmd`), versions from git tags (MinVer).
- NuGet packages are published to nuget.org from GitHub Actions when a tag `v9.*` is pushed (trusted publishing).
- Local ZIP downloads (`./build.cmd Zip`) and container images (`./build.cmd DockerBuild`) for DataLinq.Api and DataLinq.Code.

### Changed

- Package metadata is defined once in `Directory.Build.props`; packages now contain the README and symbols (`.snupkg`).
