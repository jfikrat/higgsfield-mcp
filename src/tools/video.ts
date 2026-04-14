import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { hfPost, hfGet, hfDelete, uploadMediaFromUrl } from "../api.js";
import {
  VIDEO_MODELS,
  type VideoModelId,
  buildVideoParams,
  validateVideoRequest,
  videoEndpoint,
} from "../models.js";
import { trackGeneration } from "../tracker.js";
import { getImgJobContext } from "./image.js";

// Store job context for tracking after completion
interface JobContext {
  prompt: string;
  model: string;
  aspectRatio: string;
  sourceImage?: string;
  endImage?: string;
}
const jobContextMap = new Map<string, JobContext>();

// POST /jobs/{model} response format
interface JobCreateResponse {
  id?: string; // project/workspace id — NOT job_id
  job_sets?: Array<{
    id: string; // job_set_id
    type?: string;
    jobs?: Array<{
      id: string; // actual job_id
      status?: string;
    }>;
  }>;
}

interface JobListResponse {
  jobs: Array<{
    id: string;
    status: string;
    results?: {
      raw?: { url: string; type?: string };
      [key: string]: { url: string; type?: string } | undefined;
    } | Array<{ url?: string; type?: string }> | null;
  }>;
}

function extractJob(res: JobCreateResponse): { jobId: string; jobSetId?: string; status?: string } | null {
  const jobSet = res.job_sets?.[0];
  const job = jobSet?.jobs?.[0];
  if (jobSet && job) {
    return { jobId: job.id, jobSetId: jobSet.id, status: job.status };
  }
  return null;
}

const VIDEO_ASPECTS = ["16:9", "9:16", "1:1", "4:3", "3:4"] as const;

export function registerVideoTools(server: McpServer): void {
  server.tool(
    "higgsfield_generate_video",
    "Generate videos with Higgsfield AI. Returns job_id to track with higgsfield_wait_for_job.",
    {
      prompt: z.string().describe("Video description prompt"),
      model: z
        .enum(VIDEO_MODELS)
        .optional()
        .default("kling3")
        .describe(
          "Video model: kling3=Kling 3.0 (default/best), kling-o3-flf=Kling 3.0 Omni FLF, kling2-5-turbo=Kling 2.5 Turbo (unlimited), kling2-6=Kling 2.6, kling=Kling 2.1, grok=Grok Video (xAI), wan2-6=Wan 2.6, wan2-5-video=Wan 2.5, seedance1-5=Seedance 1.5, seedance=Seedance Pro, veo3=Veo3, sora2-video=Sora2 (duration: 4/8/12s only), image2video=img2vid"
        ),
      aspect_ratio: z
        .enum(VIDEO_ASPECTS)
        .optional()
        .default("16:9")
        .describe("Output aspect ratio"),
      duration: z
        .number()
        .int()
        .min(3)
        .max(15)
        .optional()
        .default(5)
        .describe("Video duration in seconds (kling3 supports 3-15s, others typically 3-10s)"),
      sound: z.boolean().optional().default(true).describe("Enable sound generation (Kling models)"),
      negative_prompt: z.string().optional().describe("Things to avoid in the video"),
      cfg_scale: z.number().min(0).max(1).optional().describe("Guidance scale 0-1 (kling2-6, kling2-5-turbo, kling models, default 0.5)"),
      input_image_url: z.string().optional().describe("Starting frame image URL (start frame / SF)"),
      input_image_urls: z.array(z.string()).optional().describe("Multi-reference image URLs (seedance2 and seedance2-fast only) — up to 12 reference frames for multi-beat cinematic videos. Each frame binds to a narrative beat via the JSON timeline prompt."),
      end_image_url: z.string().optional().describe("Ending frame image URL (end frame / EF) — kling3 and kling-o3-flf only"),
      mode: z.enum(["std", "pro"]).optional().describe("Quality mode for kling3: std=standard, pro=higher quality (costs more)"),
      resolution: z.enum(["480p", "720p", "1080p"]).optional().describe("Output resolution: kling3 supports 720p/1080p; seedance2 and seedance2-fast support 480p/720p"),
      use_free_gens: z.boolean().optional().describe("Use free generation quota for kling3 (Ultimate plan has 100 free gens)"),
    },
    async ({ prompt, model, aspect_ratio, duration, sound, negative_prompt, cfg_scale, input_image_url, input_image_urls, end_image_url, mode, resolution, use_free_gens }) => {
      try {
        const modelId = (model ?? "kling3") as VideoModelId;
        const validationErrors = validateVideoRequest(modelId, {
          aspect_ratio,
          duration,
          input_image_url,
          input_image_urls,
          end_image_url,
          negative_prompt,
          cfg_scale,
          mode,
          resolution,
          use_free_gens,
        });
        if (validationErrors.length) {
          return {
            content: [{ type: "text" as const, text: `Error: ${validationErrors.join("\n")}` }],
          };
        }
        const endpoint = videoEndpoint(modelId);

        let inputImage: { id: string; url: string } | undefined;
        if (input_image_url) {
          inputImage = await uploadMediaFromUrl(input_image_url);
        }

        let endImage: { id: string; url: string } | undefined;
        if (end_image_url) {
          endImage = await uploadMediaFromUrl(end_image_url);
        }

        let referenceImages: Array<{ id: string; url: string }> | undefined;
        if (input_image_urls?.length) {
          referenceImages = await Promise.all(
            input_image_urls.map(url => uploadMediaFromUrl(url))
          );
        }

        const params = buildVideoParams(modelId, {
          prompt,
          aspect_ratio,
          duration,
          sound,
          negative_prompt,
          cfg_scale,
          input_image: inputImage,
          end_image: endImage,
          reference_images: referenceImages,
          mode,
          resolution,
          use_free_gens,
        });

        const V2_MODELS = new Set(["kling3", "kling-o3-flf", "grok", "wan2-6", "seedance1-5", "seedance2", "seedance2-fast"]);
        const isV2 = V2_MODELS.has(modelId);
        const body = isV2
          ? { params, use_unlim: false, use_free_gens: use_free_gens ?? false }
          : { params, use_unlim: modelId === "kling2-5-turbo" };
        const res = await hfPost<JobCreateResponse>(endpoint, body);
        const extracted = extractJob(res);

        if (!extracted) {
          return {
            content: [{ type: "text" as const, text: `Unexpected response: ${JSON.stringify(res)}` }],
          };
        }

        const { jobId, jobSetId, status } = extracted;

        // Store context for tracking when job completes
        jobContextMap.set(jobId, {
          prompt,
          model: modelId,
          aspectRatio: aspect_ratio ?? "16:9",
          sourceImage: input_image_url ?? input_image_urls?.[0],
          endImage: end_image_url,
        });

        const lines = [
          `Video generation started!`,
          `  model:      ${modelId}`,
          `  prompt:     ${prompt.slice(0, 80)}${prompt.length > 80 ? "..." : ""}`,
          `  duration:   ${duration ?? 5}s`,
          `  status:     ${status ?? "pending"}`,
          `  job_id:     ${jobId}`,
          ...(jobSetId ? [`  job_set_id: ${jobSetId}`] : []),
          ``,
          `Use higgsfield_wait_for_job to get results:`,
          `  job_id: ${jobId}`,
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
    "higgsfield_list_jobs",
    "List recent Higgsfield generation jobs with their status and result URLs.",
    {
      limit: z.number().int().min(1).max(100).optional().default(20).describe("Number of jobs to fetch (default 20, max 100)"),
      status: z.enum(["all", "completed", "in_progress", "failed"]).optional().default("all").describe("Filter by status"),
    },
    async ({ limit, status }) => {
      try {
        const data = await hfGet<JobListResponse>(`/jobs?size=${limit ?? 20}`);
        const jobs = data.jobs ?? [];
        const filtered = status === "all" ? jobs : jobs.filter(j => j.status === status);

        if (!filtered.length) {
          return { content: [{ type: "text" as const, text: `No jobs found.` }] };
        }

        const lines = filtered.map(j => {
          const resultUrl = (() => {
            if (!j.results) return "";
            if (Array.isArray(j.results)) return j.results[0]?.url ?? "";
            return j.results.raw?.url ?? Object.values(j.results)[0]?.url ?? "";
          })();
          return `${j.status.padEnd(12)} ${j.id}${resultUrl ? `\n             ${resultUrl}` : ""}`;
        });

        return { content: [{ type: "text" as const, text: `Jobs (${filtered.length}):\n\n${lines.join("\n")}` }] };
      } catch (err) {
        return { content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }] };
      }
    }
  );

  server.tool(
    "higgsfield_get_job",
    "Get current status and result URL of a specific job (single check, no polling).",
    {
      job_id: z.string().describe("Job ID to check"),
    },
    async ({ job_id }) => {
      try {
        const data = await hfGet<JobListResponse>("/jobs?size=100");
        const job = data.jobs?.find(j => j.id === job_id);
        if (!job) {
          return { content: [{ type: "text" as const, text: `Job ${job_id} not found in recent 100 jobs.` }] };
        }
        return { content: [{ type: "text" as const, text: formatJobResult(job) }] };
      } catch (err) {
        return { content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }] };
      }
    }
  );

  server.tool(
    "higgsfield_cancel_job",
    "Cancel a running Higgsfield generation job.",
    {
      job_id: z.string().describe("Job ID to cancel"),
    },
    async ({ job_id }) => {
      try {
        await hfDelete(`/jobs/${job_id}`);
        return { content: [{ type: "text" as const, text: `Job ${job_id} cancelled.` }] };
      } catch (err) {
        return { content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }] };
      }
    }
  );

  server.tool(
    "higgsfield_wait_for_job",
    "Wait for one or more Higgsfield jobs to complete and return result URLs. Polls every 3s. Pass multiple job_ids for batch results.",
    {
      job_id: z.string().optional().describe("Single job ID (use job_ids for batch)"),
      job_ids: z.array(z.string()).optional().describe("Multiple job IDs for batch (e.g. from generate_image with batch_size > 1)"),
      timeout_seconds: z
        .number()
        .int()
        .min(10)
        .max(600)
        .optional()
        .default(300)
        .describe("Max wait time in seconds (default 300)"),
    },
    async ({ job_id, job_ids, timeout_seconds }) => {
      try {
        const ids = job_ids?.length ? job_ids : job_id ? [job_id] : [];
        if (!ids.length) {
          return { content: [{ type: "text" as const, text: "Error: provide job_id or job_ids" }] };
        }
        if (ids.length === 1) {
          const result = await pollJobRest(ids[0], timeout_seconds ?? 300);
          return { content: [{ type: "text" as const, text: result }] };
        }
        // Batch: poll all jobs concurrently
        const results = await Promise.all(ids.map(id => pollJobRest(id, timeout_seconds ?? 300)));
        return {
          content: [{ type: "text" as const, text: results.join("\n\n---\n\n") }],
        };
      } catch (err) {
        return {
          content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }],
        };
      }
    }
  );
}

async function pollJobRest(jobId: string, timeoutSeconds: number): Promise<string> {
  const deadline = Date.now() + timeoutSeconds * 1000;
  let lastStatus = "pending";
  let authFailures = 0;

  while (Date.now() < deadline) {
    let data: JobListResponse;
    try {
      data = await hfGet<JobListResponse>("/jobs?size=100");
      authFailures = 0;
    } catch (err) {
      const msg = (err as Error).message;
      if (msg.includes("Token expired") || msg.includes("401")) {
        authFailures += 1;
        if (authFailures >= 3) {
          return `Auth error during polling (last status: ${lastStatus}). Credentials may have expired (~7 days). Run higgsfield_refresh_credentials with fresh browser cookies, then retry higgsfield_wait_for_job(job_id: "${jobId}")`;
        }
        await new Promise((r) => setTimeout(r, 2_000));
        continue;
      }
      throw err;
    }
    const job = data.jobs?.find((j) => j.id === jobId);

    if (job) {
      lastStatus = job.status;

      if (job.status === "completed" || job.status === "failed" || job.status === "nsfw") {
        return formatJobResult(job);
      }
    }

    // Wait 3s before next poll
    await new Promise((r) => setTimeout(r, 3000));
  }

  return `Timeout after ${timeoutSeconds}s. Last known status: ${lastStatus}.\nTry calling higgsfield_wait_for_job again with job_id: ${jobId}`;
}

function formatJobResult(job: JobListResponse["jobs"][number]): string {
  const lines: string[] = [];
  lines.push(`Job: ${job.id}`);
  lines.push(`Status: ${job.status}`);

  if (job.status === "completed" && job.results) {
    lines.push(`Results:`);
    const r = job.results;
    const urls: string[] = [];
    if (Array.isArray(r)) {
      for (const item of r) {
        if (item.url) { lines.push(`  ${item.type ?? "file"}: ${item.url}`); urls.push(item.url); }
      }
    } else {
      for (const [key, val] of Object.entries(r)) {
        if (val?.url) { lines.push(`  ${key}: ${val.url}`); urls.push(val.url); }
      }
    }

    // Track completed generation in gallery
    const ctx = jobContextMap.get(job.id);
    if (ctx && urls.length > 0) {
      trackGeneration({
        type: "video",
        tool: `higgsfield/${ctx.model}`,
        filePath: urls[0],
        prompt: ctx.prompt,
        sourceImages: ctx.sourceImage ? [ctx.sourceImage] : undefined,
        aspectRatio: ctx.aspectRatio,
        model: ctx.model,
      }).catch(() => {});
      jobContextMap.delete(job.id);
    }
    // Also check image job context (from image.ts)
    if (!ctx) {
      const imgCtx = getImgJobContext(job.id);
      if (imgCtx && urls.length > 0) {
        trackGeneration({
          type: "image",
          tool: `higgsfield/${imgCtx.model}`,
          filePath: urls[0],
          prompt: imgCtx.prompt,
          sourceImages: imgCtx.sourceImages,
          aspectRatio: imgCtx.aspectRatio,
          model: imgCtx.model,
        }).catch(() => {});
      }
    }
  } else if (job.status === "failed") {
    lines.push(`  Generation failed.`);
  } else if (job.status === "nsfw") {
    lines.push(`  Content blocked (NSFW).`);
  }

  return lines.join("\n");
}
