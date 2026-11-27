/* Idol adapter — a concept still becomes a 3D Gaussian splat in the managed
 * ComfyUI (see comfy/idol-graph.ts for the graph and its provenance).
 *
 * Two files come back and both land in the project's model3d shelf:
 *   final.glb  — SplatToMesh's conversion, the primary: it is what the lab's
 *                GLB viewer can show and what a DCC tool opens directly
 *   splat.ply  — the splat itself (full spherical harmonics), the deliverable
 *                for splat viewers / game engines
 * NTFS lists them alphabetically, so importJobOutput takes final.glb as the
 * primary. Measured cost on a 4090 per the model card: ~19 s; ~7 GB VRAM. */

import fs from "node:fs";
import path from "node:path";
import type { Job } from "@aurea/shared";
import type { SettingsStore } from "../settings.js";
import type { ComfyService } from "../comfy/service.js";
import type { ModelManager } from "../models/manager.js";
import { ComfyClient } from "../comfy/client.js";
import { IDOL_DEFAULTS, idolGraph, type IdolNames } from "../comfy/idol-graph.js";
import { jobRunDir } from "./proc.js";
import type { JobResources } from "../scheduler.js";
import type { AdapterProgress, AdapterRun, EngineAdapter } from "./types.js";

export const IDOL_MODEL_ID = "idol";

const NODE_STAGE: Record<string, string> = {
  RemoveBackground: "Removing background",
  TripoSplatPreprocessImage: "Preparing the still",
  UNETLoader: "Loading models",
  CLIPVisionLoader: "Loading models",
  TripoSplatConditioning: "Encoding the still",
  KSampler: "Sampling the splat",
  VAEDecodeTripoSplat: "Decoding gaussians",
  SplatToMesh: "Meshing",
  SaveGLB: "Saving",
};

export class IdolAdapter implements EngineAdapter {
  id = "idol";

  constructor(
    private settings: SettingsStore,
    private comfy: ComfyService,
    private models: ModelManager,
  ) {}

  canRun(job: Job): boolean {
    return job.payload?.type === "model3d" && job.payload.engine === "idol";
  }

  resources(): JobResources {
    return { klass: "gpu", engineId: "comfy", vramGb: 8 };
  }

  start(job: Job, report: (p: AdapterProgress) => void): AdapterRun {
    const ctrl = new AbortController();
    const done = (async () => {
      const payload = job.payload;
      if (payload?.type !== "model3d") throw new Error("not a model3d job");
      if (this.settings.get().engines.comfyMode === "managed" && !this.models.ready(IDOL_MODEL_ID)) {
        throw new Error("Idol is not installed — download it under Settings → Models");
      }
      const dataRoot = this.settings.get().storage.dataRoot;
      const image = path.resolve(dataRoot, payload.source);
      if (!fs.existsSync(image)) throw new Error(`concept image not found: ${payload.source}`);
      const outDir = path.join(jobRunDir(job.id), "out");
      fs.mkdirSync(outDir, { recursive: true });

      report({ progress: 1, stage: "Starting engine" });
      return this.comfy.run(async (url) => {
        const client = new ComfyClient(url);
        report({ progress: 3, stage: "Uploading the still" });
        const input = await client.uploadInput(
          `aurea-3d-${path.basename(image)}`,
          fs.readFileSync(image),
        );
        const graph = idolGraph(
          {
            image: input,
            seed: payload.seed ?? Math.floor(Math.random() * 1_000_000_000),
            numGaussians: payload.numGaussians ?? IDOL_DEFAULTS.numGaussians,
            removeBackground: payload.removeBackground ?? true,
            meshResolution: IDOL_DEFAULTS.meshResolution,
          },
          this.names(),
        );
        const files = await client.run(graph, {
          signal: ctrl.signal,
          timeoutMs: 20 * 60_000,
          onNode: (classType) => {
            const stage = NODE_STAGE[classType];
            if (stage) report({ stage });
          },
          onProgress: (value, max) => {
            report({ progress: 10 + 70 * (max > 0 ? value / max : 0) });
          },
        });
        const glb = files.find((f) => f.filename.toLowerCase().endsWith(".glb"));
        const ply = files.find((f) => f.filename.toLowerCase().endsWith(".ply"));
        if (!glb && !ply) throw new Error("Idol finished without a splat or mesh");
        if (ply) fs.writeFileSync(path.join(outDir, "splat.ply"), ply.data);
        if (glb) fs.writeFileSync(path.join(outDir, "final.glb"), glb.data);
        report({ progress: 98, stage: "Done" });
        return {
          output: outDir,
          meta: {
            engine: "idol",
            source: payload.source,
            ...(payload.name ? { title: payload.name } : {}),
            license: "Apache 2.0 (Comfy-Org/Idol, a TripoSplat fine-tune)",
          },
        };
      });
    })();
    return { done, cancel: () => ctrl.abort() };
  }

  /** managed copy: "<id>/<category>/<file>"; linked/external: the bare name */
  private names(): IdolNames {
    const name = (category: string, file: string) =>
      this.models.managedCopy(IDOL_MODEL_ID) ? path.join(IDOL_MODEL_ID, category, file) : file;
    return {
      unet: name("diffusion_models", "idol_fp16.safetensors"),
      clipVision: name("clip_vision", "dino_v3_vit_h_bf16.safetensors"),
      vae: name("vae", "flux2-vae.safetensors"),
      decoder: name("vae", "idol_decoder_fp16.safetensors"),
      birefnet: name("background_removal", "birefnet.safetensors"),
    };
  }
}
