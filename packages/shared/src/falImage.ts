/* The fal.ai image contract: what a render costs, and what output sizes the
 * endpoint will actually accept.
 *
 * This lives in shared rather than beside the adapter because two places need
 * the identical answer: the adapter (which reports cost on the job card as the
 * money is about to be spent, and rejects a bad size before uploading
 * anything) and the Image Lab params panel (which has to show both *before*
 * you press Generate). A second copy would eventually disagree with the first,
 * and the one on the button is the one users make decisions on. */

/** Indicative fal pricing for gpt-image-2 edits, USD per image at ~1 MP.
 *
 * OpenAI bills image tokens, so the true figure also moves with prompt length
 * and reference count — which is why every surface prints it with a "≈".
 * Anchored on fal's published 1024x1024 numbers ($0.015 low, $0.219 high).
 * "auto" is priced as high so the estimate never flatters the bill. */
export const GPT_IMAGE_2_RATE_1MP: Record<string, number> = {
  low: 0.015,
  medium: 0.06,
  high: 0.219,
  auto: 0.219,
};

/** fal's price for GPT Image 2.6's OUTPUT, USD per image at 1536x1024 (its
 * edit page, read 2026-12-21; Sunburst and Flare). "auto" may pick any tier,
 * so it is priced as max. */
export const GPT_IMAGE_26_RATE: Record<string, number> = {
  low: 0.0199,
  medium: 0.034,
  high: 0.0412,
  xhigh: 0.0738,
  max: 0.1646,
  auto: 0.1646,
};

/** What each reference picture adds. fal bills them as input tokens and names
 * no figure; a one-reference low edit at 1456x816 was charged $0.0245 where
 * the output alone lists at about $0.0185. */
export const GPT_IMAGE_26_REF = 0.006;

/** How the output price grows with size: 1.5 MP is the base, 2560x1440 costs
 * 1.3x and 3840x2160 2.35x (same table). It never falls much below the base. */
const size26 = (width?: number, height?: number): number =>
  !width || !height ? 1 : Math.max(0.9, 0.63 + 0.208 * ((width * height) / 1_000_000));

/* ---- the GPT Image model family on fal ----
 * Ids are what the payload's `model` carries; endpoints live in the core
 * adapter. 2.6 ships two variants: Sunburst (fine typography / layout, the
 * recommended pick for lettering) and Flare (OpenAI's default). The original
 * gpt-image-2 stays runnable so saved projects and drafts keep working, but
 * it is labelled legacy everywhere it is listed. */
export const GPT_IMAGE_26_SUNBURST = "gpt-image-2.6-sunburst";
export const GPT_IMAGE_26_FLARE = "gpt-image-2.6-flare";
export const GPT_IMAGE_2_LEGACY = "gpt-image-2";
/** listing order: recommended first, legacy last */
export const FAL_IMAGE_MODEL_IDS = [
  GPT_IMAGE_26_SUNBURST,
  GPT_IMAGE_26_FLARE,
  GPT_IMAGE_2_LEGACY,
] as const;

/** quality tiers each endpoint's schema accepts (openai/gpt-image-2 stops at
 * high; openai/gpt-image-2.6/* adds xhigh and max) */
export const GPT_IMAGE_2_QUALITIES = ["auto", "low", "medium", "high"] as const;
export const GPT_IMAGE_26_QUALITIES = ["auto", "low", "medium", "high", "xhigh", "max"] as const;
export type FalImageQuality = (typeof GPT_IMAGE_26_QUALITIES)[number];

const is26 = (model?: string) => !!model && model.startsWith("gpt-image-2.6");

export function falImageQualities(model?: string): readonly FalImageQuality[] {
  return is26(model) ? GPT_IMAGE_26_QUALITIES : GPT_IMAGE_2_QUALITIES;
}

/** a quality the model accepts — anything else (e.g. "max" left in a draft
 * when switching back to legacy gpt-image-2) falls back to high */
export function clampFalImageQuality(model: string | undefined, quality: string | undefined): FalImageQuality {
  const tiers = falImageQualities(model) as readonly string[];
  return quality && tiers.includes(quality) ? (quality as FalImageQuality) : "high";
}

/** cost scales with output pixels, normalised against 1024x1024 */
function megapixelFactor(width?: number, height?: number): number {
  if (!width || !height) return 1;
  return Math.max(0.5, (width * height) / (1024 * 1024));
}

/** `model` picks the rate table; omitted → legacy gpt-image-2 rates */
export function falImageEstimate(
  quality: string | undefined,
  count: number,
  width?: number,
  height?: number,
  model?: string,
  /** reference pictures sent along: each is billed on top of the output */
  refs = 0,
): string {
  const tier = clampFalImageQuality(model, quality);
  const total = is26(model)
    ? (GPT_IMAGE_26_RATE[tier] ?? GPT_IMAGE_26_RATE.high!) * size26(width, height) * Math.max(1, count) +
      GPT_IMAGE_26_REF * refs
    : (GPT_IMAGE_2_RATE_1MP[tier] ?? GPT_IMAGE_2_RATE_1MP.high!) * megapixelFactor(width, height) * Math.max(1, count);
  // Two decimals is wrong at the cheap end: a low-quality image really costs
  // $0.015, and rounding that to "$0.01" under-reports the bill by a third.
  // Small totals get three decimals, with a trailing zero trimmed so $0.060
  // still reads as $0.06.
  const shown =
    total < 0.1 ? total.toFixed(3).replace(/0$/, "") : total.toFixed(2);
  return `≈ $${shown}`;
}

/* ---- fal's documented limits on an explicit {width, height} ----
 * Straight off the gpt-image-2 schema — and identical on every
 * openai/gpt-image-2.6/* endpoint (checked against fal's openapi). Worth enforcing before the request: a
 * violation otherwise comes back as an opaque HTTP 422 after every reference
 * has been uploaded, and the numbers are non-obvious — a 512x512 request is
 * rejected for being too *small*. */
export const FAL_SIZE_RULES = {
  step: 16,
  maxEdge: 3840,
  minPixels: 655_360,
  maxPixels: 8_294_400,
  maxAspect: 3,
} as const;

/** null when the size is acceptable, otherwise the reason it isn't */
export function falSizeError(width: number, height: number): string | null {
  const { step, maxEdge, minPixels, maxPixels, maxAspect } = FAL_SIZE_RULES;
  if (width % step !== 0 || height % step !== 0) {
    return `width and height must be multiples of ${step} (got ${width}×${height})`;
  }
  if (width > maxEdge || height > maxEdge) {
    return `no edge may exceed ${maxEdge}px (got ${width}×${height})`;
  }
  const pixels = width * height;
  if (pixels < minPixels) {
    return `${width}×${height} is too small — needs at least ${minPixels.toLocaleString()} total pixels (about 1024×640)`;
  }
  if (pixels > maxPixels) {
    return `${width}×${height} is too large — at most ${maxPixels.toLocaleString()} total pixels (about 3840×2160)`;
  }
  const aspect = Math.max(width / height, height / width);
  if (aspect > maxAspect) {
    return `aspect ratio must be ${maxAspect}:1 or squarer (got ${aspect.toFixed(1)}:1)`;
  }
  return null;
}

/* ---- ElevenLabs Sound Effects v3 on fal (the Sound FX lab's cloud engine) ----
 * fal bills generated audio by the second. With no duration set, ElevenLabs
 * picks the natural length (up to 30 s); 5 s is assumed for the estimate,
 * which covers the typical one-shot. */
export const ELEVENLABS_SFX_RATE_PER_SEC = 0.002;
export const ELEVENLABS_SFX_ENDPOINT = "fal-ai/elevenlabs/sound-effects/v3";

export function falSfxCost(durationSec: number | undefined, count = 1): number {
  return ELEVENLABS_SFX_RATE_PER_SEC * (durationSec ?? 5) * Math.max(1, count);
}

export function falSfxEstimate(durationSec: number | undefined, count = 1): string {
  const total = falSfxCost(durationSec, count);
  const shown = total < 0.1 ? total.toFixed(3).replace(/0$/, "") : total.toFixed(2);
  return `≈ $${shown}`;
}
