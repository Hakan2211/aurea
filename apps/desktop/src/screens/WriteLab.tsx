import { useState } from "react";
import { useNavigate } from "react-router";
import { Check, ChevronDown, ChevronRight, Copy, Loader2, Music, PenLine, Power, Sparkles, Trash2, X } from "lucide-react";
import { useDraft, writeDraft } from "@/useDraft";
import { useTakeText, useWriteLab, type WriteTake } from "@/hooks";
import { Markdown } from "@/components/Markdown";
import { ChoiceChips, ComposerBar, GenerateButton, ModelSelect, cx } from "@/components/ui";

/* Write lab — local LLMs on the managed llama-server.
 *
 * The presets are the point: each one is a system prompt written for one of
 * this studio's own pipelines (a sitcom scene, a satirical bulletin, lyrics in
 * the Music lab's tag format, a prompt shaped for H3 / LTX / the image
 * models), so what comes out can be used as-is. The model follows the preset
 * unless you pick one; "Humanize" only makes sense on the humanizer.
 *
 * Every answer lands as a Markdown file on the project's text shelf. One model
 * is resident on the GPU at a time — the header says which, and "Unload"
 * gives the card back to the renderers right away. */

const LENGTHS = [
  { value: 512, label: "Short" },
  { value: 2048, label: "Medium" },
  { value: 4096, label: "Long" },
  { value: 8192, label: "Very long" },
];

export function WriteLab() {
  const lab = useWriteLab();
  const [presetId, setPresetId] = useDraft("write:preset", "script");
  const [model, setModel] = useDraft<string | null>("write:model", null);
  const [prompt, setPrompt] = useDraft("write:prompt", "");
  const [maxTokens, setMaxTokens] = useDraft("write:maxTokens", 2048);

  const preset = lab.presets.find((p) => p.id === presetId) ?? lab.presets[0];
  // follow the preset's preferred model until the user picks one
  const modelId = model ?? preset?.defaultModel ?? lab.models.find((m) => m.available)?.id ?? "";
  const picked = lab.models.find((m) => m.id === modelId);
  const canGenerate = !!prompt.trim() && !!picked?.available && !!preset && !lab.submitting;

  const generate = () => {
    if (!canGenerate || !preset) return;
    void lab.generate({
      model: modelId,
      mode: preset.mode,
      preset: preset.id,
      prompt: prompt.trim(),
      maxTokens,
      temperature: preset.temperature,
    });
  };

  return (
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <div className="mb-4 flex items-baseline justify-between gap-3">
          <h1 className="font-display text-lg text-cream">Write</h1>
          <span className="flex items-center gap-2 text-xs text-fog">
            {lab.loadedModel ? (
              <>
                <span className="size-1.5 rounded-full bg-emerald-400" />
                {lab.models.find((m) => m.id === lab.loadedModel)?.label ?? lab.loadedModel} on the GPU
                <button
                  onClick={lab.unload}
                  className="flex items-center gap-1 rounded-md border border-cream/10 px-1.5 py-0.5 text-2xs text-cream/70 transition hover:border-gold/40 hover:text-gold"
                  title="Stop the local LLM now and give the GPU back to renders"
                >
                  <Power size={11} /> Unload
                </button>
              </>
            ) : (
              "no model loaded"
            )}
          </span>
        </div>

        {!lab.server.ready && (
          <p className="mb-3 rounded-lg border border-gold/20 bg-gold/5 px-3 py-1.5 text-xs text-cream/85">{lab.server.note}</p>
        )}

        {lab.failures.length > 0 && (
          <div className="mb-3 space-y-1">
            {lab.failures.map((f) => (
              <p key={f.id} className="rounded-lg border border-red-400/20 bg-red-400/5 px-3 py-1.5 text-xs text-red-200/90">
                <span className="text-red-200">{f.title}</span> — {f.error}
              </p>
            ))}
          </div>
        )}

        {lab.takes.length === 0 ? (
          <div className="mx-auto mt-10 max-w-xl text-center">
            <PenLine className="mx-auto mb-3 text-gold/70" size={28} />
            <p className="text-sm text-cream/85">Nothing written in this project yet.</p>
            <p className="mt-1 text-xs text-fog">
              Pick a preset below — scripts, satire, lyrics, prompts for the other labs, or humanize a draft. Everything
              runs on this GPU.
            </p>
          </div>
        ) : (
          <ul className="space-y-2">
            {lab.takes.map((t, i) => (
              <TakeCard
                key={t.id}
                take={t}
                initiallyOpen={i === 0}
                modelLabel={lab.models.find((m) => m.id === t.model)?.label}
                onCancel={lab.cancel}
                onRemove={(rel) => void lab.remove(rel)}
                onReuse={(p) => p && setPrompt(p)}
              />
            ))}
          </ul>
        )}
      </div>

      <ComposerBar>
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <ChoiceChips
            value={presetId}
            onChange={(id) => {
              setPresetId(id);
              setModel(null);
            }}
            options={lab.presets.map((p) => ({ value: p.id, label: p.label, title: p.note }))}
          />
          <span className="flex-1" />
          <ModelSelect value={modelId} onChange={setModel} models={lab.models} disableUnavailable />
        </div>
        <div className="relative">
          <textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value.slice(0, lab.promptMax))}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) generate();
            }}
            rows={preset?.mode === "humanize" ? 6 : 3}
            className="w-full resize-y rounded-xl border border-cream/10 bg-surface p-3 pb-6 text-sm leading-relaxed text-cream placeholder:text-fog focus:border-gold/45 focus:outline-none"
            placeholder={placeholderFor(preset?.id)}
          />
          <span className="pointer-events-none absolute bottom-2 right-3 text-2xs tabular-nums text-fog">
            {prompt.length.toLocaleString()} / {lab.promptMax.toLocaleString()}
          </span>
        </div>
        <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="flex items-center gap-1.5">
            <span className="text-2xs uppercase tracking-wider text-fog">Length</span>
            <ChoiceChips
              value={maxTokens}
              onChange={setMaxTokens}
              options={LENGTHS.filter((l) => l.value <= lab.maxTokensMax).map((l) => ({
                value: l.value,
                label: l.label,
                title: `up to ${l.value} tokens`,
              }))}
            />
          </div>
          <div className="ml-auto">
            <GenerateButton
              onClick={generate}
              disabled={!canGenerate}
              title={
                !picked?.available
                  ? picked?.note ?? "Pick an installed model"
                  : prompt.trim()
                    ? "Generate (Ctrl+Enter)"
                    : "Write the brief first"
              }
            >
              <Sparkles size={14} /> {preset?.mode === "humanize" ? "Humanize" : "Write"} · free
            </GenerateButton>
          </div>
        </div>
        <p className="mt-1.5 text-2xs text-fog">
          {preset?.note}
          {picked ? ` · ${picked.note}` : ""}
        </p>
      </ComposerBar>
    </div>
  );
}

function placeholderFor(preset?: string): string {
  switch (preset) {
    case "satire-news":
      return "e.g. City council votes to replace all pigeons with drones; pigeons' union responds";
    case "lyrics":
      return "e.g. An upbeat 90s eurodance track about a giraffe who's afraid of heights";
    case "expand-h3-video":
    case "expand-ltx":
      return "e.g. the lion anchor slams the desk and the papers fly up, startled crew gasps";
    case "expand-image":
      return "e.g. a giraffe in a navy band uniform, studio portrait";
    case "humanize":
      return "Paste the draft to rewrite. Names, numbers and quotes are kept verbatim.";
    case "script":
      return "e.g. Barney the bear tries to return a defective toaster to a store run by a sarcastic owl — 3 scenes";
    default:
      return "What should the model write?";
  }
}

function TakeCard({
  take,
  initiallyOpen,
  modelLabel,
  onCancel,
  onRemove,
  onReuse,
}: {
  take: WriteTake;
  initiallyOpen: boolean;
  modelLabel?: string;
  onCancel: (jobId: string) => void;
  onRemove: (relPath: string) => void;
  onReuse: (prompt?: string) => void;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const text = useTakeText(open && !take.generating ? take.url : undefined);
  const [copied, setCopied] = useState(false);
  const navigate = useNavigate();
  const looksLikeLyrics = !!text && /^\[(Verse|Chorus|Intro)/im.test(text);

  const copy = () => {
    if (!text) return;
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    });
  };

  return (
    <li className="group rounded-xl border border-cream/5 bg-surface/60">
      <div className="flex items-center gap-2 px-3 py-2">
        {take.generating ? (
          <Loader2 size={14} className="animate-spin text-gold" />
        ) : (
          <button onClick={() => setOpen((o) => !o)} className="text-fog hover:text-cream" aria-label={open ? "Collapse" : "Expand"}>
            {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </button>
        )}
        <button className="min-w-0 flex-1 text-left" onClick={() => onReuse(take.prompt)} title="Use this brief again">
          <p className="truncate text-sm text-cream">{take.title}</p>
          <p className="truncate text-2xs text-fog">
            {take.generating
              ? `${take.generating.stage} · ${Math.round(take.generating.progress)}%`
              : [modelLabel ?? take.model, take.createdAt ? new Date(take.createdAt).toLocaleString() : ""]
                  .filter(Boolean)
                  .join(" · ")}
          </p>
        </button>
        {take.generating ? (
          <button onClick={() => onCancel(take.id)} className="text-fog transition hover:text-red-300" aria-label="Cancel">
            <X size={14} />
          </button>
        ) : (
          <div className="flex items-center gap-1 opacity-70 transition group-hover:opacity-100">
            {open && text && (
              <button onClick={copy} className="p-1 text-fog transition hover:text-gold" title="Copy to clipboard">
                {copied ? <Check size={13} /> : <Copy size={13} />}
              </button>
            )}
            {open && looksLikeLyrics && (
              <button
                onClick={() => {
                  writeDraft("music:lyrics", text);
                  writeDraft("music:arrangement", "vocals");
                  navigate("/create/music");
                }}
                className="p-1 text-fog transition hover:text-gold"
                title="Send these lyrics to the Music lab"
              >
                <Music size={13} />
              </button>
            )}
            {take.relPath && (
              <button
                onClick={() => onRemove(take.relPath!)}
                className="p-1 text-fog transition hover:text-red-300"
                aria-label="Delete"
                title="Delete this text from disk"
              >
                <Trash2 size={13} />
              </button>
            )}
          </div>
        )}
      </div>
      {take.generating?.tail && (
        <p className="whitespace-pre-wrap border-t border-cream/5 px-4 py-2 font-mono text-2xs leading-relaxed text-cream/60">
          …{take.generating.tail}
        </p>
      )}
      {open && !take.generating && (
        <div className={cx("border-t border-cream/5 px-4 py-3 text-sm text-cream/90")}>
          {text === null ? (
            <Loader2 size={14} className="animate-spin text-fog" />
          ) : text ? (
            <Markdown>{text}</Markdown>
          ) : (
            <p className="text-xs text-fog">Could not load this file.</p>
          )}
        </div>
      )}
    </li>
  );
}
