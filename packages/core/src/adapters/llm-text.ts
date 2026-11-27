/* Text adapter — a Write-lab job on the local LLM server (llm/server.ts).
 *
 * The job is a GPU job served by the "llm" warm engine: the scheduler evicts
 * an idle ComfyUI for it like for any render, and evicts IT when a render
 * needs the card. Output is one Markdown file (final.md) that lands on the
 * project's text shelf with the prompt in its sidecar.
 *
 * Humanize is the one mode with its own plumbing: the humanizer's chat
 * template builds a fixed instruction from the last user message and works in
 * an 8k window, so a long draft is rewritten paragraph-group by group and the
 * pieces are joined back in order. */

import fs from "node:fs";
import path from "node:path";
import type { Job } from "@aurea/shared";
import type { JobResources } from "../scheduler.js";
import { LLM_ENGINE_ID, llmProfile, type ChatMessage, type LlmServer } from "../llm/server.js";
import { chunkDraft, textPreset } from "../llm/presets.js";
import { jobRunDir } from "./proc.js";
import type { AdapterProgress, AdapterRun, EngineAdapter } from "./types.js";

/** the humanizer card's sampling: temperature 1.0 / top-p 0.95 and nothing
 * else — llama.cpp's own top-k 40 / min-p 0.05 defaults have to be switched off */
const HUMANIZER_SAMPLING = { top_k: 0, min_p: 0, repeat_penalty: 1.0 };

export class LlmTextAdapter implements EngineAdapter {
  id = "llm-text";

  constructor(private llm: LlmServer) {}

  canRun(job: Job): boolean {
    return job.payload?.type === "text";
  }

  resources(job: Job): JobResources {
    const model = job.payload?.type === "text" ? job.payload.model : "";
    return { klass: "gpu", engineId: LLM_ENGINE_ID, vramGb: llmProfile(model).vramGb };
  }

  start(job: Job, report: (p: AdapterProgress) => void): AdapterRun {
    const ctrl = new AbortController();
    const done = (async () => {
      const payload = job.payload;
      if (payload?.type !== "text") throw new Error("not a text job");
      const preset = textPreset(payload.preset, payload.mode);
      const outDir = path.join(jobRunDir(job.id), "out");
      fs.mkdirSync(outDir, { recursive: true });

      report({
        progress: 2,
        stage: this.llm.loaded() === payload.model ? "Model warm" : "Loading model",
        detail: payload.model,
      });
      await this.llm.ensure(payload.model);
      if (ctrl.signal.aborted) throw new Error("Canceled by user");

      // progress is a token count against the budget: honest enough, and it
      // keeps the bar moving through a long answer
      const t0 = Date.now();
      let tokens = 0;
      const budget = payload.maxTokens;
      const humanize = payload.mode === "humanize";
      const pieces = humanize ? chunkDraft(payload.prompt) : [payload.prompt];
      const outputs: string[] = [];
      /** what the lab shows while the job runs: the newest ~300 characters */
      let live = "";
      for (const [i, piece] of pieces.entries()) {
        const label = pieces.length > 1 ? ` (part ${i + 1} of ${pieces.length})` : "";
        report({ progress: 10, stage: `Writing${label}` });
        const system = payload.system ?? preset.system;
        const messages: ChatMessage[] = [
          ...(system && !humanize ? [{ role: "system" as const, content: system }] : []),
          { role: "user", content: piece },
        ];
        const text = await this.llm.chat(payload.model, messages, {
          maxTokens: payload.maxTokens,
          temperature: humanize ? 1.0 : payload.temperature,
          sampling: humanize ? HUMANIZER_SAMPLING : undefined,
          signal: ctrl.signal,
          onThinking: () => report({ stage: `Thinking${label}` }),
          onToken: (t) => {
            tokens++;
            live = (live + t).slice(-300);
            // every token would flood the jobs stream; every 8th reads live
            if (tokens % 8 !== 0) return;
            const within = Math.min(1, tokens / (budget * pieces.length));
            report({ progress: 10 + 85 * within, stage: `Writing${label}`, detail: live });
          },
        });
        outputs.push(text.trim());
      }
      const answer = outputs.join("\n\n");
      if (!answer) throw new Error("The model returned an empty answer");

      const file = path.join(outDir, "final.md");
      fs.writeFileSync(file, `${answer}\n`, "utf8");
      const secs = (Date.now() - t0) / 1000;
      report({
        progress: 99,
        stage: `Done — ${tokens} tokens in ${secs.toFixed(0)}s (${(tokens / Math.max(secs, 0.1)).toFixed(1)} tok/s)`,
      });
      return { output: file, meta: { engine: payload.model } };
    })();
    return { done, cancel: () => ctrl.abort() };
  }
}
