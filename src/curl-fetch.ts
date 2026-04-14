import { readFileSync, writeFileSync, unlinkSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { readSettings, writeSettings } from "./config.js";

const CURL_BIN = process.env.CURL_IMPERSONATE_BIN || "curl_chrome131";

// Chrome 131 browser-like headers for DataDome bypass
const BROWSER_HEADERS: Record<string, string> = {
  Accept: "application/json, text/plain, */*",
  "Accept-Language": "en-US,en;q=0.9",
  Origin: "https://higgsfield.ai",
  Referer: "https://higgsfield.ai/",
  "sec-ch-ua": '"Chromium";v="131", "Not_A Brand";v="24"',
  "sec-ch-ua-mobile": "?0",
  "sec-ch-ua-platform": '"Linux"',
  "Sec-Fetch-Dest": "empty",
  "Sec-Fetch-Mode": "cors",
  "Sec-Fetch-Site": "same-site",
};

export interface CurlResponse {
  ok: boolean;
  status: number;
  statusText: string;
  headers: Headers;
  body: ReadableStream<Uint8Array> | null;
  text(): Promise<string>;
  json(): Promise<unknown>;
}

/**
 * Auto-capture datadome cookie from response Set-Cookie headers.
 * Updates settings.json so subsequent requests use the rotated cookie.
 */
function captureDatadomeCookie(headerLines: string[]): void {
  try {
    for (const line of headerLines) {
      const lower = line.toLowerCase();
      if (!lower.startsWith("set-cookie:")) continue;
      const value = line.slice(line.indexOf(":") + 1).trim();
      const match = value.match(/^datadome=([^;]+)/);
      if (!match) continue;

      const newDd = match[1];
      const settings = readSettings<{ full_cookie?: string }>();
      if (settings.full_cookie) {
        if (settings.full_cookie.includes("datadome=")) {
          settings.full_cookie = settings.full_cookie.replace(
            /datadome=[^;]+/,
            `datadome=${newDd}`,
          );
        } else {
          settings.full_cookie += `; datadome=${newDd}`;
        }
      }
      writeSettings(settings);
      return;
    }
  } catch {
    // Non-critical — don't break the request flow
  }
}

/** Check if curl-impersonate binary is available */
let curlAvailable: boolean | null = null;
async function hasCurl(): Promise<boolean> {
  if (curlAvailable !== null) return curlAvailable;
  try {
    const proc = Bun.spawn(["which", CURL_BIN], { stdout: "pipe", stderr: "pipe" });
    await proc.exited;
    curlAvailable = proc.exitCode === 0;
  } catch {
    curlAvailable = false;
  }
  return curlAvailable;
}

/** Native fetch fallback (no TLS fingerprinting — may be blocked by DataDome on POST) */
async function nativeFetch(
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
): Promise<CurlResponse> {
  const merged = { ...BROWSER_HEADERS, ...(init?.headers ?? {}) };
  const res = await fetch(url, {
    method: init?.method ?? "GET",
    headers: merged,
    body: init?.body,
  });
  const bodyText = await res.text();
  return {
    ok: res.ok,
    status: res.status,
    statusText: res.statusText,
    headers: res.headers,
    body: null,
    text: async () => bodyText,
    json: async () => JSON.parse(bodyText),
  };
}

/**
 * fetch() replacement using curl-impersonate (Chrome TLS fingerprint).
 * Falls back to native fetch if curl-impersonate is not installed.
 */
export async function curlFetch(
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
): Promise<CurlResponse> {
  if (!(await hasCurl())) {
    return nativeFetch(url, init);
  }
  // Use a temp file for response headers instead of /dev/stderr
  // (Bun.spawn's piped stderr conflicts with curl's -D /dev/stderr)
  const headerFile = join(tmpdir(), `curl-headers-${Date.now()}-${Math.random().toString(36).slice(2)}`);

  const args: string[] = [
    "-s",
    "-D", headerFile,
    "-w", "\n__CURL_RC__%{http_code}",
    "--connect-timeout", "20",
    "--retry", "2",
    "--retry-delay", "1",
    "--retry-connrefused",
  ];

  const method = init?.method ?? "GET";
  if (method !== "GET") {
    args.push("-X", method);
  }

  // Merge: browser defaults ← request-specific (request wins)
  const merged = { ...BROWSER_HEADERS, ...(init?.headers ?? {}) };
  for (const [key, value] of Object.entries(merged)) {
    args.push("-H", `${key}: ${value}`);
  }

  if (init?.body) {
    args.push("--data-raw", init.body);
  }

  args.push(url);

  const proc = Bun.spawn([CURL_BIN, ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });

  const rawOut = await new Response(proc.stdout).text();

  const exitCode = await proc.exited;
  if (exitCode !== 0) {
    const rawErr = await new Response(proc.stderr).text();
    try { unlinkSync(headerFile); } catch {}
    throw new Error(`curl-impersonate exited ${exitCode}: ${rawErr.slice(0, 500)}`);
  }

  // Parse status code from appended marker
  const statusMatch = rawOut.match(/\n?__CURL_RC__(\d+)$/);
  const status = statusMatch ? parseInt(statusMatch[1], 10) : 0;
  const bodyText = statusMatch ? rawOut.slice(0, statusMatch.index) : rawOut;

  // Parse response headers from temp file
  const responseHeaders = new Headers();
  let rawLines: string[] = [];
  try {
    rawLines = readFileSync(headerFile, "utf-8").split(/\r?\n/);
    unlinkSync(headerFile);
  } catch {}

  for (const line of rawLines) {
    const colonIdx = line.indexOf(":");
    if (colonIdx > 0) {
      responseHeaders.append(
        line.slice(0, colonIdx).trim(),
        line.slice(colonIdx + 1).trim(),
      );
    }
  }

  // Auto-rotate datadome cookie if server sent a new one
  captureDatadomeCookie(rawLines);

  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status >= 200 && status < 300 ? "OK" : `HTTP ${status}`,
    headers: responseHeaders,
    body: null,
    text: async () => bodyText,
    json: async () => JSON.parse(bodyText),
  };
}
