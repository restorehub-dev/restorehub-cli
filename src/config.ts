import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface StoredConfig {
  apiKey?: string;
  baseUrl?: string;
}

/** Per-OS config dir: XDG on Linux, Application Support on macOS, %APPDATA% on Windows. */
export function configDir(env: NodeJS.ProcessEnv = process.env, platform = process.platform): string {
  if (env.RESTOREHUB_CONFIG_DIR) return env.RESTOREHUB_CONFIG_DIR;
  if (platform === "win32") return join(env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "restorehub");
  if (platform === "darwin") return join(homedir(), "Library", "Application Support", "restorehub");
  return join(env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "restorehub");
}

export const configPath = (env?: NodeJS.ProcessEnv) => join(configDir(env), "config.json");

export function readConfig(env?: NodeJS.ProcessEnv): StoredConfig {
  try {
    return JSON.parse(readFileSync(configPath(env), "utf8")) as StoredConfig;
  } catch {
    return {};
  }
}

export function writeConfig(cfg: StoredConfig, env?: NodeJS.ProcessEnv): string {
  const dir = configDir(env);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = configPath(env);
  writeFileSync(file, JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 });
  chmodSync(file, 0o600); // writeFileSync's mode only applies when the file is created
  return file;
}

export function clearConfig(env?: NodeJS.ProcessEnv): void {
  rmSync(configPath(env), { force: true });
}
