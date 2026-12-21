/* Keeps DramaBox loaded between lines. A table read used to start one process
 * per line: about a minute of loading for a few seconds of speech, so the 158
 * lines of S1E01 meant hours of loading. One process now serves them all.
 *
 * Unlike the music worker it stays ON the card while idle (~16 GB), so it is
 * registered with the scheduler as `exclusive`: the first other gpu job
 * unloads it, and waits until it is really gone. The idle timer returns the
 * card when nothing else asks. If Aurea dies, stdin closes and the process
 * exits by itself. */

import { execFile, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { AUREA_DIR } from "../portfile.js";
import { DRAMABOX_SCRIPT } from "./dramabox-script.js";
import { LastError } from "./proc.js";

export const DRAMABOX_ENGINE_ID = "dramabox";
export const DRAMABOX_IDLE_MS = 3 * 60 * 1000;

export interface DramaboxRequest {
  id: string;
  text: string;
  design: string;
  ref: string;
  /** absolute path of the wav to write */
  out: string;
  seed?: number;
  cfgScale?: number;
  stgScale?: number;
  durationMultiplier?: number;
  genDuration?: number | null;
  refDuration?: number;
  watermark?: boolean;
}

interface Pending {
  id: string;
  log: string;
  err: LastError;
  onLine: (line: string) => void;
  resolve: () => void;
  reject: (e: Error) => void;
}

export class DramaboxWorker {
  private child: ChildProcess | undefined;
  private key = "";
  private closing: string | undefined;
  private pending: Pending | undefined;
  private idle: NodeJS.Timeout | undefined;

  constructor(
    private idleMs = DRAMABOX_IDLE_MS,
    /** a stand-in worker, for tests */
    private source = DRAMABOX_SCRIPT,
  ) {}

  /** true until the process has really exited, so nobody starts too early */
  warm(): boolean {
    return this.child !== undefined;
  }

  canEvict(): boolean {
    return this.child !== undefined && !this.pending && !this.closing;
  }

  async run(
    env: { python: string; repo: string },
    req: DramaboxRequest,
    logFile: string,
    onLine: (line: string) => void,
  ): Promise<void> {
    if (this.pending) throw new Error("DramaBox is already recording a line");
    clearTimeout(this.idle);
    await new Promise<void>((resolve, reject) => {
      this.pending = { id: req.id, log: logFile, err: new LastError(), onLine, resolve, reject };
      const key = JSON.stringify(env);
      const old = this.child;
      if (old && (this.closing || key !== this.key)) {
        // unloading, or the settings now name another checkout: start afresh
        // once it is gone, unless the job was canceled while waiting
        const mine = this.pending;
        old.once("close", () => {
          if (this.pending === mine) this.send(env, key, req);
        });
        if (!this.closing) this.stop("restarting");
      } else {
        this.send(env, key, req);
      }
    });
  }

  /** The model can't be interrupted mid-line, so cancel ends the process. */
  cancel(id: string): void {
    if (this.pending?.id !== id) return;
    this.settle(new Error("Canceled by user"));
    this.stop("canceled");
  }

  stop(reason: string): void {
    clearTimeout(this.idle);
    const child = this.child;
    if (!child?.pid || this.closing) return;
    this.closing = reason;
    // the venv's python.exe only launches the real one: take the whole tree
    if (process.platform === "win32") {
      execFile("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true }, () => {});
    } else {
      child.kill("SIGKILL");
    }
  }

  private send(env: { python: string; repo: string }, key: string, req: DramaboxRequest): void {
    if (!this.child) this.spawn(env, key);
    // the worker reads this as soon as the model has loaded
    this.child!.stdin!.write(JSON.stringify(req) + "\n");
  }

  private spawn(env: { python: string; repo: string }, key: string): void {
    const dir = path.join(AUREA_DIR, "engines", "dramabox");
    fs.mkdirSync(dir, { recursive: true });
    const script = path.join(dir, `dramabox_worker_${process.pid}.py`);
    fs.writeFileSync(script, this.source);
    const child = spawn(env.python, ["-u", script], {
      cwd: dir,
      env: {
        ...process.env,
        PYTHONIOENCODING: "utf-8",
        PYTHONUTF8: "1",
        AUREA_DBX_REPO: env.repo,
      },
      shell: false,
      windowsHide: true,
    });
    this.child = child;
    this.key = key;
    this.closing = undefined;

    const lines = () => {
      let buffer = "";
      return (chunk: string) => {
        buffer += chunk;
        const parts = buffer.split(/\r?\n/);
        buffer = parts.pop() ?? "";
        for (const line of parts) this.onLine(line);
      };
    };
    child.stdout!.setEncoding("utf8").on("data", lines());
    child.stderr!.setEncoding("utf8").on("data", lines());
    child.stdin!.on("error", () => {}); // "close" below reports it
    let gone = false;
    const end = (message: string) => {
      if (gone) return;
      gone = true;
      const wanted = this.closing;
      this.child = undefined;
      this.closing = undefined;
      clearTimeout(this.idle);
      fs.rmSync(script, { force: true });
      // a line asked for while the old process unloads is not that process's
      if (this.pending && !wanted) this.settle(new Error(this.pending.err.message(message)));
    };
    child.on("error", (e) => end(`DramaBox could not start: ${e.message}`));
    child.on("close", (code) => end(`DramaBox exited with code ${code}`));
  }

  private onLine(line: string): void {
    const p = this.pending;
    if (!p) return;
    if (!line.startsWith("@@AUREA ")) {
      fs.appendFileSync(p.log, line + "\n");
      p.err.note(line);
      p.onLine(line);
      return;
    }
    const event = JSON.parse(line.slice(8)) as { ev: string; id?: string; message?: string };
    if (event.id !== p.id) return;
    if (event.ev === "done") this.settle();
    if (event.ev === "error") this.settle(new Error(event.message ?? "DramaBox failed"));
  }

  private settle(err?: Error): void {
    const p = this.pending;
    if (!p) return;
    this.pending = undefined;
    if (this.child && !this.closing) {
      this.idle = setTimeout(() => this.stop("idle"), this.idleMs);
      this.idle.unref?.();
    }
    if (err) p.reject(err);
    else p.resolve();
  }
}
