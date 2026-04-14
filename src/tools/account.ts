import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { hfGet, uploadMediaAndWaitForIpCheck } from "../api.js";
import { saveToken, invalidateToken, getToken } from "../auth.js";
import { getBrowserStatus } from "../browser-post.js";
import { getSettingsFilePath, readSettings, writeSettings } from "../config.js";
import { listModelCapabilities } from "../models.js";

interface UserInfo {
  id: string;
  plan_type: string;
  subscription_credits: number;
  package_credits: number;
  soul_credits: number;
  face_swap_credits: number;
  daily_credits: number;
  total_plan_credits: number;
  billing_period: string | null;
  plan_ends_at: string | null;
}

interface WalletInfo {
  workspace_id: string;
  credits_balance: number;
  subscription_balance: number;
  total_credits: number;
}

export function registerAccountTools(server: McpServer): void {
  server.tool(
    "higgsfield_browser_status",
    "Check Helm daemon connection and Higgsfield tab status.",
    {},
    async () => {
      const status = await getBrowserStatus();
      return {
        content: [{ type: "text" as const, text: status }],
      };
    },
  );

  server.tool(
    "higgsfield_video_pricing",
    "Show known Higgsfield video model pricing (credits per generation). Static lookup — no API call.",
    {},
    async () => {
      const pricing = [
        "Video Model Pricing (per generation):",
        "",
        "Kling 3.0 (kling3):",
        "  720p  | 5s=9cr  | 10s=18cr | 15s=27cr",
        "  1080p | 5s=10cr | 10s=20cr | 15s=30cr",
        "  Free gens: 100 free on Ultimate plan (use_free_gens=true)",
        "",
        "Kling 3.0 Omni FLF (kling-o3-flf):  ~same as kling3",
        "Kling 2.6 (kling2-6):                ~9cr/5s",
        "Kling 2.5 Turbo (kling2-5-turbo):    unlimited plan credits",
        "Kling 2.1 (kling):                   ~7cr/5s",
        "Grok Video (grok):                   ~10cr/5s",
        "Seedance 1.5 (seedance1-5):          ~8cr/5s",
        "Veo3 (veo3):                         ~20cr/5s (premium)",
        "Sora 2 (sora2-video):                ~15cr/8s",
        "Seedance Pro (seedance):             ~10cr/5s",
        "Wan 2.5 (wan2-5-video):              ~5cr/5s",
        "Image2Video (image2video):           ~5cr",
        "",
        "Note: Prices may vary. Check higgsfield_get_credits for current balance.",
      ];
      return { content: [{ type: "text" as const, text: pricing.join("\n") }] };
    }
  );

  server.tool(
    "higgsfield_list_models",
    "List available Higgsfield image/video models and their supported parameters.",
    {
      category: z.enum(["all", "image", "video"]).optional().default("all").describe("Which model group to show"),
    },
    async ({ category }) => {
      const models = listModelCapabilities(category ?? "all");
      const lines = models.flatMap((model) => [
        `${model.id} [${model.category}] — ${model.label}`,
        `  endpoint: ${model.endpoint}`,
        `  supports: ${model.supports.join(", ")}`,
        ...(model.constraints?.length ? [`  constraints: ${model.constraints.join(" | ")}`] : []),
        "",
      ]);

      return {
        content: [{ type: "text" as const, text: lines.join("\n").trim() }],
      };
    }
  );

  server.tool(
    "higgsfield_refresh_token",
    "Set a fresh JWT token for Higgsfield API. Use when token expires. Get the token from Helm browser: window.Clerk.session.getToken()",
    {
      jwt: z.string().describe("Fresh JWT token (starts with eyJ...)"),
    },
    async ({ jwt }) => {
      try {
        if (!jwt.startsWith("eyJ")) {
          return {
            content: [{ type: "text" as const, text: "Error: Invalid JWT. Token must start with 'eyJ...'" }],
          };
        }
        saveToken(jwt);
        return {
          content: [{ type: "text" as const, text: "Token updated successfully. Higgsfield API should work now." }],
        };
      } catch (err) {
        return {
          content: [{ type: "text" as const, text: `Error saving token: ${(err as Error).message}` }],
        };
      }
    }
  );

  server.tool(
    "higgsfield_refresh_credentials",
    "Update Clerk session cookies in settings.json so auto-refresh can work. Get cookies from browser DevTools (clerk.higgsfield.ai domain). After updating, attempts an automatic token refresh.",
    {
      clerk_cookie: z.string().optional().describe("Full cookie string from clerk.higgsfield.ai (contains __client, __client_uat, __cf_bm)"),
      full_cookie: z.string().optional().describe("Full cookie string from higgsfield.ai (contains datadome, __refresh_*, __client_uat)"),
      session_id: z.string().optional().describe("Clerk session ID (sess_...). Only needed if session changed."),
    },
    async ({ clerk_cookie, full_cookie, session_id }) => {
      try {
        if (!clerk_cookie && !full_cookie) {
          return {
            content: [{ type: "text" as const, text: "Error: Provide at least clerk_cookie or full_cookie." }],
          };
        }

        let settings: Record<string, unknown>;
        try {
          settings = readSettings<Record<string, unknown>>();
        } catch {
          settings = {};
        }

        if (clerk_cookie) settings.clerk_cookie = clerk_cookie;
        if (full_cookie) settings.full_cookie = full_cookie;
        if (session_id) settings.session_id = session_id;

        // Extract client_uat from cookies if present
        const cookieSource = clerk_cookie || full_cookie || "";
        const uatMatch = cookieSource.match(/__client_uat=(\d+)/);
        if (uatMatch) settings.client_uat = uatMatch[1];

        // Extract refresh_token from full_cookie if present
        if (full_cookie) {
          const refreshMatch = full_cookie.match(/__refresh_\w+=([^;]+)/);
          if (refreshMatch) settings.refresh_token = refreshMatch[1];
        }

        writeSettings(settings);

        // Invalidate old cached token
        invalidateToken();

        // Try auto-refresh with new credentials
        try {
          await getToken();
          return {
            content: [{ type: "text" as const, text: `Credentials updated and token refreshed automatically. Stored at ${getSettingsFilePath()}` }],
          };
        } catch (refreshErr) {
          return {
            content: [{
              type: "text" as const,
              text: `Credentials saved to ${getSettingsFilePath()} but auto-refresh failed: ${(refreshErr as Error).message}`,
            }],
          };
        }
      } catch (err) {
        return {
          content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }],
        };
      }
    }
  );

  server.tool(
    "higgsfield_get_credits",
    "Get Higgsfield AI credit balance and account info",
    {},
    async () => {
      try {
        const [user, wallet] = await Promise.all([
          hfGet<UserInfo>("/user"),
          hfGet<WalletInfo>("/workspaces/wallet"),
        ]);

        const lines = [
          `Plan: ${user.plan_type}`,
          ``,
          `Credits:`,
          `  Wallet balance:      ${wallet.credits_balance}`,
          `  Subscription:        ${user.subscription_credits}`,
          `  Package credits:     ${user.package_credits}`,
          `  Daily:               ${user.daily_credits}`,
          `  Soul credits:        ${user.soul_credits}`,
          `  Face swap credits:   ${user.face_swap_credits}`,
          `  Total plan credits:  ${user.total_plan_credits}`,
        ];

        if (user.billing_period) {
          lines.push(``, `Billing period: ${user.billing_period}`);
        }
        if (user.plan_ends_at) {
          lines.push(`Plan ends at: ${user.plan_ends_at}`);
        }

        return {
          content: [{ type: "text" as const, text: lines.join("\n") }],
        };
      } catch (err) {
        return {
          content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }],
        };
      }
    }
  );

  server.tool(
    "higgsfield_upload_media",
    "Upload an image and wait for IP (copyright) check to complete. Use this BEFORE generating with Seedance 2.0 or other models that require IP clearance. Returns media_id and url to pass as input_image_url.",
    {
      image_path: z.string().describe("Local file path (e.g. /home/user/photo.jpg) or HTTP URL of the image to upload"),
      timeout_seconds: z.number().int().min(10).max(300).optional().default(120).describe("Max wait time for IP check (default 120s)"),
    },
    async ({ image_path, timeout_seconds }) => {
      try {
        const result = await uploadMediaAndWaitForIpCheck(image_path, (timeout_seconds ?? 120) * 1000);

        const ipStatus = result.ip_check_finished === true ? "passed" : "pending (timed out)";

        const lines = [
          `Media uploaded.`,
          `  media_id:      ${result.id}`,
          `  url:           ${result.url}`,
          `  media_status:  ${result.status}`,
          `  ip_check:      ${ipStatus}`,
          `  face_detected: ${result.is_face_detected}`,
          ``,
          ...(result.ip_check_finished === true
            ? [`Ready! Use this url as input_image_url in generate tools:`]
            : [`IP check still running — try generate in a minute, or call higgsfield_upload_media again.`]),
          `  ${result.url}`,
        ];

        return {
          content: [{ type: "text" as const, text: lines.join("\n") }],
        };
      } catch (err) {
        return {
          content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }],
        };
      }
    }
  );

  server.tool(
    "higgsfield_upload_media_batch",
    "Upload multiple images in parallel and wait for IP checks. Use this when you need to upload multi-reference sets (e.g. 5-12 moment frames for Seedance 2.0 multi-ref generation) — much faster than calling higgsfield_upload_media in a loop. Handles CDN 502 transients with automatic retry per file. Returns aggregated results.",
    {
      image_paths: z.array(z.string()).min(1).max(16).describe("Array of local file paths or HTTP URLs to upload (1-16 images). For Seedance 2.0 multi-ref max is 12."),
      timeout_seconds: z.number().int().min(10).max(300).optional().default(120).describe("Max wait time for each IP check (default 120s)"),
      concurrency: z.number().int().min(1).max(8).optional().default(4).describe("Max concurrent uploads (default 4 — avoids Higgsfield CDN 502 saturation). Set 1 for fully sequential."),
      retry_count: z.number().int().min(0).max(3).optional().default(2).describe("Retry count per file on 502/timeout (default 2)"),
    },
    async ({ image_paths, timeout_seconds, concurrency, retry_count }) => {
      interface UploadResult {
        index: number;
        image_path: string;
        success: boolean;
        media_id?: string;
        url?: string;
        ip_check?: "passed" | "pending" | "failed";
        face_detected?: boolean;
        error?: string;
        attempts?: number;
      }

      const limit = concurrency ?? 4;
      const maxRetries = retry_count ?? 2;
      const timeoutMs = (timeout_seconds ?? 120) * 1000;

      // Worker pool — N concurrent workers pull from a shared queue
      const queue = image_paths.map((p, i) => ({ index: i, path: p }));
      const results: UploadResult[] = new Array(image_paths.length);

      async function worker(): Promise<void> {
        while (queue.length > 0) {
          const job = queue.shift();
          if (!job) break;

          let lastError: string | undefined;
          let attempts = 0;

          for (let attempt = 0; attempt <= maxRetries; attempt++) {
            attempts = attempt + 1;
            try {
              const result = await uploadMediaAndWaitForIpCheck(job.path, timeoutMs);
              results[job.index] = {
                index: job.index,
                image_path: job.path,
                success: true,
                media_id: result.id,
                url: result.url,
                ip_check: result.ip_check_finished === true ? "passed" : "pending",
                face_detected: result.is_face_detected,
                attempts,
              };
              lastError = undefined;
              break;
            } catch (err) {
              lastError = (err as Error).message;
              const isRetryable = /502|timeout|timed out|ECONNRESET|EPIPE|network/i.test(lastError);
              if (!isRetryable || attempt === maxRetries) break;
              // Exponential backoff: 1s, 2s, 4s
              await new Promise(r => setTimeout(r, 1000 * Math.pow(2, attempt)));
            }
          }

          if (lastError) {
            results[job.index] = {
              index: job.index,
              image_path: job.path,
              success: false,
              error: lastError,
              attempts,
            };
          }
        }
      }

      const workers = Array.from({ length: Math.min(limit, image_paths.length) }, () => worker());
      await Promise.all(workers);

      const successCount = results.filter(r => r.success).length;
      const passedCount = results.filter(r => r.ip_check === "passed").length;
      const pendingCount = results.filter(r => r.ip_check === "pending").length;
      const failedCount = results.length - successCount;

      const lines: string[] = [
        `Batch upload complete: ${successCount}/${image_paths.length} succeeded.`,
        `  ip_check passed:  ${passedCount}`,
        `  ip_check pending: ${pendingCount}`,
        `  upload failed:    ${failedCount}`,
        `  concurrency:      ${limit}`,
        ``,
      ];

      for (const r of results) {
        if (r.success) {
          const ipTag = r.ip_check === "passed" ? "✓" : "⏳";
          lines.push(`[${r.index + 1}] ${ipTag} ${r.image_path}`);
          lines.push(`    media_id: ${r.media_id}`);
          lines.push(`    url:      ${r.url}`);
          if ((r.attempts ?? 1) > 1) lines.push(`    attempts: ${r.attempts}`);
        } else {
          lines.push(`[${r.index + 1}] ✗ ${r.image_path}`);
          lines.push(`    error:    ${r.error}`);
          lines.push(`    attempts: ${r.attempts}`);
        }
      }

      if (pendingCount > 0) {
        lines.push(``);
        lines.push(`NOTE: ${pendingCount} IP check(s) still pending. Generation may still work — MCP retries the check internally, or the user can re-upload in the Higgsfield web UI (auto-eligibility).`);
      }

      return {
        content: [{ type: "text" as const, text: lines.join("\n") }],
      };
    }
  );
}
