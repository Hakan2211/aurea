/* One shot, big: look, then say yes or say what to change. In a review run it
 * walks straight on to the next thing that is waiting. */

import { useEffect, useRef, useState } from "react";
import { MoreHorizontal, Play } from "lucide-react";
import {
  lineVoice,
  pictureCost,
  plainTitle,
  shotPicture,
  shotVideo,
  spokenLines,
  type Scene,
  type Shot,
} from "@aurea/shared";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  GhostButton,
  GoldButton,
  Modal,
  ModalHeader,
  cx,
} from "@/components/ui";
import { useViewer } from "@/components/ViewerProvider";
import { stateLine, useAction, type EpisodeApi } from "./useEpisode";

export function ShotDialog({
  shot,
  scene,
  ep,
  review,
  onClose,
  onNext,
  onTools,
}: {
  shot: Shot;
  scene: Scene;
  ep: EpisodeApi;
  /** in a review run: "3 of 15" */
  review: { at: number; of: number } | null;
  onClose: () => void;
  /** a verdict was given, or Skip */
  onNext: () => void;
  /** the full tool panels, for the rare day they are needed */
  onTools: (which: "picture" | "video") => void;
}) {
  const view = useViewer();
  const action = useAction();
  const voice = useRef<HTMLAudioElement | null>(null);
  const [pictureId, setPictureId] = useState<string | null>(null);
  const [takeId, setTakeId] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);
  const [note, setNote] = useState("");
  const [force, setForce] = useState(false);
  useEffect(() => () => voice.current?.pause(), []);

  const s = ep.state(shot);
  const line = stateLine(shot, s);
  const takes = shot.videoTakes.filter((t) => !t.preview);
  const picture = shot.keyframes.find((k) => k.id === pictureId) ?? shotPicture(shot);
  const take = takes.find((t) => t.id === takeId) ?? shotVideo(shot);
  const onPicture = s.todo === "check-picture" || s.todo === "picture" || !take;
  const lines = spokenLines(shot);
  const broken = take?.verify?.status === "broken" ? take.verify.reasons.join("; ") : null;
  const char = (id: string | null) => ep.bible.bible.characters.find((c) => c.id === id)?.name ?? id ?? "";
  const cost = pictureCost(shot, scene, ep.bible.bible);

  const approve = () =>
    action.run(async () => {
      if (onPicture) {
        if (picture) ep.approvePicture(shot, picture.id);
        return;
      }
      if (!take) return;
      if (broken && !force) {
        setForce(true);
        throw new Error(`This video has a problem: ${broken}. Press again if you want it anyway.`);
      }
      await ep.prod.approveShot(shot.id, take.id, !!broken);
    }, onNext);

  const send = () =>
    action.run(async () => {
      if (onPicture) {
        if (picture) await ep.changePicture(shot, picture.asset, note);
      } else await ep.changeVideo(shot, note);
    }, onNext);

  const play = (asset: string) => {
    voice.current ??= new Audio();
    voice.current.src = ep.url(asset) ?? "";
    void voice.current.play().catch(() => undefined);
  };

  return (
    <Modal open onClose={onClose} size="lg" labelledBy="shot-title">
      <ModalHeader
        id="shot-title"
        title={plainTitle(shot.title) || "Untitled shot"}
        sub={<span className={line.tone}>{line.text}</span>}
        onClose={onClose}
      >
        {review && (
          <>
            <span className="text-xs tabular-nums text-fog">
              {review.at} of {review.of}
            </span>
            {review.of > 1 && <GhostButton onClick={onNext}>Skip</GhostButton>}
          </>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button aria-label="More for this shot" className="rounded-lg border border-cream/10 p-2 text-fog hover:border-gold/40 hover:text-gold">
              <MoreHorizontal size={15} />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => onTools("picture")}>All picture settings</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onTools("video")}>All video settings</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => ep.prod.updateShot(shot.id, { textCard: !shot.textCard })}>
              {shot.textCard ? "This shot needs a picture" : "This shot is only text on black"}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </ModalHeader>

      <div className="min-h-0 flex-1 overflow-y-auto p-5">
        {onPicture ? (
          picture ? (
            <button
              onClick={() => view(ep.url(picture.asset), shot.keyframes.map((k) => ep.url(k.asset)))}
              title="View full size"
              className="block w-full cursor-zoom-in"
            >
              <img src={ep.url(picture.asset)} alt={plainTitle(shot.title)} className="aspect-video max-h-[58vh] w-full rounded-lg bg-black object-contain" />
            </button>
          ) : (
            <div className="flex aspect-[21/9] w-full items-center justify-center rounded-lg bg-black font-serif text-lg text-fog">
              {shot.textCard ? "Text on black" : "No picture yet"}
            </div>
          )
        ) : (
          <video
            key={take!.id}
            src={ep.url(take!.asset)}
            poster={ep.url(picture?.asset)}
            controls
            autoPlay={!!review}
            loop
            className="aspect-video max-h-[58vh] w-full rounded-lg bg-black object-contain"
          />
        )}

        {/* ---- the verdict, or the one thing to do ---- */}
        <div className="mt-4 flex flex-wrap items-center gap-2.5">
          {s.waiting && (
            <>
              <GoldButton onClick={approve} disabled={action.busy}>
                {force ? "Approve it anyway" : onPicture ? "Approve picture" : "Approve video"}
              </GoldButton>
              <GhostButton onClick={() => setChanging((c) => !c)}>Needs a change</GhostButton>
            </>
          )}
          {!s.making && s.todo === "picture" && (
            <GoldButton onClick={() => action.run(() => ep.makePicture(shot))} disabled={action.busy}>
              {cost ? `Make the picture (about $${cost.toFixed(2)})` : "Make the picture (free)"}
            </GoldButton>
          )}
          {!s.making && s.todo === "voices" && (
            <GoldButton onClick={() => ep.recordVoices(scene, [shot])}>Record the missing voices</GoldButton>
          )}
          {!s.making && s.todo === "video" && (
            <GoldButton onClick={() => action.run(() => ep.makeVideo(shot))} disabled={action.busy}>
              Make the video
            </GoldButton>
          )}
        </div>

        {changing && s.waiting && (
          <div className="mt-3">
            <label htmlFor="change-note" className="text-sm text-fog">
              What should it look like?
            </label>
            <textarea
              id="change-note"
              autoFocus
              rows={2}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={onPicture ? "For example: one plant on the desk, not two" : "For example: the chart stays on the wall and he only points at it"}
              className="mt-1.5 w-full resize-y rounded-lg border border-cream/10 bg-ink px-3 py-2 text-base text-cream outline-none focus:border-gold/50"
            />
            <div className="mt-2 flex items-center gap-3">
              <GoldButton onClick={send} disabled={!note.trim() || action.busy}>
                Make a new one
              </GoldButton>
              <span className="text-xs text-fog">Free, made on this computer. The old one is kept.</span>
            </div>
          </div>
        )}
        {(action.error || s.failed || ep.voiceProblem) && (
          <p role="alert" className="mt-3 text-sm text-[#e08a7c]">
            {action.error ?? s.failed ?? ep.voiceProblem}
          </p>
        )}

        {/* ---- the words ---- */}
        {lines.length > 0 && (
          <ul className="mt-5 border-t border-cream/8">
            {lines.map((l) => {
              const rec = lineVoice(shot, l.id);
              return (
                <li key={l.id} className="grid grid-cols-[40px_96px_1fr_auto] items-center gap-3 border-b border-cream/8 py-2 text-sm">
                  {rec ? (
                    <button onClick={() => play(rec.asset)} aria-label={`Play: ${l.text}`} className="flex h-9 w-9 items-center justify-center rounded-full text-gold hover:bg-gold/10">
                      <Play size={14} />
                    </button>
                  ) : (
                    <span />
                  )}
                  <span className="truncate font-medium text-cream">{char(l.character)}</span>
                  <span className={rec ? "text-cream/85" : "text-fog"}>{l.text}</span>
                  <button
                    onClick={() => ep.recordLine(scene, l.id)}
                    disabled={ep.lineMaking(l.id)}
                    className="rounded-md px-2 py-1.5 text-xs text-fog hover:text-gold disabled:text-gold"
                  >
                    {ep.lineMaking(l.id) ? "Recording" : rec ? "Record again" : "Record"}
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        {/* ---- earlier versions, out of the way until asked for ---- */}
        {(onPicture ? shot.keyframes.length : takes.length) > 1 && (
          <details className="mt-5 text-sm text-fog">
            <summary className="cursor-pointer py-1 hover:text-cream">
              All versions ({onPicture ? shot.keyframes.length : takes.length})
            </summary>
            <div className="mt-2 flex flex-wrap gap-2">
              {onPicture
                ? shot.keyframes.map((k) => (
                    <button
                      key={k.id}
                      onClick={() => setPictureId(k.id)}
                      aria-pressed={k.id === picture?.id}
                      className={cx("w-40 overflow-hidden rounded-lg border", k.id === picture?.id ? "border-gold" : "border-cream/10")}
                    >
                      <img src={ep.url(k.asset)} alt="" loading="lazy" className="aspect-video w-full object-cover" />
                    </button>
                  ))
                : takes.map((t, i) => (
                    <GhostButton
                      key={t.id}
                      onClick={() => {
                        setTakeId(t.id);
                        setForce(false);
                      }}
                      className={cx(t.id === take?.id && "!border-gold !text-gold")}
                    >
                      Video {i + 1}
                    </GhostButton>
                  ))}
            </div>
          </details>
        )}
      </div>
    </Modal>
  );
}
