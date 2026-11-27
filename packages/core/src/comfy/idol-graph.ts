/* Idol — Comfy-Org's TripoSplat fine-tune: one still → a 3D Gaussian splat.
 *
 * Mirrors ComfyUI's official 3d_idol_image_to_gaussian_splat template
 * (comfyui-workflow-templates, ComfyUI 0.45 — comfy_extras/nodes_triposplat.py
 * and nodes_gaussian_splat.py), flattened out of its two subgraphs:
 *
 *   LoadImage ─┬─ RemoveBackground(BiRefNet) ─ mask ─┐
 *              └─────────────── image ──────────────── TripoSplatPreprocessImage
 *   DINOv3 + Flux.2 VAE → TripoSplatConditioning → KSampler (dpmpp_2m / simple,
 *   20 steps, cfg 3) → VAEDecodeTripoSplat (Idol decoder) → splat
 *   splat → SplatToFile3D(ply) → SaveGLB        (the deliverable)
 *   splat → SplatToMesh(384)    → SaveGLB        (a mesh the GLB viewer shows)
 *
 * The template's orbit-video branch is left out: it costs a render pass, and
 * an .mp4 in the job's output would be imported as a separate video asset. */

import type { ComfyGraph } from "./client.js";

export interface IdolNames {
  unet: string;
  clipVision: string;
  /** Flux.2 VAE — encodes the conditioning image */
  vae: string;
  /** Idol's splat decoder */
  decoder: string;
  birefnet: string;
}

export interface IdolSpec {
  /** ComfyUI input name of the uploaded still */
  image: string;
  seed: number;
  /** final gaussian count, rounded to x32 */
  numGaussians: number;
  /** cut the backdrop with BiRefNet; false = use the still's own alpha */
  removeBackground: boolean;
  /** SplatToMesh voxel resolution: 384 = the template's (several million
   * triangles); lower is lighter for the viewer */
  meshResolution: number;
}

export const IDOL_DEFAULTS = {
  numGaussians: 262144,
  meshResolution: 384,
  steps: 20,
  cfg: 3,
} as const;

export function idolGraph(spec: IdolSpec, names: IdolNames): ComfyGraph {
  const gaussians = Math.max(32, Math.round(spec.numGaussians / 32) * 32);
  const graph: ComfyGraph = {
    load: { inputs: { image: spec.image }, class_type: "LoadImage" },
    prep: {
      inputs: { image: ["load", 0], mask: ["mask", 0], erode_radius: 1, size: 1024 },
      class_type: "TripoSplatPreprocessImage",
    },
    clipVision: { inputs: { clip_name: names.clipVision }, class_type: "CLIPVisionLoader" },
    vae: { inputs: { vae_name: names.vae }, class_type: "VAELoader" },
    decoder: { inputs: { vae_name: names.decoder }, class_type: "VAELoader" },
    unet: { inputs: { unet_name: names.unet, weight_dtype: "default" }, class_type: "UNETLoader" },
    cond: {
      inputs: { clip_vision: ["clipVision", 0], vae: ["vae", 0], image: ["prep", 0] },
      class_type: "TripoSplatConditioning",
    },
    sampler: {
      inputs: {
        seed: spec.seed,
        steps: IDOL_DEFAULTS.steps,
        cfg: IDOL_DEFAULTS.cfg,
        sampler_name: "dpmpp_2m",
        scheduler: "simple",
        denoise: 1.0,
        model: ["unet", 0],
        positive: ["cond", 0],
        negative: ["cond", 1],
        latent_image: ["cond", 2],
      },
      class_type: "KSampler",
    },
    splat: {
      inputs: {
        samples: ["sampler", 0],
        vae: ["decoder", 0],
        num_gaussians: gaussians,
        seed: spec.seed,
      },
      class_type: "VAEDecodeTripoSplat",
    },
    plyFile: { inputs: { splat: ["splat", 0], format: "ply" }, class_type: "SplatToFile3D" },
    savePly: { inputs: { mesh: ["plyFile", 0], filename_prefix: "aurea/idol_splat" }, class_type: "SaveGLB" },
    mesh: {
      inputs: {
        splat: ["splat", 0],
        resolution: spec.meshResolution,
        kernel: 5,
        smooth: 0,
        level: 0.6,
        min_component: 500,
        min_opacity: 0.02,
        color_sharpen: 2,
      },
      class_type: "SplatToMesh",
    },
    saveMesh: { inputs: { mesh: ["mesh", 0], filename_prefix: "aurea/idol_mesh" }, class_type: "SaveGLB" },
  };
  if (spec.removeBackground) {
    graph.bgModel = {
      inputs: { bg_removal_name: names.birefnet },
      class_type: "LoadBackgroundRemovalModel",
    };
    graph.mask = {
      inputs: { bg_removal_model: ["bgModel", 0], image: ["load", 0] },
      class_type: "RemoveBackground",
    };
  } else {
    // LoadImage's MASK is 1 where the still is transparent; the preprocessor
    // wants the foreground, so flip it (the template does the same)
    graph.mask = { inputs: { mask: ["load", 1] }, class_type: "InvertMask" };
  }
  return graph;
}
