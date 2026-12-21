import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import type { LibraryAsset } from "@/data/sample";
import { useAssetLibrary, useLikes } from "@/hooks";
import { LibraryViewer } from "@/screens/library/LibraryViewer";

/* One full-screen viewer for the whole app. Any picture shown small can open
 * big: `view(url, siblings)` shows `url`, and ← / → walk its siblings (a
 * location's stills, a shot's takes, a card's results). It is the Library's
 * own viewer, so zoom, pan, full screen and favorites come with it. */

type View = (url: string | undefined, siblings?: Array<string | undefined>) => void;

const ViewerContext = createContext<View>(() => undefined);
export const useViewer = () => useContext(ViewerContext);

const VIDEO = /\.(mp4|webm|mov)$/i;
const withoutToken = (url: string) => url.split("?")[0]!;

/** a picture the library list doesn't hold (a bible upload, a fresh render) */
function looseAsset(url: string): LibraryAsset {
  const name = decodeURIComponent(withoutToken(url).split("/").pop() ?? "Picture");
  return { id: url, kind: VIDEO.test(name) ? "video" : "image", name, meta: "", swatch: "", url, info: [["File", name]], tags: [] };
}

export function ViewerProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<{ urls: string[]; index: number } | null>(null);

  const view = useCallback<View>((url, siblings) => {
    if (!url) return;
    const urls = [...new Set((siblings ?? []).filter((u): u is string => !!u))];
    if (!urls.includes(url)) urls.unshift(url);
    setOpen({ urls, index: urls.indexOf(url) });
  }, []);

  return (
    <ViewerContext.Provider value={view}>
      {children}
      {open && (
        <OpenViewer
          urls={open.urls}
          index={open.index}
          setIndex={(index) => setOpen({ ...open, index })}
          onClose={() => setOpen(null)}
        />
      )}
    </ViewerContext.Provider>
  );
}

/** mounted only while open, so the library list isn't mapped on every screen */
function OpenViewer({
  urls,
  index,
  setIndex,
  onClose,
}: {
  urls: string[];
  index: number;
  setIndex: (i: number) => void;
  onClose: () => void;
}) {
  const library = useAssetLibrary().assets;
  const likes = useLikes();
  const assets = useMemo(() => {
    const known = new Map(library.filter((a) => a.url).map((a) => [withoutToken(a.url!), a]));
    return urls.map((u) => known.get(withoutToken(u)) ?? looseAsset(u));
  }, [library, urls]);
  return (
    <LibraryViewer
      assets={assets}
      index={index}
      setIndex={setIndex}
      onClose={onClose}
      isLiked={(a) => likes.isLiked(a.relPath)}
      onLike={(a) => a.relPath && likes.toggleLike(a.relPath)}
    />
  );
}
