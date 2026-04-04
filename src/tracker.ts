import { readFile, writeFile } from "node:fs/promises";

const GALLERY_PATH = `${process.env.HOME}/.gen-ai-gallery.json`;

interface GalleryEntry {
  id: string;
  type: "image" | "video";
  tool: string;
  imagePath: string;
  prompt: string;
  sourceImages?: string[];
  aspectRatio?: string;
  model?: string;
  createdAt: string;
  project?: string;
  starred?: boolean;
}

function inferProject(path: string): string {
  const parts = path.split("/");
  // Try to extract a meaningful project folder name from the path
  for (const marker of ["asset", "projects", "output"]) {
    const idx = parts.indexOf(marker);
    if (idx > 0) return parts[idx - 1];
    if (idx >= 0 && idx + 1 < parts.length) return parts[idx + 1];
  }
  return "unknown";
}

export async function trackGeneration(opts: {
  type: "image" | "video";
  tool: string;
  filePath: string;
  prompt: string;
  sourceImages?: string[];
  aspectRatio?: string;
  model?: string;
}): Promise<void> {
  let entries: GalleryEntry[] = [];
  try {
    const data = await readFile(GALLERY_PATH, "utf-8");
    entries = JSON.parse(data);
  } catch {}

  // Avoid duplicates
  if (entries.some((e) => e.imagePath === opts.filePath)) return;

  entries.push({
    id: crypto.randomUUID(),
    type: opts.type,
    tool: opts.tool,
    imagePath: opts.filePath,
    prompt: opts.prompt,
    sourceImages: opts.sourceImages,
    aspectRatio: opts.aspectRatio,
    model: opts.model,
    createdAt: new Date().toISOString(),
    project: inferProject(opts.filePath),
    starred: false,
  });

  await writeFile(GALLERY_PATH, JSON.stringify(entries, null, 2));
}
