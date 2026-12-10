import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, statSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { signWebhook } from "@restorehub/sdk";
import { run, type IO } from "../src/run.js";

type Reply = { status?: number; body?: unknown; headers?: Record<string, string> };

let dir: string;
let calls: { method: string; url: URL; body: any }[];

function io(replies: Reply[] = [], opts: Partial<IO> & { answers?: string[]; stdin?: string } = {}) {
  const out: string[] = [];
  const err: string[] = [];
  calls = [];
  const fetch = (async (url: URL | string, init: RequestInit = {}) => {
    calls.push({ method: init.method ?? "GET", url: new URL(String(url)), body: init.body ? JSON.parse(String(init.body)) : undefined });
    const r = replies.shift() ?? { status: 500, body: { error: "unexpected request" } };
    return new Response(r.body === undefined ? "" : JSON.stringify(r.body), { status: r.status ?? 200, headers: r.headers });
  }) as typeof globalThis.fetch;
  const answers = opts.answers ?? [];
  const value: IO = {
    stdout: (s) => out.push(s),
    stderr: (s) => err.push(s),
    ask: async () => answers.shift() ?? "",
    readStdin: async () => opts.stdin ?? "",
    env: { RESTOREHUB_CONFIG_DIR: dir, RESTOREHUB_API_KEY: "rh_env_key", ...opts.env },
    isTTY: opts.isTTY ?? false,
    fetch,
  };
  return { io: value, out, err };
}

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "rh-cli-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("auth", () => {
  it("login verifies the key and stores it with mode 0600", async () => {
    const t = io([{ body: { data: { name: "ci", plan: "PRO", scopes: ["*"] } } }], { env: { RESTOREHUB_API_KEY: undefined } });
    expect(await run(["login", "--api-key", "rh_new"], t.io)).toBe(0);
    const file = join(dir, "config.json");
    expect(JSON.parse(readFileSync(file, "utf8")).apiKey).toBe("rh_new");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(calls[0]!.url.pathname).toBe("/api/v1/api-keys/me");
  });

  it("login rejects non rh_ keys", async () => {
    expect(await run(["login", "--api-key", "nope"], io().io)).toBe(2);
  });

  it("uses the stored key when no env/flag is set", async () => {
    writeFileSync(join(dir, "config.json"), JSON.stringify({ apiKey: "rh_saved" }));
    const t = io([{ body: { data: { id: "k" } } }], { env: { RESTOREHUB_API_KEY: undefined } });
    expect(await run(["whoami", "--json"], t.io)).toBe(0);
    expect(JSON.parse(t.out[0]!)).toEqual({ data: { id: "k" } });
  });

  it("explains missing login", async () => {
    const t = io([], { env: { RESTOREHUB_API_KEY: undefined } });
    expect(await run(["servers", "list"], t.io)).toBe(2);
    expect(t.err[0]).toMatch(/not logged in/);
  });
});

describe("read commands", () => {
  it("servers list renders a table", async () => {
    const t = io([{ body: { data: [{ id: "s1", name: "Alpha", guildId: "1" }], pagination: { page: 1, totalPages: 1 } } }]);
    expect(await run(["servers", "list"], t.io)).toBe(0);
    expect(t.out[0]).toMatch(/^ID\s+NAME\s+GUILDID/);
    expect(t.out[0]).toContain("Alpha");
  });

  it("servers list --all follows pages", async () => {
    const t = io([
      { body: { data: [{ id: "s1" }], pagination: { page: 1, totalPages: 2 } } },
      { body: { data: [{ id: "s2" }], pagination: { page: 2, totalPages: 2 } } },
    ]);
    expect(await run(["servers", "list", "--all", "--json"], t.io)).toBe(0);
    expect(JSON.parse(t.out[0]!).map((s: any) => s.id)).toEqual(["s1", "s2"]);
  });

  it("members get / reconsent-url hit the right paths", async () => {
    const t = io([{ body: { data: { member: { id: "m" } } } }, { body: { data: { url: "https://x" } } }]);
    await run(["members", "get", "s1", "m1"], t.io);
    await run(["members", "reconsent-url", "s1", "m1", "--json"], t.io);
    expect(calls.map((c) => c.url.pathname)).toEqual(["/api/v1/servers/s1/members/m1", "/api/v1/servers/s1/members/m1/reconsent-url"]);
  });

  it("audit list passes --actor", async () => {
    const t = io([{ body: { data: [], pagination: { nextCursor: null } } }]);
    expect(await run(["audit", "list", "--actor", "api_key:abc", "--limit", "5"], t.io)).toBe(0);
    expect(calls[0]!.url.searchParams.get("actor")).toBe("api_key:abc");
    expect(calls[0]!.url.searchParams.get("limit")).toBe("5");
  });
});

describe("destructive commands", () => {
  it("backups restore refuses without a TTY or --yes", async () => {
    const t = io();
    expect(await run(["backups", "restore", "s1", "b1"], t.io)).toBe(2);
    expect(calls).toHaveLength(0);
  });

  it("backups restore asks and aborts on no", async () => {
    const t = io([], { isTTY: true, answers: ["n"] });
    expect(await run(["backups", "restore", "s1", "b1"], t.io)).toBe(1);
    expect(calls).toHaveLength(0);
  });

  it("backups restore --yes posts", async () => {
    const t = io([{ body: { data: { jobId: "j" } } }]);
    expect(await run(["backups", "restore", "s1", "b1", "--yes"], t.io)).toBe(0);
    expect(calls[0]).toMatchObject({ method: "POST", body: {} });
    expect(calls[0]!.url.pathname).toBe("/api/v1/servers/s1/backups/b1/restore");
  });

  it("members pull confirms then posts", async () => {
    const t = io([{ body: { data: { ok: true, alreadyInGuild: false } } }], { isTTY: true, answers: ["y"] });
    expect(await run(["members", "pull", "s1", "m1"], t.io)).toBe(0);
    expect(calls[0]!.url.pathname).toBe("/api/v1/servers/s1/members/m1/pull");
  });

  it("webhooks secret rotate prints the secret", async () => {
    const t = io([{ body: { data: { webhookSecret: "whsec_abc" } } }]);
    expect(await run(["webhooks", "secret", "rotate", "s1", "-y"], t.io)).toBe(0);
    expect(t.out[0]).toContain("whsec_abc");
  });
});

describe("widget set", () => {
  const current = { data: { isEnabled: true, allowedOrigins: ["https://a.com"], buttonText: "Verify", buttonColor: "#000", buttonTextColor: "#fff", webhookUrl: "https://hook", successRedirectUrl: null } };
  const diff = { data: { dryRun: true, changes: { buttonText: { from: "Verify", to: "Join" } } } };

  it("--dry-run prints the diff and does not save", async () => {
    const t = io([{ body: current }, { body: diff }]);
    expect(await run(["widget", "set", "s1", "--data", '{"buttonText":"Join"}', "--dry-run"], t.io)).toBe(0);
    expect(t.out[0]).toContain('- "Verify"');
    expect(t.out[0]).toContain('+ "Join"');
    expect(calls).toHaveLength(2);
    expect(calls[1]!.url.searchParams.get("dryRun")).toBe("1");
    // keeps required fields and the webhook URL the API would otherwise clear
    expect(calls[1]!.body).toMatchObject({ buttonText: "Join", isEnabled: true, webhookUrl: "https://hook", buttonColor: "#000" });
  });

  it("saves after confirmation", async () => {
    const t = io([{ body: current }, { body: diff }, { body: { data: { ...current.data, buttonText: "Join" } } }]);
    expect(await run(["widget", "set", "s1", "--data", '{"buttonText":"Join"}', "--yes"], t.io)).toBe(0);
    expect(calls[2]!.method).toBe("PUT");
    expect(calls[2]!.url.searchParams.get("dryRun")).toBeNull();
  });
});

describe("webhook verify", () => {
  const body = JSON.stringify({ id: "evt_1", type: "member.verified", data: {} });
  it("accepts a valid signature from stdin", async () => {
    const t = io([], { stdin: body });
    expect(await run(["webhook", "verify", "--secret", "s", "--signature", signWebhook(body, "s")], t.io)).toBe(0);
    expect(t.out[0]).toBe("valid  member.verified evt_1");
  });
  it("rejects a bad signature", async () => {
    const t = io([], { stdin: body });
    expect(await run(["webhook", "verify", "--secret", "wrong", "--signature", signWebhook(body, "s"), "--json"], t.io)).toBe(1);
    expect(JSON.parse(t.out[0]!).valid).toBe(false);
  });
});

describe("api-keys and generic api", () => {
  it("api-keys create sends name and scopes", async () => {
    const t = io([{ status: 201, body: { data: { id: "k", key: "rh_full" } } }]);
    expect(await run(["api-keys", "create", "--name", "ci", "--scopes", "servers:read, members:read"], t.io)).toBe(0);
    expect(calls[0]!.body).toEqual({ name: "ci", scopes: ["servers:read", "members:read"] });
  });

  it("api prefixes /api/v1 and sends data and query", async () => {
    const t = io([{ body: { ok: 1 } }]);
    expect(await run(["api", "post", "servers/s1/panels", "--data", '{"a":1}', "-q", "x=1"], t.io)).toBe(0);
    expect(calls[0]).toMatchObject({ method: "POST", body: { a: 1 } });
    expect(calls[0]!.url.pathname).toBe("/api/v1/servers/s1/panels");
    expect(calls[0]!.url.searchParams.get("x")).toBe("1");
  });
});

describe("errors", () => {
  it("prints plan errors with the upgrade link", async () => {
    const t = io([{ status: 403, body: { error: "Server limit reached", code: "MAX_SERVERS_REACHED", plan: "FREE", planSource: "account", requiredPlan: "STARTER", upgradeUrl: "https://restorehub.net/pricing" } }]);
    expect(await run(["servers", "list"], t.io)).toBe(1);
    expect(t.err[0]).toContain("https://restorehub.net/pricing");
    expect(t.err[0]).toContain("STARTER");
  });
  it("names the missing scope", async () => {
    const t = io([{ status: 403, body: { error: "Forbidden", requiredScope: "backups:read" } }]);
    expect(await run(["backups", "list", "s1"], t.io)).toBe(1);
    expect(t.err[0]).toContain('missing scope "backups:read"');
  });
  it("rejects unknown flags and commands", async () => {
    expect(await run(["servers", "list", "--bogus"], io().io)).toBe(2);
    expect(await run(["nope"], io().io)).toBe(2);
  });
});
