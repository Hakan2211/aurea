import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import {
  Box,
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Film,
  FolderOpen,
  Image,
  ImagePlus,
  LayoutGrid,
  List,
  ListFilter,
  Maximize2,
  Mic,
  Music,
  Play,
  Search,
  Star,
  AudioLines,
  FileText,
  X,
} from "lucide-react";
import { useAssetLibrary, useLikes } from "@/hooks";
import type { LibraryAsset, LibraryKind } from "@/data/sample";
import {
  Chip,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  GhostButton,
  Waveform,
  cx,
} from "@/components/ui";
import { SendToTimeline } from "@/components/SendToTimeline";
import { LibraryViewer } from "./library/LibraryViewer";
import { referenceTargets } from "./library/handoff";

/* Asset library — everything generated in one searchable grid: collections +
 * smart collections on the left, filterable cards in the middle, metadata
 * inspector with send-to-timeline / use-as-reference on the right, and a
 * full-screen viewer over the lot. Data flows through useAssetLibrary. */

type Filter = "all" | LibraryKind;
type Smart = "favorites" | "today" | "week";
type Sort = "newest" | "oldest" | "name" | "largest";

const PAGE_SIZE = 48;
const DAY = 24 * 60 * 60 * 1000;
const VIEW_KEY = "aurea.library.view";

const kindIcons: Record<LibraryKind, typeof Image> = {
  image: Image,
  video: Film,
  audio: Mic,
  music: Music,
  sfx: AudioLines,
  model3d: Box,
  text: FileText,
};

const kindLabels: Record<LibraryKind, string> = {
  image: "Image",
  video: "Video",
  audio: "Voice",
  music: "Music",
  sfx: "Sound FX",
  model3d: "3D",
  text: "Text",
};

const collectionIcons: Record<string, typeof Image> = {
  projects: FolderOpen,
  image: Image,
  video: Film,
  audio: Mic,
  music: Music,
  sfx: AudioLines,
  model3d: Box,
};

const SMART: { id: Smart; label: string; icon: typeof Image }[] = [
  { id: "favorites", label: "Favorites", icon: Star },
  { id: "today", label: "Today", icon: Clock },
  { id: "week", label: "Last 7 days", icon: CalendarDays },
];

const SORTS: { id: Sort; label: string }[] = [
  { id: "newest", label: "Newest first" },
  { id: "oldest", label: "Oldest first" },
  { id: "name", label: "Name A–Z" },
  { id: "largest", label: "Largest first" },
];

const sorters: Record<Sort, (a: LibraryAsset, b: LibraryAsset) => number> = {
  newest: (a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""),
  oldest: (a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? ""),
  name: (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }),
  largest: (a, b) => (b.sizeBytes ?? 0) - (a.sizeBytes ?? 0),
};

/** list-view column template — header and rows share it */
const LIST_COLS = "grid-cols-[56px_minmax(0,1fr)_90px_minmax(0,160px)_minmax(0,140px)_72px_120px_48px]";

const isAudio = (a: LibraryAsset) => a.kind === "audio" || a.kind === "music" || a.kind === "sfx";
const ageMs = (a: LibraryAsset) => (a.createdAt ? Date.now() - Date.parse(a.createdAt) : Infinity);
const fmtDate = (iso?: string) =>
  iso
    ? new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
    : "—";

type Likes = ReturnType<typeof useLikes>;

function PanelLabel({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="text-2xs font-semibold uppercase tracking-[0.14em] text-fog">{children}</h3>
  );
}

/* ---------- left panel: collections ---------- */

function CollectionsPanel({
  filter,
  onFilter,
  smart,
  onSmart,
  smartCounts,
}: {
  filter: Filter;
  onFilter: (f: Filter) => void;
  smart: Smart | null;
  onSmart: (s: Smart | null) => void;
  smartCounts: Record<Smart, number>;
}) {
  const lib = useAssetLibrary();
  const navigate = useNavigate();

  const row = (
    id: string,
    label: string,
    count: number,
    Icon: typeof Image,
    active: boolean,
    onClick: () => void,
  ) => (
    <button
      key={id}
      onClick={onClick}
      className={cx(
        "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition",
        active ? "bg-gold/10 text-gold" : "text-cream/80 hover:bg-cream/5 hover:text-cream",
      )}
    >
      <Icon size={14} className={active ? "text-gold" : "text-fog"} />
      <span className="flex-1 truncate text-sm">{label}</span>
      <span className="text-xs tabular-nums text-fog">{count.toLocaleString()}</span>
    </button>
  );

  return (
    <aside className="flex w-[232px] shrink-0 flex-col border-r hairline bg-[#0e0e10]">
      <div className="p-4 pb-2">
        <PanelLabel>Collections</PanelLabel>
      </div>
      <div className="space-y-0.5 px-2.5">
        {lib.collections.map((c) => {
          const id: Filter = c.id === "projects" ? "all" : (c.id as Filter);
          return row(
            c.id,
            c.id === "projects" ? "Everything" : c.label,
            c.id === "projects" ? lib.total : c.count,
            collectionIcons[c.id] ?? FolderOpen,
            !smart && id === filter,
            () => {
              onSmart(null);
              onFilter(id);
            },
          );
        })}
      </div>

      <div className="p-4 pb-2 pt-5">
        <PanelLabel>Smart collections</PanelLabel>
      </div>
      <div className="space-y-0.5 px-2.5">
        {SMART.map((c) =>
          row(c.id, c.label, smartCounts[c.id], c.icon, smart === c.id, () =>
            onSmart(smart === c.id ? null : c.id),
          ),
        )}
      </div>

      <div className="mt-auto p-3">
        <button
          onClick={() => navigate("/settings")}
          title="Storage settings"
          className="flex w-full items-center gap-3 rounded-xl border hairline bg-surface/60 p-3 text-left transition hover:border-gold/30"
        >
          <span className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full border-2 border-gold/50 text-2xs font-semibold tabular-nums text-gold">
            {lib.storage.usedPct}%
          </span>
          <div className="min-w-0">
            <div className="text-xs font-medium text-cream">Storage used</div>
            <div className="text-2xs tabular-nums text-fog">{lib.storage.label}</div>
          </div>
          <ChevronRight size={13} className="ml-auto shrink-0 text-fog" />
        </button>
      </div>
    </aside>
  );
}

/* ---------- center: grid / list ---------- */

/** The caller positions it (`absolute inset-0` inside a sized box). It must
 * not set `relative` itself: next to the caller's `absolute`, whichever rule
 * Tailwind emits later wins, and `relative` collapsed every thumbnail to 0 px. */
function Thumb({ asset, className }: { asset: LibraryAsset; className?: string }) {
  return (
    <div className={cx("overflow-hidden", asset.swatch, className)}>
      {asset.url && asset.kind === "image" && (
        <img src={asset.url} alt="" loading="lazy" className="absolute inset-0 h-full w-full object-cover" />
      )}
      {asset.url && asset.kind === "video" && (
        <video src={asset.url} preload="metadata" muted className="absolute inset-0 h-full w-full object-cover" />
      )}
    </div>
  );
}

interface ItemProps {
  asset: LibraryAsset;
  active: boolean;
  liked: boolean;
  onSelect: () => void;
  onOpen: () => void;
  onLike: () => void;
}

/** shared click semantics for a card or row: click selects, double-click /
 * Enter opens full screen */
function itemHandlers(onSelect: () => void, onOpen: () => void) {
  return {
    role: "button" as const,
    tabIndex: 0,
    onClick: onSelect,
    onDoubleClick: onOpen,
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === "Enter") onOpen();
    },
  };
}

/** a small action inside a card: never selects, never opens via double-click */
function stop(run: () => void) {
  return {
    onClick: (e: React.MouseEvent) => {
      e.stopPropagation();
      run();
    },
    onDoubleClick: (e: React.MouseEvent) => e.stopPropagation(),
  };
}

function AssetCard({ asset, active, liked, onSelect, onOpen, onLike }: ItemProps) {
  const Icon = kindIcons[asset.kind];

  return (
    <div
      {...itemHandlers(onSelect, onOpen)}
      title="Double-click to view full screen"
      className={cx(
        "group cursor-pointer overflow-hidden rounded-xl border text-left transition focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-gold/60",
        active
          ? "border-gold/60 bg-surface"
          : "border-transparent bg-surface/50 hover:border-cream/15",
      )}
    >
      <div className="relative aspect-[4/3]">
        <Thumb asset={asset} className="absolute inset-0" />
        <span className="absolute left-2 top-2 flex h-6 w-6 items-center justify-center rounded-md bg-ink/55 text-cream/85 backdrop-blur-sm">
          <Icon size={12} />
        </span>
        <button
          {...stop(onLike)}
          title={liked ? "Remove from favorites" : "Add to favorites"}
          className={cx(
            "absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded-md transition",
            liked
              ? "text-gold"
              : "bg-ink/55 text-cream/80 opacity-0 backdrop-blur-sm hover:text-gold group-hover:opacity-100",
          )}
        >
          <Star size={12} fill={liked ? "currentColor" : "none"} />
        </button>
        {isAudio(asset) && asset.waveSeed !== undefined && (
          <div className="absolute inset-0 flex items-center gap-3 px-4">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-ink/55 text-cream/90 backdrop-blur-sm transition group-hover:bg-gold group-hover:text-ink">
              <Play size={12} className="ml-0.5" />
            </span>
            <Waveform seed={asset.waveSeed} bars={40} className="h-8! min-w-0 flex-1" />
          </div>
        )}
        <button
          {...stop(onOpen)}
          title="View full screen"
          className="absolute bottom-2 left-2 flex h-6 w-6 items-center justify-center rounded-md bg-ink/60 text-cream/85 opacity-0 backdrop-blur-sm transition hover:text-gold group-hover:opacity-100"
        >
          <Maximize2 size={11} />
        </button>
        {asset.duration && (
          <span className="absolute bottom-2 right-2 rounded-md bg-ink/65 px-1.5 py-0.5 text-2xs tabular-nums text-cream/90 backdrop-blur-sm">
            {asset.duration}
          </span>
        )}
      </div>
      <div className="px-2.5 py-2">
        <div className="flex items-baseline justify-between gap-2">
          <span className="truncate text-xs text-cream/90" title={asset.name}>{asset.name}</span>
          <span className="shrink-0 text-2xs tabular-nums text-fog">{asset.meta}</span>
        </div>
        {asset.model && (
          <div className="mt-0.5 truncate text-2xs text-fog" title={asset.model}>
            {asset.model}
          </div>
        )}
      </div>
    </div>
  );
}

function AssetRow({ asset, active, liked, onSelect, onOpen, onLike }: ItemProps) {
  const Icon = kindIcons[asset.kind];
  return (
    <div
      {...itemHandlers(onSelect, onOpen)}
      className={cx(
        "group grid cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5 text-xs transition focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-gold/60",
        LIST_COLS,
        active ? "bg-gold/10" : "hover:bg-cream/5",
      )}
    >
      <span className="relative h-10 w-14 overflow-hidden rounded-md">
        <Thumb asset={asset} className="absolute inset-0" />
        {!asset.url || (asset.kind !== "image" && asset.kind !== "video") ? (
          <Icon size={13} className="absolute inset-0 m-auto text-cream/70" />
        ) : null}
      </span>
      <span className={cx("truncate", active ? "text-gold" : "text-cream/90")} title={asset.name}>
        {asset.name}
      </span>
      <span className="flex items-center gap-1.5 text-fog">
        <Icon size={12} /> {kindLabels[asset.kind]}
      </span>
      <span className="truncate text-cream/75" title={asset.model}>{asset.model ?? "—"}</span>
      <span className="truncate text-fog">{asset.projectName ?? "—"}</span>
      <span className="tabular-nums text-fog">{asset.meta}</span>
      <span className="tabular-nums text-fog">{fmtDate(asset.createdAt)}</span>
      <span className="flex items-center justify-end gap-2">
        <button
          {...stop(onLike)}
          title={liked ? "Remove from favorites" : "Add to favorites"}
          className={cx("transition", liked ? "text-gold" : "text-fog opacity-0 hover:text-gold group-hover:opacity-100")}
        >
          <Star size={12} fill={liked ? "currentColor" : "none"} />
        </button>
        <button
          {...stop(onOpen)}
          title="View full screen"
          className="text-fog opacity-0 transition hover:text-gold group-hover:opacity-100"
        >
          <Maximize2 size={12} />
        </button>
      </span>
    </div>
  );
}

/** 1 … 4 5 [6] 7 8 … 19, as 0-based page indexes */
function pageList(page: number, pages: number): (number | "…")[] {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i);
  const out: (number | "…")[] = [0];
  const lo = Math.max(1, page - 1);
  const hi = Math.min(pages - 2, page + 1);
  if (lo > 1) out.push("…");
  for (let i = lo; i <= hi; i++) out.push(i);
  if (hi < pages - 2) out.push("…");
  out.push(pages - 1);
  return out;
}

const toolBtn =
  "flex items-center gap-1.5 rounded-lg border border-cream/10 px-2.5 py-1.5 text-xs text-cream/75 transition hover:border-gold/35 data-[state=open]:border-gold/35";

const KIND_FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "image", label: "Image" },
  { id: "video", label: "Video" },
  { id: "audio", label: "Voice" },
  { id: "music", label: "Music" },
  { id: "sfx", label: "Sound FX" },
  { id: "model3d", label: "3D" },
];

function GridPanel({
  filter,
  onFilter,
  query,
  setQuery,
  sort,
  setSort,
  projects,
  project,
  setProject,
  formats,
  format,
  setFormat,
  models,
  model,
  setModel,
  shown,
  assetId,
  onSelect,
  onOpen,
  likes,
}: {
  filter: Filter;
  onFilter: (f: Filter) => void;
  query: string;
  setQuery: (q: string) => void;
  sort: Sort;
  setSort: (s: Sort) => void;
  projects: { id: string; name: string }[];
  project: string | null;
  setProject: (p: string | null) => void;
  formats: string[];
  format: string | null;
  setFormat: (f: string | null) => void;
  models: string[];
  model: string | null;
  setModel: (m: string | null) => void;
  shown: LibraryAsset[];
  assetId: string;
  onSelect: (id: string) => void;
  onOpen: (id: string) => void;
  likes: Likes;
}) {
  const lib = useAssetLibrary();
  const [view, setView] = useState<"grid" | "list">(() =>
    localStorage.getItem(VIEW_KEY) === "list" ? "list" : "grid",
  );
  const [page, setPage] = useState(0);
  const search = useRef<HTMLInputElement>(null);
  const scroller = useRef<HTMLDivElement>(null);

  const pages = Math.max(1, Math.ceil(shown.length / PAGE_SIZE));
  const current = Math.min(page, pages - 1);
  const slice = shown.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE);

  // a different set starts again from page 1
  useEffect(() => {
    setPage(0);
  }, [filter, query, sort, project, format, model]);
  // braces matter: Chromium's scrollTo now returns a Promise, and an effect
  // that returns one hands React a "cleanup" it then calls — and crashes on
  useEffect(() => {
    scroller.current?.scrollTo({ top: 0 });
  }, [current]);

  // Alt+←/→ pages (plain arrows belong to the viewer and to text fields)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
      e.preventDefault();
      setPage((p) => {
        const at = Math.min(p, pages - 1);
        return e.key === "ArrowLeft" ? Math.max(0, at - 1) : Math.min(pages - 1, at + 1);
      });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pages]);

  // Ctrl/Cmd+F jumps to search (Ctrl K stays the app-wide command palette)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        search.current?.focus();
        search.current?.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const activeFilters = (project ? 1 : 0) + (format ? 1 : 0) + (model ? 1 : 0);
  const changeView = (v: "grid" | "list") => {
    setView(v);
    localStorage.setItem(VIEW_KEY, v);
  };
  const item = (a: LibraryAsset) => ({
    asset: a,
    active: a.id === assetId,
    liked: likes.isLiked(a.relPath),
    onSelect: () => onSelect(a.id),
    onOpen: () => onOpen(a.id),
    onLike: () => likes.toggleLike(a.relPath),
  });

  return (
    <section className="flex min-w-0 flex-1 flex-col">
      {/* search + filters */}
      <div className="space-y-3 p-4 pb-3">
        <div className="flex items-center gap-2 rounded-xl border border-cream/10 bg-surface px-3 py-2 focus-within:border-gold/40">
          <Search size={14} className="shrink-0 text-fog" />
          <input
            ref={search}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setQuery("");
            }}
            placeholder="Search by name, model, project, format or prompt…"
            className="min-w-0 flex-1 bg-transparent text-sm text-cream placeholder:text-fog focus:outline-none"
          />
          {query ? (
            <button onClick={() => setQuery("")} title="Clear search" className="text-fog hover:text-cream">
              <X size={13} />
            </button>
          ) : (
            <kbd className="rounded border border-cream/12 px-1.5 py-0.5 text-2xs text-fog">Ctrl F</kbd>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {KIND_FILTERS.map((f) => (
            <button
              key={f.id}
              onClick={() => onFilter(f.id)}
              className={cx(
                "rounded-lg px-2.5 py-1.5 text-xs font-medium transition",
                filter === f.id
                  ? "bg-gold/12 text-gold"
                  : "border border-cream/10 text-cream/75 hover:border-gold/35 hover:text-cream",
              )}
            >
              {f.label}
            </button>
          ))}

          <DropdownMenu>
            <DropdownMenuTrigger className={toolBtn}>
              <ListFilter size={11} /> Filters
              {activeFilters > 0 && (
                <Chip tone="gold" className="px-1.5 text-2xs">
                  {activeFilters}
                </Chip>
              )}
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="max-h-[60vh] w-[240px] overflow-y-auto">
              <DropdownMenuLabel>Project</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={project ?? ""} onValueChange={(v) => setProject(v || null)}>
                <DropdownMenuRadioItem value="">All projects</DropdownMenuRadioItem>
                {projects.map((p) => (
                  <DropdownMenuRadioItem key={p.id} value={p.id}>
                    {p.name}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
              {models.length > 0 && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel>Model</DropdownMenuLabel>
                  <DropdownMenuRadioGroup value={model ?? ""} onValueChange={(v) => setModel(v || null)}>
                    <DropdownMenuRadioItem value="">Any model</DropdownMenuRadioItem>
                    {models.map((m) => (
                      <DropdownMenuRadioItem key={m} value={m}>
                        {m}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </>
              )}
              {formats.length > 1 && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel>Format</DropdownMenuLabel>
                  <DropdownMenuRadioGroup value={format ?? ""} onValueChange={(v) => setFormat(v || null)}>
                    <DropdownMenuRadioItem value="">Any format</DropdownMenuRadioItem>
                    {formats.map((f) => (
                      <DropdownMenuRadioItem key={f} value={f}>
                        {f.toUpperCase()}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </>
              )}
              {activeFilters > 0 && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onSelect={() => {
                      setProject(null);
                      setFormat(null);
                      setModel(null);
                    }}
                  >
                    <X size={13} /> Clear filters
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>

          <div className="ml-auto flex items-center gap-1.5">
            {/* the page control lives up here too: the footer is the first
                thing lost when the window runs past the screen's bottom edge */}
            {pages > 1 && (
              <div className="flex items-center rounded-lg border border-cream/10">
                <button
                  disabled={current === 0}
                  onClick={() => setPage(current - 1)}
                  title="Previous page (Alt ←)"
                  className="flex h-8 w-7 items-center justify-center text-fog transition hover:text-cream disabled:opacity-30"
                >
                  <ChevronLeft size={13} />
                </button>
                <span className="px-1 text-xs tabular-nums text-cream/80">
                  {current + 1} / {pages}
                </span>
                <button
                  disabled={current >= pages - 1}
                  onClick={() => setPage(current + 1)}
                  title="Next page (Alt →)"
                  className="flex h-8 w-7 items-center justify-center text-fog transition hover:text-cream disabled:opacity-30"
                >
                  <ChevronRight size={13} />
                </button>
              </div>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger className={toolBtn}>
                {SORTS.find((s) => s.id === sort)?.label} <ChevronDown size={11} className="text-fog" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-[180px]">
                <DropdownMenuRadioGroup value={sort} onValueChange={(v) => setSort(v as Sort)}>
                  {SORTS.map((s) => (
                    <DropdownMenuRadioItem key={s.id} value={s.id}>
                      {s.label}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            <div className="flex overflow-hidden rounded-lg border border-cream/10">
              {(
                [
                  { id: "grid", icon: LayoutGrid, label: "Grid view" },
                  { id: "list", icon: List, label: "List view" },
                ] as const
              ).map(({ id, icon: Icon, label }) => (
                <button
                  key={id}
                  title={label}
                  onClick={() => changeView(id)}
                  className={cx(
                    "flex h-8 w-8 items-center justify-center transition",
                    view === id ? "bg-gold/12 text-gold" : "text-fog hover:text-cream",
                  )}
                >
                  <Icon size={13} />
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* items */}
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-4 pb-3">
        {view === "grid" ? (
          <div className="grid grid-cols-3 gap-3 2xl:grid-cols-4">
            {slice.map((a) => (
              <AssetCard key={a.id} {...item(a)} />
            ))}
          </div>
        ) : (
          <div className="space-y-0.5">
            {slice.length > 0 && (
              <div
                className={cx(
                  "sticky top-0 z-10 grid gap-3 bg-ink px-2 py-1.5 text-2xs font-semibold uppercase tracking-wider text-fog",
                  LIST_COLS,
                )}
              >
                <span />
                <span>Name</span>
                <span>Type</span>
                <span>Model</span>
                <span>Project</span>
                <span>Size</span>
                <span>Created</span>
                <span />
              </div>
            )}
            {slice.map((a) => (
              <AssetRow key={a.id} {...item(a)} />
            ))}
          </div>
        )}
        {current < pages - 1 && (
          <button
            onClick={() => setPage(current + 1)}
            className="mx-auto mt-4 flex items-center gap-1.5 rounded-lg border border-cream/10 px-4 py-2 text-xs text-cream/80 transition hover:border-gold/40 hover:text-gold"
          >
            Next page · {current + 2} of {pages} <ChevronRight size={12} />
          </button>
        )}
        {shown.length === 0 && (
          <p className="py-16 text-center text-sm text-fog">
            {lib.assets.length === 0
              ? "The library is empty — everything you generate lands here automatically."
              : query
                ? `Nothing matches “${query}” — try a different search or filter.`
                : "Nothing here with the current filters."}
          </p>
        )}
      </div>

      {/* pagination */}
      <div className="flex items-center justify-between border-t hairline px-4 py-2.5">
        <span className="text-xs tabular-nums text-fog">
          {shown.length === 0
            ? `0 of ${lib.total.toLocaleString()} assets`
            : `${(current * PAGE_SIZE + 1).toLocaleString()}–${(current * PAGE_SIZE + slice.length).toLocaleString()} of ${shown.length.toLocaleString()}` +
              (shown.length !== lib.total ? ` · ${lib.total.toLocaleString()} in library` : " assets")}
        </span>
        {pages > 1 && (
          <div className="flex items-center gap-1">
            <button
              disabled={current === 0}
              onClick={() => setPage(current - 1)}
              title="Previous page"
              className="flex h-7 w-7 items-center justify-center rounded-lg text-fog transition hover:text-cream disabled:opacity-30"
            >
              <ChevronLeft size={13} />
            </button>
            {pageList(current, pages).map((p, i) =>
              p === "…" ? (
                <span key={`gap${i}`} className="w-7 text-center text-xs text-fog">
                  …
                </span>
              ) : (
                <button
                  key={p}
                  onClick={() => setPage(p)}
                  className={cx(
                    "flex h-7 min-w-7 items-center justify-center rounded-lg px-1 text-xs tabular-nums transition",
                    p === current ? "bg-gold/12 text-gold" : "text-fog hover:text-cream",
                  )}
                >
                  {p + 1}
                </button>
              ),
            )}
            <button
              disabled={current >= pages - 1}
              onClick={() => setPage(current + 1)}
              title="Next page"
              className="flex h-7 w-7 items-center justify-center rounded-lg text-fog transition hover:text-cream disabled:opacity-30"
            >
              <ChevronRight size={13} />
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

/* ---------- right rail: inspector ---------- */

function Inspector({
  asset,
  liked,
  onLike,
  onOpen,
}: {
  asset: LibraryAsset;
  liked: boolean;
  onLike: () => void;
  onOpen: () => void;
}) {
  const navigate = useNavigate();
  const audio = isAudio(asset);
  const targets = referenceTargets(asset);

  return (
    <aside className="flex w-[300px] shrink-0 flex-col border-l hairline bg-[#0e0e10]">
      {/* preview */}
      <div className="p-4 pb-3">
        <div className={cx("relative aspect-video overflow-hidden rounded-xl", asset.swatch)}>
          {asset.url && asset.kind === "image" && (
            <img src={asset.url} alt="" className="absolute inset-0 h-full w-full object-cover" />
          )}
          {asset.url && asset.kind === "video" && (
            <video src={asset.url} controls preload="metadata" className="absolute inset-0 h-full w-full object-cover" />
          )}
          {audio && asset.waveSeed !== undefined && (
            <div className={cx("absolute inset-x-0 flex items-center px-4", asset.url ? "bottom-12 top-3" : "inset-y-0")}>
              <Waveform seed={asset.waveSeed} bars={64} className="h-10! w-full" />
            </div>
          )}
          {asset.url && audio && (
            <audio src={asset.url} controls className="absolute inset-x-2 bottom-2 h-8 w-[calc(100%-16px)]" />
          )}
          {asset.kind === "image" && asset.url && (
            <button onClick={onOpen} aria-label="View full screen" className="absolute inset-0 cursor-zoom-in" />
          )}
          <button
            onClick={onOpen}
            title="View full screen"
            className={cx(
              "absolute right-2 flex h-7 w-7 items-center justify-center rounded-md bg-ink/65 text-cream/90 backdrop-blur-sm transition hover:text-gold",
              // keep clear of the native video/audio control bar
              asset.url && (asset.kind === "video" || audio) ? "top-2" : "bottom-2",
            )}
          >
            <Maximize2 size={13} />
          </button>
        </div>
        <div className="mt-3 flex items-center gap-1.5">
          <h2 className="min-w-0 truncate font-serif text-base font-semibold text-cream" title={asset.name}>
            {asset.name}
          </h2>
          <button
            onClick={onLike}
            title={liked ? "Remove from favorites" : "Add to favorites"}
            className={cx("shrink-0 transition hover:text-gold", liked ? "text-gold" : "text-cream/30")}
          >
            <Star size={13} fill={liked ? "currentColor" : "none"} />
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto border-t hairline p-4">
        <div className="space-y-2">
          {asset.info.map(([k, v]) => (
            <div key={k} className="flex justify-between gap-3 text-xs">
              <span className="shrink-0 text-fog">{k}</span>
              <span className="truncate text-right text-cream/85" title={v}>
                {v}
              </span>
            </div>
          ))}
        </div>
        {asset.prompt && (
          <div className="mt-5">
            <PanelLabel>Prompt</PanelLabel>
            <p className="mt-2 whitespace-pre-wrap text-xs leading-relaxed text-cream/80">{asset.prompt}</p>
          </div>
        )}
        {asset.tags.length > 0 && (
          <div className="mt-5">
            <PanelLabel>Tags</PanelLabel>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {asset.tags.map((t) => (
                <Chip key={t} tone="muted" className="text-2xs">
                  {t}
                </Chip>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="space-y-2 p-4 pt-2">
        <SendToTimeline
          relPath={asset.kind === "model3d" ? undefined : asset.relPath}
          tone="gold"
          className="w-full justify-center py-2.5"
        />
        {targets.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <GhostButton className="w-full justify-center py-2.5">
                <ImagePlus size={13} /> Use as reference <ChevronDown size={11} className="text-fog" />
              </GhostButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" side="top" className="w-[268px]">
              {targets.map((t) => (
                <DropdownMenuItem
                  key={t.id}
                  onSelect={() => {
                    t.apply();
                    navigate(t.to);
                  }}
                  className="flex-col items-start gap-0.5"
                >
                  <span className="text-sm text-cream">{t.label}</span>
                  <span className="text-2xs text-fog">{t.hint}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </aside>
  );
}

/* ---------- screen ---------- */

export function AssetLibrary() {
  const lib = useAssetLibrary();
  // one instance for the whole screen — the hook's state isn't shared between
  // instances, so the grid, inspector and viewer must all read this one
  const likes = useLikes();
  const [filter, setFilter] = useState<Filter>("all");
  const [smart, setSmart] = useState<Smart | null>(null);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>("newest");
  const [project, setProject] = useState<string | null>(null);
  const [format, setFormat] = useState<string | null>(null);
  const [model, setModel] = useState<string | null>(null);
  const [assetId, setAssetId] = useState(lib.assets[0]?.id ?? "");
  /** id of the asset open in the full-screen viewer */
  const [viewing, setViewing] = useState<string | null>(null);
  const asset = lib.assets.find((a) => a.id === assetId) ?? lib.assets[0];

  const projects = useMemo(() => {
    const m = new Map<string, string>();
    for (const a of lib.assets) if (a.project) m.set(a.project, a.projectName ?? a.project);
    return [...m].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  }, [lib.assets]);

  const formats = useMemo(
    () =>
      [
        ...new Set(
          lib.assets
            .filter((a) => filter === "all" || a.kind === filter)
            .flatMap((a) => (a.ext ? [a.ext] : [])),
        ),
      ].sort(),
    [lib.assets, filter],
  );
  const models = useMemo(
    () =>
      [
        ...new Set(
          lib.assets
            .filter((a) => filter === "all" || a.kind === filter)
            .flatMap((a) => (a.model ? [a.model] : [])),
        ),
      ].sort(),
    [lib.assets, filter],
  );
  // a format/model left over from another kind would silently empty the grid
  useEffect(() => {
    if (format && !formats.includes(format)) setFormat(null);
  }, [format, formats]);
  useEffect(() => {
    if (model && !models.includes(model)) setModel(null);
  }, [model, models]);

  const { shown, smartCounts } = useMemo(() => {
    const inSmart = (a: LibraryAsset, s: Smart) =>
      s === "favorites"
        ? likes.isLiked(a.relPath)
        : ageMs(a) < (s === "today" ? DAY : 7 * DAY);
    const q = query.trim().toLowerCase();
    const shown = lib.assets
      .filter(
        (a) =>
          (filter === "all" || a.kind === filter) &&
          (!smart || inSmart(a, smart)) &&
          (!project || a.project === project) &&
          (!format || a.ext === format) &&
          (!model || a.model === model) &&
          (!q ||
            a.name.toLowerCase().includes(q) ||
            (a.projectName ?? "").toLowerCase().includes(q) ||
            (a.model ?? "").toLowerCase().includes(q) ||
            (a.ext ?? "") === q ||
            kindLabels[a.kind].toLowerCase().includes(q) ||
            (a.prompt ?? "").toLowerCase().includes(q)),
      )
      .sort(sorters[sort]);
    const smartCounts = Object.fromEntries(
      SMART.map((s) => [s.id, lib.assets.filter((a) => inSmart(a, s.id)).length]),
    ) as Record<Smart, number>;
    return { shown, smartCounts };
  }, [lib.assets, filter, smart, project, format, model, query, sort, likes]);

  // the viewer pages through what the grid shows; fall back to the whole
  // library if the opened asset isn't in the current view (inspector open)
  const viewList = viewing && shown.some((a) => a.id === viewing) ? shown : lib.assets;
  const viewIndex = viewing ? viewList.findIndex((a) => a.id === viewing) : -1;

  // the asset vanished (deleted / rescanned) — close instead of showing nothing
  useEffect(() => {
    if (viewing && viewIndex < 0) setViewing(null);
  }, [viewing, viewIndex]);

  const open = (id: string) => {
    setAssetId(id);
    setViewing(id);
  };

  return (
    <div className="flex h-full">
      <CollectionsPanel
        filter={filter}
        onFilter={setFilter}
        smart={smart}
        onSmart={setSmart}
        smartCounts={smartCounts}
      />
      <GridPanel
        filter={filter}
        onFilter={setFilter}
        query={query}
        setQuery={setQuery}
        sort={sort}
        setSort={setSort}
        projects={projects}
        project={project}
        setProject={setProject}
        formats={formats}
        format={format}
        setFormat={setFormat}
        models={models}
        model={model}
        setModel={setModel}
        shown={shown}
        assetId={asset?.id ?? ""}
        onSelect={setAssetId}
        onOpen={open}
        likes={likes}
      />
      {asset && (
        <Inspector
          asset={asset}
          liked={likes.isLiked(asset.relPath)}
          onLike={() => likes.toggleLike(asset.relPath)}
          onOpen={() => open(asset.id)}
        />
      )}
      {viewing && viewIndex >= 0 && (
        <LibraryViewer
          assets={viewList}
          index={viewIndex}
          // paging in the viewer moves the inspector selection with it
          setIndex={(i) => open(viewList[i].id)}
          onClose={() => setViewing(null)}
          isLiked={(a) => likes.isLiked(a.relPath)}
          onLike={(a) => likes.toggleLike(a.relPath)}
        />
      )}
    </div>
  );
}
