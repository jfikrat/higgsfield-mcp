import { readFileSync, writeFileSync, existsSync } from "fs";
import { curlFetch } from "./curl-fetch.js";
import { getBrowserToken } from "./browser-post.js";
import { getSettingsFilePath, readSettings } from "./config.js";

const TOKEN_FILE = "/tmp/higgsfield-token.json";
const TOKEN_TTL_MS = 50_000;

interface TokenStore {
  jwt: string;
  savedAt: number;
}

interface Settings {
  session_id: string;
  refresh_token: string;
  client_uat: string;
  full_cookie?: string; // Browser cookies for higgsfield.ai (used by fnf API)
  clerk_cookie?: string; // Browser cookies for clerk.higgsfield.ai (used by Clerk token refresh)
}

function readStore(): TokenStore | null {
  try {
    if (!existsSync(TOKEN_FILE)) return null;
    return JSON.parse(readFileSync(TOKEN_FILE, "utf-8")) as TokenStore;
  } catch {
    return null;
  }
}

export function saveToken(jwt: string): void {
  const store: TokenStore = { jwt, savedAt: Date.now() };
  writeFileSync(TOKEN_FILE, JSON.stringify(store));
}

async function fetchFreshToken(): Promise<string> {
  let settings: Settings;
  try {
    settings = readSettings<Settings>();
  } catch {
    const settingsFile = getSettingsFilePath();
    throw new Error(`Cannot read settings.json at ${settingsFile}. Run higgsfield_refresh_credentials.`);
  }

  const { session_id, refresh_token, client_uat, full_cookie } = settings;
  if (!session_id || !refresh_token || !client_uat) {
    throw new Error("settings.json missing session_id/refresh_token/client_uat. Run higgsfield_refresh_credentials.");
  }

  const { clerk_cookie } = settings;
  // Use clerk-specific cookies if available (clerk.higgsfield.ai has its own __client, __cf_bm cookies)
  // Fall back to full_cookie, then minimal cookies
  const cookieHeader = clerk_cookie || full_cookie || `__refresh_FQWayshe=${refresh_token}; __client_uat=${client_uat}`;

  const res = await curlFetch(
    `https://clerk.higgsfield.ai/v1/client/sessions/${session_id}/tokens?__clerk_api_version=2025-11-10`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Cookie: cookieHeader,
      },
      body: "organization_id=",
    },
  );

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Clerk token refresh failed [${res.status}]: ${text.slice(0, 300)}\nRun higgsfield_refresh_credentials to update session credentials.`);
  }

  const data = (await res.json()) as { jwt?: string };
  if (!data.jwt) throw new Error(`Clerk response missing jwt field: ${JSON.stringify(data)}`);

  return data.jwt;
}

export async function getToken(): Promise<string> {
  const store = readStore();
  const now = Date.now();

  if (store && store.jwt && now - store.savedAt < TOKEN_TTL_MS) {
    return store.jwt;
  }

  // Expired or missing — try Clerk API auto-refresh first
  let clerkRefreshError: Error | null = null;
  try {
    const jwt = await fetchFreshToken();
    saveToken(jwt);
    return jwt;
  } catch (err) {
    clerkRefreshError = err as Error;
  }

  try {
    const jwt = await getBrowserToken();
    saveToken(jwt);
    return jwt;
  } catch (err) {
    const browserError = err as Error;
    throw new Error(
      `Token refresh failed.\nClerk refresh: ${clerkRefreshError?.message ?? "unknown error"}\nBrowser fallback: ${browserError.message}\nUse higgsfield_refresh_token only if automatic refresh cannot recover.`
    );
  }
}

export function invalidateToken(): void {
  try {
    writeFileSync(TOKEN_FILE, JSON.stringify({ jwt: "", savedAt: 0 }));
  } catch {}
}
