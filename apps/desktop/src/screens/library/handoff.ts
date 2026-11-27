import type { LibraryAsset } from "@/data/sample";
import { peekDraft, writeDraft } from "@/useDraft";
import type { RefImage } from "@/screens/image/useImageParams";
import { VIDEO_DRAFT } from "@/screens/video/useVideoParams";
import type { DirectorMotion } from "@/screens/video/shared";

/* "Use as reference" — hand a library file to the lab that can use it.
 * The labs keep their composer state in drafts (useDraft), so a handoff is
 * just: write the draft the lab reads on mount, then navigate there. The lab
 * isn't mounted while the library is open, so it picks the value up fresh. */

export interface ReferenceTarget {
  id: string;
  label: string;
  hint: string;
  /** route to open after the draft is written */
  to: string;
  apply: () => void;
}

export function referenceTargets(asset: LibraryAsset): ReferenceTarget[] {
  const rel = asset.relPath;
  if (!rel) return [];

  if (asset.kind === "image") {
    return [
      {
        id: "image-edit",
        label: "Edit in Image Lab",
        hint: "Added to the edit references",
        to: "/create/image",
        apply: () => {
          const refs = peekDraft<RefImage[]>("image:refs") ?? [];
          if (!refs.some((r) => r.rel === rel)) {
            // the lab trims the stack to the chosen editor's ceiling on mount
            writeDraft<RefImage[]>("image:refs", [
              ...refs,
              { rel, url: asset.url ?? "", name: asset.name },
            ]);
          }
          writeDraft("image:mode", "edit");
        },
      },
      {
        id: "video-start",
        label: "Start frame in Video Lab",
        hint: "The clip starts from this still",
        to: "/create/video",
        apply: () => {
          writeDraft(`${VIDEO_DRAFT}frameRel`, rel);
          writeDraft(`${VIDEO_DRAFT}noStartFrame`, false);
        },
      },
    ];
  }

  if (asset.kind === "video") {
    return [
      {
        id: "video-motion",
        label: "Motion reference in Video Lab",
        hint: "LTX Director copies this clip's movement",
        to: "/create/video",
        apply: () => {
          // same defaults the Motion lane's own picker uses; timings already
          // dialled in on the workbench are kept, only the clip is swapped
          const prev = peekDraft<DirectorMotion | null>(`${VIDEO_DRAFT}motionRef`);
          const motion: DirectorMotion = {
            atSec: 0,
            lengthSec: peekDraft<number>(`${VIDEO_DRAFT}duration`) ?? 5,
            trimStartSec: 0,
            icLora: "motionTrack",
            strength: 1,
            useItsAudio: false,
            ...(prev ?? {}),
            video: rel,
          };
          writeDraft(`${VIDEO_DRAFT}motionRef`, motion);
          // motion transfer only exists on the LTX Director path
          writeDraft(`${VIDEO_DRAFT}directorOn`, true);
          writeDraft("video:engineId", "ltx2");
        },
      },
    ];
  }

  if (asset.kind === "audio") {
    return [
      {
        id: "video-lipsync",
        label: "Lip-sync a clip in Video Lab",
        hint: "This voice take drives the shot",
        to: "/create/video",
        apply: () => writeDraft(`${VIDEO_DRAFT}audioRel`, rel),
      },
    ];
  }

  return [];
}
