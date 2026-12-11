/* Hi3D v1.0: geometry refinement of an existing mesh. */
import test from "node:test";
import assert from "node:assert/strict";
import type { Job } from "@aurea/shared";
import { model3dPayloadSchema } from "@aurea/shared";
import { Hi3dAdapter, HI3D_SCRIPT, hi3dStepProgress } from "./adapters/hi3d.js";

test("schema: model3d takes hi3d with a coarse mesh and a ladder resolution", () => {
  const p = model3dPayloadSchema.parse({
    type: "model3d",
    engine: "hi3d-1.0",
    source: "a.png",
    coarse: "assets/model3d/a.glb",
    resolution: 1536,
  });
  assert.equal(p.engine, "hi3d-1.0");
  assert.equal(p.coarse, "assets/model3d/a.glb");
  assert.equal(p.resolution, 1536);
  // only the three rungs of the refinement ladder exist
  assert.ok(
    !model3dPayloadSchema.safeParse({ type: "model3d", engine: "hi3d-1.0", source: "a.png", resolution: 768 }).success,
  );
});

test("hi3dStepProgress: spans 20→90 across passes", () => {
  assert.equal(hi3dStepProgress("noise"), null);
  const first = hi3dStepProgress("[hi3d] step 1/2 1/25");
  assert.ok(first && first.progress > 20 && first.progress < 22);
  assert.match(first!.stage, /pass 1\/2 · step 1\/25/);
  assert.equal(hi3dStepProgress("[hi3d] step 1/2 25/25")!.progress, 55);
  assert.equal(hi3dStepProgress("[hi3d] step 2/2 25/25")!.progress, 90);
  // a single pass has no pass counter in its label
  assert.equal(hi3dStepProgress("[hi3d] step 1/1 5/25")!.stage, "Refining · step 5/25");
});

test("Hi3dAdapter: runs only hi3d model3d jobs; 512 claims less VRAM", () => {
  const a = new Hi3dAdapter(null as never, null as never);
  const job = (payload: unknown) => ({ id: "j", payload }) as unknown as Job;
  assert.ok(a.canRun(job({ type: "model3d", engine: "hi3d-1.0", source: "a.png", coarse: "a.glb" })));
  assert.ok(!a.canRun(job({ type: "model3d", engine: "idol", source: "a.png" })));
  assert.ok(a.resources(job({ type: "model3d", engine: "hi3d-1.0", resolution: 512 })).vramGb! <
    a.resources(job({ type: "model3d", engine: "hi3d-1.0", resolution: 1024 })).vramGb!);
});

test("runner: loads from the local snapshot offline and prints the step lines the adapter parses", () => {
  assert.match(HI3D_SCRIPT, /local_files_only=True/);
  assert.match(HI3D_SCRIPT, /progress_callback=progress/);
  assert.match(HI3D_SCRIPT, /"\[hi3d\] " \+ msg/);
  assert.match(HI3D_SCRIPT, /say\("step %d\/%d %d\/%d"/);
});
