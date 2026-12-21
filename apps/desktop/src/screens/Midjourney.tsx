import { useViewer } from "@/components/ViewerProvider";
import { useEffect, useRef, useState } from "react";
import { Check, Copy, ExternalLink, ImagePlus, Plus, Sailboat, Trash2 } from "lucide-react";
import type { MjBrief, MjKind } from "@aurea/shared";
import { EmptyState, GhostButton, GoldButton, ScreenHeader, Segmented, cx, inputCls } from "@/components/ui";
import { useMidjourney } from "@/screens/midjourney/useMidjourney";

/* Midjourney desk — the round trip for stills Aurea can't make itself.
 *
 * Midjourney has no API, so each card is one errand: copy the prompt, run it
 * on midjourney.com, drop the pictures back on the card, choose the winner.
 * An agent fills the desk with `midjourney_add`; pictures saved to the project
 * inbox file themselves under the prompt they carry. On a prompt written for a
 * location, the winner becomes that location's set plate. */

const KINDS: { value: MjKind; label: string }[] = [
  { value: "environment", label: "Environment" },
  { value: "look", label: "Look" },
  { value: "poster", label: "Poster" },
  { value: "edit", label: "Edit" },
];
const kindLabel = (k: MjKind) => KINDS.find((x) => x.value === k)!.label;

type Desk = ReturnType<typeof useMidjourney>;
type Scope = "open" | "done";

export function MidjourneyScreen() {
  const desk = useMidjourney();
  const [scope, setScope] = useState<Scope>("open");
  const [writing, setWriting] = useState(false);

  const open = desk.briefs.filter((b) => !b.picked);
  const done = desk.briefs.filter((b) => b.picked);
  const shown = scope === "open" ? open : done;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <ScreenHeader
        title="Midjourney"
        sub="Copy a prompt, run it on midjourney.com, drop the pictures back on its card"
      >
        <Segmented
          value={scope}
          onChange={(v) => setScope(v as Scope)}
          options={[
            { value: "open", label: `To make ${open.length}` },
            { value: "done", label: `Picked ${done.length}` },
          ]}
        />
        <GhostButton onClick={() => setWriting((w) => !w)}>
          <Plus size={14} /> New prompt
        </GhostButton>
        <GoldButton onClick={() => window.open("https://www.midjourney.com/imagine", "_blank")}>
          <ExternalLink size={14} /> Open Midjourney
        </GoldButton>
      </ScreenHeader>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {desk.error && (
          <p role="alert" className="mb-3 rounded-lg border border-red-400/20 bg-red-400/5 px-3 py-2 text-sm text-red-200">
            {desk.oldCore
              ? "Aurea is connected to a core that was started before this screen existed. Your prompts are safe. Close whatever started it (often another Claude Code window), then quit and reopen Aurea."
              : desk.error}
          </p>
        )}
        {writing && <NewPrompt desk={desk} onClose={() => setWriting(false)} />}

        {shown.length > 0 ? (
          <ul className="space-y-4">
            {shown.map((b) => (
              <BriefCard key={b.id} brief={b} desk={desk} />
            ))}
          </ul>
        ) : (
          !writing &&
          !desk.unread && (
            <EmptyState
              icon={Sailboat}
              title={scope === "open" ? "No prompts waiting" : "Nothing picked yet"}
              action={
                scope === "open" ? (
                  <GoldButton onClick={() => setWriting(true)}>
                    <Plus size={14} /> New prompt
                  </GoldButton>
                ) : undefined
              }
            >
              {scope === "open"
                ? "Ask Claude or the Director for Midjourney prompts and they land here, or write one yourself."
                : "Choose the best picture on a card and the card moves here."}
            </EmptyState>
          )
        )}

        {desk.inboxDir && shown.length > 0 && (
          <p className="mt-5 text-xs text-fog">
            You can also save pictures straight to{" "}
            <span className="select-all break-all text-cream/80">{desk.inboxDir}</span>. They file themselves by prompt.
          </p>
        )}
      </div>
    </div>
  );
}

function BriefCard({ brief, desk }: { brief: MjBrief; desk: Desk }) {
  const [prompt, setPrompt] = useState(brief.prompt);
  const [copied, setCopied] = useState(false);
  const [over, setOver] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const place = desk.locations.find((l) => l.id === brief.locationId);
  const source = brief.source ? desk.url(brief.source) : undefined;
  const view = useViewer();

  useEffect(() => setPrompt(brief.prompt), [brief.prompt]);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1800);
    return () => clearTimeout(t);
  }, [copied]);

  return (
    <li
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        void desk.drop(brief.id, Array.from(e.dataTransfer.files));
      }}
      className={cx(
        "rounded-xl border bg-surface/60 p-4 transition-colors",
        over ? "border-gold/60 bg-gold/5" : "border-cream/8",
      )}
    >
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-base font-medium text-cream">{brief.title}</h2>
          <p className="text-xs text-fog">
            {kindLabel(brief.kind)}
            {place && ` for ${place.name}`}
          </p>
        </div>
        <GoldButton
          onClick={() =>
            void navigator.clipboard.writeText(prompt).then(
              () => setCopied(true),
              () => setCopied(false),
            )
          }
        >
          {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? "Copied" : "Copy prompt"}
        </GoldButton>
        <button
          onClick={() => desk.remove(brief.id)}
          aria-label={`Delete prompt ${brief.title}`}
          title="Delete this prompt. Its pictures stay in the library."
          className="rounded-lg p-2 text-fog transition hover:text-red-300"
        >
          <Trash2 size={15} />
        </button>
      </div>

      <div className="mt-3 flex gap-3">
        {source && (
          <button onClick={() => view(source)} title="View larger" className="shrink-0 cursor-zoom-in">
            <img src={source} alt="The still to edit" className="h-24 rounded-lg object-cover" />
          </button>
        )}
        <textarea
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onBlur={() => {
            const next = prompt.trim();
            if (!next) setPrompt(brief.prompt);
            else if (next !== brief.prompt) desk.update(brief.id, { prompt: next });
          }}
          rows={6}
          aria-label={`Prompt for ${brief.title}`}
          className={cx(inputCls, "w-full flex-1 resize-y text-sm leading-relaxed")}
        />
      </div>
      {brief.notes && <p className="mt-2 max-w-[75ch] text-sm text-fog">{brief.notes}</p>}

      <div className="mt-3 flex flex-wrap gap-3">
        {brief.results.map((rel) => {
          const won = brief.picked === rel;
          const url = desk.url(rel);
          return (
            <figure key={rel} className="w-56">
              <div className={cx("aspect-video overflow-hidden rounded-lg border-2", won ? "border-gold" : "border-transparent")}>
                {url ? (
                  <button
                    onClick={() => view(url, brief.results.map(desk.url))}
                    title="View larger"
                    className="block h-full w-full cursor-zoom-in"
                  >
                    <img
                      src={url}
                      alt={`Result for ${brief.title}`}
                      className="h-full w-full object-cover transition hover:brightness-110"
                    />
                  </button>
                ) : (
                  <div className="grid h-full place-items-center bg-cream/5 text-xs text-fog">Not in the library</div>
                )}
              </div>
              <figcaption className="mt-1.5">
                {won ? (
                  <span className="flex items-center gap-1.5 text-xs text-gold">
                    <Check size={13} /> {place ? `Set plate of ${place.name}` : "Picked"}
                  </span>
                ) : (
                  <button
                    onClick={() => desk.pick(brief.id, rel)}
                    className="text-xs text-cream/80 underline-offset-2 transition hover:text-gold hover:underline"
                  >
                    {place ? "Use as set plate" : "Pick this one"}
                  </button>
                )}
              </figcaption>
            </figure>
          );
        })}
        <button
          onClick={() => file.current?.click()}
          disabled={desk.busy}
          className="flex aspect-video w-56 flex-col items-center self-start justify-center gap-1.5 rounded-lg border border-dashed border-cream/15 text-xs text-fog transition hover:border-gold/45 hover:text-gold disabled:opacity-50"
        >
          <ImagePlus size={18} />
          {desk.busy ? "Importing…" : "Drop pictures here, or choose"}
        </button>
        <input
          ref={file}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => {
            void desk.drop(brief.id, Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />
      </div>
    </li>
  );
}

function NewPrompt({ desk, onClose }: { desk: Desk; onClose: () => void }) {
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [kind, setKind] = useState<MjKind>("environment");
  const [locationId, setLocationId] = useState("");
  const ready = !!title.trim() && !!prompt.trim();
  const save = () => {
    desk.add({ title: title.trim(), prompt: prompt.trim(), kind, locationId: locationId || null });
    onClose();
  };

  return (
    <div className="mb-4 space-y-3 rounded-xl border border-gold/25 bg-surface/60 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <input
          autoFocus
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="What is it? e.g. The loft at sunrise"
          aria-label="Title"
          className={cx(inputCls, "!w-auto min-w-60 flex-1")}
        />
        <Segmented value={kind} onChange={(v) => setKind(v as MjKind)} options={KINDS} />
        <select
          value={locationId}
          onChange={(e) => setLocationId(e.target.value)}
          aria-label="Location"
          className={cx(inputCls, "!w-52")}
        >
          <option value="">No location</option>
          {desk.locations.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
      </div>
      <textarea
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        rows={4}
        placeholder="The full Midjourney prompt, with parameters such as --ar 16:9"
        aria-label="Prompt"
        className={cx(inputCls, "w-full resize-y text-sm leading-relaxed")}
      />
      <div className="flex justify-end gap-2">
        <GhostButton onClick={onClose}>Cancel</GhostButton>
        <GoldButton disabled={!ready} onClick={save}>Add prompt</GoldButton>
      </div>
    </div>
  );
}
