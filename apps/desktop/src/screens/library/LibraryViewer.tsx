import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Expand,
  Info,
  Minimize,
  Repeat,
  RotateCcw,
  Star,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { LibraryAsset } from "@/data/sample";
import { Waveform, cx } from "@/components/ui";
import { GlbViewer } from "@/components/GlbViewer";
import { SendToTimeline } from "@/components/SendToTimeline";
import { downloadAsset } from "@/hooks";

/* Library viewer — the full-screen look at any asset. Pages through whatever
 * the grid is currently showing (search + filter respected), so ←/→ walks the
 * same set you were browsing.
 *
 *   ← / →        previous / next asset
 *   Space        play / pause (video, audio)
 *   Shift ← / →  seek ±5 s (video, audio)
 *   wheel, + / - zoom (image) · drag to pan · double-click toggles 1× / 2.5×
 *   0            reset zoom
 *   F            true full screen (hides the app chrome too)
 *   I            info panel
 *   S            favorite
 *   Esc          close
 */

const MIN_ZOOM = 1;
const MAX_ZOOM = 8;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

const isAudio = (a: LibraryAsset) => a.kind === "audio" || a.kind === "music" || a.kind === "sfx";

/* ---------- image stage: wheel zoom toward the cursor + drag pan ---------- */

function ZoomableImage({
  asset,
  zoom,
  setZoom,
  offset,
  setOffset,
}: {
  asset: LibraryAsset;
  zoom: number;
  setZoom: (z: number) => void;
  offset: { x: number; y: number };
  setOffset: (o: { x: number; y: number }) => void;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  /** cursor position relative to the stage centre — the image's transform origin */
  const local = (clientX: number, clientY: number) => {
    const r = stage.current!.getBoundingClientRect();
    return { x: clientX - (r.left + r.width / 2), y: clientY - (r.top + r.height / 2) };
  };

  /** zoom to `next`, keeping the point under the cursor fixed */
  const zoomAt = useCallback(
    (next: number, c: { x: number; y: number }) => {
      const z = clamp(next, MIN_ZOOM, MAX_ZOOM);
      if (z === MIN_ZOOM) {
        setZoom(1);
        setOffset({ x: 0, y: 0 });
        return;
      }
      const k = z / zoom;
      setOffset({ x: c.x - (c.x - offset.x) * k, y: c.y - (c.y - offset.y) * k });
      setZoom(z);
    },
    [zoom, offset, setZoom, setOffset],
  );

  // non-passive wheel listener so the page never scrolls underneath
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      zoomAt(zoom * Math.exp(-e.deltaY * 0.0015), local(e.clientX, e.clientY));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoom, zoomAt]);

  const onPointerDown = (e: ReactPointerEvent) => {
    if (zoom <= 1 || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y };
    setDragging(true);
  };
  const onPointerMove = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    setOffset({ x: d.ox + e.clientX - d.x, y: d.oy + e.clientY - d.y });
  };
  const onPointerUp = () => {
    drag.current = null;
    setDragging(false);
  };

  return (
    <div
      ref={stage}
      className={cx(
        "relative flex h-full w-full items-center justify-center overflow-hidden",
        zoom > 1 ? (dragging ? "cursor-grabbing" : "cursor-grab") : "cursor-zoom-in",
      )}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={(e) => zoomAt(zoom > 1 ? 1 : 2.5, local(e.clientX, e.clientY))}
    >
      <img
        src={asset.url}
        alt={asset.name}
        draggable={false}
        className={cx(
          "max-h-full max-w-full select-none object-contain shadow-[0_30px_80px_rgba(0,0,0,0.6)]",
          zoom === 1 && "rounded-panel",
          !dragging && "transition-transform duration-100 ease-out",
        )}
        style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${zoom})` }}
      />
    </div>
  );
}

/* ---------- text stage ---------- */

function TextStage({ url }: { url: string }) {
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setText(null);
    setFailed(false);
    fetch(url)
      .then((r) => (r.ok ? r.text() : Promise.reject()))
      .then((t) => live && setText(t))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [url]);
  return (
    <div className="h-full w-[min(880px,100%)] overflow-y-auto rounded-panel border border-cream/10 bg-raised/80 p-8">
      {failed ? (
        <p className="text-sm text-fog">Couldn’t load this file.</p>
      ) : text === null ? (
        <p className="text-sm text-fog">Loading…</p>
      ) : (
        <pre className="whitespace-pre-wrap font-mono text-sm leading-relaxed text-cream/90">{text}</pre>
      )}
    </div>
  );
}

/* ---------- the viewer ---------- */

export function LibraryViewer({
  assets,
  index,
  setIndex,
  onClose,
  isLiked,
  onLike,
}: {
  assets: LibraryAsset[];
  index: number;
  setIndex: (i: number) => void;
  onClose: () => void;
  isLiked: (a: LibraryAsset) => boolean;
  onLike: (a: LibraryAsset) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const media = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [info, setInfo] = useState(false);
  const [loop, setLoop] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);

  const asset = assets[index];
  const many = assets.length > 1;

  const step = useCallback(
    (dir: -1 | 1) => {
      if (!many) return;
      setIndex((index + dir + assets.length) % assets.length);
    },
    [index, assets.length, many, setIndex],
  );

  // a new asset starts un-zoomed
  useEffect(() => {
    setZoom(1);
    setOffset({ x: 0, y: 0 });
  }, [asset?.id]);

  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void root.current?.requestFullscreen?.();
  }, []);

  useEffect(() => {
    const onChange = () => setFullscreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", onChange);
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      if (document.fullscreenElement) void document.exitFullscreen();
    };
  }, []);

  // keys are captured at the window so a focused <video> can't eat them twice
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = media.current;
      const k = e.key;
      let handled = true;
      if (k === "Escape") {
        // the browser leaves real fullscreen on its own Esc; only close if we're windowed
        if (!document.fullscreenElement) onClose();
      } else if ((k === "ArrowLeft" || k === "ArrowRight") && e.shiftKey && el) {
        el.currentTime = clamp(el.currentTime + (k === "ArrowLeft" ? -5 : 5), 0, el.duration || 0);
      } else if (k === "ArrowLeft") step(-1);
      else if (k === "ArrowRight") step(1);
      else if (k === " " && el) {
        if (el.paused) void el.play();
        else el.pause();
      } else if (k === "f" || k === "F") toggleFullscreen();
      else if (k === "i" || k === "I") setInfo((v) => !v);
      else if ((k === "s" || k === "S") && asset) onLike(asset);
      else if (k === "0") {
        setZoom(1);
        setOffset({ x: 0, y: 0 });
      } else if ((k === "+" || k === "=") && asset?.kind === "image") setZoom((z) => clamp(z * 1.25, MIN_ZOOM, MAX_ZOOM));
      else if (k === "-" && asset?.kind === "image") {
        setZoom((z) => {
          const n = clamp(z / 1.25, MIN_ZOOM, MAX_ZOOM);
          if (n === 1) setOffset({ x: 0, y: 0 });
          return n;
        });
      } else handled = false;
      if (handled) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [step, onClose, toggleFullscreen, asset, onLike]);

  if (!asset) return null;
  const audio = isAudio(asset);

  const iconBtn =
    "flex h-9 w-9 items-center justify-center rounded-pill border border-cream/12 bg-raised/80 text-cream/80 transition hover:border-gold/50 hover:text-gold disabled:opacity-35 disabled:hover:border-cream/12 disabled:hover:text-cream/80";
  const navBtn =
    "flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-cream/6 text-cream/80 transition hover:bg-cream/12 hover:text-gold";

  let stage: React.ReactNode;
  if (!asset.url) {
    stage = <p className="text-sm text-fog">No preview file for this asset yet.</p>;
  } else if (asset.kind === "image") {
    stage = <ZoomableImage asset={asset} zoom={zoom} setZoom={setZoom} offset={offset} setOffset={setOffset} />;
  } else if (asset.kind === "video") {
    stage = (
      <video
        key={asset.id}
        ref={media}
        src={asset.url}
        controls
        autoPlay
        loop={loop}
        tabIndex={-1}
        className="max-h-full max-w-full rounded-panel bg-black shadow-[0_30px_80px_rgba(0,0,0,0.6)]"
      />
    );
  } else if (audio) {
    stage = (
      <div className={cx("flex w-[min(820px,100%)] flex-col gap-6 rounded-panel p-10", asset.swatch)}>
        <Waveform seed={asset.waveSeed ?? 7} bars={96} className="h-28! w-full" />
        <audio
          key={asset.id}
          ref={media}
          src={asset.url}
          controls
          autoPlay
          loop={loop}
          tabIndex={-1}
          className="w-full"
        />
      </div>
    );
  } else if (asset.kind === "model3d") {
    stage = <GlbViewer key={asset.id} url={asset.url} className="h-full w-full rounded-panel" />;
  } else {
    stage = <TextStage url={asset.url} />;
  }

  return createPortal(
    /* Under Electron the overlay starts below the 36px frameless title strip so
       Close never hides under the OS window buttons (same as the Image Lab). */
    <div
      ref={root}
      role="dialog"
      aria-modal="true"
      aria-label={asset.name}
      className={cx(
        "anim-fade fixed inset-x-0 bottom-0 z-[var(--z-modal)] flex flex-col bg-ink/95 backdrop-blur-sm",
        window.aurea?.isElectron && !fullscreen ? "top-9" : "top-0",
      )}
    >
      {/* header */}
      <header className="flex shrink-0 items-center gap-3 px-5 py-3">
        <button
          onClick={onClose}
          title="Close (Esc)"
          className="flex h-9 shrink-0 items-center gap-1.5 rounded-pill border border-cream/15 bg-raised px-3.5 text-xs font-medium text-cream/90 shadow-[0_6px_20px_rgba(0,0,0,0.5)] transition hover:border-gold/50 hover:text-gold"
        >
          <X size={15} /> Close
        </button>
        <span className="min-w-0 truncate text-sm text-cream/90">{asset.name}</span>
        <span className="shrink-0 text-xs tabular-nums text-fog">
          {index + 1} / {assets.length}
        </span>

        <div className="ml-auto flex items-center gap-1.5">
          {asset.kind === "image" && (
            <>
              <button
                className={iconBtn}
                title="Zoom out (−)"
                disabled={zoom <= 1}
                onClick={() => {
                  const n = clamp(zoom / 1.25, MIN_ZOOM, MAX_ZOOM);
                  setZoom(n);
                  if (n === 1) setOffset({ x: 0, y: 0 });
                }}
              >
                <ZoomOut size={15} />
              </button>
              <button
                className="h-9 min-w-14 rounded-pill px-2 text-xs tabular-nums text-cream/80 transition hover:text-gold"
                title="Reset zoom (0)"
                onClick={() => {
                  setZoom(1);
                  setOffset({ x: 0, y: 0 });
                }}
              >
                {zoom === 1 ? "Fit" : `${Math.round(zoom * 100)}%`}
              </button>
              <button
                className={iconBtn}
                title="Zoom in (+)"
                disabled={zoom >= MAX_ZOOM}
                onClick={() => setZoom(clamp(zoom * 1.25, MIN_ZOOM, MAX_ZOOM))}
              >
                <ZoomIn size={15} />
              </button>
              <span className="mx-1 h-5 w-px bg-cream/10" />
            </>
          )}
          {(asset.kind === "video" || audio) && (
            <button
              className={cx(iconBtn, loop && "border-gold/40 text-gold")}
              title={loop ? "Looping — click to play once" : "Play once — click to loop"}
              onClick={() => setLoop((v) => !v)}
            >
              <Repeat size={15} />
            </button>
          )}
          <button
            className={cx(iconBtn, isLiked(asset) && "border-gold/40 text-gold")}
            title={isLiked(asset) ? "Remove from favorites (S)" : "Add to favorites (S)"}
            onClick={() => onLike(asset)}
          >
            <Star size={15} fill={isLiked(asset) ? "currentColor" : "none"} />
          </button>
          {asset.url && (
            <button
              className={iconBtn}
              title="Download"
              onClick={() => void downloadAsset(asset.url!, asset.name)}
            >
              <Download size={15} />
            </button>
          )}
          <button
            className={cx(iconBtn, info && "border-gold/40 text-gold")}
            title="Details (I)"
            onClick={() => setInfo((v) => !v)}
          >
            <Info size={15} />
          </button>
          <button
            className={iconBtn}
            title={fullscreen ? "Exit full screen (F)" : "Full screen (F)"}
            onClick={toggleFullscreen}
          >
            {fullscreen ? <Minimize size={15} /> : <Expand size={15} />}
          </button>
        </div>
      </header>

      {/* stage */}
      <div className="flex min-h-0 flex-1">
        <div
          className="flex min-h-0 min-w-0 flex-1 items-center gap-2 px-3 pb-3"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) onClose();
          }}
        >
          {many && (
            <button onClick={() => step(-1)} title="Previous (←)" className={navBtn}>
              <ChevronLeft size={20} />
            </button>
          )}
          {/* self-stretch so max-h-full has a height to resolve against */}
          <div
            className="flex min-h-0 min-w-0 flex-1 items-center justify-center self-stretch"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) onClose();
            }}
          >
            {stage}
          </div>
          {many && (
            <button onClick={() => step(1)} title="Next (→)" className={navBtn}>
              <ChevronRight size={20} />
            </button>
          )}
        </div>

        {info && (
          <aside className="anim-fade flex w-[300px] shrink-0 flex-col gap-5 overflow-y-auto border-l hairline bg-[#0e0e10]/90 p-5">
            <div className="space-y-2">
              {asset.info.map(([k, v]) => (
                <div key={k} className="flex justify-between gap-3 text-xs">
                  <span className="shrink-0 text-fog">{k}</span>
                  <span className="break-all text-right text-cream/85">{v}</span>
                </div>
              ))}
            </div>
            {asset.kind !== "model3d" && asset.relPath && (
              <SendToTimeline relPath={asset.relPath} tone="gold" className="w-full justify-center py-2.5" />
            )}
          </aside>
        )}
      </div>

      {/* hint strip */}
      <footer className="flex shrink-0 items-center justify-center gap-4 pb-3 text-2xs text-fog/80">
        {many && <span>← → browse</span>}
        {asset.kind === "image" && (
          <>
            <span>scroll to zoom · drag to pan · double-click 1×/2.5×</span>
            {zoom > 1 && (
              <button
                className="flex items-center gap-1 text-fog transition hover:text-gold"
                onClick={() => {
                  setZoom(1);
                  setOffset({ x: 0, y: 0 });
                }}
              >
                <RotateCcw size={10} /> reset
              </button>
            )}
          </>
        )}
        {(asset.kind === "video" || audio) && <span>space play · shift ← → seek 5 s</span>}
        <span>S favorite · F full screen · I details · Esc close</span>
      </footer>
    </div>,
    document.body,
  );
}
