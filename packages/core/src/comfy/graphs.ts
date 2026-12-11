/* Image graph templates — TS builders mirroring the proven videofast
 * workflows (images/workflows/*.json), parameterized on the loader names the
 * caller resolved.
 *
 * Graphs deliberately know nothing about where a weight came from. Resolving
 * "<model-id>/<category>/<file>" (a copy the model manager downloaded) versus
 * a bare conventional filename (a linked root, or an external ComfyUI) is
 * ModelManager.comfyNames()'s job — it is a property of the file, not of the
 * engine mode, ever since linked roots let a managed engine read a
 * conventionally named file.
 *
 * z-image uses core nodes only, so it's the managed default. krea2 and
 * qwen-edit need the GGUF loader custom node — the managed runtime installs it
 * as the "gguf" component (CUSTOM_NODES in runtime.ts). */

import type { ComfyGraph } from "./client.js";

export interface ImageGraphSpec {
  prompt: string;
  width: number;
  height: number;
  seed: number;
  /** sampler overrides; absent → the per-model proven defaults below */
  steps?: number;
  cfg?: number;
}

/** The three loader slots every image graph fills. Resolved per model by
 * ModelManager.comfyNames() — a managed copy addresses itself as
 * "<model-id>/<category>/<file>", a linked or external one by bare filename. */
export interface ModelNames {
  unet: string;
  clip: string;
  vae: string;
}

/** Non-diffusion 4× enlargement: load the ESRGAN weights, run the staged
 * input through them, save. Core nodes only, so it works on any ComfyUI. */
export function esrganUpscaleGraph(sourceName: string, modelName: string): ComfyGraph {
  return {
    source: { inputs: { image: sourceName }, class_type: "LoadImage" },
    upscaler: { inputs: { model_name: modelName }, class_type: "UpscaleModelLoader" },
    upscale: {
      inputs: { upscale_model: ["upscaler", 0], image: ["source", 0] },
      class_type: "ImageUpscaleWithModel",
    },
    save: {
      inputs: { filename_prefix: "aurea", images: ["upscale", 0] },
      class_type: "SaveImage",
    },
  };
}

/** mirrors videofast images/workflows/z-image-turbo.json (core nodes only) */
export function zImageGraph(spec: ImageGraphSpec, names: ModelNames): ComfyGraph {
  return {
    unet: { inputs: { unet_name: names.unet, weight_dtype: "default" }, class_type: "UNETLoader" },
    clip: {
      inputs: { clip_name: names.clip, type: "lumina2", device: "default" },
      class_type: "CLIPLoader",
    },
    vae: { inputs: { vae_name: names.vae }, class_type: "VAELoader" },
    shift: { inputs: { shift: 3.0, model: ["unet", 0] }, class_type: "ModelSamplingAuraFlow" },
    positive: { inputs: { text: spec.prompt, clip: ["clip", 0] }, class_type: "CLIPTextEncode" },
    negative: { inputs: { conditioning: ["positive", 0] }, class_type: "ConditioningZeroOut" },
    latent: {
      inputs: { width: spec.width, height: spec.height, batch_size: 1 },
      class_type: "EmptySD3LatentImage",
    },
    sampler: {
      inputs: {
        seed: spec.seed,
        steps: spec.steps ?? 8,
        cfg: spec.cfg ?? 1.0,
        sampler_name: "res_multistep",
        scheduler: "simple",
        denoise: 1.0,
        model: ["shift", 0],
        positive: ["positive", 0],
        negative: ["negative", 0],
        latent_image: ["latent", 0],
      },
      class_type: "KSampler",
    },
    decode: { inputs: { samples: ["sampler", 0], vae: ["vae", 0] }, class_type: "VAEDecode" },
    save: {
      inputs: { filename_prefix: "aurea", images: ["decode", 0] },
      class_type: "SaveImage",
    },
  };
}

/** mirrors videofast images/workflows/krea2.json (needs ComfyUI-GGUF node) */
export function krea2Graph(spec: ImageGraphSpec, names: ModelNames): ComfyGraph {
  return {
    unet: { inputs: { unet_name: names.unet }, class_type: "UnetLoaderGGUF" },
    clip: {
      inputs: { clip_name: names.clip, type: "krea2", device: "default" },
      class_type: "CLIPLoader",
    },
    vae: { inputs: { vae_name: names.vae }, class_type: "VAELoader" },
    positive: { inputs: { text: spec.prompt, clip: ["clip", 0] }, class_type: "CLIPTextEncode" },
    negative: { inputs: { conditioning: ["positive", 0] }, class_type: "ConditioningZeroOut" },
    latent: {
      inputs: { width: spec.width, height: spec.height, batch_size: 1 },
      class_type: "EmptyLatentImage",
    },
    sampler: {
      inputs: {
        seed: spec.seed,
        steps: spec.steps ?? 8,
        cfg: spec.cfg ?? 1.0,
        sampler_name: "er_sde",
        scheduler: "simple",
        denoise: 1.0,
        model: ["unet", 0],
        positive: ["positive", 0],
        negative: ["negative", 0],
        latent_image: ["latent", 0],
      },
      class_type: "KSampler",
    },
    decode: { inputs: { samples: ["sampler", 0], vae: ["vae", 0] }, class_type: "VAEDecode" },
    save: {
      inputs: { filename_prefix: "aurea", images: ["decode", 0] },
      class_type: "SaveImage",
    },
  };
}

/** Mirrors videofast images/workflows/qwen-edit-ref.json — reference-driven
 * generation via Qwen-Image-Edit-2509 (GGUF loader node): 1–3 uploaded
 * reference images keep the subject on-model in a brand-new scene. `refs` are
 * ComfyUI input names as returned by ComfyClient.uploadInput. */
export function qwenEditGraph(
  spec: ImageGraphSpec,
  names: ModelNames,
  refs: string[],
  /** optional adapter stacked on the DiT (the Upscale2K refine path) */
  lora?: { name: string; strength?: number },
): ComfyGraph {
  if (refs.length < 1 || refs.length > 3) {
    throw new Error(`qwen-edit needs 1-3 reference images, got ${refs.length}`);
  }
  const model: [string, number] = lora ? ["lora", 0] : ["unet", 0];
  const graph: ComfyGraph = {
    unet: { inputs: { unet_name: names.unet }, class_type: "UnetLoaderGGUF" },
    clip: {
      inputs: { clip_name: names.clip, type: "qwen_image", device: "default" },
      class_type: "CLIPLoader",
    },
    vae: { inputs: { vae_name: names.vae }, class_type: "VAELoader" },
    latent: {
      inputs: { width: spec.width, height: spec.height, batch_size: 1 },
      class_type: "EmptySD3LatentImage",
    },
    sampler: {
      inputs: {
        seed: spec.seed,
        steps: spec.steps ?? 20,
        cfg: spec.cfg ?? 4.0,
        sampler_name: "euler",
        scheduler: "simple",
        denoise: 1.0,
        model,
        positive: ["positive", 0],
        negative: ["negative", 0],
        latent_image: ["latent", 0],
      },
      class_type: "KSampler",
    },
    decode: { inputs: { samples: ["sampler", 0], vae: ["vae", 0] }, class_type: "VAEDecode" },
    save: {
      inputs: { filename_prefix: "aurea", images: ["decode", 0] },
      class_type: "SaveImage",
    },
  };
  if (lora) {
    graph.lora = {
      inputs: {
        lora_name: lora.name,
        strength_model: lora.strength ?? 1.0,
        model: ["unet", 0],
      },
      class_type: "LoraLoaderModelOnly",
    };
  }
  const imageInputs: Record<string, [string, number]> = {};
  refs.forEach((name, i) => {
    graph[`ref${i + 1}`] = { inputs: { image: name }, class_type: "LoadImage" };
    imageInputs[`image${i + 1}`] = [`ref${i + 1}`, 0];
  });
  graph.positive = {
    inputs: { prompt: spec.prompt, clip: ["clip", 0], vae: ["vae", 0], ...imageInputs },
    class_type: "TextEncodeQwenImageEditPlus",
  };
  graph.negative = {
    inputs: { prompt: "", clip: ["clip", 0], vae: ["vae", 0], ...imageInputs },
    class_type: "TextEncodeQwenImageEditPlus",
  };
  return graph;
}

/** Kromoss loader names: DiT, the 8-step DMD2 LoRA, the 4-bit Qwen3.5-9B
 * encoder (CLIPLoader type "moss_image") and the small Flux.2 VAE. */
export interface KromossNames {
  unet: string;
  lora: string;
  clip: string;
  vae: string;
}

/** Kromoss (lodestones' MOSS-Image fine-tune) with its 8-step DMD2 LoRA.
 * The graph is ComfyUI's official image_moss_image_t2i template (ComfyUI
 * 0.45, comfy_extras/nodes_moss_image.py) minus its prompt-expander and
 * skip-layer-guidance branches: the distill runs at cfg 1, where neither the
 * negative nor SLG does anything. Card recipe: euler / simple, 8 steps, cfg 1,
 * LoRA at 1.0. EmptyFlux2LatentImage because the VAE is Flux.2's. */
export function kromossGraph(spec: ImageGraphSpec, names: KromossNames): ComfyGraph {
  const snap = (v: number) => Math.max(256, Math.round(v / 16) * 16);
  return {
    unet: { inputs: { unet_name: names.unet, weight_dtype: "default" }, class_type: "UNETLoader" },
    lora: {
      inputs: { model: ["unet", 0], lora_name: names.lora, strength_model: 1.0 },
      class_type: "LoraLoaderModelOnly",
    },
    clip: { inputs: { clip_name: names.clip, type: "moss_image", device: "default" }, class_type: "CLIPLoader" },
    vae: { inputs: { vae_name: names.vae }, class_type: "VAELoader" },
    positive: { inputs: { text: spec.prompt, clip: ["clip", 0] }, class_type: "CLIPTextEncode" },
    negative: { inputs: { conditioning: ["positive", 0] }, class_type: "ConditioningZeroOut" },
    latent: {
      inputs: { width: snap(spec.width), height: snap(spec.height), batch_size: 1 },
      class_type: "EmptyFlux2LatentImage",
    },
    sampler: {
      inputs: {
        seed: spec.seed,
        steps: spec.steps ?? 8,
        cfg: spec.cfg ?? 1.0,
        sampler_name: "euler",
        scheduler: "simple",
        denoise: 1.0,
        model: ["lora", 0],
        positive: ["positive", 0],
        negative: ["negative", 0],
        latent_image: ["latent", 0],
      },
      class_type: "KSampler",
    },
    decode: { inputs: { samples: ["sampler", 0], vae: ["vae", 0] }, class_type: "VAEDecode" },
    save: { inputs: { filename_prefix: "aurea", images: ["decode", 0] }, class_type: "SaveImage" },
  };
}

/** MiniMax-H3-Image loader names. The text encoder belongs to a different
 * registry model (minimax-h3-gguf), so this has its own shape rather than
 * ModelNames. */
export interface H3ImageNames {
  unet: string;
  /** GGUF qwen3-vl encoder, loaded through CLIPLoaderGGUF type "minimax" */
  textEncoder: string;
  vae: string;
}

/** The H3-Image canvas grid: MiniMaxH3ImageConditioning steps width/height
 * by 32 (CANVAS_MULTIPLE in comfy_extras/nodes_minimax_h3.py). */
export const H3_IMAGE_GRID = 32;

/** Mirrors ComfyUI's official image_minimax_h3_image_t2i / _edit templates
 * (comfyui-workflow-templates, ComfyUI 0.45): one conditioning node takes the
 * prompt, the canvas and the reference pictures and hands back both the
 * positive conditioning and the empty latent. PDD-distilled: euler / simple,
 * 6 steps, cfg 1, with a zeroed negative.
 *
 * `refs` are ComfyUI input names (ComfyClient.uploadInput); refs[0] is the
 * picture being edited and the prompt calls them <Picture 1>, <Picture 2>...
 * Width/height of 0 lets the node size the canvas from the first reference
 * (or 2048x2048 without one). */
export function h3ImageGraph(
  spec: ImageGraphSpec,
  names: H3ImageNames,
  refs: string[] = [],
): ComfyGraph {
  const snap = (v: number) => (v ? Math.max(H3_IMAGE_GRID, Math.round(v / H3_IMAGE_GRID) * H3_IMAGE_GRID) : 0);
  const graph: ComfyGraph = {
    unet: { inputs: { unet_name: names.unet, weight_dtype: "default" }, class_type: "UNETLoader" },
    clip: {
      inputs: { clip_name: names.textEncoder, type: "minimax" },
      class_type: "CLIPLoaderGGUF",
    },
    vae: { inputs: { vae_name: names.vae }, class_type: "VAELoader" },
    negative: { inputs: { conditioning: ["positive", 0] }, class_type: "ConditioningZeroOut" },
    sampler: {
      inputs: {
        seed: spec.seed,
        steps: spec.steps ?? 6,
        cfg: spec.cfg ?? 1.0,
        sampler_name: "euler",
        scheduler: "simple",
        denoise: 1.0,
        model: ["unet", 0],
        positive: ["positive", 0],
        negative: ["negative", 0],
        latent_image: ["positive", 1],
      },
      class_type: "KSampler",
    },
    decode: { inputs: { samples: ["sampler", 0], vae: ["vae", 0] }, class_type: "VAEDecode" },
    save: {
      inputs: { filename_prefix: "aurea", images: ["decode", 0] },
      class_type: "SaveImage",
    },
  };
  // the node's images input is an Autogrow group: image_1..image_N, sent as
  // flat "images.image_N" keys in the API format
  const imageInputs: Record<string, [string, number]> = {};
  refs.forEach((name, i) => {
    graph[`ref${i + 1}`] = { inputs: { image: name }, class_type: "LoadImage" };
    imageInputs[`images.image_${i + 1}`] = [`ref${i + 1}`, 0];
  });
  graph.positive = {
    inputs: {
      clip: ["clip", 0],
      vae: ["vae", 0],
      prompt: spec.prompt,
      width: snap(spec.width),
      height: snap(spec.height),
      ...imageInputs,
    },
    class_type: "MiniMaxH3ImageConditioning",
  };
  return graph;
}

/** Ideogram 4.6 loader names: the DiT, the Qwen3-VL-8B encoder (CLIPLoader
 * type "ideogram4"), the magic prompt LoRA (text encoder only) and Flux.2's
 * VAE. */
export interface Ideogram46Names {
  unet: string;
  clip: string;
  magicLora: string;
  vae: string;
}

/** The Ideogram 4.6 schedule (Ideogram4Scheduler tooltips, ComfyUI 0.48):
 * 12 steps, mu 1.25, std 2.25, alpha 0.25. No CFG: BasicGuider. */
export const IDEOGRAM46_DEFAULTS = { steps: 12, mu: 1.25, std: 2.25, alpha: 0.25 };

/** The canvas grid of the official workflows (ResolutionSelector multiple 32). */
export const IDEOGRAM46_GRID = 32;

export interface Ideogram46Options {
  /** ComfyUI input names; refs[0] is the picture being edited */
  refs?: string[];
  /** rewrite the prompt into the JSON caption the DiT was trained on. Off
   * when the prompt already is one. */
  magicPrompt?: boolean;
  /** edit only: render on the first reference's own latent (its size) rather
   * than an empty canvas of spec.width x spec.height. spec.width/height must
   * still carry the reference size: the scheduler's shift reads them. */
  refSized?: boolean;
}

/** Mirrors ComfyUI's image_ideogram_4_6_text_to_image / _image_edit templates
 * (comfyui-workflow-templates 0.11.130, ComfyUI 0.48). The magic prompt runs
 * the encoder with the LoRA to write a JSON caption, then the caption is
 * encoded WITHOUT the LoRA. Edits append the references' latents to the
 * conditioning (ReferenceMultiLatent) and finish with Ideogram46Snapback,
 * which restores the pixels the edit left alone. */
export function ideogram46Graph(
  spec: ImageGraphSpec,
  names: Ideogram46Names,
  opts: Ideogram46Options = {},
): ComfyGraph {
  const refs = opts.refs ?? [];
  const edit = refs.length > 0;
  const snap = (v: number) => Math.max(256, Math.round(v / IDEOGRAM46_GRID) * IDEOGRAM46_GRID);
  const width = opts.refSized && edit ? spec.width : snap(spec.width);
  const height = opts.refSized && edit ? spec.height : snap(spec.height);
  const graph: ComfyGraph = {
    unet: { inputs: { unet_name: names.unet, weight_dtype: "default" }, class_type: "UNETLoader" },
    clip: { inputs: { clip_name: names.clip, type: "ideogram4", device: "default" }, class_type: "CLIPLoader" },
    vae: { inputs: { vae_name: names.vae }, class_type: "VAELoader" },
    positive: {
      inputs: { text: spec.prompt, clip: ["clip", 0] },
      class_type: "CLIPTextEncode",
    },
    noise: { inputs: { noise_seed: spec.seed }, class_type: "RandomNoise" },
    samplerSelect: { inputs: { sampler_name: "euler" }, class_type: "KSamplerSelect" },
    sigmas: {
      inputs: {
        steps: spec.steps ?? IDEOGRAM46_DEFAULTS.steps,
        width: Math.max(256, width),
        height: Math.max(256, height),
        mu: IDEOGRAM46_DEFAULTS.mu,
        std: IDEOGRAM46_DEFAULTS.std,
        alpha: IDEOGRAM46_DEFAULTS.alpha,
      },
      class_type: "Ideogram4Scheduler",
    },
    guider: { inputs: { model: ["unet", 0], conditioning: ["positive", 0] }, class_type: "BasicGuider" },
    sampler: {
      inputs: {
        noise: ["noise", 0],
        guider: ["guider", 0],
        sampler: ["samplerSelect", 0],
        sigmas: ["sigmas", 0],
        latent_image: ["latent", 0],
      },
      class_type: "SamplerCustomAdvanced",
    },
    decode: { inputs: { samples: ["sampler", 0], vae: ["vae", 0] }, class_type: "VAEDecode" },
    save: { inputs: { filename_prefix: "aurea", images: ["decode", 0] }, class_type: "SaveImage" },
  };

  refs.forEach((name, i) => {
    graph[`ref${i + 1}`] = { inputs: { image: name }, class_type: "LoadImage" };
  });

  if (opts.magicPrompt) {
    // LoRA on the encoder only (strength_model 0), as the template does
    graph.magicLora = {
      inputs: {
        model: ["unet", 0],
        clip: ["clip", 0],
        lora_name: names.magicLora,
        strength_model: 0,
        strength_clip: 1,
      },
      class_type: "LoraLoader",
    };
    // the magic prompt's images group is image1..image50; the aspect it
    // frames for only matters without references
    const magicImages: Record<string, [string, number]> = {};
    refs.forEach((_, i) => {
      magicImages[`images.image${i + 1}`] = [`ref${i + 1}`, 0];
    });
    graph.magic = {
      inputs: {
        clip: ["magicLora", 1],
        prompt: spec.prompt,
        ...(edit ? {} : { width, height }),
        seed: spec.seed,
        max_length: 8192,
        temperature: 0.7,
        top_k: 20,
        top_p: 0.8,
        ...magicImages,
      },
      class_type: "Ideogram46MagicPrompt",
    };
    graph.positive.inputs.text = ["magic", 0];
  }

  if (edit) {
    // ReferenceMultiLatent's images group is prefixed image0, image1...
    const refImages: Record<string, [string, number]> = {};
    refs.forEach((_, i) => {
      refImages[`images.image${i}`] = [`ref${i + 1}`, 0];
    });
    graph.reference = {
      inputs: {
        positive: ["positive", 0],
        vae: ["vae", 0],
        resolution: "keep resolution",
        ...refImages,
      },
      class_type: "ReferenceMultiLatent",
    };
    graph.guider.inputs.conditioning = ["reference", 0];
    graph.snapback = {
      inputs: {
        image: ["decode", 0],
        reference: ["ref1", 0],
        change_threshold: 15,
        blur: 8,
        feather: 60,
        shade_match: true,
      },
      class_type: "Ideogram46Snapback",
    };
    graph.save.inputs.images = ["snapback", 0];
  }

  if (edit && opts.refSized) {
    // the first reference's latent, zeroed: the edit keeps its size
    graph.sampler.inputs.latent_image = ["reference", 2];
  } else {
    graph.latent = {
      inputs: { width, height, batch_size: 1 },
      class_type: "EmptyFlux2LatentImage",
    };
  }
  return graph;
}
