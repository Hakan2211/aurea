/* What the episode page knows and can do. Every action is a procedure that
 * already existed; this only gives each one its plain-language job. */

import { useMemo, useState } from "react";
import {
  clipCount,
  clipsToMake,
  laneForShot,
  lineTodo,
  madeByLine,
  missingVoices,
  pictureMaker,
  shotTodo,
  waitsForPerson,
  type Job,
  type Scene,
  type Shot,
  type ShotTodo,
} from "@aurea/shared";
import { trpc } from "@/trpc";
import { useBible, useProduction, useTableRead } from "@/hooks";

export type Making = "picture" | "voice" | "video";
export interface ShotState {
  todo: ShotTodo;
  making: Making | null;
  /** the newest try failed, and nothing has replaced it */
  failed: string | null;
  waiting: boolean;
}

const makingOf = (job: Job): Making =>
  job.payload?.type === "image" ? "picture" : job.payload?.type === "tts" ? "voice" : "video";

const boardLine = (job: Job): string | undefined =>
  job.payload?.type === "video" ? job.payload.board?.lineId : undefined;

const boardShot = (job: Job): string | undefined =>
  job.payload && "board" in job.payload ? job.payload.board?.shotId : undefined;

export function useEpisode() {
  const prod = useProduction();
  const bible = useBible();
  const read = useTableRead();
  const utils = trpc.useUtils();
  const { project } = prod;
  const jobs = trpc.jobs.list.useQuery().data;
  const refresh = { onSuccess: () => void utils.jobs.invalidate() };
  const draw = trpc.studio.board.generate.useMutation(refresh);
  const edit = trpc.labs.image.generate.useMutation(refresh);

  const byShot = useMemo(() => {
    const map = new Map<string, Job[]>();
    for (const job of jobs ?? []) {
      const id = boardShot(job);
      if (!id || job.project !== `/${project}`) continue;
      map.set(id, [...(map.get(id) ?? []), job]);
    }
    return map;
  }, [jobs, project]);

  const isLive = (j: Job) => j.status === "running" || j.status === "queued";
  /** the live video job of one line's clip */
  const clipMaking = (shot: Shot, lineId: string) =>
    (byShot.get(shot.id) ?? []).some((j) => isLive(j) && j.payload?.type === "video" && boardLine(j) === lineId);

  const state = (shot: Shot): ShotState => {
    const list = byShot.get(shot.id) ?? [];
    const live = list.find(isLive);
    const todo = shotTodo(shot);
    // a failure only matters while the thing it was making is still missing
    const wants: Partial<Record<ShotTodo, Making>> = { picture: "picture", voices: "voice", video: "video" };
    const failed = live ? undefined : list.find((j) => {
      if (j.status !== "failed" || makingOf(j) !== wants[todo]) return false;
      const line = boardLine(j);
      // a line that has its clip by now has nothing left to complain about
      return !line || lineTodo(shot, line) === "video";
    });
    return {
      todo,
      making: live ? makingOf(live) : null,
      failed: failed ? (failed.error ?? "It stopped without saying why.") : null,
      // a finished clip can be judged while its neighbours are still being made
      waiting: waitsForPerson(todo) && (!live || (madeByLine(shot) && todo === "check-video")),
    };
  };

  return {
    prod,
    bible,
    url: (asset: string | undefined) => bible.refUrl(asset),
    state,
    makePicture: (shot: Shot) =>
      draw.mutateAsync({ project, shotId: shot.id, maker: pictureMaker(shot) }),
    approvePicture: (shot: Shot, id: string) =>
      prod.updateShot(shot.id, {
        selectedKeyframe: id,
        keyframes: shot.keyframes.map((k) => ({ ...k, approved: k.id === id })),
      }),
    /** the free local editor changes the picture you are looking at */
    changePicture: (shot: Shot, asset: string, note: string) =>
      edit.mutateAsync({
        project,
        model: "qwen-edit",
        aspect: "16:9",
        refs: [asset],
        prompt: `${note.trim().replace(/\.?$/, ".")} Keep everything else in the picture exactly as it is.`,
        board: { shotId: shot.id },
      }),
    recordVoices: (scene: Scene, shots = scene.shots) => {
      const lineIds = shots.filter((s) => !s.textCard).flatMap(missingVoices).map((l) => l.id);
      if (lineIds.length) read.read({ sceneId: scene.id, lineIds });
    },
    recordLine: (scene: Scene, lineId: string) => read.read({ sceneId: scene.id, lineIds: [lineId] }),
    voiceProblem: read.error,
    clipMaking,
    /** the clips of a shot that can start now and haven't */
    clipsToMake: (shot: Shot) =>
      clipsToMake(shot).filter((l) => (l ? !clipMaking(shot, l) : !(byShot.get(shot.id) ?? []).some(isLive))),
    /** a clip per spoken line; null = one take for the whole shot */
    makeVideo: (shot: Shot, lineId: string | null = null) =>
      prod.renderShot(shot.id, lineId ? { lineId } : { preset: laneForShot(shot) }),
    changeVideo: (shot: Shot, note: string, lineId: string | null = null) =>
      prod.retakeShot(shot.id, note, [], lineId ? { lineId } : { preset: laneForShot(shot) }),
    lineMaking: read.lineActive,
  };
}
export type EpisodeApi = ReturnType<typeof useEpisode>;

/** run an async action: one at a time, and its error in words on the page */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return {
    busy,
    error,
    clear: () => setError(null),
    run: async (fn: () => unknown, then?: () => void) => {
      setBusy(true);
      setError(null);
      try {
        await fn();
        then?.();
      } catch (err) {
        const message = String((err as Error).message);
        setError(
          message.startsWith("This note reads as a diagnosis")
            ? "Say what should happen, not what went wrong. For example: “The chart stays on the wall and he only points at it.”"
            : message,
        );
      } finally {
        setBusy(false);
      }
    },
  };
}

/** one quiet line under a shot: what it is waiting for */
export function stateLine(shot: Shot, s: ShotState): { text: string; tone: string } {
  const clips = clipCount(shot);
  const progress = madeByLine(shot) && s.todo !== "done" && clips.done > 0 ? `, ${clips.done} of ${clips.total} done` : "";
  if (s.making && !s.waiting) return { text: { picture: "Picture is being made", voice: "Voices are being recorded", video: "Video is being made" }[s.making], tone: "text-gold" };
  if (s.failed) return { text: { picture: "Picture failed", voices: "Voice failed", video: "Video failed" }[s.todo as "picture"] ?? "Failed", tone: "text-[#e08a7c]" };
  const lines = missingVoices(shot).length;
  switch (s.todo) {
    case "text":
      return { text: "Text on black", tone: "text-fog" };
    case "picture":
      return { text: "Needs a picture", tone: "text-[#e08a7c]" };
    case "check-picture":
      return { text: "Picture waiting for you", tone: "text-gold" };
    case "voices":
      return { text: `${lines} voice${lines === 1 ? "" : "s"} missing`, tone: "text-[#e08a7c]" };
    case "video":
      return { text: `Ready for video${progress}`, tone: "text-fog" };
    case "check-video":
      return { text: `Video waiting for you${progress}`, tone: "text-gold" };
    case "done":
      return { text: "Done", tone: "text-sage" };
  }
}



