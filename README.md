# @restorehub/cli

[![CI](https://github.com/restorehub-dev/restorehub-cli/actions/workflows/ci.yml/badge.svg)](https://github.com/restorehub-dev/restorehub-cli/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@restorehub/cli.svg)](https://www.npmjs.com/package/@restorehub/cli)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

`restorehub` is a command line for the [Restore Hub](https://restorehub.net) API, built on
[`@restorehub/sdk`](https://github.com/restorehub-dev/restorehub-sdk). Manage servers, members, backups, the
verification widget, webhooks, API keys and the audit log from your terminal or CI.

## Install

```bash
npm install -g @restorehub/cli
# or one-off
npx @restorehub/cli whoami
```

Node.js 20 or newer.

## Log in

```bash
restorehub login                      # prompts for the key, checks it, saves it
echo "$RH_KEY" | restorehub login      # from stdin (CI)
restorehub whoami                     # scopes, plan, writesAllowed, blockedReasons
```

Create a key at <https://restorehub.net/dashboard/api-keys>. The key is saved with file mode `0600` in:

| OS | Path |
| --- | --- |
| macOS | `~/Library/Application Support/restorehub/config.json` |
| Linux | `$XDG_CONFIG_HOME/restorehub/config.json` (default `~/.config/...`) |
| Windows | `%APPDATA%\restorehub\config.json` |

Key lookup order: `--api-key`, then `RESTOREHUB_API_KEY`, then the saved key. `RESTOREHUB_CONFIG_DIR` overrides
the directory. `restorehub logout` deletes the file.

## Commands

```bash
restorehub servers list [--all]
restorehub servers get <serverId>

restorehub members list <serverId> [--page 2] [--limit 100] [--all]
restorehub members get <serverId> <memberId>
restorehub members pull <serverId> <memberId>          # asks first
restorehub members reconsent-url <serverId> <memberId>

restorehub backups list <serverId>
restorehub backups create <serverId> --name pre-migration
restorehub backups restore <serverId> <backupId>       # asks first; --data '{"channels":true}' for options

restorehub pulls list <serverId> [--source widget] [--limit 50] [--cursor C] [--all]

restorehub widget get <serverId>
restorehub widget set <serverId> --data '{"buttonText":"Join"}' --dry-run   # show the diff only
restorehub widget set <serverId> --data @widget.json                         # diff, confirm, save
restorehub widget membership <discordUserId> --server <id|slug> --guild <guildId> [--roles R1,R2] [--match all|any]
                                                       # live check; exit 0 when matched, 1 otherwise
restorehub widget verify-token <jwt> [--server <serverId>]   # no API key needed; exit 1 if the token is for another server

restorehub webhooks secret rotate <serverId>           # asks first, prints the new secret once
restorehub webhook verify --secret "$SECRET" --signature "t=...,v1=..." --body-file body.json

restorehub api-keys list
restorehub api-keys create --name ci --scopes servers:read,backups:write

restorehub audit list --actor user
restorehub audit list --actor api_key:<keyId> --all --json
restorehub audit list --server <serverId>
```

### Anything else

`restorehub api <METHOD> <path>` calls any endpoint. Paths without `/api/` get `/api/v1` in front.

```bash
restorehub api GET /servers/abc/firewall
restorehub api PUT /servers/abc/security --data '{"vpnDetection":true}'
restorehub api GET /audit-log -q limit=10 -q action=backup.created
```

## Output

Tables by default, `--json` for the raw API response (pipe it into `jq`). Errors go to stderr. Exit codes:
`0` ok, `1` API or verification error, `2` usage error.

Plan and limit errors print the plan, the required plan and the upgrade link. A missing scope prints which scope
your key needs.

## Safety

`members pull`, `backups restore`, `webhooks secret rotate`, `widget set` and `api DELETE` ask before they run.
Without a terminal they refuse unless you pass `--yes` / `-y`.

`widget set` sends your changes on top of the current config: the API requires `isEnabled`, `allowedOrigins` and
the button fields on every save and clears `webhookUrl` / `successRedirectUrl` when omitted, so the CLI carries the
current values over. It always runs a dry run first and shows the diff.

## Development

```bash
npm ci
npm run lint && npm run typecheck && npm test && npm run build
node dist/cli.js --help
```

Tests run against the sibling SDK checkout: `devDependencies` maps `@restorehub/sdk` to `file:../restorehub-sdk`
(build it first), while the published dependency stays `^1.1.0`.

## License

MIT © Restore Hub. See [LICENSE](LICENSE).
