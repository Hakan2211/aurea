/* One episode, one step at a time: script → pictures → voices → video → final.
 *
 * `shotTodo` answers the only question the episode page asks of a shot: what
 * happens to it next? It is derived from what is on the shot, like shotStage,
 * but it also separates "it exists" from "a person has said yes to it", which
 * is what puts a shot under "waiting for you". */

import { approvedWhole, lineTodo, madeByLine, spokenLines } from "./clips.js";
import { GPT_IMAGE_26_RATE, GPT_IMAGE_26_REF } from "./falImage.js";
import { characterRef, shotCharacters, shotLocation } from "./storyboard.js";
import type { Bible, Scene, ScriptLine, Shot, ShotKeyframe, ShotTake } from "./index.js";

export type ShotTodo =
  /** words on black: nothing to make */
  | "text"
  | "picture"
  | "check-picture"
  | "voices"
  | "video"
  | "check-video"
  | "done";

/** the newest recording of a line */
export const lineVoice = (shot: Shot, lineId: string): ShotTake | undefined =>
  shot.voTakes.filter((t) => t.lineId === lineId).at(-1);

export const missingVoices = (shot: Shot): ScriptLine[] =>
  spokenLines(shot).filter((l) => !lineVoice(shot, l.id));

/** the picture that stands for the shot: the chosen one, else the newest */
export const shotPicture = (shot: Shot): ShotKeyframe | undefined =>
  shot.keyframes.find((k) => k.id === shot.selectedKeyframe) ?? shot.keyframes.at(-1);

/** the video that stands for the shot; a blocking preview never does */
export function shotVideo(shot: Shot): ShotTake | undefined {
  const real = shot.videoTakes.filter((t) => !t.preview);
  return real.find((t) => t.id === shot.selectedTake) ?? real.at(-1);
}

export function shotTodo(shot: Shot): ShotTodo {
  if (shot.textCard) return "text";
  if (approvedWhole(shot)) return "done";
  const picture = shotPicture(shot);
  if (!picture) return "picture";
  if (!picture.approved) return "check-picture";
  if (madeByLine(shot)) {
    const lines = spokenLines(shot).map((l) => lineTodo(shot, l.id));
    if (lines.includes("check")) return "check-video";
    if (lines.includes("voice")) return "voices";
    return lines.includes("video") ? "video" : "done";
  }
  if (shotVideo(shot)) return "check-video";
  return missingVoices(shot).length ? "voices" : "video";
}

/** how many clips a shot needs, and how many of them a person has approved */
export function clipCount(shot: Shot): { done: number; total: number } {
  if (shot.textCard) return { done: 0, total: 0 };
  const total = Math.max(1, spokenLines(shot).length);
  if (approvedWhole(shot)) return { done: total, total };
  if (!madeByLine(shot)) return { done: 0, total };
  return { done: spokenLines(shot).filter((l) => lineTodo(shot, l.id) === "done").length, total };
}

/** The clips that can be made now: a line each, or null for the whole shot.
 * Empty until the picture has its yes; a line waits for its own voice. */
export function clipsToMake(shot: Shot): Array<string | null> {
  if (shot.textCard || approvedWhole(shot) || !shotPicture(shot)?.approved) return [];
  if (!madeByLine(shot)) return shotTodo(shot) === "video" ? [null] : [];
  return spokenLines(shot).filter((l) => lineTodo(shot, l.id) === "video").map((l) => l.id);
}

export const waitsForPerson = (todo: ShotTodo) => todo === "check-picture" || todo === "check-video";

export type StepId = "script" | "pictures" | "voices" | "video" | "final";
export interface EpisodeStep {
  id: StepId;
  done: number;
  total: number;
}

/** the five steps with their counts; pictures and videos count once approved */
export function episodeSteps(shots: Shot[]): EpisodeStep[] {
  const real = shots.filter((s) => !s.textCard);
  const lines = real.flatMap(spokenLines).length;
  const clips = real.map(clipCount);
  const sum = (key: "done" | "total") => clips.reduce((n, c) => n + c[key], 0);
  return [
    { id: "script", done: shots.length ? 1 : 0, total: 1 },
    {
      id: "pictures",
      done: real.filter((s) => s.status === "approved" || shotPicture(s)?.approved).length,
      total: real.length,
    },
    { id: "voices", done: lines - real.flatMap(missingVoices).length, total: lines },
    { id: "video", done: sum("done"), total: sum("total") },
    { id: "final", done: 0, total: 1 },
  ];
}

/** the first step that isn't finished */
export const currentStep = (steps: EpisodeStep[]): EpisodeStep =>
  steps.find((s) => s.done < s.total) ?? steps[steps.length - 1]!;

/** GPT earns its price only where the free local model fails: several characters */
export const pictureMaker = (shot: Shot): "local" | "gpt" => (shot.characters.length > 1 ? "gpt" : "local");

/** what a shot's next picture costs in dollars; 0 = made on this computer */
export function pictureCost(shot: Shot, scene: Scene | undefined, bible: Bible): number {
  if (pictureMaker(shot) === "local") return 0;
  const refs =
    shotCharacters(shot, bible).filter((c) => characterRef(c)).length +
    (shotLocation(shot, scene, bible)?.refs[0] ? 1 : 0);
  return GPT_IMAGE_26_RATE.low! + GPT_IMAGE_26_REF * refs;
}

/** crew shorthand out of a title: "[A-CUT] TAG - The low tone" → "The low tone" */
export function plainTitle(title: string): string {
  const t = title
    .replace(/\s*\[[^\]]*\]\s*/g, " ")
    .trim()
    .replace(/^(TAG|SLATE)\s*[-–—:]\s*/i, "")
    .replace(/^Confessional\s*[-–—:]\s*/i, "Interview: ");
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** "INT. THE LOFT - EVENING" → "The loft, evening" */
export function plainSlug(slugline: string): string {
  const t = slugline
    .replace(/\b(INT|EXT)\.?\s*(\/\s*(INT|EXT)\.?)?\s+/g, "")
    .replace(/\s+[-–—]\s+/g, ", ")
    .replace(/\s*\/\s*/g, " / ")
    .trim()
    .toLowerCase();
  return t.charAt(0).toUpperCase() + t.slice(1);
}
