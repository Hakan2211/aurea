/* MidjourneyStore — the prompt desk for stills made on midjourney.com.
 *
 * Midjourney has no API, so the work is split: an agent (or you) writes the
 * prompt here, you paste it into Midjourney, and the picks come back through
 * the project inbox. This store is the thread between the two halves — a
 * brief knows what it is for (which location, or which still it edits), and
 * an image that arrives carrying its prompt files itself under its brief.
 *
 * One file per project, `<project>/midjourney.json`. */

import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  mjBriefSchema,
  type MjBrief,
  type MjBriefInput,
  type MjBriefPatch,
} from "@aurea/shared";
import type { ProjectStore } from "./projects.js";

/** words only: parameters, links, case and punctuation all vary between what
 * was pasted and what Midjourney embeds or puts in a filename. Accented
 * letters go too: "café at nine" is saved as "caf_at_nine". */
const words = (prompt: string) =>
  prompt
    .replace(/\s--[a-z][\s\S]*$/i, "")
    .replace(/https?:\/\/\S+/g, " ")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** a filename keeps only the first few words, so a prefix counts — but one
 * this short would match half the project */
const MIN_PREFIX = 24;

/** The brief a returning picture was made from, or null when it isn't clear.
 * Two briefs that open with the same words are told apart by an exact match
 * or not at all: a wrong filing is worse than an unfiled picture. */
export function matchBrief(briefs: MjBrief[], prompt: string): MjBrief | null {
  const got = words(prompt);
  if (!got) return null;
  const exact = briefs.filter((b) => words(b.prompt) === got);
  if (exact.length) return exact.length === 1 ? exact[0]! : null;
  const near = briefs.filter((b) => {
    const want = words(b.prompt);
    return Math.min(want.length, got.length) >= MIN_PREFIX && (want.startsWith(got) || got.startsWith(want));
  });
  return near.length === 1 ? near[0]! : null;
}

export class MidjourneyStore {
  constructor(private projects: ProjectStore) {}

  private file(project: string): string {
    return path.join(this.projects.dir(project), "midjourney.json");
  }

  /** newest first */
  list(project: string): MjBrief[] {
    const file = this.file(project);
    if (!fs.existsSync(file)) return [];
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as { briefs?: unknown };
    return mjBriefSchema.array().parse(raw.briefs ?? []);
  }

  private save(project: string, briefs: MjBrief[]): void {
    const file = this.file(project);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, briefs }, null, 2));
    fs.renameSync(tmp, file);
  }

  add(project: string, inputs: MjBriefInput[]): MjBrief[] {
    const createdAt = new Date().toISOString();
    const added = inputs.map((b) => mjBriefSchema.parse({ ...b, id: `mj-${randomUUID().slice(0, 8)}`, createdAt }));
    this.save(project, [...added, ...this.list(project)]);
    return added;
  }

  private edit(project: string, id: string, change: (b: MjBrief) => MjBrief): MjBrief {
    const briefs = this.list(project);
    const at = briefs.findIndex((b) => b.id === id);
    if (at < 0) throw new Error(`unknown Midjourney prompt "${id}"`);
    briefs[at] = change(briefs[at]!);
    this.save(project, briefs);
    return briefs[at]!;
  }

  update(project: string, id: string, patch: MjBriefPatch): MjBrief {
    return this.edit(project, id, (b) => mjBriefSchema.parse({ ...b, ...patch }));
  }

  /** forgets the prompt; its pictures stay in the library */
  remove(project: string, id: string): void {
    this.save(project, this.list(project).filter((b) => b.id !== id));
  }

  /** file a library still under a brief */
  attach(project: string, id: string, relPath: string): MjBrief {
    return this.edit(project, id, (b) => ({ ...b, results: [relPath, ...b.results.filter((r) => r !== relPath)] }));
  }

  /** mark the still that won */
  pick(project: string, id: string, relPath: string): MjBrief {
    return this.edit(project, id, (b) => ({
      ...b,
      results: b.results.includes(relPath) ? b.results : [relPath, ...b.results],
      picked: relPath,
    }));
  }

  /** called for every inbox arrival */
  fileImport(i: { project: string; relPath: string; prompt?: string }): MjBrief | null {
    if (!i.prompt) return null;
    const brief = matchBrief(this.list(i.project), i.prompt);
    return brief ? this.attach(i.project, brief.id, i.relPath) : null;
  }
}
