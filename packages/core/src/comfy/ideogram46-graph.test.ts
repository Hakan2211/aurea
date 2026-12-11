import assert from "node:assert/strict";
import { test } from "node:test";
import { ideogram46Graph, IDEOGRAM46_DEFAULTS } from "./graphs.js";
import { isIdeogramCaption } from "../adapters/comfy-image.js";
import { MODEL_REGISTRY } from "../models/registry.js";

const names = { unet: "dit.safetensors", clip: "te.safetensors", magicLora: "mp.safetensors", vae: "vae.safetensors" };
const spec = { prompt: 'a poster reading "OPEN"', width: 1730, height: 1150, seed: 7 };

test("ideogram46Graph t2i: official 4.6 schedule, no CFG, Flux.2 latent on the 32 grid", () => {
  const g = ideogram46Graph(spec, names);
  assert.equal(g.clip.class_type, "CLIPLoader");
  assert.equal(g.clip.inputs.type, "ideogram4");
  assert.equal(g.guider.class_type, "BasicGuider");
  assert.equal(g.sigmas.class_type, "Ideogram4Scheduler");
  assert.equal(g.sigmas.inputs.steps, 12);
  assert.equal(g.sigmas.inputs.mu, IDEOGRAM46_DEFAULTS.mu);
  assert.equal(g.sigmas.inputs.std, 2.25);
  assert.equal(g.sigmas.inputs.alpha, 0.25);
  assert.equal(g.latent.class_type, "EmptyFlux2LatentImage");
  assert.equal(g.latent.inputs.width, 1728);
  assert.equal(g.latent.inputs.height, 1152);
  assert.deepEqual(g.sampler.inputs.latent_image, ["latent", 0]);
  // no magic prompt asked for: the prompt is encoded as typed
  assert.equal(g.positive.inputs.text, spec.prompt);
  assert.equal(g.magic, undefined);
  assert.equal(g.reference, undefined);
  assert.deepEqual(g.save.inputs.images, ["decode", 0]);
});

test("ideogram46Graph magic prompt: LoRA on the encoder only, caption encoded without it", () => {
  const g = ideogram46Graph(spec, names, { magicPrompt: true });
  assert.equal(g.magicLora.inputs.strength_model, 0);
  assert.equal(g.magicLora.inputs.strength_clip, 1);
  assert.deepEqual(g.magic.inputs.clip, ["magicLora", 1]);
  assert.equal(g.magic.inputs.width, 1728);
  assert.deepEqual(g.positive.inputs.text, ["magic", 0]);
  assert.deepEqual(g.positive.inputs.clip, ["clip", 0]);
});

test("ideogram46Graph edit on Auto size: reference latents, Picture 1's latent, snapback", () => {
  const g = ideogram46Graph({ ...spec, width: 1000, height: 1500 }, names, {
    refs: ["a.png", "b.png"],
    magicPrompt: true,
    refSized: true,
  });
  assert.equal(g.reference.class_type, "ReferenceMultiLatent");
  assert.deepEqual(g.reference.inputs["images.image0"], ["ref1", 0]);
  assert.deepEqual(g.reference.inputs["images.image1"], ["ref2", 0]);
  assert.equal(g.reference.inputs.resolution, "keep resolution");
  assert.deepEqual(g.magic.inputs["images.image1"], ["ref1", 0]);
  assert.deepEqual(g.magic.inputs["images.image2"], ["ref2", 0]);
  assert.equal(g.magic.inputs.width, undefined);
  assert.deepEqual(g.guider.inputs.conditioning, ["reference", 0]);
  assert.deepEqual(g.sampler.inputs.latent_image, ["reference", 2]);
  assert.equal(g.latent, undefined);
  // the scheduler's shift reads the reference's real size
  assert.equal(g.sigmas.inputs.width, 1000);
  assert.deepEqual(g.snapback.inputs.reference, ["ref1", 0]);
  assert.deepEqual(g.save.inputs.images, ["snapback", 0]);
});

test("ideogram46Graph edit at a picked size renders on an empty canvas of that size", () => {
  const g = ideogram46Graph(spec, names, { refs: ["a.png"] });
  assert.deepEqual(g.sampler.inputs.latent_image, ["latent", 0]);
  assert.equal(g.latent.inputs.width, 1728);
  assert.deepEqual(g.guider.inputs.conditioning, ["reference", 0]);
});

test("a JSON caption skips the magic prompt; plain text does not", () => {
  assert.ok(isIdeogramCaption('{"high_level_description":"a poster"}'));
  assert.ok(isIdeogramCaption('  {\n "a": 1\n}\n'));
  assert.ok(!isIdeogramCaption('a poster reading "{OPEN}"'));
  assert.ok(!isIdeogramCaption("a poster"));
});

test("ideogram-4.6 registry entry: gated, four categorised files with exact sizes", () => {
  const m = MODEL_REGISTRY.find((x) => x.id === "ideogram-4.6");
  assert.ok(m);
  assert.equal(m.license.gated, true);
  assert.equal(m.files.length, 4);
  for (const f of m.files) {
    assert.ok(f.name.includes("/"), f.name);
    assert.ok(f.sizeBytes > 1_000_000 && f.sizeBytes % 1_000_000 !== 0, f.name);
  }
});
