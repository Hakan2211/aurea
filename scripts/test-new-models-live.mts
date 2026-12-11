/* Live smoke test for the 2026-11-18 model batch, outside studiod. Uses the
 * real settings, model store and managed ComfyUI; everything runs on the GPU.
 * usage: npx tsx scripts/test-new-models-live.mts idol <dataRoot-rel image>
 *        npx tsx scripts/test-new-models-live.mts kromoss "<prompt>"
 *        npx tsx scripts/test-new-models-live.mts ideogram "<prompt>" [aspect] [ref…]
 *        npx tsx scripts/test-new-models-live.mts llm <model-id> <preset> "<prompt>" */
import fs from "node:fs";
import path from "node:path";
import { imagePayloadSchema, model3dPayloadSchema, textPayloadSchema, type Job } from "@aurea/shared";
import { SettingsStore } from "../packages/core/src/settings.ts";
import { ModelManager } from "../packages/core/src/models/manager.ts";
import { EngineRuntime } from "../packages/core/src/runtime/runtime.ts";
import { ComfyService } from "../packages/core/src/comfy/service.ts";
import { IdolAdapter } from "../packages/core/src/adapters/idol.ts";
import { ComfyImageAdapter } from "../packages/core/src/adapters/comfy-image.ts";
import { LlmServer } from "../packages/core/src/llm/server.ts";
import { LlmTextAdapter } from "../packages/core/src/adapters/llm-text.ts";
import type { AdapterRun } from "../packages/core/src/adapters/types.ts";

const settings = new SettingsStore();
const models = new ModelManager(settings);
const runtime = new EngineRuntime(settings);
const comfy = new ComfyService(settings, runtime);
const [what, ...args] = process.argv.slice(2);

async function drive(name: string, run: AdapterRun) {
  const t0 = Date.now();
  const { output, meta } = await run.done;
  console.log(`${name}: ${output} in ${((Date.now() - t0) / 1000).toFixed(1)}s`, meta ?? "");
  return output!;
}
const report = (tag: string) => {
  let last = "";
  return (p: { progress?: number; stage?: string }) => {
    if (p.stage && p.stage !== last) {
      console.log(`  [${tag}] ${Math.round(p.progress ?? 0)}% ${p.stage}`);
      last = p.stage;
    }
  };
};

try {
  if (what === "idol") {
    const job = {
      id: `live-idol-${Date.now()}`,
      payload: model3dPayloadSchema.parse({ type: "model3d", engine: "idol", source: args[0], seed: 46 }),
    } as Job;
    const out = await drive("idol", new IdolAdapter(settings, comfy, models).start(job, report("idol")));
    for (const f of fs.readdirSync(out)) console.log(`  ${f}: ${(fs.statSync(path.join(out, f)).size / 1e6).toFixed(1)} MB`);
  } else if (what === "kromoss") {
    const job = {
      id: `live-kromoss-${Date.now()}`,
      payload: imagePayloadSchema.parse({ type: "image", model: "kromoss", prompt: args[0], aspect: "1:1", count: 1, seed: 7 }),
    } as Job;
    await drive("kromoss", new ComfyImageAdapter(settings, comfy, runtime, models).start(job, report("kromoss")));
  } else if (what === "ideogram") {
    // ideogram "<prompt>" [aspect] [dataRoot-rel ref…] — refs make it an
    // edit on Auto size (Picture 1's own shape)
    const [prompt, aspect = "3:2", ...refs] = args;
    const job = {
      id: `live-ideogram-${Date.now()}`,
      payload: imagePayloadSchema.parse({
        type: "image",
        model: "ideogram-4.6",
        prompt,
        aspect,
        count: 1,
        seed: 42,
        refs,
        ...(refs.length ? { sizeMode: "auto" } : {}),
      }),
    } as Job;
    await drive("ideogram", new ComfyImageAdapter(settings, comfy, runtime, models).start(job, report("ideogram")));
  } else if (what === "llm") {
    const [model, preset, prompt] = args;
    const llm = new LlmServer(runtime, models, comfy, () => path.join(settings.get().storage.dataRoot, "runtime", "logs"));
    const job = {
      id: `live-llm-${Date.now()}`,
      payload: textPayloadSchema.parse({
        type: "text",
        model,
        preset,
        mode: preset === "humanize" ? "humanize" : preset.startsWith("expand") ? "expand" : "write",
        prompt,
        maxTokens: 700,
      }),
    } as Job;
    const out = await drive("llm", new LlmTextAdapter(llm).start(job, report("llm")));
    console.log("----\n" + fs.readFileSync(out, "utf8"));
    llm.stop();
  } else {
    console.log("usage: idol <image> | kromoss <prompt> | llm <model> <preset> <prompt>");
  }
} finally {
  comfy.close();
}
process.exit(0);
