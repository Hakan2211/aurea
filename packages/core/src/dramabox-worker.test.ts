/* One DramaBox process for many lines, and off the card when asked. A small
 * Python stand-in speaks the same protocol, so no model or GPU is needed. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DRAMABOX_SCRIPT } from "./adapters/dramabox-script.js";
import { DramaboxWorker } from "./adapters/dramabox-worker.js";
import { GpuScheduler } from "./scheduler.js";

const python = ["python", "python3"].find((exe) => spawnSync(exe, ["--version"]).status === 0);
const opts = { skip: python ? false : "no Python on this machine", timeout: 20_000 };
const FAKE = `import json, os, sys, time
print("[aurea-dbx] model loaded in 0.1s", flush=True)
for line in sys.stdin:
    r = json.loads(line)
    if r["text"] == "hang": time.sleep(60)
    if r["text"] == "crash": print("RuntimeError: broken", flush=True); sys.exit(3)
    if r["text"] == "bad": print("@@AUREA " + json.dumps(dict(ev="error", id=r["id"], message="bad ref")), flush=True); continue
    open(r["out"], "w", encoding="utf-8").write(str(os.getpid()) + " " + r["text"])
    print("@@AUREA " + json.dumps(dict(ev="done", id=r["id"])), flush=True)
`;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aurea-dbx-"));
const env = { python: python!, repo: dir };
let n = 0;
const line = (w: DramaboxWorker, text: string) => {
  const id = `j${++n}`;
  const out = path.join(dir, `${id}.txt`);
  const seen: string[] = [];
  const done = w
    .run(env, { id, text, design: "d", ref: "r", out }, path.join(dir, `${id}.log`), (l) => seen.push(l))
    .then(() => fs.readFileSync(out, "utf8").split(" "));
  return { id, seen, done };
};
const gone = async (w: DramaboxWorker) => {
  while (w.warm()) await new Promise((r) => setTimeout(r, 20));
};

test("many lines, one process, and a bad line does not end it", opts, async () => {
  const w = new DramaboxWorker(60_000, FAKE);
  const first = line(w, "Größe");
  const [pid, text] = await first.done;
  assert.equal(text, "Größe");
  assert.match(first.seen.join(), /model loaded/);
  await assert.rejects(line(w, "bad").done, /bad ref/);
  assert.equal((await line(w, "two").done)[0], pid);
  w.stop("test");
  await gone(w);
});

test("a crash fails its line with the reason, and the next line loads afresh", opts, async () => {
  const w = new DramaboxWorker(60_000, FAKE);
  await assert.rejects(line(w, "crash").done, /broken/);
  assert.equal((await line(w, "again").done)[1], "again");
  w.stop("test");
  await gone(w);
});

test("cancel ends the line at once; a line asked for meanwhile still gets spoken", opts, async () => {
  const w = new DramaboxWorker(60_000, FAKE);
  const hung = line(w, "hang");
  const failed = assert.rejects(hung.done, /Canceled/);
  setTimeout(() => w.cancel(hung.id), 300);
  await failed;
  assert.equal((await line(w, "after").done)[1], "after");
  w.stop("test");
  await gone(w);
});

test("it unloads itself when idle", opts, async () => {
  const w = new DramaboxWorker(100, FAKE);
  await line(w, "one").done;
  assert.ok(w.warm());
  await gone(w);
});

test("any other gpu job waits until the voices have left the card", () => {
  let state: "idle" | "closing" | "gone" = "idle";
  const s = new GpuScheduler({
    vram: { freeGb: () => 24 },
    engines: [
      {
        id: "dramabox",
        exclusive: true,
        warm: () => state !== "gone",
        canEvict: () => state === "idle",
        evict: () => void (state = "closing"),
      },
    ],
  });
  assert.equal(s.admit({ klass: "gpu", engineId: "dramabox", vramGb: 20 }, []).ok, true);
  assert.equal(state, "idle", "the next voice line keeps it loaded");
  assert.equal(s.admit({ klass: "gpu" }, []).ok, false);
  assert.equal(state, "closing");
  assert.equal(s.admit({ klass: "gpu", vramGb: 8 }, []).ok, false, "still leaving");
  state = "gone";
  assert.equal(s.admit({ klass: "gpu" }, []).ok, true);
});

test("the real worker is valid Python", opts, () => {
  const run = spawnSync(python!, ["-c", "import ast,sys; ast.parse(sys.stdin.buffer.read())"], { input: DRAMABOX_SCRIPT });
  assert.equal(run.status, 0, String(run.stderr));
});

test("nothing reads stdin while the libraries load", () => {
  // a reader thread parked on stdin hung "import torch" forever on Windows (2026-12-21)
  assert.doesNotMatch(DRAMABOX_SCRIPT, /import .*threading/);
  assert.ok(DRAMABOX_SCRIPT.indexOf("in sys.stdin") > DRAMABOX_SCRIPT.indexOf('emit(ev="ready")'));
});
