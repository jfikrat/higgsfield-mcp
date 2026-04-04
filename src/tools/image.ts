import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { hfPost, uploadMediaFromUrl } from "../api.js";
import {
  IMAGE_MODELS,
  type ImageModelId,
  buildImageParams,
  imageEndpoint,
  validateImageRequest,
} from "../models.js";
import { getBrowserStatus } from "../browser-post.js";
import { trackGeneration } from "../tracker.js";

// Store job context for tracking
interface ImgJobContext {
  prompt: string;
  model: string;
  aspectRatio: string;
  sourceImages?: string[];
}
const imgJobContextMap = new Map<string, ImgJobContext>();

export function getImgJobContext(jobId: string): ImgJobContext | undefined {
  const ctx = imgJobContextMap.get(jobId);
  if (ctx) imgJobContextMap.delete(jobId);
  return ctx;
}

// POST /jobs/{model} response format
interface JobCreateResponse {
  id?: string; // project/workspace id — NOT job_id
  job_sets?: Array<{
    id: string; // job_set_id
    type?: string; // e.g. "nano_banana_2"
    jobs?: Array<{
      id: string; // actual job_id
      status?: string;
      results?: { raw?: { url: string }; min?: { url: string } } | null;
    }>;
  }>;
}

function extractJobs(res: JobCreateResponse): { jobs: Array<{ id: string; status?: string; imageUrl?: string }>; jobSetId?: string } | null {
  const jobSet = res.job_sets?.[0];
  if (!jobSet?.jobs?.length) return null;
  return {
    jobSetId: jobSet.id,
    jobs: jobSet.jobs.map(j => ({
      id: j.id,
      status: j.status,
      imageUrl: j.results?.raw?.url ?? undefined,
    })),
  };
}

const ASPECT_RATIOS = ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "4:5"] as const;

const imageInputSchema = {
  prompt: z.string().describe("Image description prompt"),
  model: z
    .enum(IMAGE_MODELS)
    .optional()
    .default("nano-banana-2")
    .describe("Model: nano-banana-2=Nano Banana 2/latest (default), nano-banana-1=Nano Banana Pro (old), soul-v2=Higgsfield Soul 2.0 stylized, openai-hazel=GPT-Image-1.5"),
  aspect_ratio: z
    .enum(ASPECT_RATIOS)
    .optional()
    .default("1:1")
    .describe("Output aspect ratio"),
  batch_size: z
    .number()
    .int()
    .min(1)
    .max(4)
    .optional()
    .default(1)
    .describe("Number of images to generate (1-4)"),
  enhance_prompt: z
    .boolean()
    .optional()
    .default(true)
    .describe("Auto-enhance the prompt"),
  seed: z
    .number()
    .int()
    .optional()
    .describe("Seed for reproducibility (random if omitted)"),
  quality: z
    .enum(["low", "medium", "high", "4k", "720p", "1080p", "2k"])
    .optional()
    .describe("Model-specific quality. Supported: soul-v2 => 720p/1080p/2k, openai-hazel => low/medium/high/4k"),
  resolution: z
    .enum(["1k", "2k", "4k"])
    .optional()
    .describe("Resolution for nano-banana-2: 1k, 2k (default), 4k"),
  input_image_urls: z
    .array(z.string())
    .min(1)
    .max(16)
    .optional()
    .describe("Reference images for style/content guidance (nano-banana-2 and nano-banana-1, up to 16). Pass LOCAL FILE PATHS (e.g. /home/user/photo.jpg) — they are uploaded automatically. HTTP URLs also accepted but local paths preferred."),
};

export function registerImageTools(server: McpServer): void {
  server.tool(
    "higgsfield_generate_image",
    "Generate images with Higgsfield AI. Returns job_id to track with higgsfield_wait_for_job.",
    imageInputSchema,
    async ({ prompt, model, aspect_ratio, batch_size, enhance_prompt, seed, quality, resolution, input_image_urls }) => {
      try {
        const modelId = (model ?? "nano-banana-2") as ImageModelId;
        const validationErrors = validateImageRequest(modelId, {
          quality,
          resolution,
          input_image_urls,
        });
        if (validationErrors.length) {
          return {
            content: [{ type: "text" as const, text: `Error: ${validationErrors.join("\n")}` }],
          };
        }
        const endpoint = imageEndpoint(modelId);

        // Upload reference images in parallel (nano-banana-2, up to 16)
        const inputImages = input_image_urls?.length
          ? await Promise.all(input_image_urls.map(url => uploadMediaFromUrl(url)))
          : undefined;

        const params = buildImageParams(modelId, {
          prompt,
          aspect_ratio,
          batch_size,
          enhance_prompt,
          seed,
          quality,
          resolution,
          input_images: inputImages,
        });

        // v2 API models use { params, use_unlim } wrapper (no use_watermark)
        const V2_IMAGE_MODELS = new Set(["nano-banana-2", "soul-v2"]);
        const body = V2_IMAGE_MODELS.has(modelId)
          ? { params, use_unlim: false }
          : { params, use_unlim: false, use_watermark: false };

        const res = await hfPost<JobCreateResponse>(endpoint, body);
        const extracted = extractJobs(res);

        if (!extracted) {
          return {
            content: [{ type: "text" as const, text: `Unexpected response: ${JSON.stringify(res)}` }],
          };
        }

        const { jobs, jobSetId } = extracted;
        const isBatch = jobs.length > 1;

        // Store context for all jobs
        const srcPaths = input_image_urls?.filter(u => u.startsWith("/")) || [];
        for (const j of jobs) {
          imgJobContextMap.set(j.id, {
            prompt,
            model: modelId,
            aspectRatio: aspect_ratio ?? "1:1",
            sourceImages: srcPaths.length ? srcPaths : undefined,
          });
        }

        // Already completed (fast models return immediately)
        if (jobs.every(j => j.status === "completed" && j.imageUrl)) {
          const urls = jobs.map((j, i) => `  ${i + 1}: ${j.imageUrl}`).join("\n");
          // Track completed images
          for (const j of jobs) {
            if (j.imageUrl) {
              trackGeneration({
                type: "image",
                tool: `higgsfield/${modelId}`,
                filePath: j.imageUrl,
                prompt,
                sourceImages: srcPaths.length ? srcPaths : undefined,
                aspectRatio: aspect_ratio ?? "1:1",
                model: modelId,
              }).catch(() => {});
            }
            imgJobContextMap.delete(j.id);
          }
          return {
            content: [{ type: "text" as const, text: `Image${isBatch ? "s" : ""} generated!\n${urls}` }],
          };
        }

        const lines = [
          `Image generation started!`,
          `  model:      ${modelId}`,
          `  prompt:     ${prompt.slice(0, 80)}${prompt.length > 80 ? "..." : ""}`,
          `  count:      ${jobs.length}`,
          `  status:     ${jobs[0].status ?? "pending"}`,
          ...(jobSetId ? [`  job_set_id: ${jobSetId}`] : []),
          ``,
          `job_ids:`,
          ...jobs.map(j => `  ${j.id}`),
          ``,
          `Use higgsfield_wait_for_job to get results:`,
          `  job_ids: [${jobs.map(j => `"${j.id}"`).join(", ")}]`,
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
    "higgsfield_check_cost",
    "Check credit cost of an image generation without actually running it (dry run).",
    {
      prompt: z.string().describe("Image prompt"),
      model: z
        .enum(IMAGE_MODELS)
        .optional()
        .default("nano-banana-2")
        .describe("Model to check cost for"),
      aspect_ratio: z.enum(ASPECT_RATIOS).optional().default("1:1"),
      batch_size: z.number().int().min(1).max(4).optional().default(1),
    },
    async ({ prompt, model, aspect_ratio, batch_size }) => {
      try {
        const modelId = (model ?? "nano-banana-2") as ImageModelId;
        const endpoint = `${imageEndpoint(modelId)}?dry_run=True`;
        const params = buildImageParams(modelId, { prompt, aspect_ratio, batch_size });

        const res = await hfPost<Record<string, unknown>>(endpoint, { params, use_unlim: false });

        return {
          content: [{ type: "text" as const, text: `Cost estimate:\n${JSON.stringify(res, null, 2)}` }],
        };
      } catch (err) {
        const msg = (err as Error).message;
        // rate_limit or cost info often comes in error body
        return {
          content: [{ type: "text" as const, text: `Result: ${msg}` }],
        };
      }
    }
  );
}
