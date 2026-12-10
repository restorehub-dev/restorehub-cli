/** Pull the list out of the API's response shapes: [..], {items}, {data: [..]}, {data: {x: [..]}}. */
export function rows(body: any): any[] | null {
  if (Array.isArray(body)) return body;
  for (const c of [body?.items, body?.data, body?.data?.items, body?.results]) if (Array.isArray(c)) return c;
  if (body?.data && typeof body.data === "object") {
    const arr = Object.values(body.data).find(Array.isArray);
    if (arr) return arr as any[];
  }
  return null;
}

const scalar = (v: unknown) => v === null || ["string", "number", "boolean"].includes(typeof v);
const cell = (v: unknown) => (v === null || v === undefined ? "" : String(v));

export function table(items: any[], columns?: string[]): string {
  if (!items.length) return "(no results)";
  const cols = columns ?? pickColumns(items);
  const width = (c: string) => Math.min(40, Math.max(c.length, ...items.map((i) => cell(i?.[c]).length)));
  const w = cols.map(width);
  const fmt = (vals: string[]) => vals.map((v, i) => (v.length > w[i]! ? v.slice(0, w[i]! - 1) + "…" : v.padEnd(w[i]!))).join("  ").trimEnd();
  return [fmt(cols.map((c) => c.toUpperCase())), fmt(w.map((n) => "-".repeat(n))), ...items.map((i) => fmt(cols.map((c) => cell(i?.[c]))))].join("\n");
}

function pickColumns(items: any[]): string[] {
  const keys: string[] = [];
  for (const i of items.slice(0, 20)) for (const [k, v] of Object.entries(i ?? {})) if (scalar(v) && !keys.includes(k)) keys.push(k);
  const preferred = ["id", "name", "username", "discordUserId", "status", "action", "createdAt"];
  return [...preferred.filter((k) => keys.includes(k)), ...keys.filter((k) => !preferred.includes(k))].slice(0, 6);
}

/** key: value lines for an object; nested values as compact JSON. */
export function keyValues(obj: any): string {
  const o = obj?.data && typeof obj.data === "object" && !Array.isArray(obj.data) && Object.keys(obj).length <= 2 ? obj.data : obj;
  if (!o || typeof o !== "object") return String(o ?? "");
  const entries = Object.entries(o);
  const w = Math.max(...entries.map(([k]) => k.length));
  return entries.map(([k, v]) => `${k.padEnd(w)}  ${scalar(v) ? cell(v) : JSON.stringify(v)}`).join("\n");
}

/** Default rendering: table for lists, key/value for objects. */
export function render(body: unknown, columns?: string[]): string {
  const list = rows(body);
  const s = list ? table(list, columns) : keyValues(body);
  const next = (body as any)?.nextCursor ?? (body as any)?.pagination?.nextCursor;
  const pg = (body as any)?.pagination;
  if (list && next) return `${s}\n\nmore: --cursor ${next}`;
  if (list && pg?.totalPages > pg?.page) return `${s}\n\npage ${pg.page}/${pg.totalPages}: --page ${pg.page + 1} or --all`;
  return s;
}

/** Diff from the widget dry run: { changes: { field: { from, to } } }. */
export function renderDiff(changes: Record<string, { from: unknown; to: unknown }> | undefined): string {
  const e = Object.entries(changes ?? {});
  if (!e.length) return "No changes.";
  return e.map(([k, { from, to }]) => `~ ${k}\n  - ${JSON.stringify(from)}\n  + ${JSON.stringify(to)}`).join("\n");
}
