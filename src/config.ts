import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "fs";
import { homedir } from "os";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const SRC_DIR = dirname(fileURLToPath(import.meta.url));
const LEGACY_SETTINGS_FILE = join(SRC_DIR, "..", "settings.json");
const SETTINGS_DIR = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "higgsfield-mcp");
const SETTINGS_FILE = join(SETTINGS_DIR, "settings.json");

function ensureSettingsDir(): void {
  mkdirSync(SETTINGS_DIR, { recursive: true, mode: 0o700 });
}

function protectSettingsFile(path: string): void {
  try {
    chmodSync(path, 0o600);
  } catch {
    // Best-effort hardening only.
  }
}

function migrateLegacySettings(): void {
  if (existsSync(SETTINGS_FILE) || !existsSync(LEGACY_SETTINGS_FILE)) {
    return;
  }

  ensureSettingsDir();
  const contents = readFileSync(LEGACY_SETTINGS_FILE, "utf-8");
  writeFileSync(SETTINGS_FILE, contents, { mode: 0o600 });
  protectSettingsFile(SETTINGS_FILE);

  try {
    renameSync(LEGACY_SETTINGS_FILE, `${LEGACY_SETTINGS_FILE}.migrated`);
  } catch {
    // Keep legacy file if rename fails; runtime will still prefer the secure path.
  }
}

export function getSettingsFilePath(): string {
  migrateLegacySettings();
  ensureSettingsDir();
  return SETTINGS_FILE;
}

export function readSettings<T>(): T {
  const path = getSettingsFilePath();
  return JSON.parse(readFileSync(path, "utf-8")) as T;
}

export function writeSettings(settings: unknown): void {
  const path = getSettingsFilePath();
  writeFileSync(path, JSON.stringify(settings, null, 2), { mode: 0o600 });
  protectSettingsFile(path);
}

export function getLegacySettingsPath(): string {
  return LEGACY_SETTINGS_FILE;
}
