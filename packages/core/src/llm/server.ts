/* LlmServer — the Write lab's local LLM engine: one llama-server process
 * (llama.cpp, managed under runtime/llama-cpp) holding one GGUF at a time.
 *
 * Why a warm process and not one spawn per request: a 27B Q5 takes ~20-40 s
 * to page into VRAM, and a Write session is many short asks against the same
 * model. So the server stays up between requests and the GpuScheduler owns
 * its lifetime the same way it owns ComfyUI's — it is a WarmEngine ("llm")
 * that a render evicts when it needs the card. An idle timer unloads it too,
 * because 21 GB of VRAM held by a model nobody is talking to is exactly what
 * makes the next video OOM.
 *
 * Only one model is resident: asking for another stops the server and starts
 * it on the new file. Models that need the whole card (27B) cannot share it
 * with a warm ComfyUI, so a load frees ComfyUI's memory first when ComfyUI is
 * idle. */

import fs from "node:fs";
import path from "node:path";
import type { ModelManager } from "../models/manager.js";
import type { EngineRuntime } from "../runtime/runtime.js";
import type { ComfyService } from "../comfy/service.js";
import { ComfyClient } from "../comfy/client.js";
import { runProcess } from "../adapters/proc.js";

export const LLM_ENGINE_ID = "llm";
const PORT = Number(process.env.AUREA_LLM_PORT ?? 8571);
/** unload after this long without a request */
const IDLE_MS = Number(process.env.AUREA_LLM_IDLE_MS ?? 5 * 60_000);
/** a 27B Q5 from a cold disk cache is the slow case */
const LOAD_TIMEOUT_MS = 5 * 60_000;

/** Per-model serving profile. ctx is what fits beside the weights on 24 GB
 * with a q8_0 KV cache; vramGb is the scheduler's preflight estimate. */
export interface LlmProfile {
  ctx: number;
  vramGb: number;
  /** Qwen3.x-style hybrid thinking: send enable_thinking=false unless asked */
  thinking: boolean;
}

export const LLM_PROFILES: Record<string, LlmProfile> = {
  "llm-qwen38-27b-uncensored-q5": { ctx: 16384, vramGb: 22, thinking: true },
  "llm-arete-27b-q5": { ctx: 16384, vramGb: 23, thinking: true },
  "llm-qwen38-27b-unsloth-q4": { ctx: 16384, vramGb: 20, thinking: true },
  "llm-dsv4pro-qwen35-9b-heretic-q8": { ctx: 32768, vramGb: 12, thinking: true },
  // trained on an 8k window (instructions + draft + rewrite)
  "llm-humanizer-12b-q8": { ctx: 8192, vramGb: 14, thinking: false },
};
const DEFAULT_PROFILE: LlmProfile = { ctx: 8192, vramGb: 16, thinking: false };

export const llmProfile = (id: string): LlmProfile => LLM_PROFILES[id] ?? DEFAULT_PROFILE;

/** The llama-server command line for one model — split out so it is testable. */
export function llamaServerArgs(gguf: string, profile: LlmProfile, port = PORT): string[] {
  return [
    "-m", gguf,
    "--host", "127.0.0.1",
    "--port", String(port),
    // every layer on the card; the profiles are sized so it fits
    "-ngl", "999",
    "-c", String(profile.ctx),
    "-fa", "on",
    // q8_0 KV halves the cache against f16 at no audible cost to prose
    "--cache-type-k", "q8_0",
    "--cache-type-v", "q8_0",
    // the GGUF's own chat template (Qwen3.8, Gemma-4 need it)
    "--jinja",
    // one Write session at a time; all of ctx for it
    "--parallel", "1",
    "--no-webui",
  ];
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatOptions {
  maxTokens: number;
  temperature: number;
  /** let a thinking model think (slower; the reasoning is not returned) */
  think?: boolean;
  signal?: AbortSignal;
  /** each streamed piece of the answer */
  onToken?: (text: string) => void;
  /** the model is reasoning before it answers */
  onThinking?: () => void;
  /** extra llama-server sampling fields (top_k, min_p, repeat_penalty…) */
  sampling?: Record<string, number>;
}

export class LlmServer {
  private proc: ReturnType<typeof runProcess> | null = null;
  private model: string | null = null;
  private starting: Promise<string> | null = null;
  /** requests in flight — never evicted under one */
  private busy = 0;
  private idleTimer: NodeJS.Timeout | undefined;

  constructor(
    private runtime: EngineRuntime,
    private models: ModelManager,
    private comfy: ComfyService,
    private logDir: () => string,
  ) {}

  /* ---------- WarmEngine ---------- */

  warm(): boolean {
    return this.proc !== null;
  }

  canEvict(): boolean {
    return this.proc !== null && this.busy === 0 && this.starting === null;
  }

  evict(): void {
    this.stop();
  }

  /** which model is resident (null = none) */
  loaded(): string | null {
    return this.proc ? this.model : null;
  }

  stop(): void {
    clearTimeout(this.idleTimer);
    this.proc?.kill();
    this.proc = null;
    this.model = null;
  }

  /* ---------- serving ---------- */

  /** Make `id` the resident model and return the server's base URL. */
  async ensure(id: string): Promise<string> {
    if (this.starting) {
      await this.starting.catch(() => undefined);
    }
    if (this.proc && this.model === id) return this.baseUrl();
    this.stop();
    this.starting = this.launch(id);
    try {
      return await this.starting;
    } finally {
      this.starting = null;
    }
  }

  private baseUrl(): string {
    return `http://127.0.0.1:${PORT}`;
  }

  private async launch(id: string): Promise<string> {
    if (!this.runtime.componentReady("llama-cpp")) {
      throw new Error("The llama.cpp server is not installed — Settings → Engines → Install engine runtime");
    }
    const gguf = this.models.localPath(id);
    if (!gguf || !fs.existsSync(gguf)) {
      throw new Error(`${id} is not installed — download it under Settings → Models`);
    }
    // a 27B wants the whole card: drop ComfyUI's cached models if it is idle
    try {
      const url = await this.comfy.idleUrlResolved();
      if (url) await new ComfyClient(url).freeMemory();
    } catch {
      /* nothing listening */
    }
    const profile = llmProfile(id);
    fs.mkdirSync(this.logDir(), { recursive: true });
    const tail: string[] = [];
    const proc = runProcess({
      exe: this.runtime.llamaServerExe(),
      args: llamaServerArgs(gguf, profile),
      cwd: path.dirname(this.runtime.llamaServerExe()),
      logFile: path.join(this.logDir(), "llama-server.log"),
      onLine: (line) => {
        tail.push(line);
        if (tail.length > 20) tail.shift();
      },
    });
    this.proc = proc;
    this.model = id;
    let exited = false;
    void proc.exited
      .catch(() => -1)
      .then(() => {
        exited = true;
        if (this.proc === proc) {
          this.proc = null;
          this.model = null;
        }
      });

    const deadline = Date.now() + LOAD_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (exited) {
        throw new Error(
          `llama-server exited while loading ${id}: ${tail.filter((l) => /error|fail|out of memory/i.test(l)).slice(-2).join(" / ") || tail.slice(-2).join(" / ")}`,
        );
      }
      try {
        const res = await fetch(`${this.baseUrl()}/health`, { signal: AbortSignal.timeout(2000) });
        if (res.ok) {
          this.touch();
          return this.baseUrl();
        }
      } catch {
        /* still loading */
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    this.stop();
    throw new Error(`llama-server did not come up within ${LOAD_TIMEOUT_MS / 60000} min for ${id}`);
  }

  private touch(): void {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (this.canEvict()) this.stop();
    }, IDLE_MS);
    this.idleTimer.unref();
  }

  /** One chat completion, streamed. Returns the full answer text. */
  async chat(id: string, messages: ChatMessage[], opts: ChatOptions): Promise<string> {
    this.busy++;
    try {
      const url = await this.ensure(id);
      const profile = llmProfile(id);
      const res = await fetch(`${url}/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: opts.signal,
        body: JSON.stringify({
          messages,
          stream: true,
          max_tokens: opts.maxTokens,
          temperature: opts.temperature,
          top_p: 0.95,
          ...(opts.sampling ?? {}),
          ...(profile.thinking ? { chat_template_kwargs: { enable_thinking: !!opts.think } } : {}),
        }),
      });
      if (!res.ok || !res.body) {
        throw new Error(`llama-server answered HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
      }
      let out = "";
      let buffer = "";
      let thinkingSaid = false;
      const decoder = new TextDecoder();
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        buffer += decoder.decode(chunk, { stream: true });
        const events = buffer.split("\n");
        buffer = events.pop() ?? "";
        for (const line of events) {
          const data = line.startsWith("data:") ? line.slice(5).trim() : "";
          if (!data || data === "[DONE]") continue;
          let delta: { content?: string | null; reasoning_content?: string | null } | undefined;
          try {
            delta = (JSON.parse(data) as { choices?: { delta?: typeof delta }[] }).choices?.[0]?.delta;
          } catch {
            continue;
          }
          if (delta?.reasoning_content && !thinkingSaid) {
            thinkingSaid = true;
            opts.onThinking?.();
          }
          if (delta?.content) {
            out += delta.content;
            opts.onToken?.(delta.content);
          }
        }
      }
      return out;
    } finally {
      this.busy--;
      this.touch();
    }
  }
}
