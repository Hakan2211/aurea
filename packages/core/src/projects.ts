/* ProjectStore — real persisted projects (P0). Each project is a plain folder
 * under <dataRoot>/projects/<id>/ holding project.json plus an assets/ tree
 * with one subfolder per kind. The folder layout IS the database: the library
 * scanner and the media route read straight from disk, so anything the user
 * drops into a project folder by hand shows up in the app too.
 *
 * dataRoot comes from the settings store on every call — repointing storage
 * in Settings repoints the whole store, no restart needed. */

import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { assetMetaSchema, type AssetMeta, type Job, type LibraryKind, type Project } from "@aurea/shared";
import type { SettingsStore } from "./settings.js";

export const ASSET_KINDS = ["image", "video", "audio", "music", "sfx", "model3d", "text"] as const;

/** extension → library kind, shared by the scanner and the importer */
export const EXT_KIND: Record<string, LibraryKind> = {
  png: "image", jpg: "image", jpeg: "image", webp: "image", gif: "image",
  mp4: "video", webm: "video", mov: "video", mkv: "video",
  wav: "audio", mp3: "audio", flac: "audio", ogg: "audio", m4a: "audio",
  glb: "model3d", gltf: "model3d", obj: "model3d", fbx: "model3d",
  // Gaussian splats (Idol) — a library model3d, viewed through its mesh twin
  ply: "model3d", spz: "model3d",
  md: "text", txt: "text",
};

/** what actually lives in project.json (meta is computed, never stored) */
const projectFileSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  createdAt: z.string(),
});
type ProjectFile = z.infer<typeof projectFileSchema>;

const JOB_KIND_DIR: Record<Job["kind"], LibraryKind> = {
  video: "video",
  image: "image",
  tts: "audio",
  music: "music",
  sfx: "sfx",
  model3d: "model3d",
  text: "text",
};

const slugify = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "project";

const fmtDay = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });

/** A music brief reduced to a track name: the first sentence, and never cut
 * mid-word. "A punchy sitcom sting — retro funk brass over tight drums,
 * walking bassline…" becomes "A punchy sitcom sting". */
function trackTitle(description: string, max = 52): string {
  const clean = description.replace(/\s+/g, " ").trim();
  if (!clean) return "";
  // stop at the first sentence or clause break that leaves something to read
  const brk = clean.search(/[.;—]|,\s/);
  const head = (brk > 12 ? clean.slice(0, brk) : clean).trim();
  if (head.length <= max) return head;
  const cut = head.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${space > 20 ? cut.slice(0, space) : cut}…`;
}

/** provenance recorded next to an imported output — what the scanner can't
 * recover from the file alone (job history is capped, so it can't be asked) */
function assetMetaFor(job: Job): AssetMeta | null {
  const p = job.payload;
  if (!p) return null;
  switch (p.type) {
    case "imageUpscale":
      return { origin: p.type, source: p.source };
    case "image": {
      // which model drew it, from what brief — the library shows both. No
      // `origin` on an ordinary still: the Image lab's roll filters on it.
      const made: AssetMeta = {
        engine: p.model,
        prompt: p.prompt.slice(0, 4000),
        ...(p.seed !== undefined ? { seed: p.seed } : {}),
      };
      // A cover is a byproduct of a music run, and a 3D concept plate is
      // scaffolding for a mesh — neither is a still you set out to make, so
      // the Image lab's roll filters on this origin and they don't turn up
      // among your work. Both stay normal files in Assets.
      if (p.cover) return { origin: "musicCover", source: p.cover, engine: p.model };
      return p.model3d ? { origin: "model3dConcept", ...made } : made;
    }
    case "music":
      return {
        origin: p.type,
        arrangement: p.arrangement,
        // the filename is this description slugified; keep the readable one,
        // because a slug is not a title and every list was printing the slug.
        // Cut on its own rather than reusing job.title: that one is clipped to
        // fit a queue row, mid-word ("…cheerful sitc…"), and this string is
        // the name of the track everywhere from here on.
        title: trackTitle(p.description) || job.title || undefined,
        ...(p.styles.length ? { styles: p.styles } : {}),
        // words you wrote yourself are known without asking the engine; the
        // adapter fills these in when the model wrote them instead
        ...(p.arrangement === "vocals" && p.lyrics?.trim() ? { lyrics: p.lyrics.trim() } : {}),
        ...(p.bpm !== undefined ? { bpm: p.bpm } : {}),
        ...(p.keyscale ? { keyscale: p.keyscale } : {}),
      };
    case "sfx":
      // the prompt IS the sound's description; its first clause names it
      return {
        origin: p.type,
        engine: p.engine,
        prompt: p.prompt,
        title: trackTitle(p.prompt) || job.title || undefined,
        ...(p.loop ? { loop: true } : {}),
      };
    case "text":
      return {
        origin: p.type,
        engine: p.model,
        prompt: p.prompt.slice(0, 2000),
        title: p.name ?? (trackTitle(p.prompt) || job.title || undefined),
      };
    case "model3d":
      return p.engine === "idol" ? { origin: p.type, engine: p.engine, source: p.source } : null;
    case "voiceConvert":
      return { origin: p.type, source: p.source, ...(p.mode === "sing" ? { arrangement: "vocals" as const } : {}) };
    case "tts":
      // the spoken line, kept with the file — the timeline prints it on the clip
      return { origin: p.type, text: p.text, voice: p.voice };
    case "video":
      // engine + brief for the library (an adapter that knows better, e.g.
      // MiniMax naming its tier, overrides `engine`); a looping take says so:
      // its last frame is its first, so an export can drop the seam frame
      return {
        engine: p.engine,
        prompt: p.prompt.slice(0, 4000),
        ...(p.seed !== undefined ? { seed: p.seed } : {}),
        ...(p.loop ? { loop: true } : {}),
      };
    default:
      return null;
  }
}

/** files under dir, recursive, ignoring dotfiles; depth-capped for safety */
function countFiles(dir: string, depth = 5): number {
  if (depth < 0 || !fs.existsSync(dir)) return 0;
  let n = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    if (entry.isDirectory()) n += countFiles(path.join(dir, entry.name), depth - 1);
    else if (entry.isFile()) n += 1;
  }
  return n;
}

export class ProjectStore {
  constructor(private settings: SettingsStore) {}

  root(): string {
    return path.join(this.settings.get().storage.dataRoot, "projects");
  }

  dir(id: string): string {
    return path.join(this.root(), id);
  }

  list(): Project[] {
    const root = this.root();
    if (!fs.existsSync(root)) return [];
    const projects: Project[] = [];
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const file = this.read(entry.name);
      if (!file) continue;
      const assets = countFiles(path.join(this.dir(file.id), "assets"));
      projects.push({
        ...file,
        meta:
          assets > 0
            ? `${assets} asset${assets === 1 ? "" : "s"} · ${fmtDay(file.createdAt)}`
            : `Empty · created ${fmtDay(file.createdAt)}`,
      });
    }
    return projects.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  create(name: string): Project {
    const base = slugify(name);
    let id = base;
    for (let n = 2; fs.existsSync(this.dir(id)); n++) id = `${base}-${n}`;
    for (const kind of ASSET_KINDS) {
      fs.mkdirSync(path.join(this.dir(id), "assets", kind), { recursive: true });
    }
    this.write({ id, name: name.trim(), createdAt: new Date().toISOString() });
    return this.list().find((p) => p.id === id)!;
  }

  rename(id: string, name: string): Project {
    const file = this.read(id);
    if (!file) throw new Error(`unknown project "${id}"`);
    this.write({ ...file, name: name.trim() });
    return this.list().find((p) => p.id === id)!;
  }

  /** first boot (or wiped dataRoot): make sure the switcher has something real */
  ensureDefault(): void {
    if (this.list().length === 0) this.create("Playground");
  }

  /** The project the app's screens act on (P6). Persisted in settings so the
   * Desk, the labs and a shell asking projects.active agree; a stale id (the
   * project was deleted) falls back to the oldest, which is what every screen
   * did before there was a switcher. */
  activeId(): string {
    const list = this.list();
    const wanted = this.settings.get().general.activeProject;
    return (wanted && list.some((p) => p.id === wanted) ? wanted : list[0]?.id) ?? "";
  }

  setActive(id: string): Project {
    const project = this.list().find((p) => p.id === id);
    if (!project) throw new Error(`unknown project "${id}"`);
    this.settings.update({ general: { activeProject: id } });
    return project;
  }

  /** Copy a finished job's artifact into its project's assets tree. Adapters
   * may deliver a single file or a folder (videofast ships final.mp4 + cover
   * art + metadata); for a folder every top-level media file comes along and
   * the file matching the job's own kind is the primary output. Returns the
   * imported primary path, or undefined when the job isn't tied to a real
   * project (demo jobs carry display-only project strings). */
  importJobOutput(job: Job, meta?: AssetMeta): string | undefined {
    return this.importJobOutputDetailed(job, meta).primary;
  }

  /** Like importJobOutput, but also reports every file that landed matching
   * the job's own kind — the storyboard hook attaches all of a batch's
   * stills, not just the primary. */
  importJobOutputDetailed(job: Job, adapterMeta?: AssetMeta): { primary?: string; files: string[] } {
    if (!job.project || !job.output) return { files: [] };
    const id = job.project.replace(/^\//, "").split("/")[0];
    if (!this.read(id) || !fs.existsSync(job.output)) return { files: [] };

    const base = slugify(job.title || path.basename(job.output, path.extname(job.output)));
    if (fs.statSync(job.output).isFile()) {
      // the job kind decides the shelf (a music wav is music, not voice);
      // the extension only speaks for files the kind can't explain
      const dest = this.importFile(id, JOB_KIND_DIR[job.kind], job.output, base);
      this.writeMeta(dest, job, this.importDraftLatents(dest, adapterMeta));
      return { primary: dest, files: [dest] };
    }

    // decks keep their render-order filenames together under assets/image/decks/<slug>/
    if (job.payload?.type === "imageDeck") {
      const sub = `decks/${slugify(job.payload.deckName)}`;
      const files: string[] = [];
      for (const entry of fs.readdirSync(job.output, { withFileTypes: true }).sort((a, b) =>
        a.name.localeCompare(b.name),
      )) {
        if (!entry.isFile() || !entry.name.endsWith(".png")) continue;
        files.push(
          this.importFile(id, "image", path.join(job.output, entry.name), path.basename(entry.name, ".png"), sub),
        );
      }
      return { primary: files[0], files };
    }

    /* A coverage pass keeps its eight angles and its contact sheet together
     * under one folder, and keeps their filenames: the names carry the orbit
     * order and the angle id, which is what the Angles tab and the run record
     * both read them back by. Same shape as a deck, for the same reason. */
    if (job.payload?.type === "coverage") {
      const sub = `coverage/${slugify(job.title || "coverage")}`;
      const files: string[] = [];
      for (const entry of fs
        .readdirSync(job.output, { withFileTypes: true })
        .sort((a, b) => a.name.localeCompare(b.name))) {
        if (!entry.isFile() || !entry.name.endsWith(".png")) continue;
        files.push(
          this.importFile(
            id,
            "image",
            path.join(job.output, entry.name),
            path.basename(entry.name, ".png"),
            sub,
          ),
        );
      }
      return { primary: files[0], files };
    }

    let primary: string | undefined;
    const files: string[] = [];
    // "final.*" first: it is the primary whenever a job writes one
    const entries = fs
      .readdirSync(job.output, { withFileTypes: true })
      .sort((a, b) => Number(b.name.startsWith("final.")) - Number(a.name.startsWith("final.")));
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).slice(1).toLowerCase();
      const kind = EXT_KIND[ext];
      if (!kind) continue;
      // "final.mp4" takes the job's name outright; side artifacts keep theirs as a suffix
      const name = entry.name.startsWith("final.")
        ? base
        : `${base}-${slugify(path.basename(entry.name, path.extname(entry.name)))}`;
      const dest = this.importFile(id, kind, path.join(job.output, entry.name), name);
      if (kind === JOB_KIND_DIR[job.kind]) {
        this.writeMeta(dest, job, adapterMeta);
        files.push(dest);
        if (!primary) primary = dest;
      }
    }
    return { primary, files };
  }

  /** Write in-memory bytes (renderer uploads: image refs, convert sources)
   * into the project's assets tree with the usual collision-numbering.
   * Returns the dataRoot-relative path — the shape job payload refs expect. */
  importBuffer(projectId: string, kind: LibraryKind, name: string, ext: string, data: Buffer): string {
    return this.writeInto(path.join(this.dir(projectId), "assets", kind), projectId, name, ext, data);
  }

  /** A picture brought in from outside to START a shot from — the Video
   * lab's drop / paste / "From your computer". Unlike a ref this IS a library
   * asset (assets/<kind>/imports/), so it shows in every still roll, gets a
   * media url, and can be the newest still the lab defaults to. The scanner
   * walks subfolders and reads the kind off assets/<kind>/, so `imports/`
   * only keeps them findable on disk. */
  importAsset(projectId: string, kind: LibraryKind, name: string, ext: string, data: Buffer): string {
    return this.writeInto(
      path.join(this.dir(projectId), "assets", kind, "imports"),
      projectId,
      name,
      ext,
      data,
    );
  }

  /** Stage a renderer upload that is an *input*, not a take — an Image-lab
   * reference, a voice-conversion source. These land in <project>/refs/, which
   * the library scanner deliberately does not walk: an uploaded reference is
   * not something the studio generated, and showing it in the asset roll made
   * "edit with refs" look like it instantly handed the picture back. */
  importRef(projectId: string, name: string, ext: string, data: Buffer): string {
    return this.writeInto(path.join(this.dir(projectId), "refs"), projectId, name, ext, data);
  }

  private writeInto(
    destDir: string,
    projectId: string,
    name: string,
    ext: string,
    data: Buffer,
  ): string {
    if (!this.read(projectId)) throw new Error(`unknown project "${projectId}"`);
    fs.mkdirSync(destDir, { recursive: true });
    const base = slugify(name);
    let dest = path.join(destDir, `${base}.${ext}`);
    for (let n = 2; fs.existsSync(dest); n++) dest = path.join(destDir, `${base}-${n}.${ext}`);
    fs.writeFileSync(dest, data);
    // forward slashes — matches the library scanner's rel-path convention
    return path.relative(this.settings.get().storage.dataRoot, dest).split(path.sep).join("/");
  }

  /** dotfile sidecar next to the imported output; the scanner reads it back
   * into LibraryAsset.meta and skips it as an asset (dotfiles are ignored) */
  /** An LTX 2.5 draft arrives with its base-pass latents beside it in the run
   * dir (AssetMeta.draftLatents, absolute paths). They move in next to the take —
   * assets/video/.latents/<take>-{video,audio}.latent, a dot-folder the
   * scanner has no kind for — and the sidecar points at them dataRoot-
   * relative, the way every other path in a sidecar is written. A run dir is
   * scratch; the library is where a finish will look months later. */
  private importDraftLatents(dest: string, adapterMeta?: AssetMeta): AssetMeta | undefined {
    const draft = adapterMeta?.draftLatents;
    if (!draft) return adapterMeta;
    const dataRoot = this.settings.get().storage.dataRoot;
    const dir = path.join(path.dirname(dest), ".latents");
    const stem = path.basename(dest, path.extname(dest));
    const move = (from: string, tag: string): string => {
      if (!path.isAbsolute(from) || !fs.existsSync(from)) return from;
      fs.mkdirSync(dir, { recursive: true });
      const to = path.join(dir, `${stem}-${tag}.latent`);
      fs.copyFileSync(from, to);
      return path.relative(dataRoot, to).split(path.sep).join("/");
    };
    try {
      return {
        ...adapterMeta,
        draftLatents: { ...draft, video: move(draft.video, "video"), audio: move(draft.audio, "audio") },
      };
    } catch {
      // the take still lands; it just cannot be finished from its latents
      const { draftLatents: _dropped, ...rest } = adapterMeta!;
      void _dropped;
      return rest;
    }
  }

  private writeMeta(dest: string, job: Job, adapterMeta?: AssetMeta): void {
    const fromJob = assetMetaFor(job);
    // the adapter speaks last: it knows what the engine chose where the
    // request left a field open (the lyrics ACE-Step wrote for you)
    const meta = fromJob || adapterMeta ? { ...fromJob, ...adapterMeta } : null;
    if (!meta) return;
    // A re-voiced song is the same song — carry the words (and tempo, and key)
    // across the conversion rather than handing back a track with no lyrics.
    // Only that case: `source` also means "the still this was enlarged from"
    // and "the track this picture is art for", and cover art that inherits a
    // song's lyrics is a PNG claiming to have a second verse.
    if (meta.source && meta.origin === "voiceConvert") {
      const inherited = this.readMeta(meta.source);
      if (inherited) {
        meta.lyrics ??= inherited.lyrics;
        meta.prompt ??= inherited.prompt;
        meta.bpm ??= inherited.bpm;
        meta.keyscale ??= inherited.keyscale;
        // …and its name, its styles and the cover art already drawn for it —
        // "Convert to Hakan" is a worse title for the song than the song's own
        meta.title ??= inherited.title;
        meta.styles ??= inherited.styles;
        meta.cover ??= inherited.cover;
      }
    }
    try {
      fs.writeFileSync(
        path.join(path.dirname(dest), `.${path.basename(dest)}.meta.json`),
        JSON.stringify(meta),
      );
    } catch {
      // provenance is best-effort — the asset itself already landed
    }
  }

  /** Merge fields into an already-written sidecar, addressed the way the rest
   * of the studio addresses files (dataRoot-relative). Provenance is normally
   * written once, at import; cover art is the exception — the picture is a
   * separate job that lands minutes after the track it belongs to. */
  patchMeta(relPath: string, patch: Partial<AssetMeta>): void {
    const file = path.join(this.settings.get().storage.dataRoot, relPath);
    if (!fs.existsSync(file)) return;
    const sidecar = path.join(path.dirname(file), `.${path.basename(file)}.meta.json`);
    try {
      fs.writeFileSync(sidecar, JSON.stringify({ ...this.readMeta(relPath), ...patch }));
    } catch {
      // best-effort, as everywhere else provenance is written
    }
  }

  /** a file's provenance, by dataRoot-relative path — what the chained jobs
   * ask when they need the brief behind a file they didn't create */
  assetMeta(relPath: string): AssetMeta | undefined {
    return this.readMeta(relPath);
  }

  /** read back a sidecar by dataRoot-relative path (the shape meta.source uses) */
  private readMeta(relPath: string): AssetMeta | undefined {
    try {
      const file = path.join(this.settings.get().storage.dataRoot, relPath);
      return assetMetaSchema.parse(
        JSON.parse(
          fs.readFileSync(
            path.join(path.dirname(file), `.${path.basename(file)}.meta.json`),
            "utf8",
          ),
        ),
      );
    } catch {
      return undefined;
    }
  }

  private importFile(
    projectId: string,
    kind: LibraryKind,
    source: string,
    base: string,
    subdir?: string,
  ): string {
    const destDir = path.join(this.dir(projectId), "assets", kind, ...(subdir ? [subdir] : []));
    fs.mkdirSync(destDir, { recursive: true });
    const ext = path.extname(source);
    let dest = path.join(destDir, `${base}${ext}`);
    for (let n = 2; fs.existsSync(dest); n++) dest = path.join(destDir, `${base}-${n}${ext}`);
    fs.copyFileSync(source, dest);
    return dest;
  }

  private read(id: string): ProjectFile | null {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(this.dir(id), "project.json"), "utf8"));
      return projectFileSchema.parse(raw);
    } catch {
      return null;
    }
  }

  private write(file: ProjectFile): void {
    const target = path.join(this.dir(file.id), "project.json");
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const tmp = `${target}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(file, null, 2));
    fs.renameSync(tmp, target);
  }
}
