/* DramaBox adapter — expressive acted dialogue (Resemble AI's TTS on the
 * LTX-2.3 audio model). External-only: runs the operator's own checkout
 * (engines.dramaboxRepo) in its venv (engines.dramaboxPython) via a worker
 * that stays loaded between lines (dramabox-worker.ts); a managed VenvEngineSpec install is a future rung. Stage-
 * direction tags in the text ([laughs], (nervously), *sighs*) are performed,
 * not spoken. pace/emotion have no engine knobs and are ignored — delivery is
 * driven by the prompt tags, the speaker design and the DramaBox-only payload
 * fields (seed/cfgScale/stgScale/durationMultiplier/…). */

import fs from "node:fs";
import path from "node:path";
import type { Job } from "@aurea/shared";
import type { SettingsStore } from "../settings.js";
import { jobRunDir } from "./proc.js";
import { DRAMABOX_DESIGN_FALLBACK, DRAMABOX_DESIGNS } from "./dramabox-script.js";
import { DRAMABOX_ENGINE_ID, type DramaboxWorker } from "./dramabox-worker.js";
import type { JobResources } from "../scheduler.js";
import type { AdapterProgress, AdapterRun, EngineAdapter } from "./types.js";

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Where a voice's clone-source clip may live, in precedence order: the
 * studio's own voices folder, then videofast's hand-picked custom_voices mp3s
 * (PyAV decodes mp3 directly; barney's clip was historically named "Ed"),
 * then the chatterbox char_ref wavs as a last resort. */
export function dramaboxRefCandidates(
  voice: string,
  dataRoot: string,
  videofastDir: string | null,
): string[] {
  const candidates = [path.join(dataRoot, "voices", `${voice}.wav`)];
  if (videofastDir) {
    const customVoices = path.join(videofastDir, "audio", "bakeoff", "out", "custom_voices");
    candidates.push(path.join(customVoices, `${cap(voice)}_voice.mp3`));
    if (voice === "barney") candidates.push(path.join(customVoices, "Ed_voice.mp3"));
    candidates.push(path.join(videofastDir, "assets", "vo", "char_refs", `${voice}.wav`));
  }
  return candidates;
}

export class DramaboxAdapter implements EngineAdapter {
  id = "dramabox";

  constructor(
    private settings: SettingsStore,
    private worker: DramaboxWorker,
  ) {}

  canRun(job: Job): boolean {
    return job.payload?.type === "tts" && job.payload.engine === "dramabox";
  }

  resources(): JobResources {
    // ~24 GB peak on a 3090 Ti — declare high so preflight evicts the warm
    // ComfyUI sidecar first, but not the full 24: the desktop's 1–2 GB
    // baseline would then never let the job through. A loaded worker skips the
    // preflight: its weights are the memory this job needs.
    return { klass: "gpu", engineId: DRAMABOX_ENGINE_ID, vramGb: 20 };
  }

  start(job: Job, report: (p: AdapterProgress) => void): AdapterRun {
    let canceled = false;

    const done = (async () => {
      const payload = job.payload;
      if (payload?.type !== "tts") throw new Error("not a tts job");
      const { storage, paths, engines } = this.settings.get();

      if (!engines.dramaboxPython || !engines.dramaboxRepo) {
        throw new Error("DramaBox not found — set its venv and repo in Settings → Engines");
      }
      const ref = dramaboxRefCandidates(payload.voice, storage.dataRoot, paths.videofastDir).find(
        (c) => fs.existsSync(c),
      );
      if (!ref) throw new Error(`no reference clip for voice "${payload.voice}"`);

      const runDir = jobRunDir(job.id);
      const wav = path.join(runDir, "out", "take.wav");
      report(
        this.worker.warm()
          ? { progress: 40, stage: "Synthesizing" }
          : { progress: 2, stage: "Loading DramaBox (~16 GB, once per batch)" },
      );
      if (canceled) throw new Error("Canceled by user");
      try {
        await this.worker.run(
          { python: engines.dramaboxPython, repo: engines.dramaboxRepo },
          {
            id: job.id,
            text: payload.text,
            // roster ids may carry a "-custom" suffix (seeded voices) — the
            // character design still applies
            design:
              payload.design ??
              DRAMABOX_DESIGNS[payload.voice] ??
              DRAMABOX_DESIGNS[payload.voice.replace(/-custom$/, "")] ??
              DRAMABOX_DESIGN_FALLBACK,
            ref,
            out: wav,
            seed: payload.seed,
            cfgScale: payload.cfgScale,
            stgScale: payload.stgScale,
            durationMultiplier: payload.durationMultiplier,
            genDuration: payload.genDuration,
            refDuration: payload.refDuration,
            watermark: payload.watermark,
          },
          path.join(runDir, "run.log"),
          (line) => {
            if (/model loaded in [\d.]+s/.test(line)) {
              report({ progress: 40, stage: "Synthesizing" });
            }
            const chunk = /chunk (\d+)\/(\d+)/.exec(line);
            if (chunk) {
              const [, i, n] = chunk;
              report({ progress: 40 + Math.round((50 * (Number(i) - 1)) / Number(n)) });
            }
            if (/-> [\d.]+s$/.test(line.trim())) report({ progress: 95, stage: "Finishing" });
          },
        );
      } catch (err) {
        if (canceled) throw new Error("Canceled by user");
        throw err;
      }
      if (!fs.existsSync(wav)) throw new Error("DramaBox finished without writing a take");
      return { output: wav };
    })();

    return {
      done,
      cancel: () => {
        canceled = true;
        this.worker.cancel(job.id);
      },
    };
  }
}
