import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { matchBrief, MidjourneyStore } from "./midjourney.js";
import type { ProjectStore } from "./projects.js";

function store() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aurea-mj-"));
  fs.mkdirSync(path.join(root, "p"));
  return new MidjourneyStore({ dir: (id: string) => path.join(root, id) } as unknown as ProjectStore);
}
const LOFT = "Wide interior of a converted warehouse loft at sunrise, brick walls, empty room --ar 16:9 --style raw";
const OFFICE = "Empty open-plan office before opening, grey cubicles, one lit glass room --ar 16:9";

test("a returning picture files itself under the prompt it was made from", () => {
  const s = store();
  const [loft] = s.add("p", [{ title: "Loft", prompt: LOFT }, { title: "Office", prompt: OFFICE }]);
  // embedded description: same words, parameters reordered
  s.fileImport({ project: "p", relPath: "a.png", prompt: LOFT.replace("--ar 16:9 --style raw", "--style raw --ar 16:9 --v 7") });
  // filename: cut short, no punctuation
  s.fileImport({ project: "p", relPath: "b.png", prompt: "Wide interior of a converted warehouse loft at" });
  assert.deepEqual(s.list("p").find((b) => b.id === loft!.id)?.results, ["b.png", "a.png"]);
  assert.deepEqual(s.list("p").find((b) => b.title === "Office")?.results, []);
});

test("an accent the filename dropped doesn't lose the picture", () => {
  const s = store();
  s.add("p", [{ title: "Café", prompt: "A small neighbourhood café at nine in the morning, wide shot --ar 16:9" }]);
  assert.ok(s.fileImport({ project: "p", relPath: "c.png", prompt: "A small neighbourhood caf at nine in the morning wide s" }));
});

test("an ambiguous or too-short prompt is left unfiled", () => {
  const s = store();
  s.add("p", [{ title: "day", prompt: `${LOFT}` }, { title: "same", prompt: LOFT }]);
  assert.equal(matchBrief(s.list("p"), LOFT), null);
  const one = store();
  one.add("p", [{ title: "Loft", prompt: LOFT }]);
  assert.equal(matchBrief(one.list("p"), "Wide interior"), null);
  assert.equal(one.fileImport({ project: "p", relPath: "x.png" }), null);
});

test("pick, update and remove survive a re-read", () => {
  const s = store();
  const [b] = s.add("p", [{ title: "Loft", prompt: LOFT, locationId: "the-loft" }]);
  s.pick("p", b!.id, "a.png");
  s.update("p", b!.id, { title: "Loft, morning" });
  const got = s.list("p")[0]!;
  assert.equal(got.title, "Loft, morning");
  assert.equal(got.picked, "a.png");
  assert.deepEqual(got.results, ["a.png"]);
  assert.equal(got.locationId, "the-loft");
  s.remove("p", b!.id);
  assert.deepEqual(s.list("p"), []);
  assert.throws(() => s.update("p", b!.id, { title: "x" }), /unknown Midjourney prompt/);
});
