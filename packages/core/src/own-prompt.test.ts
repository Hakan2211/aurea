/* A hand-written `prompt` on shot_from_storyboard was silently dropped by every
 * composer but the classic timeline: LTX 2.5 rendered the raw script lines,
 * "Cut to black… END." included (S1E01 tag, 2026-12-21). */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { bibleSchema, shotSchema } from "@aurea/shared";
import type { Labs } from "./labs.js";
import { PromptLibrary } from "./promptlib.js";
import type { SettingsStore } from "./settings.js";
import { composeShotFromBoard, newestPerLine } from "./shot-director.js";

const OWN = "The lion lowers his eyes to the badge and goes still.";

for (const [name, opts] of [
  ["LTX 2.5 single", { engine: "ltx25" }],
  ["LTX 2.5 multi-shot", { engine: "ltx25", multiShot: true }],
  ["MiniMax H3", { engine: "minimax-h3" }],
  ["the classic timeline", { engine: "ltx2" }],
] as const) {
  test(`${name}: a hand-written prompt replaces the script lines`, async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aurea-own-"));
    const shot = shotSchema.parse({
      id: "sh1",
      title: "The low tone",
      characters: ["sterling"],
      scriptLines: [{ id: "a", character: null, text: "Cut to black. END.", deliveryNotes: "" }],
      keyframes: [{ id: "k", asset: "projects/p/assets/image/k.png", approved: true }],
      selectedKeyframe: "k",
    });
    const bible = bibleSchema.parse({ characters: [{ id: "sterling", name: "Sterling", species: "lion" }] });
    const scene = { id: "sc", slugline: "INT. OFFICE", summary: "", location: null, shots: [shot] };
    const settings = { get: () => ({ storage: { dataRoot: tmp } }) } as unknown as SettingsStore;
    const deps = {
      settings,
      prompts: new PromptLibrary(settings),
      labs: { videoCapabilities: async () => ({ multiRef: false, reachable: true, cameraLoras: {} }) } as unknown as Labs,
      studio: {
        getBible: () => bible,
        getShotContext: () => ({ shot, scene }),
      },
    };
    const out = await composeShotFromBoard(deps as never, { project: "p", shotId: "sh1", prompt: OWN, ...opts } as never);
    assert.match(out.videoInput.prompt, /lowers his eyes to the badge/);
    assert.doesNotMatch(out.videoInput.prompt, /Cut to black/);
    fs.rmSync(tmp, { recursive: true, force: true });
  });
}

test("a retaken line is laid down once, with its newest take", () => {
  const takes = [
    { asset: "old-a.wav", lineId: "a" },
    { asset: "old-b.wav", lineId: "b" },
    { asset: "loose.wav" },
    { asset: "new-a.wav", lineId: "a" },
  ];
  assert.deepEqual(newestPerLine(takes).map((t) => t.asset), ["old-b.wav", "loose.wav", "new-a.wav"]);
});
