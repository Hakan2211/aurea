/* The first DramaBox table read of S1E01 spoke its own stage directions. The
 * prompt builder is Python inside a string, so these run it with Python. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { DRAMABOX_DESIGNS, DRAMABOX_SCRIPT } from "./adapters/dramabox-script.js";

const python = ["python", "python3"].find((exe) => spawnSync(exe, ["--version"]).status === 0);
/** everything above the model load */
const PURE = DRAMABOX_SCRIPT.slice(0, DRAMABOX_SCRIPT.indexOf("sys.path.insert(0, REPO)"));

function build(text: string, design = DRAMABOX_DESIGNS.sterling!): { prompt: string; seconds: number } {
  const run = spawnSync(
    python!,
    ["-c", `${PURE}\nimport json\np, _ = build_dramabox_prompt(os.environ['AUREA_DESIGN'], os.environ['AUREA_TEXT'])\nsys.stdout.buffer.write(json.dumps({"prompt": p, "seconds": line_seconds(p)}).encode())`],
    { env: { ...process.env, AUREA_DBX_REPO: "", AUREA_OUT_WAV: "", AUREA_TEXT: text, AUREA_DESIGN: design }, encoding: "utf8" },
  );
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}
const opts = { skip: python ? false : "no Python on this machine" };

test("a delivery note becomes one clause, whole, in front of the line", opts, () => {
  const { prompt, seconds } = build("(measured, genuinely puzzled - not yet an accusation) Who has been drinking the coffee?");
  assert.equal(prompt, 'A refined, posh British man speaks, measured, genuinely puzzled, not yet an accusation, "Who has been drinking the coffee?"');
  assert.ok(seconds > 2 && seconds < 3.2, `a 1.5 s line gets a slot of its own size, not ${seconds}s`);
});

test("off-screen notes are the mix's business, not the actor's", opts, () => {
  const { prompt } = build("(off-screen, steady, unbothered) (off, from the next room) ...Everyone. That's the coffee.", "A calm man speaks");
  assert.equal(prompt, `A calm man speaks, steady, unbothered, "Everyone. That's the coffee."`);
  assert.doesNotMatch(build("(offended) How dare you.").prompt, /speaks, ended/);
});

test("quote marks inside a note never open a spoken quote", opts, () => {
  const { prompt } = build("(elongate the s in 'ask'; \"enjoy\" it) I find that a great deal.");
  assert.equal(prompt.split('"').length, 3);
  assert.match(prompt, /elongate the s in ask, enjoy it, "I find/);
});

test("actions stay actions, wherever they sit", opts, () => {
  assert.equal(build("[laughs] Fine.").prompt, 'A refined, posh British man speaks. He laughs. "Fine."');
  assert.equal(build("I'm fine. [sighs] I'm fine.").prompt, `A refined, posh British man speaks, "I'm fine." He sighs. "I'm fine."`);
  assert.match(build("Yes. (warmly) Come in.").prompt, /"Yes\." He speaks warmly\. "Come in\."/);
});

test("a longer line gets a longer slot", opts, () => {
  const short = build("Everyone. That's the coffee.").seconds;
  const long = build("Okay so the fund started, this is important, the fund started because Jax bought a bag of beans in, I want to say, March?").seconds;
  assert.ok(long > short * 2.5 && long < 11, `${short}s vs ${long}s`);
});

test("a comment for the reader never reaches the actor", opts, () => {
  const say = (note: string) => build(`(${note}) Fine.`, "A man speaks").prompt;
  assert.equal(say("the beat before 'If we can't run a jar' is the whole character"), 'A man speaks, "Fine."');
  assert.equal(say("flat, immediate, no swoop at all - the joke is the gear change"), 'A man speaks, flat, immediate, no swoop at all, "Fine."');
  assert.equal(say("command cadence; the clipboard appears from somewhere"), 'A man speaks, command cadence, "Fine."');
  assert.equal(say("very quiet. genuinely stunned."), 'A man speaks, very quiet, genuinely stunned, "Fine."');
  assert.equal(say("he sighs"), 'A man speaks. He sighs. "Fine."');
});

test("capitals and broken-off edges are written the way they are said", opts, () => {
  const say = (text: string) => build(text, "A man speaks").prompt;
  assert.equal(say("We have FINES?"), 'A man speaks, "We have fines?"');
  assert.equal(say("I asked the AI. It KNEW."), 'A man speaks, "I asked the AI. It knew."');
  assert.equal(say("- the jar should have eleven pounds forty."), 'A man speaks, "the jar should have eleven pounds forty."');
  assert.equal(say("That's not -"), `A man speaks, "That's not..."`);
  assert.equal(say("...that's nice."), `A man speaks, "that's nice."`);
  assert.equal(say("A well-known jar."), 'A man speaks, "A well-known jar."');
});
