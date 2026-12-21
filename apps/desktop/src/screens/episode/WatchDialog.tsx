/* Watch the episode as it stands: the video where there is one, else the
 * picture with its voices, else the words. Holes are the point: you see a
 * missing scene before anything is rendered. */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  approvedWhole,
  lineClip,
  lineVoice,
  madeByLine,
  plainTitle,
  shotPicture,
  shotVideo,
  spokenLines,
  type Episode,
  type Shot,
} from "@aurea/shared";
import { GhostButton, GoldButton, Modal, cx } from "@/components/ui";
import type { EpisodeApi } from "./useEpisode";

/** One take for the whole shot. A shot with several lines plays line by line
 * instead: each line's own clip, or the picture with its voice. */
const playsWhole = (shot: Shot) => !!shotVideo(shot) && (approvedWhole(shot) || !madeByLine(shot));

/** every second of the shot moves */
const hasVideo = (shot: Shot) => playsWhole(shot) || (madeByLine(shot) && spokenLines(shot).every((l) => lineClip(shot, l.id)));

const readingMs = (text: string) => Math.max(1300, text.length * 60);

export function WatchDialog({
  episode,
  start,
  ep,
  onClose,
}: {
  episode: Episode;
  /** index of the first shot to play */
  start: number;
  ep: EpisodeApi;
  onClose: () => void;
}) {
  const shots = episode.scenes.flatMap((scene, i) => scene.shots.map((shot) => ({ shot, scene: i + 1 })));
  const [at, setAt] = useState(start);
  const [lineAt, setLineAt] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [ended, setEnded] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const audio = useRef<HTMLAudioElement>(null);

  const now = shots[at];
  const shot = now?.shot;
  const whole = !!shot && playsWhole(shot);
  const lines = shot && !whole ? spokenLines(shot) : [];
  const line = lines[lineAt];
  const clip = !shot ? undefined : whole ? shotVideo(shot) : line && madeByLine(shot) ? lineClip(shot, line.id) : undefined;
  const asVideo = !!clip;
  const recording = shot && line ? lineVoice(shot, line.id) : undefined;
  const voiceUrl = ep.url(recording?.asset);

  const go = useCallback(
    (i: number) => {
      setLineAt(0);
      if (i >= shots.length) {
        setEnded(true);
        setPlaying(false);
        return;
      }
      setEnded(false);
      setAt(Math.max(0, i));
      setPlaying(true);
    },
    [shots.length],
  );
  const onward = useCallback(
    () => (lineAt + 1 < lines.length ? setLineAt(lineAt + 1) : go(at + 1)),
    [lineAt, lines.length, go, at],
  );

  /* a silent moment is a timer; a voice or a video ends by itself */
  useEffect(() => {
    if (!playing || asVideo || voiceUrl) return;
    const t = setTimeout(onward, line ? readingMs(line.text) : 2500);
    return () => clearTimeout(t);
  }, [playing, asVideo, voiceUrl, line, onward]);
  useEffect(() => {
    const el = asVideo ? video.current : audio.current;
    if (!el) return;
    if (playing) void el.play().catch(() => undefined);
    else el.pause();
  }, [playing, asVideo, at, lineAt, voiceUrl, clip?.id]);

  if (!shot) return null;
  const who = ep.bible.bible.characters.find((c) => c.id === line?.character)?.name;
  const picture = shotPicture(shot);

  return (
    <Modal open onClose={onClose} size="full" className="!h-auto !max-h-[94vh] !w-[min(1280px,96vw,calc((94vh-120px)*16/9))] !bg-black">
      <div className="relative aspect-video w-full overflow-hidden bg-black">
        {asVideo ? (
          <video
            key={clip.id}
            ref={video}
            src={ep.url(clip.asset)}
            poster={ep.url(picture?.asset)}
            onEnded={onward}
            onError={onward}
            className="h-full w-full object-cover"
          />
        ) : picture && !shot.textCard ? (
          <img src={ep.url(picture.asset)} alt="" className="h-full w-full object-cover" />
        ) : (
          <div className="flex h-full items-center justify-center px-[8%] text-center font-serif text-3xl text-fog">
            {plainTitle(shot.title)}
          </div>
        )}
        {voiceUrl && !asVideo && <audio key={line!.id} ref={audio} src={voiceUrl} onEnded={onward} onError={onward} />}
        {!asVideo && !shot.textCard && (
          <span className="absolute left-3 top-3 rounded-md bg-black/65 px-2.5 py-1 text-xs text-cream">
            {picture ? "Picture only, no video yet" : "No picture yet"}
          </span>
        )}
        {line && (
          <p className="absolute inset-x-[6%] bottom-[6%] text-center text-lg text-cream [text-shadow:0_1px_4px_#000,0_0_14px_#000]">
            {who}: {line.text}
            {!recording && <span className="text-fog"> (no voice yet)</span>}
          </p>
        )}
      </div>
      <div className="flex gap-0.5 px-4 pt-3">
        {shots.map(({ shot: x }, i) => (
          <button
            key={x.id}
            onClick={() => go(i)}
            title={plainTitle(x.title)}
            aria-label={`Go to ${plainTitle(x.title)}`}
            className="group h-6 flex-1 py-2"
          >
            <span
              className={cx(
                "block h-full rounded-sm group-hover:brightness-150",
                i === at ? "bg-cream" : hasVideo(x) ? "bg-sage/70" : shotPicture(x) ? "bg-gold/50" : "bg-cream/15",
              )}
            />
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2.5 px-4 pb-4 pt-2">
        <GoldButton onClick={() => (ended ? go(0) : setPlaying((p) => !p))}>
          {ended ? "Watch again" : playing ? "Pause" : "Play"}
        </GoldButton>
        <GhostButton onClick={() => go(at - 1)}>Back</GhostButton>
        <GhostButton onClick={() => go(at + 1)}>Next</GhostButton>
        <span className="flex-1 truncate text-sm text-fog">
          {ended ? "That is the episode so far." : `Scene ${now.scene}: ${plainTitle(shot.title)}`}
        </span>
        <GhostButton onClick={onClose}>Close</GhostButton>
      </div>
    </Modal>
  );
}
