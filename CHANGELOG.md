# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.1.0] - 2026-12-10

### Added

- `widget membership <discordUserId> --server --guild [--roles] [--match]`: live guild/role check, exit 1 when not matched.
- `widget verify-token <jwt> [--server]`: verify a widget JWT through the API; works without an API key.
- `pulls list <serverId> [--source widget] [--all]`: member pull log with cursor pagination.

### Changed

- Requires `@restorehub/sdk` ^1.1.0 (idempotent write retries).

## [1.0.0] - 2026-12-10

### Added

- Initial public release.
