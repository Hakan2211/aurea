/* TimelineStore — one OTIO-shaped sequence per project, persisted whole as
 * <dataRoot>/projects/<id>/timeline.json (the folder-is-the-database rule:
 * copy the project folder, keep the cut). The renderer edits optimistically
 * and saves the full document; there is no delta protocol because sequences
 * are small. A fresh project gets the default three tracks. */

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  cutTakes,
  timelineSchema,
  type Shot,
  type Timeline,
  type TimelineAddClip,
  type TimelineClip,
  type TimelineTrackKind,
} from "@aurea/shared";
import type { SettingsStore } from "./settings.js";
import { defaultClipDuration, isImageFile, probeMedia } from "./adapters/ffmpeg-export.js";

const DEFAULT_TRACKS: Array<{ kind: "video" | "voice" | "music"; name: string }> = [
  { kind: "video", name: "Video" },
  { kind: "voice", name: "Voice" },
  { kind: "music", name: "Music" },
];

/** Every sequence keeps a lane per default kind, even an empty one — the mixer
 * lives on the track head, so a project with no Music lane has nowhere to put
 * a score and no way to say so. Documents written before a kind existed (or
 * saved without it) get it back on load instead of staying short forever; the
 * caller's own extra lanes and their order are left alone. */
function withBaseLanes(tracks: Timeline["tracks"]): Timeline["tracks"] {
  const out = [...tracks];
  for (const base of DEFAULT_TRACKS) {
    if (out.some((t) => t.kind === base.kind)) continue;
    out.push({ id: randomUUID(), ...base, muted: false, gain: 1, clips: [] });
  }
  // keep the lanes grouped in the canonical order: video, then voice, then music
  const rank = (kind: string) => {
    const i = DEFAULT_TRACKS.findIndex((t) => t.kind === kind);
    return i === -1 ? DEFAULT_TRACKS.length : i;
  };
  return out
    .map((track, i) => ({ track, i }))
    .sort((a, b) => rank(a.track.kind) - rank(b.track.kind) || a.i - b.i)
    .map(({ track }) => track);
}

/** which track a library kind lands on — mirrors the Timeline screen's rail */
const TRACK_FOR_KIND: Record<string, TimelineTrackKind> = {
  video: "video",
  image: "video",
  audio: "voice",
  music: "music",
  sfx: "sfx",
};

export class TimelineStore {
  constructor(private settings: SettingsStore) {}

  private file(project: string): string {
    return path.join(
      this.settings.get().storage.dataRoot,
      "projects",
      project,
      "timeline.json",
    );
  }

  get(project: string): Timeline {
    try {
      const tl = timelineSchema.parse(JSON.parse(fs.readFileSync(this.file(project), "utf8")));
      return { ...tl, tracks: withBaseLanes(tl.tracks) };
    } catch {
      return timelineSchema.parse({
        tracks: DEFAULT_TRACKS.map((t) => ({ id: randomUUID(), ...t })),
      });
    }
  }

  update(project: string, timeline: Timeline): Timeline {
    const file = this.file(project);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // Keep the document this one replaces. The editor saves whole documents on
    // a debounce, so one bad save (a stale doc, a client editing the wrong
    // project) silently costs an entire cut with nothing to restore from —
    // timeline.json.bak is the last version that was on disk.
    try {
      if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.bak`);
    } catch {
      // a missing backup must never block the save itself
    }
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(timeline, null, 2));
    fs.renameSync(tmp, file);
    return timeline;
  }

  /** Set the sequence canvas outright (normalize_project, P4). The automatic
   * rule — adopt the first clip's geometry on an empty sequence — stays as
   * it is; this is the explicit override for a project that got its first
   * clip before the rule existed. */
  setCanvas(project: string, width: number, height: number): Timeline {
    const tl = this.get(project);
    if (tl.width === width && tl.height === height) return tl;
    tl.width = width;
    tl.height = height;
    return this.update(project, tl);
  }

  /** Lay the base video track in a given order and re-butt the clips.
   * `assets` is the running order as some other document defines it — for the
   * desk that is production.json's own scene/shot order. Clips whose asset
   * isn't named keep their relative position at the end, so a hand-placed
   * cutaway is never thrown away by an approval.
   *
   * Approving out of script order used to build the cut in APPROVE order,
   * silently (pilot defect #10, 2026-09-02): addClip appends at the track end,
   * and the desk has every reason to approve a hard shot last. */
  orderVideoTrack(project: string, assets: string[]): Timeline {
    const tl = this.get(project);
    const track = tl.tracks.find((t) => t.kind === "video");
    if (!track || track.clips.length < 2) return tl;
    const rank = new Map(assets.map((a, i) => [a, i]));
    const ordered = track.clips
      .map((clip, i) => ({ clip, i, rank: rank.get(clip.asset) ?? Number.MAX_SAFE_INTEGER }))
      .sort((a, b) => a.rank - b.rank || a.i - b.i)
      .map(({ clip }) => clip);
    let cursor = 0;
    track.clips = ordered.map((clip) => {
      const placed = { ...clip, start: Math.round(cursor * 1000) / 1000 };
      cursor += clip.duration; // butted, exactly as addClip lays them
      return placed;
    });
    return this.update(project, tl);
  }

  /** Lay an approved shot on the base video track: what is missing is added,
   * its replaced takes leave, and a clip already there keeps its trim. */
  async layShot(project: string, shot: Shot): Promise<{ clip: TimelineClip | null; timeline: Timeline }> {
    const want = cutTakes(shot).map((t) => t.asset);
    const mine = new Set(shot.videoTakes.map((t) => t.asset));
    const tl = this.get(project);
    const track = tl.tracks.find((t) => t.kind === "video");
    if (want.length && track?.clips.some((c) => mine.has(c.asset) && !want.includes(c.asset))) {
      track.clips = track.clips.filter((c) => !mine.has(c.asset) || want.includes(c.asset));
      this.update(project, tl);
    }
    const laid = () => this.get(project).tracks.find((t) => t.kind === "video")?.clips ?? [];
    for (const asset of want) {
      if (!laid().some((c) => c.asset === asset)) await this.addClip(project, { asset, track: "video", label: shot.title || shot.id });
    }
    return { clip: laid().find((c) => c.asset === want[0]) ?? null, timeline: this.get(project) };
  }

  /* ---- granular clip ops (the Director's edit surface) ----
   * The desktop editor saves whole documents; these read-modify-write the same
   * file so both surfaces stay interchangeable. */

  /** place a library asset on the sequence; returns the new clip + timeline */
  async addClip(project: string, input: Omit<TimelineAddClip, "project">): Promise<{ clip: TimelineClip; timeline: Timeline }> {
    const file = path.join(this.settings.get().storage.dataRoot, input.asset);
    if (!fs.existsSync(file)) {
      throw new Error(`asset not found: ${input.asset} (use a library relPath)`);
    }
    // assets live at projects/<id>/assets/<kind>/… — the tree names the kind
    const kindFromPath = input.asset.split("/").at(-2) ?? "";
    const kind =
      input.track ??
      TRACK_FOR_KIND[kindFromPath] ??
      (/\.(wav|mp3|flac|ogg|m4a)$/i.test(file) ? "voice" : "video");
    const duration = input.duration ?? (await defaultClipDuration(file));

    const tl = this.get(project);
    // trackIndex picks the nth track of the kind; one past the end (or a first
    // track that doesn't exist yet) creates it. Later video tracks sit on top.
    const kindTracks = tl.tracks.filter((t) => t.kind === kind);
    const wanted = Math.min(input.trackIndex ?? 0, kindTracks.length);
    let track = kindTracks[wanted];
    if (!track) {
      const base = kind === "sfx" ? "SFX" : kind.charAt(0).toUpperCase() + kind.slice(1);
      track = {
        id: randomUUID(),
        kind,
        name: kindTracks.length === 0 ? base : `${base} ${kindTracks.length + 1}`,
        muted: false,
        gain: 1,
        clips: [],
      };
      // insert after the last track of the kind (lanes stay grouped; array
      // order still means "later composites on top") — append if none exist
      const last = tl.tracks.reduce((m, t, i) => (t.kind === kind ? i : m), -1);
      tl.tracks.splice(last === -1 ? tl.tracks.length : last + 1, 0, track);
    }
    const trackEnd = track.clips.reduce((m, c) => Math.max(m, c.start + c.duration), 0);
    const clip: TimelineClip = {
      id: randomUUID().slice(0, 8),
      asset: input.asset,
      label: input.label ?? path.basename(file),
      start: input.start ?? trackEnd,
      in: input.in ?? 0,
      duration,
      transitionSec: input.transitionSec ?? 0,
    };
    track.clips.push(clip);
    /* The canvas follows the FIRST clip laid on an empty sequence. A vertical
     * Field Note dropped on the 1280×720 default came out pillarboxed with
     * black rails down both sides (pilot defect #11) — and nobody was ever
     * going to remember to set the canvas by hand before approving shot one.
     * Once a sequence has clips the canvas is a deliberate choice and stays. */
    if (kind === "video" && !isImageFile(file)) {
      const laid = tl.tracks
        .filter((t) => t.kind === "video")
        .reduce((n, t) => n + t.clips.length, 0);
      if (laid === 1) {
        const probe = await probeMedia(file).catch(() => null);
        if (probe?.width && probe.height) {
          tl.width = probe.width;
          tl.height = probe.height;
        }
      }
    }
    return { clip, timeline: this.update(project, tl) };
  }

  updateClip(project: string, clipId: string, patch: Partial<Omit<TimelineClip, "id" | "asset">>): Timeline {
    const tl = this.get(project);
    const clip = tl.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
    if (!clip) throw new Error(`unknown clip "${clipId}" — timeline_get lists clip ids`);
    Object.assign(clip, patch);
    return this.update(project, tl);
  }

  removeClip(project: string, clipId: string): Timeline {
    const tl = this.get(project);
    const track = tl.tracks.find((t) => t.clips.some((c) => c.id === clipId));
    if (!track) throw new Error(`unknown clip "${clipId}" — timeline_get lists clip ids`);
    track.clips = track.clips.filter((c) => c.id !== clipId);
    return this.update(project, tl);
  }
}
