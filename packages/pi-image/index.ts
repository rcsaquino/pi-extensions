import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { agentDir, readOpenRouterKey } from "./src/auth.ts";
import { generateImageBytes } from "./src/client.ts";
import { safeError } from "./src/errors.ts";
import { saveImage } from "./src/files.ts";
import { readReferenceImages, resolveOutputPath, validateImageOptions, validateModel, validatePrompt } from "./src/validate.ts";

export default function piImage(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "generate_image",
    label: "Generate image",
    description: "Generate an image from a text prompt via the OpenRouter Images API (POST /api/v1/images/generations) using OPENROUTER_API_KEY from .env or the stored OpenRouter login. Optional inputPaths reference existing workspace images for image-to-image. Saves a verified PNG/JPEG under the Pi working directory (default artifacts/) and returns the saved path plus metadata only, never image bytes. When the user asks for an image, call this tool and report the saved file path. Generation may spend OpenRouter credits.",
    parameters: Type.Object({
      prompt: Type.String({ minLength: 1, maxLength: 4000, description: "Text description of the desired image" }),
      model: Type.Optional(Type.String({ minLength: 1, maxLength: 128, description: "OpenRouter image model id; defaults to PI_IMAGE_MODEL and is required when that is unset" })),
      inputPaths: Type.Optional(Type.Array(Type.String({ minLength: 1 }), { maxItems: 3, description: "Workspace-relative reference images (max 3, 20 MB each, 32 MB total) for image-to-image" })),
      size: Type.Optional(Type.String({ description: "Output size like 1024x1024, a tier (512, 768, 1K, 1.5K, 2K, 2.5K, 3.5K, 4K, 8K), or auto" })),
      aspectRatio: Type.Optional(Type.String({ description: "Aspect ratio like 1:1, 16:9, or 9:16, or auto; cannot be combined with an explicit WIDTHxHEIGHT size" })),
      outputPath: Type.Optional(Type.String({ minLength: 1, description: "Workspace-relative output file or directory; defaults to artifacts/. An existing file is refused unless overwrite is true." })),
      overwrite: Type.Optional(Type.Boolean({ description: "Replace an existing output file atomically. Defaults to false." })),
    }, { additionalProperties: false }),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    async execute(_id, params, signal, _onUpdate, ctx) {
      try {
        const prompt = validatePrompt(params.prompt);
        const model = validateModel(params.model);
        const { size, aspectRatio } = validateImageOptions(params.size, params.aspectRatio);
        const cwd = ctx.cwd;
        const references = await readReferenceImages(cwd, params.inputPaths);
        const output = await resolveOutputPath(cwd, params.outputPath);
        const key = await readOpenRouterKey(agentDir(), cwd);
        const generated = await generateImageBytes({ key, model, prompt, size, aspectRatio, references, signal });
        const saved = await saveImage(output.directory, generated.data, prompt, output.filename, { root: output.root, overwrite: params.overwrite === true });
        const summary = { path: saved.path, bytes: saved.bytes, mime: saved.mime, model, ...(size ? { size } : {}), ...(aspectRatio ? { aspectRatio } : {}), references: references.length };
        return { content: [{ type: "text", text: JSON.stringify(summary) }], details: summary };
      } catch (error) {
        throw new Error(safeError(error));
      }
    },
  });
}
