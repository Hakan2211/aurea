/* Lab catalogs + generate helpers. Catalogs describe what this machine can
 * actually run: rosters are scanned from disk (voice refs), availability from
 * the settings-store engine paths. Results never live here — a lab's takes
 * are its project assets plus its running jobs, both already served by the
 * library scanner and the job engine. */

import fs from "node:fs";
import path from "node:path";
import {
  COVERAGE_ANGLES,
  FAL_SIZE_RULES,
  ELEVENLABS_SFX_RATE_PER_SEC,
  clampFalImageQuality,
  falImageEstimate,
  falImageQualities,
  falSfxEstimate,
  GPT_IMAGE_26_FLARE,
  GPT_IMAGE_26_QUALITIES,
  GPT_IMAGE_26_SUNBURST,
  GPT_IMAGE_2_LEGACY,
  hasMinimaxRefs,
  SFX_DURATION_MAX,
  MAX_SHEET_REFS,
  OPEN_AIR_WARN_SEC,
  type EnqueueJobResolved,
  type JobPayload,
} from "@aurea/shared";
import type { SettingsStore } from "./settings.js";
import type { ModelManager } from "./models/manager.js";
import type { EngineRuntime } from "./runtime/runtime.js";
import type { ComfyService } from "./comfy/service.js";
import {
  probeMinimaxCapabilities,
  probeVideoCapabilities,
  type MinimaxCapabilities,
  type VideoCapabilities,
} from "./comfy/capabilities.js";
import { PromptLibrary } from "./promptlib.js";
import { seedanceEstimate } from "./adapters/seedance.js";
import {
  FAL_IMAGE_MODELS,
  GPT_IMAGE_26_MAX_REFS,
  GPT_IMAGE_2_MAX_REFS,
  isFalImageModel,
} from "./adapters/fal-image.js";
import { H3_IMAGE_MAX_REFS, IDEOGRAM_MAX_REFS } from "./adapters/comfy-image.js";
import { RVC_CONVERT_ESTIMATE, RVC_TRAIN_ESTIMATE, rvcModelPath } from "./adapters/replicate-rvc.js";
import { MUSIC3_MAX_DURATION, music3Paths } from "./adapters/minimax-music.js";
import { HUNYUAN3D_DEFAULTS, hunyuan3dPaths } from "./adapters/hunyuan3d.js";
import { HI3D_DEFAULTS, HI3D_LICENSE, hi3dPaths } from "./adapters/hi3d.js";
import { llmProfile } from "./llm/server.js";
import { HUMANIZER_MODEL_ID, TEXT_PRESETS, textPreset } from "./llm/presets.js";
import { IDOL_DEFAULTS } from "./comfy/idol-graph.js";
import { MOSS_DEFAULT_SECONDS, MOSS_DEFAULTS, mossSfxPaths } from "./adapters/sfx.js";

export interface LabEngine {
  id: string;
  label: string;
  note: string;
  available: boolean;
}

export interface LabVoice {
  id: string;
  name: string;
  kind: "cloned" | "preset";
  engine: string;
  /** where the reference clip lives — only "studio" voices are deletable */
  source?: "studio" | "videofast";
  /** a trained RVC v2 model exists for this voice (voices/rvc/<id>.zip) */
  rvcTrained?: boolean;
  /** hidden from the rosters — the clip is still on disk and still speakable */
  hidden?: boolean;
}

/** <dataRoot>/voices/registry.json — display names and hidden ids. Ids stay
 * the filename forever (jobs, bible characters and shot specs reference them),
 * so a rename is an overlay, never a file move. */
interface VoiceRegistry {
  names: Record<string, string>;
  hidden: string[];
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** "studio-narrator" → "Studio Narrator" */
const voiceName = (id: string) => id.split(/[-_]+/).filter(Boolean).map(cap).join(" ");

const VOICE_ID = /^[a-z0-9][a-z0-9-]*$/;
const VOICE_MAX_BYTES = 64 * 1024 * 1024;

/* Video canvas presets. Every LTX side MUST divide by 64 (see the measured
 * 608→576 incident in videoCatalog's comment) and every H3 side by 32. The HD
 * tier uses 1088 because 1080 is not on the 64 grid (1080/64 = 16.875) — it
 * doubles as H3's 2K canvas (÷32 too). Exported so a unit test can hold the
 * grid rule against every entry forever. */
export const VIDEO_RESOLUTIONS = [
  "704 × 896 (portrait)",
  "576 × 1024 (9:16 vertical)",
  "896 × 704 (landscape)",
  "1280 × 704 (16:9)",
  "1344 × 768 (16:9 · H3 native)",
  "768 × 1344 (9:16 · H3 native)",
  "1920 × 1088 (16:9 · HD)",
  "1088 × 1920 (9:16 · HD vertical)",
];

/** Engines don't share a canvas: Seedance's API takes named tiers (its
 * adapter matches on "1080"), and the HD tier is a real VRAM commitment on
 * LTX past short durations. The flat list above stays for old callers. */
export const VIDEO_RESOLUTIONS_BY_ENGINE: Record<string, string[]> = {
  ltx2: [
    "704 × 896 (portrait)",
    "576 × 1024 (9:16 vertical)",
    "896 × 704 (landscape)",
    "1280 × 704 (16:9)",
    "1344 × 768 (16:9)",
    "768 × 1344 (9:16)",
    "1920 × 1088 (16:9 · HD)",
    "1088 × 1920 (9:16 · HD vertical)",
  ],
  // 2.5's docs ask for multiples of 32, but the ×2 spatial upscaler halves
  // the base pass exactly like 2.3's does — so the proven 64-grid presets
  // carry over unchanged rather than trusting a silent snap (see the long
  // comment on `durations` below for how that class of bug was found)
  ltx25: [
    "704 × 896 (portrait)",
    "576 × 1024 (9:16 vertical)",
    "896 × 704 (landscape)",
    "1280 × 704 (16:9)",
    "1344 × 768 (16:9)",
    "768 × 1344 (9:16)",
    "1920 × 1088 (16:9 · HD)",
    "1088 × 1920 (9:16 · HD vertical)",
  ],
  "minimax-h3": [
    "1344 × 768 (16:9 · native)",
    "768 × 1344 (9:16 · native)",
    "1024 × 1024 (1:1)",
    "1920 × 1088 (16:9 · 2K)",
    "1088 × 1920 (9:16 · 2K)",
  ],
  // Seedance 2.0's four billing tiers. 4k is a real option here but a costly
  // one — the adapter's estimate prices each tier from fal's token formula, so
  // the jump is visible on the button before it is spent.
  seedance: [
    "854 × 480 (480p)",
    "1280 × 720 (720p)",
    "1920 × 1080 (1080p)",
    "3840 × 2160 (4K)",
  ],
};

export class Labs {
  /** stateless over files, so Labs may own its own instance even though the
   * router carries another — they read the same promptlib/ folder */
  private promptlib: PromptLibrary;

  constructor(
    private settings: SettingsStore,
    private models: ModelManager,
    private runtime: EngineRuntime,
    private comfy: ComfyService,
  ) {
    this.promptlib = new PromptLibrary(settings);
  }

  private vf(): string | null {
    return this.settings.get().paths.videofastDir;
  }

  /** The cover-art run chained onto a finished song. Returns null when this
   * machine can't draw one right now — a cover is a nicety, and a failed job
   * card in the rail is a worse outcome than a track that keeps its gradient
   * tile. Enqueued at `batch` priority: it must never make you wait behind
   * your own picture for the next thing you actually asked for. */
  coverArtJob(
    trackRelPath: string,
    project: string,
    brief: { title?: string; prompt?: string; styles?: string[] },
  ): EnqueueJobResolved | null {
    // whichever local generator is installed; the fast one first, since this
    // is a 240px thumbnail and nobody is pixel-peeping an album tile
    const model = this.imageCatalog()
      .models.filter((m) => m.role === "generate" && m.available)
      .map((m) => m.id)
      .find((id) => id === "z-image" || id === "krea2");
    if (!model) return null;
    const subject = brief.prompt?.trim() || brief.title?.trim();
    if (!subject) return null;
    const styles = (brief.styles ?? []).map((s) => s.toLowerCase()).join(", ");
    return {
      ...labEnqueue(
        {
          type: "image",
          // no lettering: an image model writing a band name produces the
          // misspelled-poster look, and the track already has a real title
          prompt: [
            `Album cover art. ${subject}.`,
            styles && `Genre: ${styles}.`,
            "Square album sleeve, evocative and atmospheric, rich colour, cinematic lighting,",
            "no text, no lettering, no typography, no words, no watermark.",
          ]
            .filter(Boolean)
            .join(" "),
          model,
          aspect: "1:1",
          count: 1,
          refs: [],
          cover: trackRelPath,
        },
        project,
      ),
      // a track with no sidecar hands us its filename, which is a slug —
      // the queue row shouldn't be the one place that shows it raw
      title: `Cover — ${brief.title?.replace(/[-_]+/g, " ") ?? "track"}`,
      priority: "batch",
    };
  }

  imageCatalog() {
    const { engines, providers } = this.settings.get();
    const managed = engines.comfyMode === "managed";
    // "ready" spans a copy we downloaded and one linked from the user's own
    // model library — the picker must not say "not installed" about weights
    // that are sitting right there
    const installed = (id: string) => this.models.ready(id);
    return {
      models: [
        {
          id: "z-image",
          label: "z-image-turbo · local",
          note: managed ? "fast drafts · managed engine" : "fast drafts",
          role: "generate",
          // managed: needs the runtime + weights; external: the user's ComfyUI has its own
          available: managed
            ? this.runtime.componentReady("comfy") && installed("z-image-turbo")
            : true,
        },
        {
          id: "krea2",
          label: "Krea 2 · local",
          note: managed ? "photoreal · managed engine" : "photoreal · free",
          role: "generate",
          // managed additionally needs the GGUF loader nodes + the Q8 weights
          available: managed
            ? this.runtime.componentReady("comfy") &&
              this.runtime.componentReady("gguf") &&
              installed("krea2-turbo-gguf")
            : true,
        },
        {
          id: "qwen-edit",
          label: "Qwen Edit 2509 · local",
          note: managed ? "reference editing · managed engine" : "reference editing",
          role: "edit",
          // same GGUF loader stack as krea2, plus the Q5 edit weights
          available: managed
            ? this.runtime.componentReady("comfy") &&
              this.runtime.componentReady("gguf") &&
              installed("qwen-image-edit-2509-gguf")
            : true,
        },
        {
          id: "h3-image",
          label: "MiniMax-H3-Image · local",
          note: "best lettering, text-to-image and edits · slower",
          // one checkpoint does both: no refs is text-to-image, refs is an edit
          role: "both",
          // managed: ComfyUI 0.45+ (the runtime pin), its own DiT + VAE, and
          // MiniMax-H3's GGUF text encoder through the GGUF loader nodes
          available: managed
            ? this.runtime.componentReady("comfy") &&
              this.runtime.componentReady("gguf") &&
              installed("minimax-h3-image") &&
              installed("minimax-h3-gguf")
            : true,
        },
        {
          id: "kromoss",
          label: "Kromoss · local",
          note: "MOSS-Image fine-tune · 8 steps · fast text-to-image",
          role: "generate",
          // the moss_image encoder type and Flux.2 latents are core nodes in
          // ComfyUI 0.45 — nothing beyond the weights to install
          available: managed ? this.runtime.componentReady("comfy") && installed("kromoss") : true,
        },
        {
          id: "ideogram-4.6",
          label: "Ideogram 4.6 · local",
          note: "posters & lettering, text-to-image and edits · 12 steps",
          // one checkpoint: no refs is text-to-image, refs is an edit
          role: "both",
          // its nodes are core from ComfyUI 0.48 (the runtime pin)
          available: managed ? this.runtime.componentReady("comfy") && installed("ideogram-4.6") : true,
        },
        // GPT Image 2.6 on fal — Sunburst first: it is the recommended pick
        // for lettering and layout. Each is on both tabs: a prompt-only run
        // goes to …/text-to-image, a referenced one to …/edit.
        {
          id: GPT_IMAGE_26_SUNBURST,
          label: "GPT Image 2.6 Sunburst · cloud",
          note: providers.falApiKey
            ? `recommended for lettering & layout · text-to-image or up to ${GPT_IMAGE_26_MAX_REFS} references · paid per image`
            : "needs a fal.ai API key",
          role: "both",
          // nothing to install — the render happens on fal's hardware
          available: !!providers.falApiKey,
        },
        {
          id: GPT_IMAGE_26_FLARE,
          label: "GPT Image 2.6 Flare · cloud",
          note: providers.falApiKey
            ? `OpenAI's default image model · text-to-image or up to ${GPT_IMAGE_26_MAX_REFS} references · paid per image`
            : "needs a fal.ai API key",
          role: "both",
          available: !!providers.falApiKey,
        },
        {
          // legacy: still runs (saved projects and drafts name it), but 2.6
          // supersedes it
          id: GPT_IMAGE_2_LEGACY,
          label: "GPT Image 2 · cloud · legacy",
          note: providers.falApiKey
            ? `legacy — prefer GPT Image 2.6 · text-to-image or up to ${GPT_IMAGE_2_MAX_REFS} references · paid per image`
            : "legacy · needs a fal.ai API key",
          role: "both",
          available: !!providers.falApiKey,
        },
      ] satisfies (LabEngine & { role?: "generate" | "edit" | "both" })[],
      aspects: ["1:1", "3:2", "16:9", "4:3", "9:16"],
      /** style-preset TITLES — now read from the prompt library (which seeds
       * the legacy seven), so a user-saved style shows up here too. The
       * adapters keep folding the picked title as ", <title> style". */
      presets: this.promptlib
        .presets()
        .filter((p) => p.category === "style")
        .map((p) => p.title),
      /** the full library (categories, packs, decks, enhance) lives under the
       * `prompts` router — this flag tells the UI to offer it */
      promptLibrary: true,
      promptMax: 1000,
      /** outer bound across every model — the UI enforces refsMaxByModel */
      refsMax: Math.max(GPT_IMAGE_2_MAX_REFS, GPT_IMAGE_26_MAX_REFS),
      /** what each edit model can actually encode. Local qwen-edit is stuck at
       * 3 because ComfyUI's TextEncodeQwenImageEditPlus only declares
       * image1..image3; the cloud model has no such ceiling. */
      refsMaxByModel: {
        "qwen-edit": 3,
        "h3-image": H3_IMAGE_MAX_REFS,
        "ideogram-4.6": IDEOGRAM_MAX_REFS,
        [GPT_IMAGE_26_SUNBURST]: FAL_IMAGE_MODELS[GPT_IMAGE_26_SUNBURST].refsMax,
        [GPT_IMAGE_26_FLARE]: FAL_IMAGE_MODELS[GPT_IMAGE_26_FLARE].refsMax,
        [GPT_IMAGE_2_LEGACY]: GPT_IMAGE_2_MAX_REFS,
      } as Record<string, number>,
      /** models that bill per image — the UI shows an estimate before spend */
      cloudModels: [GPT_IMAGE_26_SUNBURST, GPT_IMAGE_26_FLARE, GPT_IMAGE_2_LEGACY],
      modelNotes: {
        "qwen-edit": "Renders on your GPU — $0.00 · 3 references max",
        "h3-image":
          `Renders on your GPU — $0.00 · up to ${H3_IMAGE_MAX_REFS} references, called <Picture 1>, <Picture 2>… in the prompt · edits want a detailed prompt (try Enhance) · ~20-50 s a picture, ~1 min the first time`,
        "ideogram-4.6":
          `Renders on your GPU — $0.00 · quote the exact words and say where they sit, give hex colours · a magic prompt rewrites your prompt into Ideogram's JSON caption (paste a JSON caption to skip it) · up to ${IDEOGRAM_MAX_REFS} references, Picture 1 is the one edited · ~30-60 s a picture, longer the first time`,
        [GPT_IMAGE_26_SUNBURST]: providers.falApiKey
          ? `Cloud render on your fal.ai account — fine typography and layout, the pick for lettering · token-billed, ≈ $0.01/image at low quality up to ≈ $0.25 at max`
          : "Add your fal.ai API key in Settings → AI Providers to enable",
        [GPT_IMAGE_26_FLARE]: providers.falApiKey
          ? `Cloud render on your fal.ai account — OpenAI's default image model · token-billed, ≈ $0.01/image at low quality up to ≈ $0.25 at max`
          : "Add your fal.ai API key in Settings → AI Providers to enable",
        [GPT_IMAGE_2_LEGACY]: providers.falApiKey
          ? `Legacy — GPT Image 2.6 supersedes it · cloud render on your fal.ai account — ≈ $0.015/image at low quality, ≈ $0.22 at high`
          : "Add your fal.ai API key in Settings → AI Providers to enable",
      } as Record<string, string>,
      /** decks stay local: a 40-prompt run on a paid model is a $9 button, and
       * the deck adapter path is t2i-on-Comfy only */
      deckModels: ["z-image", "krea2", "h3-image", "ideogram-4.6"],
      countMax: 4,
      /** cloud knobs; absent for the local graphs, which use steps/cfg.
       * `qualities` is the union (every tier any cloud model takes);
       * `qualitiesByModel` is what each one's fal schema accepts — 2.6 adds
       * xhigh and max, legacy gpt-image-2 stops at high. */
      qualities: [...GPT_IMAGE_26_QUALITIES] as string[],
      qualitiesByModel: Object.fromEntries(
        Object.keys(FAL_IMAGE_MODELS).map((id) => [id, [...falImageQualities(id)]]),
      ) as Record<string, string[]>,
      outputFormats: ["png", "jpeg", "webp"],
      /** models that can infer the output size from their references */
      autoSizeModels: [GPT_IMAGE_26_SUNBURST, GPT_IMAGE_26_FLARE, GPT_IMAGE_2_LEGACY, "h3-image", "ideogram-4.6"],
      /** models that accept an inpainting mask alongside the references
       * (all three fal edit endpoints declare mask_url) */
      maskModels: Object.keys(FAL_IMAGE_MODELS).filter((id) => FAL_IMAGE_MODELS[id].mask),
      advanced: {
        sizeMin: 512,
        sizeMax: 2048,
        sizeStep: 16,
        /** cloud renders aren't bounded by this GPU's VRAM — but they are
         * bounded by fal's own rules (max edge 3840, and a minimum total
         * pixel count, both enforced in falSizeError) */
        sizeMaxByModel: {
          [GPT_IMAGE_26_SUNBURST]: FAL_SIZE_RULES.maxEdge,
          [GPT_IMAGE_26_FLARE]: FAL_SIZE_RULES.maxEdge,
          [GPT_IMAGE_2_LEGACY]: FAL_SIZE_RULES.maxEdge,
          // tuned for ~4 MP; 4096 on the long edge is the most this card takes
          "h3-image": 4096,
          // "any multiple-of-16 resolution up to 4K, at most 4096x4096"
          "ideogram-4.6": 4096,
        } as Record<string, number>,
        stepsMax: 50,
        cfgMax: 15,
        /** per-model proven defaults (graphs.ts) shown as placeholders */
        defaults: {
          "z-image": { steps: 8, cfg: 1.0 },
          krea2: { steps: 8, cfg: 1.0 },
          "qwen-edit": { steps: 20, cfg: 4.0 },
          "h3-image": { steps: 6, cfg: 1.0 },
          // no CFG at all (BasicGuider): cfg is ignored
          "ideogram-4.6": { steps: 12, cfg: 1.0 },
        } as Record<string, { steps: number; cfg: number }>,
      },
    };
  }

  private voicesDir(): string {
    return path.join(this.settings.get().storage.dataRoot, "voices");
  }

  private readVoiceRegistry(): VoiceRegistry {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(this.voicesDir(), "registry.json"), "utf8"));
      return {
        names: raw && typeof raw.names === "object" ? raw.names : {},
        hidden: Array.isArray(raw?.hidden) ? raw.hidden.filter((x: unknown) => typeof x === "string") : [],
      };
    } catch {
      return { names: {}, hidden: [] };
    }
  }

  private writeVoiceRegistry(reg: VoiceRegistry): void {
    const dir = this.voicesDir();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "registry.json"), JSON.stringify(reg, null, 2));
  }

  /** every voice this machine knows, hidden ones included — what routing and
   * the /voiceref/ preview resolve against (hiding must never break a take
   * that already names the voice) */
  voiceRoster(): LabVoice[] {
    const { storage } = this.settings.get();
    const vf = this.vf();
    const voices: LabVoice[] = [];
    const refDirs: Array<[string, NonNullable<LabVoice["source"]>]> = [
      [path.join(storage.dataRoot, "voices"), "studio"],
    ];
    if (vf) refDirs.push([path.join(vf, "assets", "vo", "char_refs"), "videofast"]);
    for (const [refDir, source] of refDirs) {
      if (!fs.existsSync(refDir)) continue;
      for (const entry of fs.readdirSync(refDir)) {
        if (!entry.endsWith(".wav")) continue;
        const id = entry.slice(0, -4).toLowerCase();
        if (voices.some((v) => v.id === id)) continue;
        voices.push({
          id,
          name: voiceName(id),
          kind: "cloned",
          engine: "Chatterbox",
          source,
          rvcTrained: fs.existsSync(rvcModelPath(storage.dataRoot, id)),
        });
      }
    }
    voices.push(
      { id: "gravel", name: "Gravel narrator", kind: "preset", engine: "Qwen3-TTS" },
      { id: "aiden", name: "Aiden", kind: "preset", engine: "Qwen3-TTS" },
    );
    const reg = this.readVoiceRegistry();
    return voices.map((v) => ({
      ...v,
      name: reg.names[v.id] ?? v.name,
      ...(reg.hidden.includes(v.id) ? { hidden: true } : {}),
    }));
  }

  /** cloned roster = every frozen reference clip in <dataRoot>/voices plus
   * videofast's char_refs (studio's own folder wins on id collisions) */
  voiceCatalog() {
    const { engines, providers } = this.settings.get();
    const roster = this.voiceRoster();
    const voices = roster.filter((v) => !v.hidden);
    const managed = engines.ttsMode === "managed";
    const chatterboxReady = managed
      ? this.runtime.componentReady("chatterbox") &&
        this.models.ready("chatterbox-tts")
      : !!engines.chatterboxPython;
    return {
      engines: [
        {
          id: "chatterbox",
          label: "Chatterbox · local",
          note: managed ? "cloned voices · managed engine" : "cloned voices · default",
          available: chatterboxReady && voices.some((v) => v.kind === "cloned"),
        },
        {
          id: "qwen",
          label: "Qwen3-TTS · local",
          note: "narration",
          available: !!engines.qwenTtsPython,
        },
        {
          id: "dramabox",
          label: "DramaBox · local",
          note: "expressive acting · stage directions",
          available:
            !!engines.dramaboxPython &&
            fs.existsSync(engines.dramaboxPython) &&
            !!engines.dramaboxRepo &&
            voices.some((v) => v.kind === "cloned"),
        },
      ] satisfies LabEngine[],
      voices,
      /** hidden from the pickers, restorable from the Voice lab */
      hiddenVoices: roster.filter((v) => v.hidden),
      scriptMax: 5000,
      /** Seed-VC voice/singing conversion (managed engine only) */
      convert: {
        available: this.runtime.componentReady("seedvc"),
        // singing needs the deeper end of the schedule — 30 was audibly rough
        stepsDefault: { speak: 25, sing: 50 },
      },
      /** Replicate RVC v2 — per-voice trained cloud conversion (paid) */
      rvc: {
        available: !!providers.replicateApiToken,
        trainEstimate: RVC_TRAIN_ESTIMATE,
        convertEstimate: RVC_CONVERT_ESTIMATE,
      },
    };
  }

  /** The engine that actually owns a voice. Callers (and the Director) often
   * leave the engine on its chatterbox default while naming a Qwen narrator
   * preset — that used to die minutes later inside the adapter with "no
   * reference clip". Route by roster instead of trusting the pairing. */
  routeTtsEngine(voice: string, requested: string): string {
    const entry = this.voiceRoster().find((v) => v.id === voice.toLowerCase());
    if (!entry) return requested; // unknown voice — the adapter reports it cleanly
    if (entry.kind === "preset") return "qwen";
    // cloned voices: DramaBox is an explicit opt-in; anything else normalizes
    // to chatterbox (the "engine left on its default" fix)
    return requested === "dramabox" ? "dramabox" : "chatterbox";
  }

  /** clone a voice: freeze the (already wav-encoded) sample as
   * <dataRoot>/voices/<id>.wav — from then on it's on every roster */
  addVoice(name: string, wav: Buffer): LabVoice {
    const id = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
    if (!VOICE_ID.test(id)) {
      throw new Error("voice name needs at least one letter or digit");
    }
    if (wav.length > VOICE_MAX_BYTES) {
      throw new Error("reference clip too large (64 MB max)");
    }
    if (
      wav.length < 1024 ||
      wav.toString("ascii", 0, 4) !== "RIFF" ||
      wav.toString("ascii", 8, 12) !== "WAVE"
    ) {
      throw new Error("sample is not a WAV file");
    }
    if (this.voiceRoster().some((v) => v.id === id)) {
      throw new Error(`a voice named "${id}" already exists`);
    }
    const dir = this.voicesDir();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${id}.wav`), wav);
    // the id has to be slug-safe, the label doesn't — keep what was typed
    const label = name.trim().slice(0, 40);
    const reg = this.readVoiceRegistry();
    reg.hidden = reg.hidden.filter((h) => h !== id);
    if (label && label !== voiceName(id)) reg.names[id] = label;
    else delete reg.names[id];
    this.writeVoiceRegistry(reg);
    return {
      id,
      name: reg.names[id] ?? voiceName(id),
      kind: "cloned",
      engine: "Chatterbox",
      source: "studio",
    };
  }

  /** rename a voice for display only — the id stays the filename, so every
   * job, bible character and shot spec that references it keeps working */
  renameVoice(id: string, name: string): LabVoice {
    const voice = this.voiceRoster().find((v) => v.id === id.toLowerCase());
    if (!voice) throw new Error(`unknown voice "${id}"`);
    const label = name.trim().slice(0, 40);
    if (!label) throw new Error("voice name cannot be empty");
    const reg = this.readVoiceRegistry();
    if (label === voiceName(voice.id)) delete reg.names[voice.id];
    else reg.names[voice.id] = label;
    this.writeVoiceRegistry(reg);
    return { ...voice, name: label };
  }

  /** hide/restore a voice in the pickers. Non-studio clips (videofast's
   * char_refs) and presets aren't ours to delete, so hiding is how they leave
   * the roster — and it's reversible for studio voices too. */
  setVoiceHidden(id: string, hidden: boolean): void {
    const voice = this.voiceRoster().find((v) => v.id === id.toLowerCase());
    if (!voice) throw new Error(`unknown voice "${id}"`);
    const reg = this.readVoiceRegistry();
    reg.hidden = reg.hidden.filter((h) => h !== voice.id);
    if (hidden) reg.hidden.push(voice.id);
    this.writeVoiceRegistry(reg);
  }

  /** absolute path of a roster voice's reference clip — what the /voiceref/
   * preview route streams (cloned voices only; presets have no clip) */
  voiceRefPath(id: string): string | null {
    const v = this.voiceRoster().find(
      (x) => x.id === id.toLowerCase() && x.kind === "cloned",
    );
    if (!v) return null;
    const file =
      v.source === "studio"
        ? path.join(this.settings.get().storage.dataRoot, "voices", `${v.id}.wav`)
        : this.vf()
          ? path.join(this.vf()!, "assets", "vo", "char_refs", `${v.id}.wav`)
          : null;
    return file && fs.existsSync(file) ? file : null;
  }

  /** delete a studio voice's reference clip; videofast char_refs and presets
   * aren't ours to delete — those hide instead (setVoiceHidden) */
  removeVoice(id: string): void {
    if (!VOICE_ID.test(id)) throw new Error(`invalid voice id "${id}"`);
    const { dataRoot } = this.settings.get().storage;
    const file = path.join(dataRoot, "voices", `${id}.wav`);
    if (!fs.existsSync(file)) {
      const voice = this.voiceRoster().find((v) => v.id === id);
      throw new Error(
        voice
          ? `"${voice.name}" isn't a studio voice — hide it instead of deleting it`
          : `"${id}" is not a studio voice`,
      );
    }
    fs.unlinkSync(file);
    // a trained RVC model outlives its clip otherwise, and a re-clone under the
    // same id would inherit a model trained on someone else's voice
    const rvc = rvcModelPath(dataRoot, id);
    if (fs.existsSync(rvc)) fs.unlinkSync(rvc);
    const reg = this.readVoiceRegistry();
    delete reg.names[id];
    reg.hidden = reg.hidden.filter((h) => h !== id);
    this.writeVoiceRegistry(reg);
  }

  musicCatalog() {
    const { engines } = this.settings.get();
    const cloned = this.voiceCatalog().voices.filter((v) => v.kind === "cloned");
    const managed = engines.musicMode === "managed";
    const acestepReady = managed
      ? this.runtime.componentReady("acestep") &&
        this.models.ready("acestep-v15")
      : !!engines.acestepDir;
    const music3 = music3Paths(this.settings);
    return {
      engines: [
        {
          id: "acestep",
          label: "ACE-Step · local",
          note: managed ? "songs + stems · managed engine" : "songs + stems · $0.00",
          available: acestepReady,
        },
        {
          id: "minimax-music3",
          label: "MiniMax-Music3 · local",
          note: "full songs · expressive vocals · up to 2 min",
          available: !!(music3.python && music3.modelDir),
        },
      ] satisfies LabEngine[],
      /** Music3's ceiling — the shared slider max stays ACE-Step's 420 */
      music3DurationMax: MUSIC3_MAX_DURATION,
      styleLibrary: [
        "Retro funk", "Sitcom brass", "Upbeat", "Lo-fi", "Orchestral",
        "Synthwave", "Jazz combo", "Cinematic", "Disco",
      ],
      durationMin: 5,
      durationMax: 420,
      descriptionMax: 500,
      lyricsMax: 4096,
      bpmRange: [30, 300] as [number, number],
      timesignatures: ["2", "3", "4", "6"],
      /** ACE-Step VALID_LANGUAGES (acestep/constants.py); "unknown" = model decides */
      languages: [
        "unknown", "ar", "az", "bg", "bn", "ca", "cs", "da", "de", "el", "en",
        "es", "fa", "fi", "fr", "he", "hi", "hr", "ht", "hu", "id",
        "is", "it", "ja", "ko", "la", "lt", "ms", "ne", "nl", "no",
        "pa", "pl", "pt", "ro", "ru", "sa", "sk", "sr", "sv", "sw",
        "ta", "te", "th", "tl", "tr", "uk", "ur", "vi", "yue", "zh",
      ],
      stepsDefault: 8,
      shiftDefault: 3.0,
      /** language/keyscale/timesignature reach the engine in managed mode only —
       * the external CLI has no flags for them */
      metadataManagedOnly: !managed,
      singVoices: cloned.map((v) => ({ id: v.id, label: v.name })),
    };
  }

  /** The Write lab: local GGUF models on the managed llama-server, plus the
   * house presets. A model is listed whether or not it is installed so the
   * lab can say what to download; `available` is what gates the button. */
  textCatalog() {
    const serverReady = this.runtime.componentReady("llama-cpp");
    const models = this.models
      .list()
      .filter((m) => m.use === "llm")
      .map((m) => {
        const ready = m.status.state === "installed" || m.status.state === "linked";
        const profile = llmProfile(m.id);
        return {
          id: m.id,
          label: m.name,
          note: ready
            ? `${Math.round(m.sizeBytes / 1e9)} GB · ~${profile.vramGb} GB VRAM · ${Math.round(profile.ctx / 1024)}k context`
            : "not installed — Settings → Models",
          available: serverReady && ready,
          description: m.description,
        };
      });
    return {
      models,
      server: {
        ready: serverReady,
        note: serverReady
          ? "llama.cpp server installed"
          : "Install the engine runtime (Settings → Engines) to get the llama.cpp server",
      },
      presets: TEXT_PRESETS.map(({ system: _system, ...p }) => ({
        ...p,
        // first installed preferred model, else the first installed model at all
        defaultModel:
          p.prefer.find((id) => models.some((m) => m.id === id && m.available)) ??
          models.find((m) => m.available && m.id !== HUMANIZER_MODEL_ID)?.id ??
          null,
      })),
      promptMax: 60000,
      maxTokensMax: 16384,
      notes: [
        "One model is resident at a time; switching models reloads (~20-40 s for a 27B).",
        "A 27B at Q5 needs most of the card — a render queued behind it evicts the LLM first.",
      ],
    };
  }

  sfxCatalog() {
    const { providers } = this.settings.get();
    const moss = mossSfxPaths(this.settings);
    return {
      engines: [
        {
          id: "elevenlabs",
          label: "ElevenLabs SFX · cloud",
          note: providers.falApiKey
            ? `crisp one-shots, animals, foley · ${falSfxEstimate(5)} per 5 s`
            : "needs a fal.ai API key",
          available: !!providers.falApiKey,
        },
        {
          id: "moss",
          label: "MOSS-SoundEffect · local",
          note: moss.python && moss.modelDir
            ? "heavy impacts, footfalls, ambience · $0.00 · ~25 s a take"
            : "not installed — set engines.mossSfxPython / mossSfxModelDir",
          available: !!(moss.python && moss.modelDir),
        },
      ] satisfies LabEngine[],
      cloudEngines: ["elevenlabs"],
      ratePerSecond: { elevenlabs: ELEVENLABS_SFX_RATE_PER_SEC, moss: 0 },
      durationMin: 0.5,
      durationMax: SFX_DURATION_MAX,
      /** MOSS has no natural-length mode — an unset duration renders this long */
      mossDefaultSeconds: MOSS_DEFAULT_SECONDS,
      mossSteps: MOSS_DEFAULTS.steps,
      mossCfg: MOSS_DEFAULTS.cfg,
      promptMax: 1000,
      countMax: 4,
      /** prompts that work: name the source, the action and the space */
      starters: [
        "Massive cinematic trailer impact with a deep sub boom and a long metallic tail",
        "Fast whoosh pass-by, airy and clean",
        "One heavy footstep on soft earth and grass, close, no reverb",
        "Calm night meadow ambience, crickets and a soft breeze",
        "Bright metallic shing of a sword drawn smoothly",
        "Magical shimmering sparkle rising, fairy dust",
      ],
    };
  }

  model3dCatalog() {
    const hy3d = hunyuan3dPaths(this.settings);
    const available = !!(hy3d.python && hy3d.dir);
    return {
      engines: [
        {
          id: "hunyuan3d-2.1",
          label: "Hunyuan3D-2.1 · local",
          // This engine is operator-owned, so "not installed" is not
          // actionable on its own — there is no managed install to press.
          // Say which half is missing and where it is looked for.
          note: available
            ? "image → textured mesh · ~3 min"
            : hy3d.dir
              ? `no venv at ${hy3d.dir}/.venv — set engines.hunyuan3dPython`
              : "no checkout with generate.py at D:/hunyuan3d — set engines.hunyuan3dDir",
          available,
        },
        {
          id: "idol",
          label: "Idol · local",
          note: "image → Gaussian splat (.ply) + mesh · ~30 s · ComfyUI",
          available:
            this.settings.get().engines.comfyMode === "managed"
              ? this.runtime.componentReady("comfy") && this.models.ready("idol")
              : true,
        },
      ] satisfies LabEngine[],
      /* Hi3D is a second stage, not a third engine in the picker: it needs a
       * finished mesh and the still it came from, so the lab offers it on a
       * selected model rather than in the composer. */
      refine: (() => {
        const hi3d = hi3dPaths(this.settings);
        const ok = !!(hi3d.python && hi3d.dir);
        return {
          id: "hi3d-1.0" as const,
          label: "Hi3D 1.0 · local",
          available: ok,
          note: ok
            ? "refines a mesh's geometry from its still · untextured"
            : "no Hi3D install at D:/hi3d — set engines.hi3dDir",
          defaults: HI3D_DEFAULTS,
          resolutions: [
            { value: 512, label: "512", note: "one pass · quickest" },
            { value: 1024, label: "1024", note: "two passes · the default" },
            { value: 1536, label: "1536", note: "three passes · CPU offload on 24 GB, slow" },
          ],
          license: HI3D_LICENSE,
        };
      })(),
      defaults: HUNYUAN3D_DEFAULTS,
      idolDefaults: { numGaussians: IDOL_DEFAULTS.numGaussians },
      /* Octree resolution is the one knob worth putting in front of someone:
       * it sets both the detail the marching cubes can resolve and most of
       * the shape stage's cost. The labels say what each tier is FOR, because
       * "384" tells you nothing about whether to pick it. */
      octreeChoices: [
        { value: 256, label: "Draft", note: "fastest · silhouette only" },
        { value: 384, label: "Standard", note: "the shipping default" },
        { value: 512, label: "Hero", note: "slowest · fine surface detail" },
      ],
      textureSizes: [512, 1024, 2048],
      /* The prompt path draws a concept still first. This is the framing the
       * shape model was trained on — one subject, plain background, even
       * light, no ground shadow — and getting it wrong costs the whole run,
       * so the lab owns the wrapper rather than leaving it to the operator. */
      conceptPrompt:
        "studio product photograph of {subject}, centered, three-quarter view, " +
        "floating on a pure white seamless background, soft even studio lighting, " +
        "subtle reflections, ultra sharp, high detail",
      /* Which engine draws the concept plate, for the prompt path. This is
       * the biggest quality lever on the finished mesh — the shape model can
       * only resolve what the plate actually shows — so it is a choice rather
       * than a hardcoded default. Only "generate" models qualify: an edit
       * model has nothing to edit here. */
      conceptModels: this.imageCatalog()
        .models.filter((m) => m.role === "generate" && m.available)
        .map((m) => ({ id: m.id, label: m.label.replace(/ · local$/, ""), note: m.note })),
      /** carried into every asset sidecar — the model's licence binds the output */
      license:
        "Tencent Hunyuan 3D 2.1 Community License — attribution required; not licensed in the EU, UK or South Korea.",
    };
  }

  videoCatalog() {
    const { engines, providers } = this.settings.get();
    const managed = engines.videoMode === "managed";
    // external mode queues on comfyUrl, whose install carries the LTX weights;
    // managed needs the runtime's ComfyUI plus the model-manager weight set
    const available = managed
      ? this.runtime.componentReady("comfy") &&
        this.models.ready("ltx-23-22b-fp8")
      : true;
    // H3 shares the LTX ComfyUI unless it has its own URL; a managed one counts
    // even while asleep, because the render starts it
    const h3Server =
      !!this.comfy.minimaxUrl() ||
      (!engines.minimaxUrl.trim() && managed && this.runtime.componentReady("comfy"));
    return {
      engines: [
        {
          id: "ltx2",
          label: "LTX-2.3",
          sub: managed ? "local · managed" : "local · free",
          note: "Best for local runs",
          available,
        },
        {
          id: "ltx25",
          label: "LTX-2.5",
          sub: managed ? "local · managed" : "local · free",
          note: "The 2.5 world model",
          // same ComfyUI as ltx2 (0.32.0+ carries the 2.5 nodes in core), its
          // own weight set; the adapter re-probes the version at render time
          available: managed
            ? this.runtime.componentReady("comfy") && this.models.ready("ltx-25-22b-int8")
            : true,
        },
        {
          id: "minimax-h3",
          label: "MiniMax-H3",
          sub: "local · free",
          note: "Speaks and scores itself",
          // its own ComfyUI (0.30.0+) and its own weights — neither is implied
          // by the LTX pipeline being set up
          // an empty minimaxUrl no longer means "unconfigured" — it means H3
          // shares the LTX ComfyUI, which is the normal setup on core 0.30+
          // a managed engine that is asleep has no URL yet, but an H3 render
          // boots it (minimaxUrlEnsured), so asleep is not unavailable
          available: h3Server && this.models.ready("minimax-h3-gguf"),
        },
        {
          id: "seedance",
          label: "Seedance 2.0",
          sub: "cloud · paid",
          note: "Quality fallback via fal.ai",
          available: !!providers.falApiKey,
        },
      ],
      engineNotes: {
        ltx2: "Renders on your GPU — $0.00",
        ltx25: !this.models.ready("ltx-25-22b-int8")
          ? "Weights not installed — Settings → Models → LTX 2.5 22B (int8), or link a " +
            "folder that already has them"
          : "Lightricks' 2.5 distilled 22B on your GPU — $0.00. Better fidelity and a much " +
            "stronger distilled pass than 2.3. Takes a voice take for ia2v lip-sync; with " +
            "none it scores the shot itself. No camera LoRAs or Director timeline yet — " +
            "those stay on LTX-2.3 for now." +
            (this.models.ready("ltx-25-prompt-enhancer")
              ? " Prompt enhancement is on by default (Gemma 4 E2B rewrites short prompts, reading " +
                "the start frame) — switch it off per render under Quality for a prompt written to " +
                "a structure, like multi-shot prose."
              : " Add LTX 2.5 Prompt Enhancer in Settings → Models to auto-expand short prompts."),
        "minimax-h3": !h3Server
          ? "Needs a ComfyUI on 0.30.0+ — the same one LTX uses will do (its core carries the " +
            "MiniMaxH3 nodes). Start it, or give H3 its own URL in Settings → Engines"
          : !this.models.ready("minimax-h3-gguf")
            ? "Weights not installed — Settings → Models → MiniMax-H3 (GGUF)"
            : "Renders picture AND its dialogue/SFX/music in one pass — $0.00, but " +
              "roughly 10× LTX's render time. 4–15s, no voice takes, no Director timeline." +
              (this.models.ready("minimax-h3-ref-gguf")
                ? " References are on: stills, clips and sound it carries forward."
                : " Add MiniMax-H3 Reference (GGUF) in Settings → Models to reference stills, " +
                  "clips and voices — and to edit a clip."),
        seedance: providers.falApiKey
          ? "Cloud render on your fal.ai account — 4–15s, optional start/end frame, or no " +
            "start frame at all. Priced by pixel volume: ≈ $0.13/s at 480p, $0.30/s at 720p, " +
            "$0.68/s at 1080p, $1.56/s at 4K — the button carries the exact estimate."
          : "Add your fal.ai API key in Settings → AI Providers to enable",
      } as Record<string, string>,
      // LTX 2.3 is length-agnostic — the graph derives frames as duration*24+1,
      // so the ceiling is VRAM, not the model (the shipped template defaults to
      // 9s). Seedance's API only offers 5s/10s, so its adapter rounds.
      durations: [
        "3 seconds",
        "4 seconds",
        "5 seconds",
        "6 seconds",
        "8 seconds",
        "10 seconds",
        "12 seconds",
        "15 seconds",
        "20 seconds",
      ],
      // Every side here MUST divide by 64, not 32. The x2 spatial upscaler runs
      // the base pass at half resolution, so 32 is the latent stride but 64 is
      // the pipeline's real constraint — ComfyUI silently floors anything else
      // and the take comes back a size nobody chose. Measured 2026-08-02: a
      // 608 × 1088 request rendered 576 × 1088 (608 = 64 × 9.5), which is how
      // this was found. Aurea never sees the snap, so a wrong preset here is
      // invisible until you ffprobe the output.
      //
      // 576 × 1088 was also not the 9:16 it claimed (0.529). 576 × 1024 is
      // exact 9:16, costs less (590k vs 627k px), and because the start frame
      // is centre-cropped to the render aspect, it keeps 98.4% of a 768 × 1344
      // keyframe's width where 576 × 1088 kept 92.6%. It is the only true 9:16
      // on the 64 grid at a sane cost — the next one up is 1152 × 2048, 4× the
      // pixels.
      //
      // The last two are MiniMax-H3's native canvas — a 768 short edge, which
      // is what it was trained on and what its own workflows ship. They are
      // also both multiples of 64, so they stay legal for LTX; the reverse
      // isn't a problem either, since H3 only needs multiples of 32 and every
      // preset above already is one.
      resolutions: VIDEO_RESOLUTIONS,
      resolutionsByEngine: VIDEO_RESOLUTIONS_BY_ENGINE,
      /** the LTX-only control surface, stated so the UI and the Director draw
       * from one place; whether THIS install can do each of them is the live
       * question labs.video.capabilities answers */
      ltx: {
        /** 48 doubles frames for the same seconds — smoother, ~2× render time */
        fpsOptions: [24, 48],
        /** draft skips the ×2 upscale + refine stage: half-size picture in
         * well under half the time, for blocking a shot rather than keeping it */
        draft: true,
        /** simple-path guide frames: an end frame the take lands on, plus up
         * to 8 mid-shot anchors (the Director timeline has its own lane) */
        keyframesMax: 8,
        /** stackable adapter LoRAs per render */
        lorasMax: 3,
        /** camera-control moves the payload can name — capabilities.cameraLoras
         * says which are installed (the Lightricks set loads on 2.3 despite its
         * 19b name; see resolveCameraLoras). A move with no weight falls back
         * to the cinematography bank's prose. */
        cameraMoves: [
          "dolly-in",
          "dolly-out",
          "dolly-left",
          "dolly-right",
          "jib-up",
          "jib-down",
          "static",
        ],
        /** the 2.5 Gemma enhancer's weights are installed — payload.enhance
         * chooses per render (false = the prompt reaches the encoder
         * verbatim, which multi-shot prose requires) */
        enhancer25: this.models.ready("ltx-25-prompt-enhancer"),
      },
      promptMax: 1000,
      tip: "The start frame anchors identity — generate it in the Image lab first, then describe the motion here.",
      /** The Shot Director surface, stated rather than discovered: what a spec
       * may hold (the schema's own ceilings) and the handful of rules that are
       * measured facts about LTX, not preferences. Whether this machine can
       * actually run a Director shot is a separate, live question —
       * labs.video.capabilities probes the node pack and the weights. */
      director: {
        limits: {
          keyframes: 24,
          promptZones: 12,
          audio: 12,
          refs: MAX_SHEET_REFS,
          durationSecMax: 30,
          fpsMax: 60,
          /** past this much open air between voice takes, LTX improvises */
          openAirWarnSec: OPEN_AIR_WARN_SEC,
        },
        rules: [
          "Every time is in seconds; the builder converts to frames and snaps the clip to LTX's 8n+1 rule.",
          "Prompt beats tile the shot in order from 0s — the first beat starts the take and the last one stretches to the end.",
          "A beat must NAME the character who speaks and say the others keep their mouths closed; that is what localises lip-sync when two characters share a frame.",
          `Keep open air between voice takes under ~${OPEN_AIR_WARN_SEC}s — LTX fills a longer gap with invented dialogue, not room tone (measured 2026-07-25).`,
          "Cast references and a motion reference share the single IC-LoRA slot: a shot can carry one or the other, never both.",
          "A retake re-renders one window of a finished take in place. It ignores keyframes, beats and the audio lane, takes its length/rate/size from the source, opens up to 8 frames early, and fixes artefacts rather than choreography.",
        ],
      },
      /** MiniMax-H3's control surface is the prompt and nothing else — there
       * is no timeline node, no audio lane, no IC-LoRA. Everything a caller
       * can steer, it steers by writing it down, so the shape of a good H3
       * prompt is part of the API rather than a style note. */
      minimax: {
        limits: {
          durationSecMin: 4,
          /* H3's own trained window. Past it a shot is legal but has to be
           * chunked, which is a different sampler and a different cost — see
           * longForm below, and ask it, not this, for the real ceiling. */
          durationSecMax: this.runtime.componentReady("endless-sampler") ? 120 : 15,
          fps: 24,
          /** the canvas H3 was trained on; sides must be multiples of 32 */
          shortEdge: 768,
          /** the 2K ceiling — ~2.1 MP frames render, at roughly 2.4× the
           * native tier's time and VRAM; the training canvas is still 768 */
          maxMegapixels: 2.1,
        },
        rules: [
          "Do NOT attach a voice take — H3 performs the dialogue itself. A take passed here is rejected, not mixed in.",
          "Write the prompt as labelled blocks: a look/mood line, then 'Timeline:' with [0s-2.5s] style beats, then 'Camera:', then 'Audio:'.",
          "The 'Audio:' block is the whole soundtrack — name the speaker and quote their line for dialogue, and describe the SFX and score in the same paragraph. Anything left unsaid, H3 invents.",
          "Length snaps up to the model's 17k+5 frame grid at 24fps (5s = 124 frames); the request is never rounded short.",
          "Both a first and a last frame are optional: none = text-to-video, first only = animate forward, both = the take must land on the last one.",
          "Roughly 10x LTX-2.3's render time for the same length on the same card — budget it as a hero shot, not a draft.",
          "The 2K presets render ~2.4× the pixels of the native 768-edge canvas — sharper stills-like frames, but the model was trained at 768, so treat 2K as a finishing choice and expect the wait to scale with the pixels.",
          "SageAttention (Settings → Engines → MiniMax-H3 tuning) is on by default and the managed runtime installs it. Measured on a 3090 Ti at 1344x768 x 107 frames: 40 s/step to 30 s/step, 454s to 383s end to end — the fixed ~2 min of weight loading is why the whole render moves less than the steps do. The toggle is dropped silently when the install has no KJ node.",
          "Quality has three rungs: Draft (LightX2V 4-step distill), Standard (their 8-step), and Final (the model's own 25-step schedule, no LoRA). Block in Draft, deliver in Standard or Final.",
          "Past ~15s the shot is sampled in chunks by the HR Endless Sampler, which carries the finished tail of each chunk into the next and runs Gemma 4 between them to rewrite the prompt for what comes next.",
          "A chunked prompt MUST carry shot markers, and the node validates them: [Shot 1] opens at frame 0 and takes NO timestamp; every later marker takes one — '[Shot 2] At 00:10.000,' — numbered sequentially from 1 with strictly increasing times. A long prompt with no [Shot 1] is rejected.",
        ],
        /** Draft and Standard on H3 = LightX2V's distilled LoRAs, gated on
         * their own download the way the reference head is */
        turbo: { available: this.models.ready("minimax-h3-turbo-lora") },
        /* H3's only camera control. Gated on its own small download, and
         * reported the same way turbo is — the panel hides a control nobody
         * can use rather than locking one nobody can unlock. */
        camera: {
          available: this.models.ready("minimax-h3-camera-lora"),
          /* the payload's move ids the H3 weight has words for. `dolly-left/
           * right` are handheld tracking on this LoRA, which is why the panel
           * shows the LTX names and the adapter does the translating. */
          moves: [
            "dolly-in",
            "dolly-out",
            "dolly-left",
            "dolly-right",
            "jib-up",
            "jib-down",
            "static",
          ],
        },
        /* Which checkpoint each head will actually load. w4a8 wins whenever it
         * is installed — it is the same model, smaller and faster — but that
         * makes it an invisible substitution, and "which model am I running"
         * has to be answerable without reading a job's detail line after the
         * fact. The panel shows this next to Quality. */
        weights: {
          fl2va: this.models.ready("minimax-h3-w4a8")
            ? ("w4a8" as const)
            : ("gguf" as const),
          ref2va: this.models.ready("minimax-h3-ref-w4a8")
            ? ("w4a8" as const)
            : ("gguf" as const),
        },
        /** Shots past H3's own window, sampled as a chain of chunks by the HR
         * Endless Sampler. A pinned custom-node pack rather than a download, so
         * this asks the runtime, not the model manager. The ladder is H3-only
         * on purpose: the shared one tops out at 20s because that is where LTX
         * stops fitting, and these lengths would OOM it. */
        longForm: {
          available: this.runtime.componentReady("endless-sampler"),
          /* every entry says "seconds" on purpose — the panel reads a length
           * with parseInt, so "2 minutes" would render as a 2-second shot */
          durations: ["30 seconds", "45 seconds", "60 seconds", "90 seconds", "120 seconds"],
          durationSecMax: 120,
        },
        /** H3's OTHER head. Same model, different checkpoint and node: instead
         * of a first frame it takes things to carry forward — stills, clips,
         * sound — and that is also the only way to edit an existing clip on
         * this engine. Gated on its own 15.6 GB download. */
        reference: {
          available: this.models.ready("minimax-h3-ref-gguf") || this.models.ready("minimax-h3-ref-w4a8"),
          /** which ref2va checkpoints a reference take can render on
           * (payload.minimaxRefBase). Singularity is a full fine-tune: name a
           * style in the prompt ("photorealistic", "cinematic CG") and keep
           * it under ~5,000 characters. */
          bases: [
            { id: "stock", label: "Stock", available: true },
            {
              id: "singularity",
              label: "Singularity v1.3",
              note: "community fine-tune · name a style in the prompt",
              available: this.models.ready("minimax-h3-singularity-w4a8"),
            },
          ],
          /** akatz-ai Character Swap v1.5 (payload.minimaxCharSwap): one clip as
           * <Video 1>, the character as <Picture 1>, Standard quality */
          charSwap: {
            available: this.models.ready("h3-charswap-lora"),
            prompt:
              "Replace the person in <Video 1> with the character in <Picture 1>. Keep the reference " +
              "character's face, hair and clothing. Follow the source performance's pose, gaze, " +
              "expression and movement. Preserve the scene and the other people.",
          },
          limits: {
            images: 9,
            videos: 3,
            /** standalone sound clips, on top of any clip soundtracks */
            audios: 3,
            /** per reference clip; longer than the take itself is thrown away */
            videoLengthSecMax: 15,
          },
          rules: [
            "Pass references as payload.minimaxRefs — { images: [relPath], videos: [{ video, startSec, lengthSec, useItsAudio }], audios: [relPath], imageSize }.",
            "The prompt MUST name them: references are presented as <Picture 1>…, <Video 1>…, <Audio 1>… and an unnamed reference conditions the shot without ever being given a role.",
            "Ordinals are 1-based per type, and a clip's own soundtrack takes an <Audio> number of its OWN, before any standalone sound — one clip-with-audio plus one voice clip means the voice is <Audio 2>.",
            "There are no keyframes in this mode. A still that must open the shot goes in as a reference image, not as startFrame — passing one is an error.",
            "To EDIT a clip, reference the clip and describe the change ('keep <Video 1>'s staging and camera, restyle it as…'). The take is regenerated, not composited, so expect a new performance of the same idea.",
            "Reference frames are re-encoded to 24fps and ride through every sampling step — keep clips to a few seconds; 15s of reference costs like a second render.",
            "A reference clip raises peak VRAM by a few GB over the same shot with stills (measured: 2.9 GB for 3 seconds), which is why the render starts by clearing the ComfyUI's memory. Expect the weights to reload.",
            "imageSize 'match' scales stills to the render's pixel area; 'max' uses a 2048px short edge for stronger identity and is several times slower.",
          ],
        },
      },
    };
  }

  /** Which LTX features the video engine can reach right now (Director
   * timeline, attention patches, multi-subject refs, end-frame guides,
   * adapter LoRAs). Probed live against the ComfyUI that videoMode points at —
   * never boots one to find out. The MiniMax instance is probed separately;
   * it is a different install and shares nothing with the LTX one. */
  async videoCapabilities(): Promise<VideoCapabilities & { minimax: MinimaxCapabilities }> {
    const { engines } = this.settings.get();
    const mode = engines.videoMode;
    const url = await this.comfy.idleUrlResolved(mode);
    // a cold managed engine has no URL to probe, but its node surface is known
    // from the pinned packs the runtime installed — see InstalledPacks
    const installed = {
      director: this.runtime.componentReady("director-nodes"),
      kjnodes: this.runtime.componentReady("kjnodes"),
      comfy: this.runtime.componentReady("comfy"),
    };
    const [ltx, minimax] = await Promise.all([
      probeVideoCapabilities(url, mode, installed),
      probeMinimaxCapabilities(
        await this.comfy.minimaxUrlResolved(),
        // no URL because the shared managed engine is cold, not because H3 is
        // unconfigured — kjnodes is installed, so Sage comes back with it
        mode === "managed" && !engines.minimaxUrl.trim() && installed.kjnodes,
      ),
    ]);
    // discovery is a silent override otherwise: say so, so the setting that no
    // longer matches reality is visible rather than mysterious
    const configured = engines.comfyUrl.replace(/\/$/, "");
    if (mode === "external" && url && url !== configured) {
      ltx.note = [`Using the ComfyUI on ${url} — nothing answered at ${configured}.`, ltx.note]
        .filter(Boolean)
        .join(" ");
    }
    // nothing usable found, but something WAS listening — say which, so the
    // lab reads as "wrong ComfyUI" rather than "half the features vanished"
    // also when a ComfyUI WAS adopted but has no Director pack: "which install
    // is this and what is it missing" beats a bare greyed-out toggle
    const why =
      mode === "external" && (!url || !ltx.director) ? this.comfy.lastDiscoveryNote() : null;
    if (why) ltx.note = why;
    // the ×2 finish is a weight, not a node: a cold managed engine can't list
    // its lora folder yet, but the model store knows whether it was installed
    if (!ltx.reachable && mode === "managed" && this.models.ready("ltx-25-spatial-upscaler-ic")) {
      ltx.finishUpscale = true;
    }
    return { ...ltx, minimax };
  }
}

/** slice a prompt/script into a job-card title */
const title = (text: string, max = 44) => {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean || "Untitled";
};

/** engine names for the local image models the chains above don't name */
const LOCAL_IMAGE_ENGINE: Record<string, string> = {
  kromoss: "Kromoss",
  "ideogram-4.6": "Ideogram 4.6",
};

/** lab generate input → the job the engine runs; catalogs name the engines */
export function labEnqueue(payload: JobPayload, project: string): EnqueueJobResolved {
  const base = { priority: "interactive" as const, project: `/${project}`, payload };
  switch (payload.type) {
    case "image": {
      const cloud = isFalImageModel(payload.model);
      return {
        ...base,
        title: title(payload.prompt),
        kind: "image",
        engine:
          payload.model === "z-image"
            ? "z-image-turbo"
            : payload.model === "qwen-edit"
              ? "Qwen Edit 2509"
              : payload.model === "h3-image"
                ? "MiniMax-H3-Image"
                : cloud
                ? `${FAL_IMAGE_MODELS[payload.model].label} · fal.ai`
                : LOCAL_IMAGE_ENGINE[payload.model] ?? "Krea 2",
        detail: [
          // an auto-sized cloud edit has no aspect of its own — it inherits
          // the references', so claiming one on the card would be a lie
          (cloud || payload.model === "h3-image" || payload.model === "ideogram-4.6") &&
          payload.refs.length &&
          payload.sizeMode === "auto"
            ? "auto size"
            : payload.aspect,
          `${payload.count} image${payload.count === 1 ? "" : "s"}`,
          payload.refs.length
            ? `${payload.refs.length} ref${payload.refs.length === 1 ? "" : "s"}`
            : "",
          payload.mask ? "masked" : "",
          // says why a picture nobody asked for is in the queue
          payload.cover ? "cover art" : "",
          // what the adapter will actually send — xhigh/max clamp to high on legacy
          cloud ? clampFalImageQuality(payload.model, payload.quality) : "",
          payload.preset ?? "",
          cloud
            ? falImageEstimate(payload.quality, payload.count, payload.width, payload.height, payload.model, payload.refs.length)
            : "",
        ]
          .filter(Boolean)
          .join(" · "),
      };
    }
    case "imageDeck":
      return {
        ...base,
        // decks are bulk work — don't starve interactive lab jobs
        priority: "batch",
        title: payload.deckName,
        kind: "image",
        engine:
          payload.model === "z-image"
            ? "z-image-turbo"
            : payload.model === "h3-image"
              ? "MiniMax-H3-Image"
              : LOCAL_IMAGE_ENGINE[payload.model] ?? "Krea 2",
        detail: `deck · ${payload.prompts.length} image${payload.prompts.length === 1 ? "" : "s"} · ${payload.aspect}${payload.preset ? ` · ${payload.preset}` : ""}`,
      };
    case "imageUpscale": {
      const stem = payload.source.split("/").pop() ?? payload.source;
      const refine = payload.mode === "refine";
      return {
        ...base,
        title: `Upscale — ${stem.replace(/\.[^.]+$/, "")}`,
        kind: "image",
        engine: refine ? "Qwen Edit · Upscale2K" : "Real-ESRGAN x4+",
        detail: refine ? `refine · ~${payload.targetLongEdge}px long edge` : "fast · 4× · no new detail",
      };
    }
    case "tts":
      return {
        ...base,
        title: title(payload.text),
        kind: "tts",
        engine:
          payload.engine === "qwen"
            ? "Qwen3-TTS"
            : payload.engine === "dramabox"
              ? "DramaBox"
              : "Chatterbox",
        detail:
          payload.engine === "dramabox"
            ? `${cap(payload.voice)} · seed ${payload.seed ?? 42} · cfg ${payload.cfgScale ?? 2.5}`
            : `${cap(payload.voice)} · emotion ${payload.emotion.toFixed(2)}`,
      };
    case "voiceConvert":
      return {
        ...base,
        title: `Convert to ${cap(payload.voice)}`,
        // chained music conversions ship a song — file it on the music shelf
        kind: payload.context === "music" ? "music" : "tts",
        engine: payload.engine === "rvc" ? "RVC v2 · Replicate" : "Seed-VC",
        detail:
          payload.engine === "rvc"
            ? `${payload.mode === "sing" ? "singing" : "speech"}${
                payload.mode === "sing"
                  ? {
                      auto: " · pitch auto-match",
                      none: "",
                      "octave-down": " · octave down",
                      "octave-up": " · octave up",
                    }[payload.pitchMode ?? "auto"]
                  : ""
              } · trained voice model · cloud ${RVC_CONVERT_ESTIMATE}`
            : `${payload.mode === "sing" ? "singing" : "speech"} · ${payload.diffusionSteps} steps${
                payload.mode === "sing" && payload.semitoneShift !== 0
                  ? ` · ${payload.semitoneShift > 0 ? "+" : ""}${payload.semitoneShift} st`
                  : ""
              }`,
      };
    case "rvcTrain":
      return {
        ...base,
        title: `Train RVC voice — ${cap(payload.voice)}`,
        kind: "tts",
        engine: "RVC v2 · Replicate",
        detail: `48k · v2 · 50 epochs · cloud ${RVC_TRAIN_ESTIMATE}`,
      };
    case "music":
      return {
        ...base,
        title: title(payload.description),
        kind: "music",
        engine: payload.engine === "minimax-music3" ? "MiniMax-Music3" : "ACE-Step",
        detail: [
          `${payload.durationSec}s`,
          payload.duet ? "duet" : payload.arrangement,
          payload.bpm !== undefined ? `${payload.bpm} bpm` : "",
          payload.seed !== undefined ? `seed ${payload.seed}` : "",
          payload.styles.join(", "),
        ]
          .filter(Boolean)
          .join(" · "),
      };
    case "sfx":
      return {
        ...base,
        title: title(payload.prompt),
        kind: "sfx",
        engine: payload.engine === "moss" ? "MOSS-SoundEffect" : "ElevenLabs SFX",
        detail: [
          payload.durationSec !== undefined
            ? `${payload.durationSec}s`
            : payload.engine === "moss" ? `${MOSS_DEFAULT_SECONDS}s` : "auto length",
          payload.loop ? "loop" : "",
          payload.engine === "moss" ? "local · $0.00" : `cloud ${falSfxEstimate(payload.durationSec)}`,
        ]
          .filter(Boolean)
          .join(" · "),
      };
    case "coverage": {
      const stem = payload.source.split("/").pop() ?? payload.source;
      return {
        ...base,
        title: `Coverage — ${stem.replace(/\.[^.]+$/, "")}`,
        kind: "image",
        engine: "MiniMax-H3 (ref2va)",
        detail: [
          `${COVERAGE_ANGLES.length} angles`,
          payload.tier === "draft" ? "Draft" : "Standard",
          payload.resolution,
          payload.location || "",
          payload.seed !== undefined ? `seed ${payload.seed}` : "",
        ]
          .filter(Boolean)
          .join(" · "),
      };
    }
    case "text": {
      const preset = textPreset(payload.preset, payload.mode);
      return {
        ...base,
        title: payload.name ?? title(payload.prompt),
        kind: "text",
        engine: payload.model.replace(/^llm-/, ""),
        detail: [preset.label, `≤${payload.maxTokens} tokens`].join(" · "),
      };
    }
    case "model3d": {
      const stem = payload.source.split("/").pop() ?? payload.source;
      return {
        ...base,
        title: payload.name ?? stem.replace(/\.[^.]+$/, ""),
        kind: "model3d",
        engine: payload.engine === "idol" ? "Idol" : payload.engine === "hi3d-1.0" ? "Hi3D 1.0" : "Hunyuan3D-2.1",
        detail: payload.engine === "hi3d-1.0" ? [
          "geometry refine",
          `${payload.resolution ?? HI3D_DEFAULTS.resolution}`,
          payload.maxFaces ? `≤${payload.maxFaces} faces` : "",
          payload.seed !== undefined ? `seed ${payload.seed}` : "",
        ].filter(Boolean).join(" · ") : payload.engine === "idol" ? [
          "Gaussian splat + mesh",
          `${payload.numGaussians ?? IDOL_DEFAULTS.numGaussians} gaussians`,
          payload.removeBackground === false ? "keeps alpha" : "",
          payload.seed !== undefined ? `seed ${payload.seed}` : "",
        ].filter(Boolean).join(" · ") : [
          payload.textured ? "shape + PBR texture" : "shape only",
          `octree ${payload.octree ?? HUNYUAN3D_DEFAULTS.octree}`,
          payload.textured ? `${payload.textureSize ?? HUNYUAN3D_DEFAULTS.textureSize}px maps` : "",
          payload.seed !== undefined ? `seed ${payload.seed}` : "",
        ]
          .filter(Boolean)
          .join(" · "),
      };
    }
    case "video": {
      const seedance = payload.engine === "seedance";
      const minimax = payload.engine === "minimax-h3";
      const d = payload.director;
      // a Director shot is a timeline, so the rail says what's on it rather
      // than the single "lip-sync" flag the one-take path could get away with
      const voices = d ? d.audio.length : payload.audio ? 1 : 0;
      if (payload.finish) {
        // a finish is named for the take it finishes, not for its prompt
        const stem = (payload.finish.source.split("/").pop() ?? payload.finish.source).replace(/\.[^.]+$/, "");
        return {
          ...base,
          title: payload.finish.mode === "refine" ? `Full render · ${stem}` : `Finish ×2 · ${stem}`,
          kind: "video",
          engine: "LTX-2.5",
          detail: [
            payload.finish.mode === "refine"
              ? "refine pass over the draft's latents · same blocking"
              : "Pixel Spatial Upscaler IC-LoRA",
            payload.resolution,
            `${payload.durationSec}s`,
            payload.finish.mode === "upscale" && payload.finish.strength < 1
              ? `strength ${payload.finish.strength}`
              : "",
          ]
            .filter(Boolean)
            .join(" · "),
        };
      }
      return {
        ...base,
        title: title(payload.prompt),
        kind: "video",
        engine: seedance
          ? "Seedance"
          : minimax
            ? "MiniMax-H3"
            : payload.engine === "ltx25"
              ? "LTX-2.5"
              : "LTX-2.3",
        detail: [
          payload.resolution,
          `${payload.durationSec}s`,
          payload.fps !== 24 ? `${payload.fps}fps` : "",
          payload.fast ? (minimax ? "draft · 8-step Turbo" : "draft · half-size") : "",
          payload.endFrame && !minimax ? "end frame" : "",
          payload.keyframes.length
            ? `${payload.keyframes.length} anchor${payload.keyframes.length === 1 ? "" : "s"}`
            : "",
          payload.loras.length || payload.cameraLora
            ? `${payload.loras.length + (payload.cameraLora ? 1 : 0)} LoRA${
                payload.loras.length + (payload.cameraLora ? 1 : 0) === 1 ? "" : "s"
              }`
            : "",
          d ? `Director · ${d.keyframes.length} keyframe${d.keyframes.length === 1 ? "" : "s"}` : "",
          d && d.promptZones.length ? `${d.promptZones.length} beats` : "",
          voices ? (d ? `${voices} voice${voices === 1 ? "" : "s"}` : "lip-sync") : "",
          seedance ? seedanceEstimate(payload.durationSec, payload.resolution) : "",
          // the reason to pick H3 is that the take arrives already scored —
          // worth saying on the card, since nothing else here produces sound
          minimax ? "native audio" : "",
          // and which of H3's two heads is running, since they cost differently
          minimax && hasMinimaxRefs(payload.minimaxRefs)
            ? `${
                payload.minimaxRefs!.images.length +
                payload.minimaxRefs!.videos.length +
                payload.minimaxRefs!.audios.length
              } refs`
            : "",
        ]
          .filter(Boolean)
          .join(" · "),
      };
    }
    default:
      throw new Error("not a lab payload");
  }
}
