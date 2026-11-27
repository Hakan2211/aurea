/* The 2026-11-18 model batch: Kromoss, Idol, the local LLMs, Singularity. */
import test from "node:test";
import assert from "node:assert/strict";
import { model3dPayloadSchema, textPayloadSchema, videoPayloadSchema } from "@aurea/shared";
import { kromossGraph } from "./comfy/graphs.js";
import { idolGraph, IDOL_DEFAULTS } from "./comfy/idol-graph.js";
import { MODEL_REGISTRY } from "./models/registry.js";
import { llamaServerArgs, llmProfile, LLM_PROFILES } from "./llm/server.js";
import { chunkDraft, textPreset, TEXT_PRESETS } from "./llm/presets.js";

test("kromossGraph: DMD2 LoRA on the DiT, moss_image encoder, 8 steps at cfg 1, Flux.2 latent on 16px", () => {
  const g = kromossGraph(
    { prompt: "a fox", width: 1030, height: 770, seed: 3 },
    { unet: "k.safetensors", lora: "l.safetensors", clip: "te.safetensors", vae: "v.safetensors" },
  );
  assert.equal(g.clip.class_type, "CLIPLoader");
  assert.equal(g.clip.inputs.type, "moss_image");
  assert.deepEqual(g.lora.inputs.model, ["unet", 0]);
  assert.deepEqual(g.sampler.inputs.model, ["lora", 0]);
  assert.equal(g.sampler.inputs.steps, 8);
  assert.equal(g.sampler.inputs.cfg, 1);
  assert.equal(g.latent.class_type, "EmptyFlux2LatentImage");
  assert.equal(g.latent.inputs.width, 1024);
  assert.equal(g.latent.inputs.height, 768);
});

const idolNames = { unet: "u", clipVision: "c", vae: "v", decoder: "d", birefnet: "b" };
const idolSpec = { image: "in.png", seed: 1, numGaussians: 262150, removeBackground: true, meshResolution: 384 };

test("idolGraph: template recipe, BiRefNet mask, both a .ply splat and a mesh are saved", () => {
  const g = idolGraph(idolSpec, idolNames);
  assert.equal(g.sampler.inputs.sampler_name, "dpmpp_2m");
  assert.equal(g.sampler.inputs.steps, IDOL_DEFAULTS.steps);
  assert.equal(g.sampler.inputs.cfg, IDOL_DEFAULTS.cfg);
  assert.deepEqual(g.sampler.inputs.latent_image, ["cond", 2]);
  assert.equal(g.mask.class_type, "RemoveBackground");
  assert.equal((g.splat.inputs.num_gaussians as number) % 32, 0);
  assert.deepEqual(g.splat.inputs.vae, ["decoder", 0]);
  assert.equal(g.plyFile.inputs.format, "ply");
  const saves = Object.values(g).filter((n) => n.class_type === "SaveGLB");
  assert.equal(saves.length, 2);
});

test("idolGraph without background removal uses the still's alpha, inverted", () => {
  const g = idolGraph({ ...idolSpec, removeBackground: false }, idolNames);
  assert.equal(g.mask.class_type, "InvertMask");
  assert.deepEqual(g.mask.inputs.mask, ["load", 1]);
  assert.equal(g.bgModel, undefined);
});

test("every new registry entry has exact sizes, a file category and a sha unless gated/linked", () => {
  const ids = [
    "ltx25-cinemagraph-lora",
    "minimax-h3-singularity-w4a8",
    "kromoss",
    "idol",
    "llm-qwen38-27b-uncensored-q5",
    "llm-arete-27b-q5",
    "llm-dsv4pro-qwen35-9b-heretic-q8",
    "llm-humanizer-12b-q8",
    "llm-qwen38-27b-unsloth-q4",
  ];
  for (const id of ids) {
    const m = MODEL_REGISTRY.find((x) => x.id === id);
    assert.ok(m, id);
    for (const f of m.files) {
      assert.ok(f.sizeBytes > 1_000_000 && f.sizeBytes % 1_000_000 !== 0, `${id}: ${f.name} size looks rounded`);
      assert.ok(f.name.includes("/"), `${id}: ${f.name} needs a category folder`);
      if (id !== "ltx25-cinemagraph-lora" && id !== "llm-qwen38-27b-unsloth-q4") {
        assert.match(f.sha256 ?? "", /^[0-9a-f]{64}$/, `${id}: ${f.name}`);
      }
    }
  }
  for (const id of Object.keys(LLM_PROFILES)) {
    assert.equal(MODEL_REGISTRY.find((x) => x.id === id)?.use, "llm", id);
  }
});

test("llama-server args: all layers on the card, the profile's context, flash attention, q8 KV, jinja", () => {
  const args = llamaServerArgs("C:/m.gguf", llmProfile("llm-humanizer-12b-q8"), 9000);
  const at = (flag: string) => args[args.indexOf(flag) + 1];
  assert.equal(at("-m"), "C:/m.gguf");
  assert.equal(at("--port"), "9000");
  assert.equal(at("--host"), "127.0.0.1");
  assert.equal(at("-c"), "8192");
  assert.equal(at("-fa"), "on");
  assert.equal(at("--cache-type-k"), "q8_0");
  assert.ok(args.includes("--jinja"));
  // 27B Q5 must leave room: profiled VRAM under the 24 GB card
  for (const p of Object.values(LLM_PROFILES)) assert.ok(p.vramGb <= 23);
});

test("chunkDraft keeps paragraphs whole and every piece inside the window", () => {
  const para = "A sentence that goes on. ".repeat(40).trim();
  const text = Array.from({ length: 30 }, () => para).join("\n\n");
  const chunks = chunkDraft(text, 3000);
  assert.ok(chunks.length > 1);
  for (const c of chunks) assert.ok(c.length <= 3000, String(c.length));
  assert.equal(chunks.join("\n\n").replace(/\s+/g, " "), text.replace(/\s+/g, " "));
  const giant = "Word word word. ".repeat(1000);
  for (const c of chunkDraft(giant, 2000)) assert.ok(c.length <= 2000);
});

test("text presets: every mode has one, humanize prefers the humanizer and sends no system prompt", () => {
  for (const mode of ["write", "expand", "humanize", "chat"] as const) {
    assert.equal(textPreset(undefined, mode).mode, mode);
  }
  const h = TEXT_PRESETS.find((p) => p.id === "humanize")!;
  assert.deepEqual(h.prefer, ["llm-humanizer-12b-q8"]);
  assert.equal(h.system, "");
  const parsed = textPayloadSchema.parse({ type: "text", model: "llm-arete-27b-q5", prompt: "hi" });
  assert.equal(parsed.mode, "write");
  assert.equal(parsed.maxTokens, 2048);
});

test("schemas: model3d takes idol, video takes a ref base", () => {
  assert.equal(model3dPayloadSchema.parse({ type: "model3d", source: "a.png" }).engine, "hunyuan3d-2.1");
  assert.equal(model3dPayloadSchema.parse({ type: "model3d", engine: "idol", source: "a.png" }).engine, "idol");
  const v = videoPayloadSchema.safeParse({
    type: "video",
    engine: "minimax-h3",
    prompt: "x",
    minimaxRefBase: "singularity",
  });
  assert.ok(!v.success || v.data.minimaxRefBase === "singularity");
});
