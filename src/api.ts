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
  // Skip re-upload if the URL is already a Higgsfield CloudFront media URL
  const hfMatch = imageUrl.match(/cloudfront\.net\/[^/]+\/(?:hf_[^_]+_)?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})[\._]/);
  if (hfMatch) {
    console.error(`[Upload] Reusing existing Higgsfield media: ${hfMatch[1]}`);
    return { id: hfMatch[1], url: imageUrl };
  }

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

interface MediaStatus {
  id: string;
  status: string;
  ip_check_finished: boolean | null;
  is_face_detected: boolean;
}

/**
 * Upload media and wait for IP check to complete.
 * Returns the media ID and URL once IP check passes.
 */
export async function uploadMediaAndWaitForIpCheck(
  imageUrl: string,
  timeoutMs = 120_000,
): Promise<{ id: string; url: string; ip_check_finished: boolean | null; is_face_detected: boolean; status: string }> {
  console.error(`[Upload] Starting upload for: ${imageUrl}`);
  const media = await uploadMediaFromUrl(imageUrl);
  console.error(`[Upload] Media created: ${media.id}, url: ${media.url}`);

  // IP check is not reliably started by upload confirm alone.
  // Poll GET /media/{id}; if the check has not started yet, trigger it once.
  const deadline = Date.now() + timeoutMs;
  let lastStatus = "unknown";
  let ipCheckTriggered = false;
  while (Date.now() < deadline) {
    const ms = await hfGet<MediaStatus>(`/media/${media.id}`);
    lastStatus = ms.status;

    if (ms.ip_check_finished === true) {
      console.error(`[Upload] IP check passed, status: ${ms.status}`);
      return {
        id: media.id,
        url: media.url,
        ip_check_finished: true,
        is_face_detected: ms.is_face_detected,
        status: ms.status,
      };
    }

    if (!ipCheckTriggered) {
      ipCheckTriggered = true;
      const triggered = await hfPost<Partial<MediaStatus>>(`/media/${media.id}/ip-check`, {}).catch(err => {
        console.error(`[Upload] IP check trigger failed for ${media.id}: ${(err as Error).message}`);
        return null;
      });
      if (triggered) {
        console.error(`[Upload] IP check triggered for ${media.id}: ${triggered.ip_check_finished}`);
      }
    }

    // ip_check_finished: false means check is still in progress (not rejected)
    // ip_check_finished: null means check hasn't started yet
    console.error(`[Upload] Polling... status=${ms.status}, ip_check=${ms.ip_check_finished}`);
    await new Promise(r => setTimeout(r, 3_000));
  }

  // Timeout — return what we have
  return {
    id: media.id,
    url: media.url,
    ip_check_finished: null,
    is_face_detected: false,
    status: lastStatus,
  };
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
