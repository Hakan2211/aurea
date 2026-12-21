/* Story › Episodes — one page for one episode (2026-12-21). It replaces the
 * Board and the review desk, which showed the same shots in two dialects.
 *
 * Three questions, top to bottom: which of the five steps are we in, what is
 * waiting for you, what comes next. The shots follow in story order. The old
 * tool panels are still there, one click away inside a shot or under More. */

import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { ClipboardCheck, MoreHorizontal, Play } from "lucide-react";
import {
  currentStep,
  episodeSteps,
  missingVoices,
  pictureCost,
  plainSlug,
  plainTitle,
  shotPicture,
  spokenLines,
  type Scene,
  type Shot,
  type StepId,
} from "@aurea/shared";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  EmptyState,
  GhostButton,
  GoldButton,
  Modal,
  ModalHeader,
  SelectBox,
  cx,
} from "@/components/ui";
import { CoreGate } from "@/components/CoreGate";
import { useDirector } from "@/components/DirectorPanel";
import { useStoryboard } from "@/hooks";
import { AbResults } from "../desk/ab";
import { AssembleDialog } from "../desk/assembly";
import { CanonLibrary } from "../desk/canon";
import { ShotDrawer } from "../desk/drawer";
import { NormalizeDialog } from "../desk/normalize";
import { ShotInspector } from "../director/inspector";
import { locateShot, selectInput, shotCode } from "../studio/shared";
import { ShotDialog } from "./ShotDialog";
import { WatchDialog } from "./WatchDialog";
import { stateLine, useAction, useEpisode, type EpisodeApi, type ShotState } from "./useEpisode";

const LAST_KEY = "aurea:last-episode";
const STEP_NAME: Record<StepId, string> = {
  script: "Script",
  pictures: "Pictures",
  voices: "Voices",
  video: "Video",
  final: "Final",
};

type Filter = "all" | "missing" | "waiting";
type Batch = "picture" | "voices" | "video";
interface Placed {
  shot: Shot;
  scene: Scene;
  state: ShotState;
}

export function EpisodeScreen() {
  const { episodeId } = useParams();
  const navigate = useNavigate();
  const director = useDirector();
  const board = useStoryboard();
  const ep = useEpisode();
  const { production } = ep.prod;

  const episodes = useMemo(
    () => (production?.seasons ?? []).flatMap((season) => season.episodes.map((episode) => ({ season, episode }))),
    [production],
  );
  const wanted = episodeId ?? localStorage.getItem(LAST_KEY);
  const current = episodes.find((e) => e.episode.id === wanted) ?? episodes[0] ?? null;
  const episode = current?.episode ?? null;
  const id = episode?.id;
  useEffect(() => {
    if (id) localStorage.setItem(LAST_KEY, id);
  }, [id]);

  const [filter, setFilter] = useState<Filter>("all");
  const [open, setOpen] = useState<{ id: string; review: boolean } | null>(null);
  const [tools, setTools] = useState<{ id: string; which: "picture" | "video" } | null>(null);
  const [watch, setWatch] = useState<number | null>(null);
  const [batch, setBatch] = useState<Batch | null>(null);
  const [panel, setPanel] = useState<"canon" | "ab" | "normalize" | null>(null);
  const [planScene, setPlanScene] = useState<string | null>(null);

  if (!production) {
    return (
      <CoreGate
        screen="Episodes"
        purpose="One page per episode: which step it is in, what is waiting for you, and what comes next."
        icon={ClipboardCheck}
      />
    );
  }
  if (!episode || !current) {
    return (
      <EmptyState
        icon={ClipboardCheck}
        title="No episodes yet"
        action={<GoldButton onClick={() => navigate("/story/script")}>Write an episode</GoldButton>}
        secondary={
          <GhostButton onClick={() => director.openWith("Help me plan a new episode: logline, scenes, and a shot list.")}>
            Plan it with the Director
          </GhostButton>
        }
      >
        Write the first episode in Script, and its scenes appear here.
      </EmptyState>
    );
  }

  const all: Placed[] = episode.scenes.flatMap((scene) =>
    scene.shots.map((shot) => ({ shot, scene, state: ep.state(shot) })),
  );
  const steps = episodeSteps(all.map((p) => p.shot));
  const step = currentStep(steps);
  const waiting = all.filter((p) => p.state.waiting);
  const missing = all.filter((p) => ["picture", "voices"].includes(p.state.todo) || (p.state.todo !== "text" && missingVoices(p.shot).length > 0));
  const shown: Record<Filter, Placed[]> = { all, missing, waiting };

  const openShot = (shotId: string, review = false) => {
    setOpen({ id: shotId, review });
    // the Director's chat talks about the shot you last opened
    const at = locateShot(episode, shotId);
    if (at)
      director.setShot({
        shotId,
        code: shotCode(at.sceneIdx, at.shotIdx),
        scene: at.scene.slugline,
        title: at.shot.title,
      });
  };
  /** the next waiting shot after this one, round the end if need be */
  const next = () => {
    if (!open?.review) return setOpen(null);
    const from = all.findIndex((p) => p.shot.id === open.id);
    const rest = [...all.slice(from + 1), ...all.slice(0, from)].find((p) => p.state.waiting);
    if (rest) openShot(rest.shot.id, true);
    else setOpen(null);
  };

  const opened = open ? all.find((p) => p.shot.id === open.id) : undefined;
  const tooled = tools ? locateShot(episode, tools.id) : null;

  return (
    <div className="relative flex h-full min-h-0">
      <section className="min-w-0 flex-1 overflow-y-auto px-6 pb-16 pt-5">
        {/* ---- which episode ---- */}
        <header className="flex flex-wrap items-center gap-3">
          <div className="mr-auto min-w-0">
            <h1 className="truncate font-serif text-[30px] font-semibold leading-tight text-cream">
              {episode.title || "Untitled episode"}
            </h1>
            <p className="mt-0.5 text-sm text-fog">
              Season {current.season.number}, Episode {episode.number}
            </p>
          </div>
          {episodes.length > 1 && (
            <SelectBox
              value={episode.id}
              onChange={(e) => {
                setOpen(null);
                setTools(null);
                navigate(`/story/episodes/${e.target.value}`);
              }}
              title="Choose an episode"
              className={cx(selectInput, "w-[230px]")}
            >
              {episodes.map(({ season, episode: e }) => (
                <option key={e.id} value={e.id}>
                  {`${season.number}.${e.number} ${e.title || "Untitled"}`}
                </option>
              ))}
            </SelectBox>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button aria-label="More for this episode" className="rounded-lg border border-cream/10 p-2 text-fog hover:border-gold/40 hover:text-gold">
                <MoreHorizontal size={16} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => setPanel("canon")}>Characters and sets in this show</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setPanel("ab")}>Compare test videos</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setPanel("normalize")}>Match size and loudness</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          {all.length > 0 && (
            <GoldButton onClick={() => setWatch(0)} className="!px-4 !py-2">
              <Play size={14} /> Watch the episode so far
            </GoldButton>
          )}
        </header>

        {/* ---- the five steps ---- */}
        <ol className="mt-5 grid grid-cols-5 gap-0.5 overflow-hidden rounded-panel">
          {steps.map((s) => {
            const now = s.id === step.id;
            const full = s.total > 0 && s.done >= s.total;
            return (
              <li key={s.id}>
                <button
                  onClick={() => {
                    if (s.id === "script") navigate("/story/script");
                    else if (s.id === "final") navigate("/edit/timeline");
                    else setFilter(s.id === "video" ? "waiting" : "missing");
                  }}
                  aria-current={now ? "step" : undefined}
                  className={cx("flex h-[88px] w-full flex-col px-4 py-3 text-left transition", now ? "bg-[#2a241a] hover:bg-[#332b1e]" : "bg-surface hover:bg-raised")}
                >
                  <span className="text-base font-semibold text-cream">{STEP_NAME[s.id]}</span>
                  <span className={cx("text-xs", now ? "text-[#d9c39a]" : "text-fog")}>
                    {s.id === "script"
                      ? full
                        ? "Written"
                        : "Not written yet"
                      : s.id === "final"
                        ? "After the videos"
                        : `${s.done} of ${s.total} ${s.id === "voices" ? "lines" : "approved"}`}
                  </span>
                  <span className="mt-auto h-1 overflow-hidden rounded-full bg-cream/12">
                    <span
                      className={cx("block h-full rounded-full", full ? "bg-sage" : "bg-gold")}
                      style={{ width: `${s.total ? (s.done / s.total) * 100 : 0}%` }}
                    />
                  </span>
                </button>
              </li>
            );
          })}
        </ol>

        {/* ---- you, and what comes next ---- */}
        {all.length > 0 && (
          <div className="mt-3 grid gap-3 lg:grid-cols-2">
            <Card
              title={waiting.length ? `${waiting.length} waiting for you` : "Nothing is waiting for you"}
              text={waiting.length ? "Look at each one, then approve it or say what to change." : "New work shows up here when it is ready."}
              action={waiting.length > 0 && <GoldButton onClick={() => openShot(waiting[0]!.shot.id, true)}>Look at them</GoldButton>}
            />
            <NextCard step={step.id} all={all} ep={ep} onBatch={setBatch} onEdit={() => navigate("/edit/timeline")} />
          </div>
        )}

        {/* ---- the shots, in story order ---- */}
        {all.length === 0 ? (
          <div className="mt-6">
            <EmptyState
              icon={ClipboardCheck}
              title="This episode has no shots yet"
              action={<GoldButton onClick={() => navigate("/story/script")}>Open Script</GoldButton>}
            >
              Its scenes and shots appear here once they are written.
            </EmptyState>
          </div>
        ) : (
          <>
            <div className="mt-6 flex flex-wrap gap-1.5" role="group" aria-label="Show">
              {(
                [
                  ["all", "Everything"],
                  ["missing", "Still missing"],
                  ["waiting", "Waiting for you"],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  onClick={() => setFilter(key)}
                  aria-pressed={filter === key}
                  className={cx("rounded-lg px-3.5 py-2 text-sm", filter === key ? "bg-raised font-medium text-cream" : "text-fog hover:text-cream")}
                >
                  {label} ({shown[key].length})
                </button>
              ))}
            </div>
            {shown[filter].length === 0 && <p className="mt-8 text-sm text-fog">Nothing here.</p>}
            {episode.scenes.map((scene, i) => {
              const cards = shown[filter].filter((p) => p.scene.id === scene.id);
              if (!cards.length) return null;
              const real = scene.shots.filter((s) => !s.textCard);
              return (
                <section key={scene.id} className="mt-6">
                  <header className="mb-2.5 flex items-center gap-3">
                    <h2 className="shrink-0 font-serif text-lg font-semibold text-cream">Scene {i + 1}</h2>
                    <p className="min-w-0 flex-1 truncate text-sm text-fog">
                      {plainSlug(scene.slugline)}. {real.filter(shotPicture).length} of {real.length} pictures
                    </p>
                    <GhostButton onClick={() => setPlanScene(scene.id)}>Plan this scene</GhostButton>
                    <GhostButton onClick={() => setWatch(all.findIndex((p) => p.scene.id === scene.id))}>Watch</GhostButton>
                  </header>
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(190px,1fr))] gap-3">
                    {cards.map((p) => (
                      <ShotCard key={p.shot.id} placed={p} ep={ep} onClick={() => openShot(p.shot.id, p.state.waiting && filter === "waiting")} />
                    ))}
                  </div>
                </section>
              );
            })}
          </>
        )}
      </section>

      {opened && open && (
        <ShotDialog
          key={`${opened.shot.id}:${open.review}`}
          shot={opened.shot}
          scene={opened.scene}
          ep={ep}
          review={
            open.review
              ? { at: Math.max(1, waiting.findIndex((p) => p.shot.id === open.id) + 1), of: Math.max(1, waiting.length) }
              : null
          }
          onClose={() => setOpen(null)}
          onNext={next}
          onTools={(which) => {
            setOpen(null);
            setTools({ id: opened.shot.id, which });
          }}
        />
      )}
      {watch !== null && <WatchDialog episode={episode} start={watch} ep={ep} onClose={() => setWatch(null)} />}
      {batch && <BatchDialog kind={batch} all={all} ep={ep} onClose={() => setBatch(null)} />}

      {/* ---- the full tool panels ---- */}
      {tooled && tools?.which === "video" && (
        <ShotDrawer
          key={tooled.shot.id}
          located={tooled}
          prod={ep.prod}
          bible={ep.bible}
          busy={ep.state(tooled.shot).making ? 1 : 0}
          onClose={() => setTools(null)}
        />
      )}
      {tooled && tools?.which === "picture" && (
        <ShotInspector
          key={tooled.shot.id}
          shot={tooled.shot}
          scene={tooled.scene}
          code={shotCode(tooled.sceneIdx, tooled.shotIdx)}
          prod={ep.prod}
          bible={ep.bible}
          board={board}
          close={() => setTools(null)}
        />
      )}
      <AbResults open={panel === "ab"} onClose={() => setPanel(null)} />
      <NormalizeDialog open={panel === "normalize"} onClose={() => setPanel(null)} prod={ep.prod} />
      <CanonLibrary open={panel === "canon"} onClose={() => setPanel(null)} production={production} bible={ep.bible} />
      <AssembleDialog scene={episode.scenes.find((s) => s.id === planScene) ?? null} onClose={() => setPlanScene(null)} />
    </div>
  );
}

function Card({ title, text, action }: { title: string; text: string; action: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-panel bg-surface px-5 py-4">
      <div className="min-w-[200px] flex-1">
        <h2 className="font-serif text-lg font-semibold leading-snug text-cream">{title}</h2>
        <p className="mt-0.5 text-sm text-fog">{text}</p>
      </div>
      {action}
    </div>
  );
}

const duration = (minutes: number) => (minutes < 90 ? `${minutes} minutes` : `${Math.round(minutes / 60)} hours`);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function NextCard({
  step,
  all,
  ep,
  onBatch,
  onEdit,
}: {
  step: StepId;
  all: Placed[];
  ep: EpisodeApi;
  onBatch: (b: Batch) => void;
  onEdit: () => void;
}) {
  const making = all.filter((p) => p.state.making).length;
  const busy = making ? `${plural(making, "shot")} being worked on right now.` : null;
  if (step === "pictures") {
    const n = all.filter((p) => p.state.todo === "picture" && !p.state.making).length;
    return n ? (
      <Card
        title={`Next: ${plural(n, "missing picture")}`}
        text={busy ?? "Finish these before the voices and videos."}
        action={<GhostButton onClick={() => onBatch("picture")}>Make them</GhostButton>}
      />
    ) : (
      <Card title="Next: approve the pictures" text={busy ?? "Then the voices are recorded."} action={null} />
    );
  }
  if (step === "voices") {
    const n = all.filter((p) => p.state.making !== "voice").reduce((sum, p) => sum + (p.shot.textCard ? 0 : missingVoices(p.shot).length), 0);
    return n ? (
      <Card
        title={`Next: ${plural(n, "missing voice line")}`}
        text={busy ?? "Then watch the whole episode once before any video is made."}
        action={<GhostButton onClick={() => onBatch("voices")}>Record them</GhostButton>}
      />
    ) : (
      <Card title="The voices are being recorded" text="Then watch the whole episode once before any video is made." action={null} />
    );
  }
  if (step === "video") {
    const n = all.reduce((sum, p) => sum + ep.clipsToMake(p.shot).length, 0);
    return n ? (
      <Card
        title={`Next: ${plural(n, "video clip")} to make`}
        text={busy ?? "One clip for each spoken line. Everything they need is approved."}
        action={<GhostButton onClick={() => onBatch("video")}>Make them</GhostButton>}
      />
    ) : (
      <Card title="Next: approve the videos" text={busy ?? "Then the episode is put together."} action={null} />
    );
  }
  return <Card title="Next: the final episode" text="Every video is approved and in order." action={<GoldButton onClick={onEdit}>Open the edit</GoldButton>} />;
}

/** says what a batch costs and does before anything starts */
function BatchDialog({ kind, all, ep, onClose }: { kind: Batch; all: Placed[]; ep: EpisodeApi; onClose: () => void }) {
  const action = useAction();
  const scenes = [...new Set(all.map((p) => p.scene))];
  const todo = all.filter((p) =>
    kind === "voices"
      ? !p.shot.textCard && p.state.making !== "voice" && missingVoices(p.shot).length > 0
      : kind === "video"
        ? ep.clipsToMake(p.shot).length > 0
        : p.state.todo === kind && !p.state.making,
  );
  const clips = kind === "video" ? todo.flatMap((p) => ep.clipsToMake(p.shot).map((lineId) => ({ shot: p.shot, scene: p.scene, lineId }))) : [];
  const [sceneId, setSceneId] = useState("");
  const chosen = clips.filter((c) => !sceneId || c.scene.id === sceneId);
  const costs = todo.map((p) => pictureCost(p.shot, p.scene, ep.bible.bible));
  const paid = costs.filter((c) => c > 0);
  const free = costs.length - paid.length;
  const lines = todo.reduce((n, p) => n + missingVoices(p.shot).length, 0);

  const title = {
    picture: `Make ${plural(todo.length, "picture")}?`,
    voices: `Record ${plural(lines, "line")}?`,
    video: `Make ${plural(chosen.length, "video clip")}?`,
  }[kind];

  const start = () =>
    action.run(async () => {
      if (kind === "voices") {
        for (const scene of new Set(todo.map((p) => p.scene))) {
          ep.recordVoices(scene, todo.filter((p) => p.scene === scene).map((p) => p.shot));
        }
        return;
      }
      // one after another, so a refusal stops the rest instead of repeating
      if (kind === "video") for (const c of chosen) await ep.makeVideo(c.shot, c.lineId);
      else for (const p of todo) await ep.makePicture(p.shot);
    }, onClose);

  return (
    <Modal open onClose={onClose} size="sm" labelledBy="batch-title">
      <ModalHeader id="batch-title" title={title} onClose={onClose} />
      <div className="space-y-3 p-5 text-sm text-cream/90">
        {kind === "picture" && (
          <>
            {free > 0 && <p>{plural(free, "picture")} with one character or none: made on this computer, free, about 6 minutes each.</p>}
            {paid.length > 0 && (
              <p>
                {plural(paid.length, "picture")} with several characters: made with GPT Image, about ${paid.reduce((a, b) => a + b, 0).toFixed(2)} in total.
              </p>
            )}
            <p className="text-fog">No video is made until you have approved them.</p>
          </>
        )}
        {kind === "voices" && <p>All recorded on this computer, free. You can listen to each line as it arrives.</p>}
        {kind === "video" && (
          <>
            <p>All made on this computer, free. About 3 minutes each, so roughly {duration(chosen.length * 3)} together.</p>
            <label className="flex items-center gap-3">
              Which part?
              <SelectBox value={sceneId} onChange={(e) => setSceneId(e.target.value)} title="Which part" className={cx(selectInput, "flex-1")}>
                <option value="">The whole episode ({clips.length})</option>
                {[...new Set(clips.map((c) => c.scene))].map((scene) => (
                  <option key={scene.id} value={scene.id}>
                    {`Scene ${scenes.indexOf(scene) + 1} (${clips.filter((c) => c.scene === scene).length})`}
                  </option>
                ))}
              </SelectBox>
            </label>
            <p className="text-fog">You can look at each clip as soon as it is ready, while the others are still being made.</p>
          </>
        )}
        {action.error && (
          <p role="alert" className="text-[#e08a7c]">
            {action.error}
          </p>
        )}
        <div className="flex gap-2.5 pt-1">
          <GoldButton onClick={start} disabled={action.busy || !(kind === "video" ? chosen.length : todo.length)}>
            {action.busy ? "Starting" : kind === "voices" ? "Record them" : "Make them"}
          </GoldButton>
          <GhostButton onClick={onClose}>Not now</GhostButton>
        </div>
      </div>
    </Modal>
  );
}

function ShotCard({ placed: { shot, state }, ep, onClick }: { placed: Placed; ep: EpisodeApi; onClick: () => void }) {
  const picture = shotPicture(shot);
  const line = stateLine(shot, state);
  const first = spokenLines(shot)[0];
  const who = ep.bible.bible.characters.find((c) => c.id === first?.character)?.name;
  return (
    <button
      onClick={onClick}
      className="flex flex-col overflow-hidden rounded-[10px] bg-surface text-left transition hover:bg-raised focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold"
    >
      {picture && !shot.textCard ? (
        <img src={ep.url(picture.asset)} alt="" loading="lazy" className="aspect-video w-full object-cover" />
      ) : (
        <span className="flex aspect-video w-full items-center overflow-hidden bg-[#101012] p-3.5 font-serif text-base leading-snug text-fog">
          <span className="line-clamp-3">
            {shot.textCard ? "Text on black" : first ? `${who}: “${first.text}”` : "No dialogue"}
          </span>
        </span>
      )}
      <span className="px-3 pb-3 pt-2.5">
        <span className="block text-sm font-medium leading-snug text-cream">{plainTitle(shot.title) || "Untitled shot"}</span>
        <span className={cx("mt-0.5 block text-xs", line.tone)}>{line.text}</span>
      </span>
    </button>
  );
}
