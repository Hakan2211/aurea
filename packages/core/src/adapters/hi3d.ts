/* Hi3D v1.0 adapter — a coarse mesh becomes high-resolution geometry.
 *
 * Hi3D (hi3d-official/Hi3Dv1.0, built on Sparc3D) does not lift a still by
 * itself. It takes a mesh another engine already made (Hunyuan3D's shape,
 * Idol's splat mesh, anything trimesh opens) plus the still that mesh came
 * from. It voxelises the coarse mesh, re-samples sparse latents conditioned
 * on DINOv2 + CLIP features of the still, and decodes a far finer surface.
 * The coarse mesh fixes the silhouette and Hi3D supplies the detail. A badly
 * wrong coarse shape stays wrong.
 *
 * The refinement ladder: 512 is one pass (64³ structure), 1024 adds a 128³
 * pass, and 1536 adds a 192³ one. Every pass runs `steps` flow updates
 * (default 25).
 *
 * Output is geometry only: no UVs, no textures. It is re-centred and scaled
 * to unit radius, so it does not sit where the coarse mesh sat. Hi3D's own
 * post-process simplifies to 1M faces (2M at 1536). `maxFaces` decimates
 * further with the pyfqmr it already ships.
 *
 * Operator-owned like Hunyuan3D: the venv lives at D:\hi3d. Upstream
 * supports Linux only. On Windows it runs on torch 2.5.1+cu124,
 * triton-windows 3.1, spconv-cu120 2.3.6 and the kingbri1 flash-attn
 * 2.7.4.post1 wheel. engines.hi3dDir / hi3dPython override the probe.
 *
 * Licence: Hi3D Open License Agreement 1.0. Commercial use is allowed, a
 * product that uses it must show "Powered by Hi3D 1.0", and past 200k MAU
 * or $1M/month a separate licence is needed. Carried into the sidecar. */

import fs from "node:fs";
import path from "node:path";
import type { Job } from "@aurea/shared";
import type { SettingsStore } from "../settings.js";
import type { ComfyService } from "../comfy/service.js";
import { ComfyClient } from "../comfy/client.js";
import { jobRunDir, LastError, runProcess } from "./proc.js";
import type { JobResources } from "../scheduler.js";
import type { AdapterProgress, AdapterRun, EngineAdapter } from "./types.js";

export const HI3D_ENGINE_ID = "hi3d";
export const HI3D_DEFAULTS = { resolution: 1024, steps: 25 } as const;
export const HI3D_LICENSE =
  "Hi3D Open License Agreement 1.0 — commercial use allowed; show “Powered by Hi3D 1.0”; separate licence past 200k MAU or $1M/month revenue.";
export const HI3D_ATTRIBUTION = "Powered by Hi3D 1.0";

export function hi3dPaths(settings: SettingsStore): { python: string | null; dir: string | null } {
  const { engines } = settings.get();
  const dir =
    engines.hi3dDir ??
    (fs.existsSync("D:/hi3d/model/model_index.json") ? "D:/hi3d" : null);
  const python =
    engines.hi3dPython ??
    (dir && fs.existsSync(path.join(dir, ".venv/Scripts/python.exe"))
      ? path.join(dir, ".venv/Scripts/python.exe")
      : null);
  return { python, dir };
}

/** The runner, written into the job's scratch dir. It narrates with
 * `[hi3d]` lines; each scheduler update prints `[hi3d] step p/P s/S`. */
export const HI3D_SCRIPT = String.raw`
import argparse, json, os, sys, time
from pathlib import Path

ap = argparse.ArgumentParser()
ap.add_argument("--root", required=True)
ap.add_argument("--image", required=True)
ap.add_argument("--coarse", required=True)
ap.add_argument("--out", required=True)
ap.add_argument("--resolution", type=int, default=1024)
ap.add_argument("--steps", type=int, default=25)
ap.add_argument("--seed", type=int, default=0)
ap.add_argument("--max-faces", type=int, default=0)
ap.add_argument("--offload", action="store_true")
a = ap.parse_args()

def say(msg):
    print("[hi3d] " + msg, flush=True)

t0 = time.time()
root = Path(a.root)
say("loading inputs")
import torch, trimesh
from PIL import Image
from sparc3d import Sparc3DPipeline

image = Image.open(a.image)
coarse = trimesh.load(a.coarse, force="mesh", process=False)
say("coarse mesh: %d faces" % len(coarse.faces))

def progress(ev):
    say("step %d/%d %d/%d" % (ev.pass_index + 1, ev.num_passes, ev.step, ev.num_inference_steps))

def local(name, repo):
    p = root / name
    return str(p) if p.exists() else repo

say("loading pipeline")
pipe = Sparc3DPipeline.from_pretrained(
    str(root / "model"),
    local_files_only=True,
    dino_model_id=local("dinov2-large", "facebook/dinov2-large"),
    clip_model_id=local("clip-vit-large-patch14", "openai/clip-vit-large-patch14"),
    progress_callback=progress,
)
if a.offload:
    pipe.enable_sequential_cpu_offload("cuda")
else:
    pipe.to("cuda")

say("refining at %d" % a.resolution)
result = pipe(image, coarse, resolution=a.resolution, num_inference_steps=a.steps, seed=a.seed)
mesh = result.mesh
say("decoded mesh: %d faces" % len(mesh.faces))
if a.max_faces and len(mesh.faces) > a.max_faces:
    say("decimating to %d faces" % a.max_faces)
    import pyfqmr
    s = pyfqmr.Simplify()
    s.setMesh(mesh.vertices, mesh.faces)
    s.simplify_mesh(target_count=a.max_faces, aggressiveness=7, preserve_border=True, verbose=False)
    v, f, _ = s.getMesh()
    mesh = trimesh.Trimesh(vertices=v, faces=f, process=False)

say("exporting GLB")
Path(a.out).parent.mkdir(parents=True, exist_ok=True)
mesh.export(a.out)
stats = {
    "faces": int(len(mesh.faces)),
    "resolution": int(result.resolution),
    "seed": a.seed,
    "seconds": round(time.time() - t0, 1),
    "peakVramGb": round(torch.cuda.max_memory_allocated() / 1024**3, 2),
}
Path(a.out + ".stats.json").write_text(json.dumps(stats))
say("done in %.1fs" % stats["seconds"])
`;

interface RunnerStats {
  faces?: number;
  resolution?: number;
  seconds?: number;
  peakVramGb?: number;
}

/** Where each `[hi3d]` line puts the bar. The flow passes are the bulk of
 * the run, so they span 20→90 and the step lines interpolate across it. */
const STAGES: { log: RegExp; at: number; label: string }[] = [
  { log: /loading inputs/, at: 5, label: "Reading the mesh and still" },
  { log: /loading pipeline/, at: 8, label: "Loading Hi3D" },
  { log: /refining at/, at: 18, label: "Voxelising the coarse mesh" },
  { log: /decoded mesh:/, at: 90, label: "Extracting the surface" },
  { log: /decimating/, at: 92, label: "Decimating" },
  { log: /exporting GLB/, at: 95, label: "Exporting the GLB" },
];
const STEP = /\[hi3d\] step (\d+)\/(\d+) (\d+)\/(\d+)/;

/** map a step line to the 20→90 span: pass p of P, step s of S */
export function hi3dStepProgress(line: string): { progress: number; stage: string } | null {
  const m = STEP.exec(line);
  if (!m) return null;
  const [p, P, s, S] = m.slice(1).map(Number);
  const frac = Math.min(1, (p - 1 + s / S) / P);
  return {
    progress: 20 + 70 * frac,
    stage: P > 1 ? `Refining · pass ${p}/${P} · step ${s}/${S}` : `Refining · step ${s}/${S}`,
  };
}

export class Hi3dAdapter implements EngineAdapter {
  id = "hi3d-1.0";

  constructor(
    private settings: SettingsStore,
    private comfy: ComfyService,
  ) {}

  canRun(job: Job): boolean {
    return job.payload?.type === "model3d" && job.payload.engine === "hi3d-1.0";
  }

  resources(job?: Job): JobResources {
    // two ~1.8B-param flow transformers plus the sparse decoder. Claim the
    // card so a warm ComfyUI is cleared first; 1536 is the 96 GB-validated rung.
    const res = job?.payload?.type === "model3d" ? job.payload.resolution : undefined;
    return { klass: "gpu", vramGb: res === 512 ? 14 : 20, engineId: HI3D_ENGINE_ID };
  }

  start(job: Job, report: (p: AdapterProgress) => void): AdapterRun {
    let proc: ReturnType<typeof runProcess> | undefined;
    let canceled = false;

    const done = (async () => {
      const payload = job.payload;
      if (payload?.type !== "model3d") throw new Error("not a model3d job");
      const { python, dir } = hi3dPaths(this.settings);
      if (!python || !dir) {
        throw new Error("Hi3D not found — set engines.hi3dDir in Settings (the folder holding model/ and .venv)");
      }
      if (!payload.coarse) throw new Error("Hi3D refines a mesh — no coarse mesh given");

      const dataRoot = this.settings.get().storage.dataRoot;
      const image = path.resolve(dataRoot, payload.source);
      const coarse = path.resolve(dataRoot, payload.coarse);
      if (!fs.existsSync(image)) throw new Error(`reference still not found: ${payload.source}`);
      if (!fs.existsSync(coarse)) throw new Error(`coarse mesh not found: ${payload.coarse}`);

      const runDir = jobRunDir(job.id);
      const out = path.join(runDir, "out", "refined.glb");
      fs.mkdirSync(path.dirname(out), { recursive: true });
      const script = path.join(runDir, "hi3d_refine.py");
      fs.writeFileSync(script, HI3D_SCRIPT);

      report({ progress: 2, stage: "Clearing VRAM" });
      try {
        const url = await this.comfy.idleUrlResolved();
        if (url) await new ComfyClient(url).freeMemory();
      } catch {
        // nothing listening is fine
      }

      const resolution = payload.resolution ?? HI3D_DEFAULTS.resolution;
      const args = [
        script,
        "--root", dir,
        "--image", image,
        "--coarse", coarse,
        "--out", out,
        "--resolution", String(resolution),
        "--steps", String(payload.shapeSteps ?? HI3D_DEFAULTS.steps),
        "--seed", String(payload.seed ?? 0),
        "--max-faces", String(payload.maxFaces ?? 0),
      ];
      // 1536 has only been validated on a 96 GB card; offload is the one
      // lever that might get it through 24 GB
      if (resolution === 1536) args.push("--offload");

      report({ progress: 4, stage: "Starting Hi3D", detail: `refine at ${resolution}` });
      const err = new LastError();
      proc = runProcess({
        exe: python,
        args,
        cwd: path.join(dir, "repo"),
        logFile: path.join(runDir, "run.log"),
        env: { HF_HUB_OFFLINE: "1" },
        onLine: (line) => {
          err.note(line);
          const step = hi3dStepProgress(line);
          if (step) return report(step);
          const stage = STAGES.find((s) => s.log.test(line));
          if (stage) report({ progress: stage.at, stage: stage.label });
        },
      });

      const code = await proc.exited;
      if (canceled) throw new Error("Canceled by user");
      if (code !== 0 || !fs.existsSync(out)) {
        throw new Error(err.message(`Hi3D exited with code ${code}`));
      }

      let stats: RunnerStats = {};
      try {
        stats = JSON.parse(fs.readFileSync(`${out}.stats.json`, "utf8")) as RunnerStats;
      } catch {
        // the GLB is what matters
      }
      report({ progress: 98, stage: `Done — ${stats.faces ?? "?"} faces in ${stats.seconds ?? "?"}s` });

      return {
        output: out,
        meta: {
          engine: "hi3d-1.0",
          source: payload.source,
          coarse: payload.coarse,
          ...(payload.name ? { title: payload.name } : {}),
          ...(stats.faces !== undefined ? { faces: stats.faces } : {}),
          ...(stats.resolution !== undefined ? { resolution: stats.resolution } : {}),
          textured: false,
          license: HI3D_LICENSE,
          attribution: HI3D_ATTRIBUTION,
        },
      };
    })();

    return {
      done,
      cancel: () => {
        canceled = true;
        proc?.kill();
      },
    };
  }
}
