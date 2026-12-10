import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { createInterface } from "node:readline/promises";
import { RestoreHub, APIError, PlanError, verifyWebhook, RestoreHubError } from "@restorehub/sdk";
import { clearConfig, readConfig, writeConfig, configPath } from "./config.js";
import { render, renderDiff } from "./output.js";

export const VERSION = "1.1.0";

export interface IO {
  stdout: (s: string) => void;
  stderr: (s: string) => void;
  /** Ask a question; returns the answer. */
  ask: (q: string) => Promise<string>;
  readStdin: () => Promise<string>;
  env: NodeJS.ProcessEnv;
  isTTY: boolean;
  fetch?: typeof fetch;
}

export function defaultIO(): IO {
  return {
    stdout: (s) => process.stdout.write(s + "\n"),
    stderr: (s) => process.stderr.write(s + "\n"),
    ask: async (q) => {
      const rl = createInterface({ input: process.stdin, output: process.stderr });
      try { return await rl.question(q); } finally { rl.close(); }
    },
    readStdin: async () => {
      let s = "";
      for await (const c of process.stdin) s += c;
      return s;
    },
    env: process.env,
    isTTY: !!process.stdin.isTTY,
  };
}

const HELP = `restorehub ${VERSION} - command line for the Restore Hub API

Usage: restorehub <command> [options]

Auth
  login [--api-key rh_...]               Save an API key (config file, mode 0600)
  logout                                 Remove the saved key
  whoami                                 Show the calling key: scopes, plan, writesAllowed

Servers & members
  servers list [--page N] [--limit N] [--all]
  servers get <serverId>
  members list <serverId> [--page N] [--limit N] [--all]
  members get <serverId> <memberId>
  members pull <serverId> <memberId>     Re-add a member to the server's guild (asks first)
  members reconsent-url <serverId> <memberId>

Backups
  backups list <serverId>
  backups create <serverId> [--name NAME]
  backups restore <serverId> <backupId>  Overwrites the live server (asks first)
  pulls list <serverId> [--source widget] [--limit N] [--cursor C] [--all]

Widget & webhooks
  widget get <serverId>
  widget membership <discordUserId> --server <id|slug> --guild G [--roles R1,R2] [--match all|any]
                                         Live guild/role check; exit 1 when not matched
  widget verify-token <jwt> [--server <serverId>]
                                         Check a widget JWT (no API key needed)
  widget set <serverId> --data JSON|@file [--dry-run]
                                         Shows the diff, asks, then saves. --dry-run stops after the diff
  webhooks secret rotate <serverId>      New signing secret, shown once (asks first)
  webhook verify --secret S --signature "t=..,v1=.." [--body-file F|-] [--tolerance 300]

Keys & audit
  api-keys list
  api-keys create --name NAME --scopes a:read,b:write [--expires-at ISO]
  audit list [--server ID] [--actor user|api_key:<id>] [--action A] [--limit N] [--cursor C] [--all]

Anything else
  api <METHOD> <path> [--data JSON|@file] [--query k=v ...]
                                         e.g. restorehub api GET /servers/abc/firewall

Global options
  --json              Raw JSON output
  -y, --yes           Skip confirmation prompts
  --api-key KEY       Use this key (else RESTOREHUB_API_KEY, else the saved key)
  --base-url URL      API origin (default https://api.restorehub.net)
  -h, --help          Show help
  -v, --version       Show version
`;

class UsageError extends Error {}

const OPTIONS = {
  json: { type: "boolean" }, yes: { type: "boolean", short: "y" }, help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" }, "api-key": { type: "string" }, "base-url": { type: "string" },
  all: { type: "boolean" }, page: { type: "string" }, limit: { type: "string" }, cursor: { type: "string" },
  name: { type: "string" }, scopes: { type: "string" }, "expires-at": { type: "string" },
  actor: { type: "string" }, action: { type: "string" }, search: { type: "string" }, server: { type: "string" },
  data: { type: "string", short: "d" }, "dry-run": { type: "boolean" }, query: { type: "string", short: "q", multiple: true },
  secret: { type: "string" }, signature: { type: "string" }, "body-file": { type: "string" }, tolerance: { type: "string" },
  "skip-verify": { type: "boolean" }, guild: { type: "string" }, roles: { type: "string" }, match: { type: "string" },
  source: { type: "string" },
} as const;

type Flags = ReturnType<typeof parse>["values"];
const parse = (argv: string[]) => parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });

/** Runs the CLI. Returns the process exit code. */
export async function run(argv: string[], io: IO = defaultIO()): Promise<number> {
  let flags: Flags;
  let pos: string[];
  try {
    const p = parse(argv);
    flags = p.values;
    pos = p.positionals;
  } catch (e) {
    io.stderr(`error: ${(e as Error).message}\nRun "restorehub --help" for usage.`);
    return 2;
  }
  if (flags.version) { io.stdout(VERSION); return 0; }
  if (flags.help || !pos.length) { io.stdout(HELP); return pos.length || flags.help ? 0 : 2; }

  try {
    return await dispatch(pos, flags, io);
  } catch (e) {
    return report(e, io, !!flags.json);
  }
}

function report(e: unknown, io: IO, json: boolean): number {
  if (e instanceof UsageError) { io.stderr(`error: ${e.message}`); return 2; }
  if (json && e instanceof APIError) { io.stderr(JSON.stringify({ status: e.status, ...(e.body as object) })); return 1; }
  if (e instanceof PlanError) {
    io.stderr(`error: ${e.message} [${e.code}]\nplan: ${e.plan}${e.requiredPlan ? `, needs ${e.requiredPlan}` : ""}\nupgrade: ${e.upgradeUrl}`);
    return 1;
  }
  if (e instanceof APIError) {
    let msg = `error: ${e.status} ${e.message}`;
    if (e.requiredScope) msg += `\nYour key is missing scope "${e.requiredScope}". Create a key with it at https://restorehub.net/dashboard/api-keys`;
    if (e.status === 401) msg += `\nRun "restorehub login" with a valid key.`;
    if (e.status === 400 && e.details) msg += `\n${JSON.stringify(e.details, null, 2)}`;
    io.stderr(msg);
    return 1;
  }
  if (e instanceof RestoreHubError || e instanceof Error) { io.stderr(`error: ${e.message}`); return 1; }
  io.stderr(`error: ${String(e)}`);
  return 1;
}

function need(pos: string[], i: number, name: string): string {
  const v = pos[i];
  if (!v) throw new UsageError(`missing <${name}>`);
  return v;
}

function readData(arg: string | undefined): unknown {
  if (arg === undefined) return undefined;
  const text = arg.startsWith("@") ? readFileSync(arg.slice(1), "utf8") : arg;
  try { return JSON.parse(text); } catch { throw new UsageError("--data must be JSON or @file.json"); }
}

async function confirm(io: IO, flags: Flags, what: string): Promise<boolean> {
  if (flags.yes) return true;
  if (!io.isTTY) throw new UsageError(`${what}\nRefusing without a terminal. Pass --yes to confirm.`);
  const a = (await io.ask(`${what}\nContinue? [y/N] `)).trim().toLowerCase();
  if (a === "y" || a === "yes") return true;
  io.stderr("Aborted.");
  return false;
}

function client(flags: Flags, io: IO, keyOptional = false): RestoreHub {
  const cfg = readConfig(io.env);
  const apiKey = flags["api-key"] ?? io.env.RESTOREHUB_API_KEY ?? cfg.apiKey;
  if (!apiKey && !keyOptional) throw new UsageError('not logged in. Run "restorehub login" or set RESTOREHUB_API_KEY.');
  return new RestoreHub({ apiKey, baseUrl: flags["base-url"] ?? io.env.RESTOREHUB_BASE_URL ?? cfg.baseUrl, fetch: io.fetch });
}

const num = (s: string | undefined) => (s === undefined ? undefined : Number(s));

async function output(io: IO, flags: Flags, body: unknown, columns?: string[]) {
  io.stdout(flags.json ? JSON.stringify(body, null, 2) : render(body, columns));
}

async function collect(it: AsyncIterable<any>): Promise<any[]> {
  const out = [];
  for await (const x of it) out.push(x);
  return out;
}

async function dispatch(pos: string[], flags: Flags, io: IO): Promise<number> {
  const [cmd, sub] = pos;
  const paging = { page: num(flags.page), limit: num(flags.limit) };

  switch (cmd) {
    case "login": {
      let key = flags["api-key"] ?? io.env.RESTOREHUB_API_KEY;
      if (!key) key = io.isTTY ? (await io.ask("API key (rh_...): ")).trim() : (await io.readStdin()).trim();
      if (!key.startsWith("rh_")) throw new UsageError("that does not look like a Restore Hub key (expected rh_...)");
      const baseUrl = flags["base-url"];
      if (!flags["skip-verify"]) {
        const me: any = await new RestoreHub({ apiKey: key, baseUrl, fetch: io.fetch }).apiKeys.me();
        const k = me?.data ?? me;
        io.stderr(`Key ${k?.name ?? k?.prefix ?? ""} ok. Plan ${k?.plan ?? "?"}, scopes: ${(k?.scopes ?? []).join(", ")}`);
      }
      const file = writeConfig({ ...readConfig(io.env), apiKey: key, ...(baseUrl ? { baseUrl } : {}) }, io.env);
      io.stdout(flags.json ? JSON.stringify({ saved: file }) : `Saved to ${file}`);
      return 0;
    }
    case "logout":
      clearConfig(io.env);
      io.stdout(`Removed ${configPath(io.env)}`);
      return 0;
    case "whoami":
      await output(io, flags, await client(flags, io).apiKeys.me());
      return 0;

    case "servers": {
      const rh = client(flags, io);
      if (sub === "list") {
        await output(io, flags, flags.all ? await collect(rh.servers.listAll({ limit: paging.limit })) : await rh.servers.list(paging), ["id", "name", "guildId", "plan", "memberCount"]);
      } else if (sub === "get") await output(io, flags, await rh.servers.get({ id: need(pos, 2, "serverId") }));
      else throw new UsageError("usage: servers list|get");
      return 0;
    }

    case "members": {
      const rh = client(flags, io);
      const id = need(pos, 2, "serverId");
      if (sub === "list") {
        await output(io, flags, flags.all ? await collect(rh.members.listAll({ id, limit: paging.limit })) : await rh.members.list({ id, ...paging }), ["id", "username", "discordUserId", "status", "verifiedAt"]);
      } else if (sub === "get") await output(io, flags, await rh.members.get({ id, memberId: need(pos, 3, "memberId") }));
      else if (sub === "reconsent-url") await output(io, flags, await rh.members.reconsentUrl({ id, memberId: need(pos, 3, "memberId") }));
      else if (sub === "pull") {
        const memberId = need(pos, 3, "memberId");
        if (!(await confirm(io, flags, `This adds member ${memberId} to the Discord guild of server ${id}.`))) return 1;
        await output(io, flags, await rh.members.pull({ id, memberId }));
      } else throw new UsageError("usage: members list|get|pull|reconsent-url");
      return 0;
    }

    case "backups": {
      const rh = client(flags, io);
      const id = need(pos, 2, "serverId");
      if (sub === "list") await output(io, flags, await rh.backups.list({ id }), ["id", "name", "status", "size", "createdAt"]);
      else if (sub === "create") await output(io, flags, await rh.backups.create({ id }, flags.name ? { name: flags.name } : {}));
      else if (sub === "restore") {
        const backupId = need(pos, 3, "backupId");
        const options = readData(flags.data) as Record<string, unknown> | undefined;
        if (!(await confirm(io, flags, `Restoring backup ${backupId} OVERWRITES the current channels and roles of server ${id}.`))) return 1;
        await output(io, flags, await rh.backups.restore({ id, backupId }, options ? { options } : {}));
      } else throw new UsageError("usage: backups list|create|restore");
      return 0;
    }

    case "widget": {
      if (sub === "verify-token") {
        const res: any = await client(flags, io, true).widget.verifyToken({}, { token: need(pos, 2, "jwt") });
        if (flags.server && res?.serverId !== flags.server) {
          io.stderr(`error: token is for server ${res?.serverId}, not ${flags.server}`);
          return 1;
        }
        await output(io, flags, res);
        return 0;
      }
      if (sub === "membership") {
        const discordUserId = need(pos, 2, "discordUserId");
        if (!flags.server || !flags.guild) throw new UsageError("widget membership needs --server and --guild");
        if (flags.match && flags.match !== "all" && flags.match !== "any") throw new UsageError("--match must be all or any");
        const roleIds = flags.roles?.split(",").map((r) => r.trim()).filter(Boolean);
        const body = { discordUserId, guildId: flags.guild, ...(roleIds?.length ? { roleIds } : {}), ...(flags.match ? { match: flags.match } : {}) };
        // shortcut: the membership body is strict and has no server field, so --server rides along as a query param.
        const res: any = await client(flags, io).widget.checkMembership({}, body as never, { query: { serverId: flags.server } });
        await output(io, flags, res);
        if (res?.needsReconsent && !flags.json) io.stderr(`Member must re-consent: ${res.reconsentUrl ?? ""}`);
        return res?.matched === true ? 0 : 1;
      }
      const rh = client(flags, io);
      const id = need(pos, 2, "serverId");
      if (sub === "get") { await output(io, flags, await rh.widget.getConfig({ id })); return 0; }
      if (sub !== "set") throw new UsageError("usage: widget get|set|membership|verify-token");
      const patch = readData(flags.data) as Record<string, unknown> | undefined;
      if (!patch || typeof patch !== "object") throw new UsageError("widget set needs --data JSON|@file");
      // The API requires these on every PUT and clears the two URLs when omitted, so carry current values over.
      const current: any = await rh.widget.getConfig({ id });
      const cur = current?.data ?? current ?? {};
      const keep = ["isEnabled", "allowedOrigins", "buttonText", "buttonColor", "buttonTextColor", "successRedirectUrl", "webhookUrl"];
      const body: any = { ...Object.fromEntries(keep.filter((k) => cur[k] !== undefined).map((k) => [k, cur[k]])), ...patch };
      const preview: any = await rh.widget.updateConfig({ id, dryRun: "1" }, body);
      const changes = preview?.data?.changes ?? preview?.changes;
      if (flags["dry-run"]) { io.stdout(flags.json ? JSON.stringify(preview, null, 2) : renderDiff(changes)); return 0; }
      if (!flags.json) io.stderr(renderDiff(changes));
      if (changes && !Object.keys(changes).length) return 0;
      if (!(await confirm(io, flags, "Apply these widget changes?"))) return 1;
      await output(io, flags, await rh.widget.updateConfig({ id }, body));
      return 0;
    }

    case "pulls": {
      if (sub !== "list") throw new UsageError("usage: pulls list <serverId>");
      const rh = client(flags, io);
      if (flags.source && flags.source !== "widget") throw new UsageError("--source only accepts widget");
      const params = { id: need(pos, 2, "serverId"), source: flags.source as "widget" | undefined, limit: paging.limit, cursor: flags.cursor };
      await output(io, flags, flags.all ? await collect(rh.members.listPullsAll(params)) : await rh.members.listPulls(params), ["id", "discordUserId", "source", "result", "reason", "createdAt"]);
      return 0;
    }

    case "webhooks": {
      if (sub !== "secret" || pos[2] !== "rotate") throw new UsageError("usage: webhooks secret rotate <serverId>");
      const rh = client(flags, io);
      const id = need(pos, 3, "serverId");
      if (!(await confirm(io, flags, `The current webhook secret of server ${id} stops working immediately.`))) return 1;
      const res: any = await rh.webhooks.rotateSecret(id);
      if (flags.json) io.stdout(JSON.stringify(res, null, 2));
      else io.stdout(`${res?.data?.webhookSecret ?? JSON.stringify(res)}\n\nShown once. Store it now (e.g. RESTOREHUB_WEBHOOK_SECRET).`);
      return 0;
    }

    case "webhook": {
      if (sub !== "verify") throw new UsageError("usage: webhook verify --secret S --signature H [--body-file F|-]");
      const secret = flags.secret ?? io.env.RESTOREHUB_WEBHOOK_SECRET;
      if (!secret || !flags.signature) throw new UsageError("--secret (or RESTOREHUB_WEBHOOK_SECRET) and --signature are required");
      const f = flags["body-file"] ?? "-";
      const raw = f === "-" ? await io.readStdin() : readFileSync(f, "utf8");
      try {
        const ev: any = verifyWebhook(raw, flags.signature, secret, num(flags.tolerance) ?? 300);
        io.stdout(flags.json ? JSON.stringify({ valid: true, event: ev }, null, 2) : `valid  ${ev?.type ?? ""} ${ev?.id ?? ""}`.trimEnd());
        return 0;
      } catch (e) {
        io.stdout(flags.json ? JSON.stringify({ valid: false, error: (e as Error).message }) : `invalid: ${(e as Error).message}`);
        return 1;
      }
    }

    case "api-keys": {
      const rh = client(flags, io);
      if (sub === "list") await output(io, flags, await rh.apiKeys.list(), ["id", "name", "prefix", "scopes", "lastUsedAt", "expiresAt"]);
      else if (sub === "create") {
        if (!flags.name || !flags.scopes) throw new UsageError("api-keys create needs --name and --scopes");
        const res: any = await rh.apiKeys.create({}, { name: flags.name, scopes: flags.scopes.split(",").map((s) => s.trim()).filter(Boolean), ...(flags["expires-at"] ? { expiresAt: flags["expires-at"] } : {}) });
        await output(io, flags, res);
        if (!flags.json) io.stderr("\nThe full key is shown only once. Store it now.");
      } else throw new UsageError("usage: api-keys list|create");
      return 0;
    }

    case "audit": {
      if (sub !== "list") throw new UsageError("usage: audit list");
      const rh = client(flags, io);
      const cols = ["id", "action", "actor", "serverId", "createdAt"];
      if (flags.server) {
        // The server audit log has no actor/action/search filters.
        if (flags.actor || flags.action || flags.search) throw new UsageError("--actor, --action and --search only work without --server");
        const params = { id: flags.server, ...paging, cursor: flags.cursor };
        await output(io, flags, flags.all ? await collect(rh.audit.listForServerAll(params)) : await rh.audit.listForServer(params), cols);
      } else {
        const params = { ...paging, cursor: flags.cursor, actor: flags.actor, action: flags.action, search: flags.search };
        await output(io, flags, flags.all ? await collect(rh.audit.listAll(params)) : await rh.audit.list(params), cols);
      }
      return 0;
    }

    case "api": {
      const method = need(pos, 1, "METHOD").toUpperCase();
      let path = need(pos, 2, "path");
      if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method)) throw new UsageError(`unknown method ${method}`);
      if (!path.startsWith("/")) path = `/${path}`;
      if (!path.startsWith("/api/")) path = `/api/v1${path}`;
      const query = Object.fromEntries((flags.query ?? []).map((q) => { const i = q.indexOf("="); if (i < 1) throw new UsageError(`--query expects k=v, got ${q}`); return [q.slice(0, i), q.slice(i + 1)]; }));
      if (method === "DELETE" && !(await confirm(io, flags, `DELETE ${path}`))) return 1;
      const body = await client(flags, io).request({ method, path, query, body: readData(flags.data) });
      io.stdout(JSON.stringify(body ?? null, null, 2));
      return 0;
    }

    default:
      throw new UsageError(`unknown command "${cmd}". Run "restorehub --help".`);
  }
}
