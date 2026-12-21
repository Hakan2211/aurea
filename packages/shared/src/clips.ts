/* One clip per spoken line (2026-12-21). LTX syncs the first line of a take
 * well and often keeps the mouth shut on the second, so a shot with several
 * lines is made as several clips, each judged on its own. A clip is a video
 * take that names its line. The shot is approved once every line has an
 * approved clip, and the cut lays them in script order. Shots with one line or
 * none keep the old rule: one take is the shot. */

import type { ScriptLine, Shot, ShotTake } from "./index.js";

export function spokenLines(shot: Shot) {
  return shot.scriptLines.filter((l) => !!l.character && !!l.text.trim());
}

/** heard, not seen: marked on the line, or written "(off, …)" in the script */
export const isOffscreen = (line: ScriptLine): boolean => !!line.offscreen || /^\s*\(off\b/i.test(line.text);

export const madeByLine = (shot: Shot): boolean => spokenLines(shot).length > 1;

/** a line's clips, oldest first; a blocking preview is never one */
export const lineClips = (shot: Shot, lineId: string): ShotTake[] =>
  shot.videoTakes.filter((t) => !t.preview && t.lineId === lineId);

/** the clip somebody still has to judge: newer than every verdict */
const unjudged = (clips: ShotTake[]): ShotTake | undefined => {
  const newest = clips.at(-1);
  return newest && newest.approved === undefined ? newest : undefined;
};

/** the clip that stands for the line: the one to judge, else the approved one */
export function lineClip(shot: Shot, lineId: string): ShotTake | undefined {
  const clips = lineClips(shot, lineId);
  return unjudged(clips) ?? clips.filter((t) => t.approved).at(-1) ?? clips.at(-1);
}

export type LineTodo = "voice" | "video" | "check" | "done";

export function lineTodo(shot: Shot, lineId: string): LineTodo {
  const clips = lineClips(shot, lineId);
  if (unjudged(clips)) return "check";
  if (clips.some((t) => t.approved)) return "done";
  return shot.voTakes.some((t) => t.lineId === lineId) ? "video" : "voice";
}

/** a yes given to one take for the whole shot, from before clips or by hand */
export const approvedWhole = (shot: Shot): boolean =>
  shot.status === "approved" &&
  (!madeByLine(shot) || !shot.videoTakes.find((t) => t.id === shot.selectedTake)?.lineId);

/** what an approved shot puts on the sequence, in script order */
export function cutTakes(shot: Shot): ShotTake[] {
  if (shot.status !== "approved") return [];
  if (approvedWhole(shot)) return shot.videoTakes.filter((t) => t.id === shot.selectedTake && !t.preview);
  return spokenLines(shot).flatMap((l) => lineClips(shot, l.id).filter((t) => t.approved).slice(-1));
}

/** The shot as one of its lines sees it: that line, and the stage directions
 * written right before it (the last line also gets what follows it). A note
 * given to one line's clip reaches only that clip. */
export function shotForLine(shot: Shot, lineId: string): Shot {
  const at = shot.scriptLines.findIndex((l) => l.id === lineId);
  const line = shot.scriptLines[at];
  if (!line?.character || !line.text.trim()) throw new Error(`"${lineId}" is not a spoken line of shot "${shot.id}"`);
  const spoken = new Set(spokenLines(shot).map((l) => l.id));
  let from = at;
  while (from > 0 && !spoken.has(shot.scriptLines[from - 1]!.id)) from--;
  const last = shot.scriptLines.slice(at + 1).every((l) => !spoken.has(l.id));
  // whoever only ever speaks from outside isn't in the picture to listen either
  const outside = (id: string) => {
    const said = spokenLines(shot).filter((l) => l.character === id);
    return id !== line.character && said.length > 0 && said.every(isOffscreen);
  };
  const seen = shot.characters.filter((id) => !outside(id));
  return {
    ...shot,
    /* Every clip of a shot starts on the same picture, so a camera that moves
     * in jumps back at each cut. Only the last clip keeps the shot's move. */
    camera: last ? shot.camera : { ...shot.camera, move: "static" },
    scriptLines: shot.scriptLines.slice(from, last ? undefined : at + 1),
    voTakes: shot.voTakes.filter((t) => t.lineId === lineId),
    takeNotes: [...shot.takeNotes, ...(line.clipNotes ?? [])],
    // somebody who only speaks from the next room still has to be found
    characters: seen.includes(line.character) ? seen : [...seen, line.character],
  };
}
