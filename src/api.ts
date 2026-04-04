import { getToken, invalidateToken } from "./auth.js";
import { curlFetch } from "./curl-fetch.js";
import { browserPost, isDataDomeBlock } from "./browser-post.js";
import { readSettings } from "./config.js";

const BASE = "https://fnf.higgsfield.ai";

function getDatadomeCookie(): string | null {
  try {
    const settings = readSettings<{ full_cookie?: string }>();
    const full = settings.full_cookie as string | undefined;
    if (!full) return null;
    const match = full.match(/datadome=([^;]+)/);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

async function buildHeaders(extra?: Record<string, string>): Promise<Record<string, string>> {
  const token = await getToken();
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    ...extra,
  };
  const dd = getDatadomeCookie();
  if (dd) {
    headers.Cookie = `datadome=${dd}`;
  }
  return headers;
}

export async function hfGet<T = unknown>(path: string): Promise<T> {
  const headers = await buildHeaders();
  const res = await curlFetch(`${BASE}${path}`, { headers });

  if (!res.ok) {
    await handleError(res);
  }

  return res.json() as Promise<T>;
}

export async function hfPost<T = unknown>(path: string, body: unknown): Promise<T> {
  // POST requests are blocked by DataDome via curl/fetch.
  // Use dedicated Chrome browser directly — most reliable path.
  try {
    return await browserPost<T>(path, body);
  } catch (browserErr) {
    const msg = (browserErr as Error).message;
    // If browser says "not logged in", propagate that clearly
    if (msg.includes("Not logged in") || msg.includes("please log in")) {
      throw browserErr;
    }

    // Browser failed for other reason — try curl as fallback
    console.error(`[hfPost] Browser POST failed (${msg.slice(0, 100)}), trying curl fallback...`);
    try {
      const headers = await buildHeaders();
      const res = await curlFetch(`${BASE}${path}`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      });

      if (!res.ok) {
        const text = await res.text();
        if (isDataDomeBlock(res.status, text)) {
          // Both browser and curl failed — re-throw browser error (more actionable)
          throw browserErr;
        }
        await handleError({ status: res.status, text: async () => text });
      }

      return res.json() as Promise<T>;
    } catch (curlErr) {
      // Prefer browser error message (more actionable)
      throw browserErr;
    }
  }
}

export async function hfDelete<T = unknown>(path: string): Promise<T> {
  const headers = await buildHeaders();
  const res = await curlFetch(`${BASE}${path}`, { method: "DELETE", headers });

  if (!res.ok) {
    await handleError(res);
  }

  const text = await res.text();
  return (text ? JSON.parse(text) : {}) as T;
}

export async function hfStream(path: string): Promise<ReadableStream<Uint8Array>> {
  const headers = await buildHeaders({ Accept: "text/event-stream" });
  const res = await fetch(`${BASE}${path}`, { headers });

  if (!res.ok) {
    await handleError(res);
  }

  if (!res.body) {
    throw new Error("No response body for SSE stream");
  }

  return res.body;
}

export async function uploadMediaFromUrl(imageUrl: string): Promise<{ id: string; url: string }> {
  let buffer: ArrayBuffer;
  let contentType: string;

  if (imageUrl.startsWith("/")) {
    const { readFileSync } = await import("fs");
    const ext = imageUrl.split(".").pop()?.toLowerCase() ?? "jpg";
    contentType = ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : "image/jpeg";
    buffer = readFileSync(imageUrl).buffer as ArrayBuffer;
  } else {
    const imgRes = await fetch(imageUrl);
    if (!imgRes.ok) throw new Error(`Cannot fetch image from URL: ${imgRes.status}`);
    const ct = (imgRes.headers.get("content-type") ?? "").split(";")[0].trim();
    if (!ct || ct === "binary/octet-stream" || ct === "application/octet-stream") {
      const ext = imageUrl.split("?")[0].split(".").pop()?.toLowerCase() ?? "jpg";
      contentType = ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : ext === "heic" ? "image/heic" : "image/jpeg";
    } else {
      contentType = ct;
    }
    buffer = await imgRes.arrayBuffer();
  }

  const batch = await hfPost<Array<{ id: string; upload_url: string; url?: string }>>("/media/batch", {
    mimetypes: [contentType],
    source: "user_upload",
  });
  const media = Array.isArray(batch) ? batch[0] : (batch as unknown as { id: string; upload_url: string; url?: string });
  if (!media?.upload_url) throw new Error(`No presigned URL received. Response: ${JSON.stringify(batch)}`);

  const s3Res = await fetch(media.upload_url, {
    method: "PUT",
    body: buffer,
    headers: { "Content-Type": contentType },
  });
  if (!s3Res.ok) throw new Error(`S3 upload failed: ${s3Res.status} ${s3Res.statusText}`);

  const confirmed = await hfPost<{ id?: string; url?: string } | null>(`/media/${media.id}/upload`, {}).catch(() => null);
  const url = confirmed?.url ?? media.url ?? imageUrl;

  return { id: media.id, url };
}

async function handleError(res: { status: number; text(): Promise<string> }): Promise<never> {
  const text = await res.text().catch(() => "");
  let detail: string;

  try {
    const json = JSON.parse(text) as { detail?: unknown };
    detail = typeof json.detail === "string" ? json.detail : JSON.stringify(json.detail ?? json);
  } catch {
    detail = text.slice(0, 500);
  }

  if (res.status === 401) {
    invalidateToken();
  }

  if (res.status === 403 && text.includes("captcha-delivery.com")) {
    throw new Error(`[403/DataDome] Blocked by DataDome.`);
  }

  throw new Error(`[${res.status}] ${detail}`);
}
