/* A shot with several lines is made, judged and cut clip by clip. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { clipCount, clipsToMake, cutTakes, lineClip, lineTodo, composeIa2vShot, bibleSchema, productionSchema, shotForLine, shotSchema, shotTodo } from "@aurea/shared";
import { StudioStore } from "./studio.js";
import { expectationOf, verifyDeliveredTake } from "./take-delivery.js";
import { TimelineStore } from "./timeline.js";

const hasFfmpeg = () => spawnSync("ffmpeg", ["-version"]).status === 0;

const take = (id: string, lineId?: string, over: object = {}) => ({ id, asset: `projects/p/assets/video/${id}.mp4`, lineId, ...over });
const base = {
  id: "sh1",
  characters: ["milo"],
  keyframes: [{ id: "k", asset: "a.png", approved: true }],
  selectedKeyframe: "k",
  scriptLines: [
    { id: "a0", text: "Milo sits." },
    { id: "l1", character: "milo", text: "One." },
    { id: "a1", text: "He looks up." },
    { id: "l2", character: "grant", text: "(off) Two." },
    { id: "a2", text: "Silence." },
  ],
  voTakes: [
    { id: "v1", asset: "v1.wav", lineId: "l1" },
    { id: "v2", asset: "v2.wav", lineId: "l2" },
  ],
};
const shot = (over: object = {}) => shotSchema.parse({ ...base, ...over });

function makeStore(over: object) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aurea-clips-"));
  const settings = { get: () => ({ storage: { dataRoot: tmp } }) } as never;
  const store = new StudioStore(settings, { list: () => [{ id: "p", name: "P" }] } as never);
  const scenes = [{ id: "sc", slugline: "INT.", shots: [shot(over), shot({ id: "sh2", scriptLines: [], videoTakes: [take("w")] })] }];
  store.updateProduction("p", productionSchema.parse({ title: "P", seasons: [{ id: "s", number: 1, episodes: [{ id: "e", number: 1, title: "E", scenes }] }] }));
  return { store, settings, tmp, get: () => store.getShotContext("p", "sh1").shot };
}

test("each line is made and judged on its own", () => {
  assert.deepEqual(clipsToMake(shot()), ["l1", "l2"]);
  const one = shot({ videoTakes: [take("t1", "l1")] });
  assert.equal(shotTodo(one), "check-video");
  assert.deepEqual(clipsToMake(one), ["l2"]);
  assert.deepEqual(clipCount(one), { done: 0, total: 2 });
  assert.equal(shotTodo(shot({ videoTakes: [take("t1", "l1", { approved: true })] })), "video");
  assert.deepEqual(clipsToMake(shot({ keyframes: [{ id: "k", asset: "a.png", approved: false }] })), [], "no picture, no clip");
  assert.equal(lineTodo(shot({ voTakes: [] }), "l1"), "voice");
});

test("an old take that names no line does not stand in for the lines, unless a person said so", () => {
  const old = { videoTakes: [take("w")], selectedTake: "w" };
  assert.equal(shotTodo(shot(old)), "video");
  const yes = shot({ ...old, status: "approved" });
  assert.equal(shotTodo(yes), "done");
  assert.deepEqual(clipCount(yes), { done: 2, total: 2 });
  assert.deepEqual(cutTakes(yes).map((t) => t.id), ["w"]);
});

test("the shot is approved with its last line, and cut in script order", () => {
  const { store, get } = makeStore({ videoTakes: [take("t2", "l2"), take("t1", "l1")] });
  assert.equal(store.approveShot("p", "sh1", "t2").shot.status, "generated");
  assert.deepEqual(store.approvedTakeAssets("p"), []);
  assert.equal(store.approveShot("p", "sh1", "t1").shot.status, "approved");
  assert.equal(shotTodo(get()), "done");
  assert.deepEqual(cutTakes(get()).map((t) => t.id), ["t1", "t2"]);
});

test("a newer clip waits for a verdict while the approved one stays in the cut", () => {
  const { store, get } = makeStore({ videoTakes: [take("t1", "l1"), take("t2", "l2")] });
  store.approveShot("p", "sh1", "t1");
  store.approveShot("p", "sh1", "t2");
  store.attachTake("p", "sh1", ["new.mp4"], "ltx25", { lineId: "l1" });
  assert.equal(shotTodo(get()), "check-video");
  assert.equal(lineClip(get(), "l1")?.asset, "new.mp4");
  assert.deepEqual(cutTakes(get()).map((t) => t.id), ["t1", "t2"]);
  // keeping the old one settles it
  store.approveShot("p", "sh1", "t1");
  assert.equal(shotTodo(get()), "done");
});

test("a line's clip gets its own words, directions, voice and notes", () => {
  const { store, get } = makeStore({});
  store.addTakeNote("p", "sh1", "he smiles", "l1");
  const one = shotForLine(get(), "l1");
  assert.deepEqual(one.scriptLines.map((l) => l.id), ["a0", "l1"]);
  assert.deepEqual(one.takeNotes, ["he smiles"]);
  assert.deepEqual(one.voTakes.map((t) => t.id), ["v1"]);
  const push = shotForLine(shot({ camera: { move: "push-in" } }), "l1");
  assert.equal(push.camera.move, "static", "a clip in the middle holds still, or the cut jumps");
  assert.equal(shotForLine(shot({ camera: { move: "push-in" } }), "l2").camera.move, "push-in");
  const two = shotForLine(get(), "l2");
  assert.deepEqual(two.scriptLines.map((l) => l.id), ["a1", "l2", "a2"]);
  assert.deepEqual(two.takeNotes, []);
  assert.deepEqual(two.characters, ["milo", "grant"], "a voice from the next room still has a speaker");
  assert.throws(() => shotForLine(get(), "a0"), /not a spoken line/);
});

test("the sequence swaps a replaced clip and leaves the rest alone", async () => {
  const { store, settings, tmp, get } = makeStore({ videoTakes: [take("t1", "l1"), take("t2", "l2"), take("t1b", "l1")] });
  const dir = path.join(tmp, "projects/p/assets/video");
  fs.mkdirSync(dir, { recursive: true });
  for (const f of ["t1", "t2", "t1b", "w"]) fs.writeFileSync(path.join(dir, `${f}.mp4`), "x");
  const timelines = new TimelineStore(settings);
  timelines.addClip = async function (project, input) {
    const tl = this.get(project);
    const clip = { id: input.asset, asset: input.asset, label: "", start: 0, in: 0, duration: 2, transitionSec: 0 };
    tl.tracks.find((t) => t.kind === "video")!.clips.push(clip);
    return { clip, timeline: this.update(project, tl) };
  };
  const names = () => timelines.get("p").tracks.find((t) => t.kind === "video")!.clips.map((c) => path.basename(c.asset, ".mp4"));
  await timelines.addClip("p", { asset: "projects/p/assets/video/w.mp4" });
  store.approveShot("p", "sh1", "t1");
  store.approveShot("p", "sh1", "t2");
  await timelines.layShot("p", get());
  timelines.orderVideoTrack("p", store.approvedTakeAssets("p"));
  assert.deepEqual(names(), ["t1", "t2", "w"]);
  store.approveShot("p", "sh1", "t1b");
  await timelines.layShot("p", get());
  timelines.orderVideoTrack("p", store.approvedTakeAssets("p"));
  assert.deepEqual(names(), ["t1b", "t2", "w"]);
});

test("a voice from the next room moves nobody's lips", () => {
  const bible = bibleSchema.parse({ characters: [{ id: "milo", name: "Milo" }, { id: "grant", name: "Grant" }] });
  const say = (id: string) => composeIa2vShot(shotForLine(shot(), id), undefined, bible).prompt;
  assert.match(say("l2"), /listens to a voice from outside the picture, mouth closed/);
  assert.doesNotMatch(say("l2"), /mouth moving|Grant/);
  assert.match(say("l1"), /Milo.* talks, mouth moving/);
  // only Bruno is in the picture; nobody who speaks around it is named
  const faces = [{ id: "bruno", name: "Bruno" }, ...bible.characters];
  const close = shot({
    characters: ["bruno", "milo", "grant"],
    scriptLines: [
      { id: "l1", character: "milo", text: "For how long?", offscreen: true },
      { id: "l2", character: "grant", text: "Fourteen months.", offscreen: true },
    ],
  });
  const heard = composeIa2vShot(shotForLine(close, "l1"), undefined, bibleSchema.parse({ characters: faces })).prompt;
  assert.match(heard, /^Bruno.* listens to a voice/);
  assert.doesNotMatch(heard, /Milo|Grant/);
});

test("an off-screen voice is the clip's sound, laid on after the picture is made", { skip: hasFfmpeg() ? false : "no ffmpeg" }, async () => {
  const { store, settings, tmp, get } = makeStore({ videoTakes: [take("t2", "l2")] });
  const dir = path.join(tmp, "projects/p/assets/video");
  fs.mkdirSync(dir, { recursive: true });
  const ff = (...a: string[]) => assert.equal(spawnSync("ffmpeg", ["-v", "error", "-y", ...a]).status, 0);
  ff("-f", "lavfi", "-i", "testsrc=s=64x64:d=2:r=24", "-f", "lavfi", "-i", "anullsrc=r=48000", "-shortest", "-pix_fmt", "yuv420p", path.join(dir, "t2.mp4"));
  ff("-f", "lavfi", "-i", "sine=d=1", path.join(tmp, "bed.wav"));
  const expect = expectationOf({ voiceOver: "bed.wav", durationSec: 2, board: {} });
  const r = await verifyDeliveredTake({ studio: store, settings }, "p", "sh1", "t2", expect);
  assert.deepEqual(r.verify.reasons, []);
  assert.equal(r.verify.status, "ok", "silence would be broken here, so the voice is really on it");
  assert.equal(get().videoTakes[0]!.asset, "projects/p/assets/video/t2.voice.mp4");
  assert.ok(Math.abs((r.verify.measuredDurationSec ?? 0) - 2) < 0.15, "the short voice does not cut the picture");
});
