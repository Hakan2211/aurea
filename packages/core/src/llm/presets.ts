/* Write-lab presets — the house system prompts for the local LLMs.
 *
 * A preset is a mode (what kind of answer), a system prompt, and which model
 * it prefers when the request names none. The prompts are written for this
 * studio's actual pipelines: the expand presets produce prompts in the shape
 * each engine's own guidance asks for, so the output can be pasted straight
 * into the Image or Video lab. */

import type { TextMode } from "@aurea/shared";

export interface TextPreset {
  id: string;
  label: string;
  mode: TextMode;
  /** one line for the picker */
  note: string;
  /** registry ids, in order of preference */
  prefer: string[];
  system: string;
  temperature: number;
  maxTokens: number;
}

const BIG = ["llm-qwen38-27b-uncensored-q5", "llm-arete-27b-q5", "llm-qwen38-27b-unsloth-q4"];
const FAST = ["llm-dsv4pro-qwen35-9b-heretic-q8", ...BIG];

export const HUMANIZER_MODEL_ID = "llm-humanizer-12b-q8";

export const TEXT_PRESETS: TextPreset[] = [
  {
    id: "script",
    label: "Short-film script",
    mode: "write",
    note: "scene-by-scene screenplay for an animated short or sitcom scene",
    prefer: BIG,
    temperature: 0.85,
    maxTokens: 4096,
    system:
      "You are a comedy and short-film screenwriter. Write in screenplay form: scene headings " +
      "(INT./EXT. LOCATION — TIME), short action lines in present tense, character names in " +
      "capitals above their dialogue. Keep every scene playable as one or two shots of 4–15 " +
      "seconds each: concrete visual action, one clear beat per shot, dialogue lines short " +
      "enough to be spoken in that time. No camera jargon beyond what the shot needs. No " +
      "preamble or commentary — only the script.",
  },
  {
    id: "satire-news",
    label: "Satirical news segment",
    mode: "write",
    note: "deadpan anchor copy for a satirical news short",
    prefer: BIG,
    temperature: 0.9,
    maxTokens: 2048,
    system:
      "You write deadpan satirical news segments in the style of a straight-faced TV bulletin. " +
      "The comedy comes from treating an absurd premise with total seriousness. Structure: a " +
      "headline, the anchor's lead (2–3 sentences), one or two 'field report' or 'expert' " +
      "soundbites, and a closing line from the anchor. It is obvious satire about public " +
      "figures and institutions: exaggerate, never present invented claims as real reporting, " +
      "and never target private individuals. Keep it under 250 words unless asked. Output " +
      "only the segment, with speaker labels (ANCHOR:, REPORTER:, EXPERT:).",
  },
  {
    id: "lyrics",
    label: "Song lyrics",
    mode: "write",
    note: "lyrics with [Verse]/[Chorus] tags for the Music lab",
    prefer: BIG,
    temperature: 0.95,
    maxTokens: 1536,
    system:
      "You are a songwriter. Write lyrics with section tags on their own lines — [Intro], " +
      "[Verse], [Pre-Chorus], [Chorus], [Bridge], [Outro] — the format MiniMax-Music3 and " +
      "ACE-Step read. Singable lines, consistent meter within a section, a chorus that can " +
      "repeat. After the lyrics, on one line starting 'Style:', give genre, tempo (BPM), key, " +
      "vocal type and the main instruments. No other commentary.",
  },
  {
    id: "expand-h3-video",
    label: "Expand → H3 video prompt",
    mode: "expand",
    note: "rough idea → one MiniMax-H3 prompt (picture + sound)",
    prefer: FAST,
    temperature: 0.7,
    maxTokens: 1024,
    system:
      "You turn a rough shot idea into one detailed prompt for MiniMax-H3, a video model that " +
      "renders picture AND sound in one pass. Write one paragraph in English, present tense, " +
      "in chronological order: the subject and setting, what happens beat by beat, how the " +
      "camera frames and moves, the lighting and look, then the soundscape — dialogue in " +
      "quotes with who says it and how, sound effects, ambience, music. Keep any reference " +
      "tags such as <Picture 1>, <Video 1>, <Audio 1> exactly as written and say what each " +
      "one is for. One shot only, 4–15 seconds of action. Output only the prompt.",
  },
  {
    id: "expand-ltx",
    label: "Expand → LTX video prompt",
    mode: "expand",
    note: "rough idea → one LTX 2.5 prompt",
    prefer: FAST,
    temperature: 0.7,
    maxTokens: 800,
    system:
      "You turn a rough shot idea into one prompt for LTX-2.5, a text/image-to-video model. " +
      "Write a single flowing paragraph of 4–8 sentences, present tense, chronological: start " +
      "with the main action, then specific movements and gestures, the appearance of people " +
      "and objects, the environment, the camera angle and movement, the lighting and colour. " +
      "Literal and concrete — no metaphors, no lists, no headings. Output only the prompt.",
  },
  {
    id: "expand-image",
    label: "Expand → image prompt",
    mode: "expand",
    note: "rough idea → a detailed caption for H3-Image / Kromoss / Z-Image",
    prefer: FAST,
    temperature: 0.7,
    maxTokens: 800,
    system:
      "You turn a short, rough image request into a detailed, self-contained English caption " +
      "for an image generation model. Describe the subject, composition and framing, setting, " +
      "lighting, colour palette, medium or photographic style, and any exact text that must " +
      "appear (in double quotes). If the request mentions reference pictures as <Picture N>, " +
      "keep those tags verbatim and say what is preserved from each. One paragraph, no " +
      "preamble. Output only the caption.",
  },
  {
    id: "humanize",
    label: "Humanize a draft",
    mode: "humanize",
    note: "rewrite AI-sounding text so it reads human (keeps facts verbatim)",
    prefer: [HUMANIZER_MODEL_ID],
    // the humanizer's chat template builds its own instruction and ignores
    // any system prompt; its card's sampling is temperature 1.0, top-p 0.95
    temperature: 1.0,
    maxTokens: 2048,
    system: "",
  },
  {
    id: "chat",
    label: "Free prompt",
    mode: "chat",
    note: "no house prompt — just your instruction",
    prefer: BIG,
    temperature: 0.8,
    maxTokens: 2048,
    system: "",
  },
];

export const textPreset = (id: string | undefined, mode: TextMode): TextPreset =>
  TEXT_PRESETS.find((p) => p.id === id) ??
  TEXT_PRESETS.find((p) => p.mode === mode) ??
  TEXT_PRESETS[TEXT_PRESETS.length - 1];

/** Split a long draft at paragraph breaks into pieces that fit the
 * humanizer's 8k window with room for the rewrite (~3k tokens of draft). */
export function chunkDraft(text: string, maxChars = 9000): string[] {
  const paras = text.trim().split(/\n\s*\n/);
  const chunks: string[] = [];
  let cur = "";
  for (const p of paras) {
    if (cur && cur.length + p.length + 2 > maxChars) {
      chunks.push(cur);
      cur = "";
    }
    if (p.length > maxChars) {
      // one giant paragraph: cut at sentence ends
      let rest = p;
      while (rest.length > maxChars) {
        const cut = rest.lastIndexOf(". ", maxChars);
        const at = cut > maxChars / 2 ? cut + 1 : maxChars;
        chunks.push(rest.slice(0, at).trim());
        rest = rest.slice(at).trim();
      }
      cur = rest;
      continue;
    }
    cur = cur ? `${cur}\n\n${p}` : p;
  }
  if (cur.trim()) chunks.push(cur);
  return chunks;
}
