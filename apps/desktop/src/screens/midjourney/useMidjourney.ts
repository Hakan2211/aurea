import { useEffect, useMemo, useRef } from "react";
import type { MjBrief, MjBriefInput, MjBriefPatch } from "@aurea/shared";
import { useProjects } from "@/hooks";
import { useMediaBase } from "@/StudiodProvider";
import { trpc } from "@/trpc";
import { fileToPngBase64 } from "@/components/imageFile";

/** The Midjourney desk's seam to studiod. Polled: a still that arrives through
 * the inbox is not a job, so nothing else would announce it. */
export function useMidjourney() {
  const project = useProjects().activeId ?? "";
  const media = useMediaBase();
  const utils = trpc.useUtils();
  const on = { enabled: !!project };

  const list = trpc.midjourney.list.useQuery({ project }, { ...on, refetchInterval: 6_000 });
  const inboxDir = trpc.projects.inbox.useQuery({ project }, { ...on, staleTime: 60_000 }).data?.dir;
  const locations = trpc.studio.bible.get.useQuery({ project }, on).data?.locations;
  const assets = trpc.library.list.useQuery().data?.assets;

  const refresh = { onSuccess: () => void utils.midjourney.list.invalidate() };
  const add = trpc.midjourney.add.useMutation(refresh);
  const update = trpc.midjourney.update.useMutation(refresh);
  const remove = trpc.midjourney.remove.useMutation(refresh);
  const attach = trpc.midjourney.attach.useMutation(refresh);
  const importStill = trpc.labs.video.importStill.useMutation();
  const pick = trpc.midjourney.pick.useMutation({
    onSuccess: () => {
      void utils.midjourney.list.invalidate();
      void utils.studio.bible.get.invalidate(); // the set plate moved
    },
  });

  // pictures filed by the inbox are new to the library list too
  const arrived = (list.data ?? []).reduce((n, b) => n + b.results.length, 0);
  const seen = useRef(arrived);
  useEffect(() => {
    if (arrived === seen.current) return;
    seen.current = arrived;
    void utils.library.list.invalidate();
  }, [arrived, utils]);

  const urls = useMemo(
    () => new Map((assets ?? []).map((a) => [a.relPath, media ? media(a.url) : undefined])),
    [assets, media],
  );

  const failed = [add, update, remove, attach, importStill, pick].find((m) => m.error)?.error?.message;

  return {
    project,
    /** the prompts themselves could not be read — not the same as having none */
    unread: !list.data,
    /** this window is newer than the core it reconnected to */
    oldCore: !!list.error?.message.includes('No procedure found'),
    briefs: (list.data ?? []) as MjBrief[],
    inboxDir,
    locations: locations ?? [],
    url: (relPath: string) => urls.get(relPath),
    error: list.error?.message ?? failed,
    busy: importStill.isPending || attach.isPending,
    add: (brief: MjBriefInput) => add.mutate({ project, briefs: [brief] }),
    update: (id: string, patch: MjBriefPatch) => update.mutate({ project, id, patch }),
    remove: (id: string) => remove.mutate({ project, id }),
    pick: (id: string, relPath: string) => pick.mutate({ project, id, relPath }),
    /** pictures dropped on, or chosen for, one card */
    drop: async (id: string, files: File[]) => {
      for (const file of files.filter((f) => f.type.startsWith("image/"))) {
        try {
          const { relPath } = await importStill.mutateAsync({
            project,
            name: file.name.replace(/\.[^.]+$/, "").slice(0, 60) || "midjourney",
            pngBase64: await fileToPngBase64(file),
          });
          await attach.mutateAsync({ project, id, relPath });
        } catch {
          return; // the mutation's error is shown on the screen
        }
      }
    },
  };
}
