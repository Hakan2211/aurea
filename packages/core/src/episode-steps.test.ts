import assert from "node:assert/strict";
import test from "node:test";
import {
  bibleSchema,
  currentStep,
  episodeSteps,
  gptKeyframe,
  missingVoices,
  pictureCost,
  pictureMaker,
  plainSlug,
  plainTitle,
  shotSchema,
  shotTodo,
  shotVideo,
} from "@aurea/shared";

const line = { id: "l1", character: "milo", text: "Hello." };
const shot = (over: object = {}) => shotSchema.parse({ id: "s", scriptLines: [line], ...over });
const pic = (approved: boolean) => ({ keyframes: [{ id: "k", asset: "a.png", approved }], selectedKeyframe: "k" });
const voice = { voTakes: [{ id: "v", asset: "v.wav", lineId: "l1" }] };

test("a shot walks picture, your check, voices, video, your check, done", () => {
  assert.equal(shotTodo(shot()), "picture");
  assert.equal(shotTodo(shot(pic(false))), "check-picture");
  assert.equal(shotTodo(shot(pic(true))), "voices");
  assert.equal(shotTodo(shot({ ...pic(true), ...voice })), "video");
  assert.equal(shotTodo(shot({ ...pic(true), ...voice, videoTakes: [{ id: "t", asset: "t.mp4" }] })), "check-video");
  assert.equal(shotTodo(shot({ ...pic(true), status: "approved" })), "done");
});

test("a new picture needs a new yes, even with an old video", () => {
  const s = shot({ ...pic(true), videoTakes: [{ id: "t", asset: "t.mp4" }] });
  s.keyframes.push({ id: "k2", asset: "b.png", approved: false });
  s.selectedKeyframe = "k2";
  assert.equal(shotTodo(s), "check-picture");
});

test("previews are not videos, stage directions are not lines, text cards need nothing", () => {
  assert.equal(shotVideo(shot({ videoTakes: [{ id: "p", asset: "p.mp4", preview: true }] })), undefined);
  assert.equal(missingVoices(shot({ scriptLines: [{ id: "x", text: "He sits." }, { id: "y", character: "milo", text: " " }] })).length, 0);
  assert.equal(shotTodo(shot({ textCard: true })), "text");
});

test("steps count what is approved, and the first unfinished one is current", () => {
  const shots = [shot({ ...pic(true), ...voice }), shot({ ...pic(false) }), shot({ textCard: true })];
  const steps = episodeSteps(shots);
  assert.deepEqual(steps.map((s) => [s.id, s.done, s.total]), [
    ["script", 1, 1],
    ["pictures", 1, 2],
    ["voices", 1, 2],
    ["video", 0, 2],
    ["final", 0, 1],
  ]);
  assert.equal(currentStep(steps).id, "pictures");
  assert.equal(currentStep(episodeSteps([])).id, "script");
});

test("only shots with several characters cost money, and everybody is sent along", () => {
  const bible = bibleSchema.parse({
    characters: ["a", "b", "c"].map((id) => ({ id, name: id.toUpperCase(), refs: { hero: `${id}.png` } })),
    locations: [{ id: "loft", name: "The Loft", refs: ["loft.png"] }],
  });
  const three = shot({ characters: ["a", "b", "c"], location: "loft" });
  assert.equal(pictureMaker(shot({ characters: ["a"] })), "local");
  assert.equal(pictureCost(shot({ characters: ["a"] }), undefined, bible), 0);
  assert.ok(Math.abs(pictureCost(three, undefined, bible) - 0.0439) < 1e-9);
  const { refs, prompt } = gptKeyframe(three, undefined, bible);
  assert.deepEqual(refs, ["a.png", "b.png", "c.png", "loft.png"]);
  assert.match(prompt, /image 3 is C, .*image 4 is the set, The Loft/);
});

test("titles and places read like English", () => {
  assert.equal(plainTitle("[A-CUT] TAG - The low tone"), "The low tone");
  assert.equal(plainTitle("The clipboard on the counter [FLAG-OMAR]"), "The clipboard on the counter");
  assert.equal(plainTitle("Slate - the jar"), "The jar");
  assert.equal(plainTitle("[A-CUT] Confessional - Milo"), "Interview: Milo");
  assert.equal(plainSlug("COLD OPEN / INT. THE LOFT - MORNING"), "Cold open / the loft, morning");
});
