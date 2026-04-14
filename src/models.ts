// ─── Image Models ────────────────────────────────────────────────────────────

export type ImageModelId =
  | "nano-banana-2"
  | "nano-banana-1"
  | "soul-v2"
  | "openai-hazel";

export const IMAGE_MODELS = ["nano-banana-2", "nano-banana-1", "soul-v2", "openai-hazel"] as const;

export interface ImageParams {
  prompt: string;
  aspect_ratio?: string;
  width?: number;
  height?: number;
  batch_size?: number;
  enhance_prompt?: boolean;
  seed?: number;
  quality?: string;
  resolution?: string; // "1k" | "2k" | "4k" — nano-banana-2
  input_images?: Array<{ id: string; url: string }>; // uploaded reference images (up to 16, nano-banana-2)
}

export interface ModelCapability {
  id: string;
  category: "image" | "video";
  label: string;
  endpoint: string;
  supports: string[];
  constraints?: string[];
}

const IMAGE_MODEL_ENDPOINTS: Record<ImageModelId, string> = {
  "nano-banana-2": "/jobs/v2/nano_banana_flash",
  "nano-banana-1": "/jobs/nano-banana-2",
  "soul-v2": "/jobs/v2/text2image_soul_v2",
  "openai-hazel": "/jobs/openai-hazel",
};

const IMAGE_MODEL_CAPABILITIES: Record<ImageModelId, ModelCapability> = {
  "nano-banana-2": {
    id: "nano-banana-2",
    category: "image",
    label: "Nano Banana 2",
    endpoint: IMAGE_MODEL_ENDPOINTS["nano-banana-2"],
    supports: ["prompt", "aspect_ratio", "batch_size", "enhance_prompt", "seed", "resolution", "input_image_urls"],
    constraints: [
      "resolution: 1k | 2k | 4k",
      "input_image_urls: up to 16 references",
    ],
  },
  "nano-banana-1": {
    id: "nano-banana-1",
    category: "image",
    label: "Nano Banana 1",
    endpoint: IMAGE_MODEL_ENDPOINTS["nano-banana-1"],
    supports: ["prompt", "aspect_ratio", "batch_size", "enhance_prompt", "seed", "resolution", "input_image_urls"],
    constraints: [
      "resolution: 1k | 2k | 4k",
      "input_image_urls: up to 16 references",
    ],
  },
  "soul-v2": {
    id: "soul-v2",
    category: "image",
    label: "Soul v2",
    endpoint: IMAGE_MODEL_ENDPOINTS["soul-v2"],
    supports: ["prompt", "aspect_ratio", "batch_size", "enhance_prompt", "seed", "quality"],
    constraints: ["quality: 720p | 1080p | 2k"],
  },
  "openai-hazel": {
    id: "openai-hazel",
    category: "image",
    label: "OpenAI Hazel",
    endpoint: IMAGE_MODEL_ENDPOINTS["openai-hazel"],
    supports: ["prompt", "aspect_ratio", "batch_size", "quality"],
    constraints: ["quality: low | medium | high | 4k"],
  },
};

export function imageEndpoint(model: ImageModelId): string {
  return IMAGE_MODEL_ENDPOINTS[model];
}

function joinValues(values: readonly string[]): string {
  return values.map((value) => `'${value}'`).join(", ");
}

export function validateImageRequest(
  model: ImageModelId,
  p: {
    quality?: string;
    resolution?: string;
    input_image_urls?: string[];
  },
): string[] {
  const errors: string[] = [];

  if (p.quality && !["soul-v2", "openai-hazel"].includes(model)) {
    errors.push(`quality is only supported for 'soul-v2' and 'openai-hazel' (model: '${model}')`);
  }

  if (p.resolution && !["nano-banana-2", "nano-banana-1"].includes(model)) {
    errors.push(`resolution is only supported for 'nano-banana-2' and 'nano-banana-1' (model: '${model}')`);
  }

  if (p.input_image_urls?.length && !["nano-banana-2", "nano-banana-1"].includes(model)) {
    errors.push(`input_image_urls are only supported for 'nano-banana-2' and 'nano-banana-1' (model: '${model}')`);
  }

  return errors;
}

export function buildImageParams(model: ImageModelId, p: ImageParams): Record<string, unknown> {
  const aspectRatio = p.aspect_ratio ?? "1:1";
  const [w, h] = resolveWH(aspectRatio, p.width, p.height);

  switch (model) {
    case "nano-banana-2": {
      const refs = (p.input_images ?? []).map(img => ({ ...img, type: "media_input" }));
      return {
        prompt: p.prompt,
        enhance_prompt: p.enhance_prompt ?? true,
        batch_size: p.batch_size ?? 1,
        medias: refs.map(img => ({ role: "image", data: img })),
        width: w,
        height: h,
        seed: p.seed ?? randomSeed(),
        aspect_ratio: aspectRatio,
        resolution: p.resolution ?? "2k",
      };
    }

    case "nano-banana-1": {
      const refs = (p.input_images ?? []).map(img => ({ ...img, type: "media_input" }));
      return {
        multi_ref: refs.length > 1,
        prompt: p.prompt,
        enhance_prompt: p.enhance_prompt ?? true,
        batch_size: p.batch_size ?? 1,
        input_images: refs,
        width: w,
        height: h,
        seed: p.seed ?? randomSeed(),
        aspect_ratio: aspectRatio,
        resolution: p.resolution ?? "1k",
        use_unlim: false,
      };
    }

    case "soul-v2":
      return {
        model: "soul_v2",
        prompt: p.prompt,
        style_id: "3db34ab5-3439-4317-9e03-08dc30852e69", // General (default)
        style_strength: 1,
        custom_reference_id: null,
        custom_reference_strength: 1,
        aspect_ratio: aspectRatio,
        quality: p.quality ?? "720p",
        enhance_prompt: p.enhance_prompt ?? true,
        width: w,
        height: h,
        batch_size: p.batch_size ?? 1,
        steps: 20,
        seed: p.seed ?? Math.floor(Math.random() * 1_000_000),
        medias: [],
        use_unlim: false,
      };

    case "openai-hazel":
      return {
        model: "openai_hazel",
        prompt: p.prompt,
        input_images: [],
        width: w,
        height: h,
        quality: p.quality ?? "high",
        batch_size: p.batch_size ?? 1,
        aspect_ratio: aspectRatio,
        use_unlim: false,
      };

  }
}

// ─── Video Models ────────────────────────────────────────────────────────────

export type VideoModelId =
  | "kling3"
  | "kling-o3-flf"
  | "kling2-5-turbo"
  | "kling2-6"
  | "kling"
  | "grok"
  | "wan2-6"
  | "wan2-5-video"
  | "seedance1-5"
  | "veo3"
  | "sora2-video"
  | "seedance"
  | "seedance2"
  | "seedance2-fast"
  | "image2video";

export const VIDEO_MODELS = [
  "kling3",
  "kling-o3-flf",
  "kling2-5-turbo",
  "kling2-6",
  "kling",
  "grok",
  "wan2-6",
  "wan2-5-video",
  "seedance1-5",
  "veo3",
  "sora2-video",
  "seedance",
  "seedance2",
  "seedance2-fast",
  "image2video",
] as const;

export interface VideoParams {
  prompt: string;
  aspect_ratio?: string;
  duration?: number;
  input_image?: { id: string; url: string } | null;  // start frame
  end_image?: { id: string; url: string } | null;    // end frame (kling3, kling-o3-flf)
  reference_images?: Array<{ id: string; url: string }>; // multi-ref (seedance2, seedance2-fast) — up to 12
  negative_prompt?: string;
  cfg_scale?: number;
  sound?: boolean;
  motion_id?: string;
  mode?: "std" | "pro"; // kling3 only
  resolution?: "480p" | "720p" | "1080p"; // kling3: 720p/1080p, seedance2: 480p/720p
  use_free_gens?: boolean; // kling3 only — 100 free gens on Ultimate plan
}

const VIDEO_MODEL_ENDPOINTS: Record<VideoModelId, string> = {
  kling3: "/jobs/v2/kling3_0",
  "kling-o3-flf": "/jobs/v2/kling_o3_flf",
  "kling2-5-turbo": "/jobs/kling",
  "kling2-6": "/jobs/kling2-6",
  kling: "/jobs/kling",
  grok: "/jobs/v2/grok_video",
  "wan2-6": "/jobs/v2/wan2_6",
  "wan2-5-video": "/jobs/wan2-5-video",
  "seedance1-5": "/jobs/v2/seedance1_5",
  veo3: "/jobs/veo3",
  "sora2-video": "/jobs/sora2-video",
  seedance: "/jobs/seedance",
  seedance2: "/jobs/v2/seedance_2_0",
  "seedance2-fast": "/jobs/v2/seedance_2_0",
  image2video: "/jobs/image2video",
};

const VIDEO_MODEL_CAPABILITIES: Record<VideoModelId, ModelCapability> = {
  kling3: {
    id: "kling3",
    category: "video",
    label: "Kling 3.0",
    endpoint: VIDEO_MODEL_ENDPOINTS.kling3,
    supports: ["prompt", "aspect_ratio", "duration", "sound", "input_image_url", "end_image_url", "mode", "resolution", "use_free_gens"],
    constraints: ["resolution: 720p | 1080p", "mode: std | pro"],
  },
  "kling-o3-flf": {
    id: "kling-o3-flf",
    category: "video",
    label: "Kling 3.0 Omni FLF",
    endpoint: VIDEO_MODEL_ENDPOINTS["kling-o3-flf"],
    supports: ["prompt", "aspect_ratio", "duration", "sound", "input_image_url", "end_image_url", "mode"],
    constraints: ["mode: std | pro"],
  },
  "kling2-5-turbo": {
    id: "kling2-5-turbo",
    category: "video",
    label: "Kling 2.5 Turbo",
    endpoint: VIDEO_MODEL_ENDPOINTS["kling2-5-turbo"],
    supports: ["prompt", "aspect_ratio", "duration", "sound", "input_image_url", "negative_prompt", "cfg_scale"],
  },
  "kling2-6": {
    id: "kling2-6",
    category: "video",
    label: "Kling 2.6",
    endpoint: VIDEO_MODEL_ENDPOINTS["kling2-6"],
    supports: ["prompt", "aspect_ratio", "duration", "sound", "input_image_url", "negative_prompt", "cfg_scale"],
  },
  kling: {
    id: "kling",
    category: "video",
    label: "Kling 2.1",
    endpoint: VIDEO_MODEL_ENDPOINTS.kling,
    supports: ["prompt", "aspect_ratio", "duration", "sound", "input_image_url", "negative_prompt", "cfg_scale"],
  },
  grok: {
    id: "grok",
    category: "video",
    label: "Grok Video",
    endpoint: VIDEO_MODEL_ENDPOINTS.grok,
    supports: ["prompt", "aspect_ratio", "duration", "sound", "input_image_url"],
  },
  "wan2-6": {
    id: "wan2-6",
    category: "video",
    label: "Wan 2.6",
    endpoint: VIDEO_MODEL_ENDPOINTS["wan2-6"],
    supports: ["prompt", "aspect_ratio", "duration", "input_image_url"],
  },
  "wan2-5-video": {
    id: "wan2-5-video",
    category: "video",
    label: "Wan 2.5",
    endpoint: VIDEO_MODEL_ENDPOINTS["wan2-5-video"],
    supports: ["prompt", "aspect_ratio", "duration", "input_image_url"],
    constraints: ["aspect_ratio: 16:9 | 9:16"],
  },
  "seedance1-5": {
    id: "seedance1-5",
    category: "video",
    label: "Seedance 1.5",
    endpoint: VIDEO_MODEL_ENDPOINTS["seedance1-5"],
    supports: ["prompt", "aspect_ratio", "input_image_url"],
  },
  veo3: {
    id: "veo3",
    category: "video",
    label: "Veo 3",
    endpoint: VIDEO_MODEL_ENDPOINTS.veo3,
    supports: ["prompt", "aspect_ratio", "input_image_url"],
  },
  "sora2-video": {
    id: "sora2-video",
    category: "video",
    label: "Sora 2",
    endpoint: VIDEO_MODEL_ENDPOINTS["sora2-video"],
    supports: ["prompt", "aspect_ratio", "duration"],
    constraints: ["duration: 4 | 8 | 12", "input_image_url not supported"],
  },
  seedance: {
    id: "seedance",
    category: "video",
    label: "Seedance Pro",
    endpoint: VIDEO_MODEL_ENDPOINTS.seedance,
    supports: ["prompt", "aspect_ratio", "input_image_url"],
  },
  seedance2: {
    id: "seedance2",
    category: "video",
    label: "Seedance 2.0",
    endpoint: VIDEO_MODEL_ENDPOINTS.seedance2,
    supports: ["prompt", "aspect_ratio", "duration", "resolution", "sound", "input_image_url", "input_image_urls", "mode"],
    constraints: ["resolution: 480p | 720p", "mode: std", "input_image_urls: up to 12 references (multi-ref cinematic)"],
  },
  "seedance2-fast": {
    id: "seedance2-fast",
    category: "video",
    label: "Seedance 2.0 Fast",
    endpoint: VIDEO_MODEL_ENDPOINTS["seedance2-fast"],
    supports: ["prompt", "aspect_ratio", "duration", "resolution", "sound", "input_image_url", "input_image_urls", "mode"],
    constraints: ["resolution: 480p | 720p", "mode: std", "input_image_urls: up to 12 references", "faster generation, lower quality"],
  },
  image2video: {
    id: "image2video",
    category: "video",
    label: "Image2Video",
    endpoint: VIDEO_MODEL_ENDPOINTS.image2video,
    supports: ["prompt", "aspect_ratio", "duration", "input_image_url"],
    constraints: ["input_image_url required"],
  },
};

export function videoEndpoint(model: VideoModelId): string {
  return VIDEO_MODEL_ENDPOINTS[model];
}

export function validateVideoRequest(
  model: VideoModelId,
  p: {
    aspect_ratio?: string;
    duration?: number;
    input_image_url?: string;
    input_image_urls?: string[];
    end_image_url?: string;
    negative_prompt?: string;
    cfg_scale?: number;
    mode?: "std" | "pro";
    resolution?: "480p" | "720p" | "1080p";
    use_free_gens?: boolean;
  },
): string[] {
  const errors: string[] = [];

  if (model === "wan2-5-video" && p.aspect_ratio && !["16:9", "9:16"].includes(p.aspect_ratio)) {
    errors.push(`aspect_ratio for 'wan2-5-video' must be one of ${joinValues(["16:9", "9:16"])}`);
  }

  if (p.end_image_url && !["kling3", "kling-o3-flf"].includes(model)) {
    errors.push(`end_image_url is only supported for 'kling3' and 'kling-o3-flf' (model: '${model}')`);
  }

  if (p.mode && !["kling3", "kling-o3-flf", "seedance2", "seedance2-fast"].includes(model)) {
    errors.push(`mode is only supported for 'kling3', 'kling-o3-flf', 'seedance2', and 'seedance2-fast' (model: '${model}')`);
  }

  if (p.mode === "pro" && ["seedance2", "seedance2-fast"].includes(model)) {
    errors.push(`mode for '${model}' must be 'std'`);
  }

  if (p.resolution) {
    if (model === "kling3" && !["720p", "1080p"].includes(p.resolution)) {
      errors.push(`resolution for 'kling3' must be one of ${joinValues(["720p", "1080p"])}`);
    } else if (["seedance2", "seedance2-fast"].includes(model) && !["480p", "720p"].includes(p.resolution)) {
      errors.push(`resolution for '${model}' must be one of ${joinValues(["480p", "720p"])}`);
    } else if (!["kling3", "seedance2", "seedance2-fast"].includes(model)) {
      errors.push(`resolution is only supported for 'kling3', 'seedance2', and 'seedance2-fast' (model: '${model}')`);
    }
  }

  if (p.use_free_gens && model !== "kling3") {
    errors.push(`use_free_gens is only supported for 'kling3' (model: '${model}')`);
  }

  if (p.cfg_scale !== undefined && !["kling2-5-turbo", "kling2-6", "kling"].includes(model)) {
    errors.push(`cfg_scale is only supported for 'kling2-5-turbo', 'kling2-6', and 'kling' (model: '${model}')`);
  }

  if (p.negative_prompt && !["kling2-5-turbo", "kling2-6", "kling"].includes(model)) {
    errors.push(`negative_prompt is only supported for 'kling2-5-turbo', 'kling2-6', and 'kling' (model: '${model}')`);
  }

  if (model === "image2video" && !p.input_image_url) {
    errors.push(`input_image_url is required for 'image2video'`);
  }

  if (p.input_image_url && model === "sora2-video") {
    errors.push(`input_image_url is not supported for 'sora2-video'`);
  }

  if (p.duration !== undefined && model === "sora2-video" && ![4, 8, 12].includes(p.duration)) {
    errors.push(`duration for 'sora2-video' must be one of ${joinValues(["4", "8", "12"])}`);
  }

  if (p.input_image_urls?.length && !["seedance2", "seedance2-fast"].includes(model)) {
    errors.push(`input_image_urls (multi-ref) is only supported for 'seedance2' and 'seedance2-fast' (model: '${model}')`);
  }

  if (p.input_image_urls && p.input_image_urls.length > 12) {
    errors.push(`input_image_urls supports up to 12 references (got ${p.input_image_urls.length})`);
  }

  const seedance2ImageCount = (p.input_image_url ? 1 : 0) + (p.input_image_urls?.length ?? 0);
  if (["seedance2", "seedance2-fast"].includes(model) && seedance2ImageCount > 12) {
    errors.push(`seedance2 supports up to 12 total reference images (got ${seedance2ImageCount})`);
  }

  return errors;
}

export function listModelCapabilities(category: "image" | "video" | "all" = "all"): ModelCapability[] {
  const imageModels = Object.values(IMAGE_MODEL_CAPABILITIES);
  const videoModels = Object.values(VIDEO_MODEL_CAPABILITIES);

  if (category === "image") return imageModels;
  if (category === "video") return videoModels;
  return [...imageModels, ...videoModels];
}

export function buildVideoParams(model: VideoModelId, p: VideoParams): Record<string, unknown> {
  const aspectRatio = p.aspect_ratio ?? "16:9";

  const [w, h] = resolveWH(aspectRatio);

  switch (model) {
    case "kling3": {
      // v2 API — different param shape, outer wrapper handled in video.ts
      const is1080p = p.resolution === "1080p";
      const k3w = is1080p ? (aspectRatio === "9:16" ? 1080 : aspectRatio === "1:1" ? 1080 : 1920) : w;
      const k3h = is1080p ? (aspectRatio === "9:16" ? 1920 : aspectRatio === "1:1" ? 1080 : 1080) : h;
      return {
        prompt: p.prompt,
        mode: p.mode ?? "std",
        duration: p.duration ?? 5,
        aspect_ratio: aspectRatio,
        width: k3w,
        height: k3h,
        sound: (p.sound ?? true) ? "on" : "off",
        medias: [
          ...(p.input_image ? [{ role: "start_image", data: { ...p.input_image, type: "media_input" } }] : []),
          ...(p.end_image ? [{ role: "end_image", data: { ...p.end_image, type: "media_input" } }] : []),
        ],
        kling_element_ids: [],
        enhance_prompt: true,
        multi_shots: false,
        multi_shot_mode: "auto",
        multi_prompt: [],
      };
    }

    case "kling-o3-flf":
      // Kling 3.0 Omni — First/Last Frame, v2 API
      return {
        prompt: p.prompt,
        mode: p.mode ?? "std",
        duration: p.duration ?? 5,
        aspect_ratio: aspectRatio,
        width: w,
        height: h,
        sound: (p.sound ?? true) ? "on" : "off",
        medias: [
          ...(p.input_image ? [{ role: "start_image", data: { ...p.input_image, type: "media_input" } }] : []),
          ...(p.end_image ? [{ role: "end_image", data: { ...p.end_image, type: "media_input" } }] : []),
        ],
        kling_element_ids: [],
        enhance_prompt: true,
        multi_shots: false,
        multi_shot_mode: "auto",
        multi_prompt: [],
      };

    case "grok":
      // Grok Video (xAI), v2 API
      return {
        prompt: p.prompt,
        duration: p.duration ?? 5,
        aspect_ratio: aspectRatio,
        width: w,
        height: h,
        sound: (p.sound ?? true) ? "on" : "off",
        medias: p.input_image ? [{ role: "start_image", data: { ...p.input_image, type: "media_input" } }] : [],
        enhance_prompt: true,
      };

    case "wan2-6":
      // Wan 2.6, v2 API
      return {
        prompt: p.prompt,
        duration: p.duration ?? 5,
        aspect_ratio: aspectRatio,
        width: w,
        height: h,
        resolution: "720p",
        medias: p.input_image ? [{ role: "start_image", data: { ...p.input_image, type: "media_input" } }] : [],
      };

    case "seedance1-5":
      // Seedance 1.5, v2 API
      return {
        prompt: p.prompt,
        aspect_ratio: aspectRatio,
        width: w,
        height: h,
        medias: p.input_image ? [{ role: "start_image", data: { ...p.input_image, type: "media_input" } }] : [],
      };

    case "kling2-5-turbo":
      return {
        model: "kling-v2-5-turbo",
        prompt: p.prompt,
        duration: p.duration ?? 5,
        aspect_ratio: aspectRatio,
        width: w,
        height: h,
        cfg_scale: p.cfg_scale ?? 0.5,
        sound: p.sound ?? true,
        negative_prompt: p.negative_prompt ?? "",
        use_unlim: true,
        motion_id: null,
        ...(p.input_image ? { input_image: { ...p.input_image, type: "media_input" } } : {}),
      };

    case "kling2-6":
      return {
        model: "kling_v2_6_master",
        prompt: p.prompt,
        duration: p.duration ?? 5,
        aspect_ratio: aspectRatio,
        width: w,
        height: h,
        cfg_scale: p.cfg_scale ?? 0.5,
        sound: p.sound ?? true,
        negative_prompt: p.negative_prompt ?? "",
        use_unlim: false,
        motion_id: null,
        ...(p.input_image ? { input_image: { ...p.input_image, type: "media_input" } } : {}),
      };

    case "kling":
      return {
        model: "kling-v2-1",
        prompt: p.prompt,
        duration: p.duration ?? 5,
        aspect_ratio: aspectRatio,
        width: w,
        height: h,
        cfg_scale: p.cfg_scale ?? 0.5,
        sound: p.sound ?? true,
        negative_prompt: p.negative_prompt ?? "",
        use_unlim: false,
        motion_id: null,
        ...(p.input_image ? { input_image: { ...p.input_image, type: "media_input" } } : {}),
      };

    case "wan2-5-video":
      return {
        prompt: p.prompt,
        duration: p.duration ?? 5,
        aspect_ratio: aspectRatio,
        width: w,
        height: h,
        resolution: "720p",
        use_unlim: false,
        ...(p.input_image ? { input_image: { ...p.input_image, type: "media_input" } } : {}),
      };

    case "veo3":
      return {
        model: "veo-3-fast",
        prompt: p.prompt,
        aspect_ratio: aspectRatio,
        width: w,
        height: h,
        enhance_prompt: true,
        seed: Math.floor(Math.random() * 1_000_000),
        use_unlim: false,
        ...(p.input_image ? { input_image: { ...p.input_image, type: "media_input" } } : {}),
      };

    case "sora2-video": {
      const soraDuration = [4, 8, 12].includes(p.duration ?? 0) ? p.duration! : 8;
      return {
        model: "sora-2",
        prompt: p.prompt,
        aspect_ratio: aspectRatio,
        width: w,
        height: h,
        duration: soraDuration,
        resolution: "720p",
        use_unlim: false,
      };
    }

    case "seedance":
      return {
        model: "seedance_pro",
        prompt: p.prompt,
        aspect_ratio: aspectRatio,
        width: w,
        height: h,
        use_unlim: false,
        ...(p.input_image ? { input_image: { ...p.input_image, type: "media_input" } } : {}),
      };

    case "seedance2":
    case "seedance2-fast": {
      const refs = p.reference_images ?? [];
      const medias = [
        ...(p.input_image ? [{ role: "image", data: { ...p.input_image, type: "media_input" } }] : []),
        ...refs.map(ref => ({ role: "image", data: { ...ref, type: "media_input" } })),
      ];
      return {
        model: model === "seedance2-fast" ? "seedance_2_0_fast" : "seedance_2_0",
        prompt: p.prompt,
        aspect_ratio: aspectRatio,
        width: w,
        height: h,
        duration: p.duration ?? 8,
        resolution: p.resolution ?? "720p",
        mode: p.mode ?? "std",
        genre: "auto",
        generate_audio: p.sound ?? true,
        medias,
        multi_shots: false,
        multi_shot_mode: "custom",
        multi_prompt: [],
        speedramp: "auto",
        reference_elements: [],
        prompt_language: "en",
      };
    }

    case "image2video":
      return {
        prompt: p.prompt,
        aspect_ratio: aspectRatio,
        width: w,
        height: h,
        seed: Math.floor(Math.random() * 1_000_000),
        frames: (p.duration ?? 5) >= 5 ? 81 : 49,
        motion_id: p.motion_id ?? "5eb82f94-2b98-4e4a-ab4b-ee6c872fb2c7", // FPV Drone default
        use_unlim: false,
        ...(p.input_image ? { input_image: { ...p.input_image, type: "media_input" } } : {}),
      };
  }
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function randomSeed(): number {
  return Math.floor(Math.random() * 2_147_483_647);
}

function resolveWH(
  aspectRatio: string,
  w?: number,
  h?: number
): [number, number] {
  if (w && h) return [w, h];

  const ASPECT_MAP: Record<string, [number, number]> = {
    "1:1": [1024, 1024],
    "16:9": [1344, 768],
    "9:16": [768, 1344],
    "4:3": [1152, 864],
    "3:4": [864, 1152],
    "3:2": [1216, 832],
    "2:3": [832, 1216],
    "4:5": [1080, 1350],
  };

  return ASPECT_MAP[aspectRatio] ?? [1024, 1024];
}
