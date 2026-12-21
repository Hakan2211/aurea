/* The DramaBox worker, embedded as source and written to ~/.aurea/engines
 * before spawn — no .py asset to locate through bundlers. It loads the model
 * once and then takes one line of JSON per take on stdin (see
 * dramabox-worker.ts), because loading cost four times what speaking did. Runs against the operator's external DramaBox
 * checkout (engines.dramaboxRepo) and venv (engines.dramaboxPython); weights
 * come from the repo's own ~/.cache/dramabox auto-download.
 *
 * DramaBox's contract: anything INSIDE quotes is spoken, anything OUTSIDE is a
 * performed stage direction. The tag-translation layer below is ported
 * verbatim from videofast/audio/gen_char_vo_dramabox.py (the proven pipeline)
 * so [laughs]/(nervously)/*sighs* tags are acted, never read aloud.
 * Progress lines match the adapter's regexes in dramabox.ts; protocol lines
 * start with @@AUREA. */

export const DRAMABOX_SCRIPT = `"""Aurea DramaBox synthesis (generated file — edits are discarded)."""
import os, re, sys, time

REPO = os.environ["AUREA_DBX_REPO"]

# ---------------------------------------------------------------------------
# Tag -> stage-direction translation, ported from gen_char_vo_dramabox.py.
# DramaBox performs verbs/actions written OUTSIDE the quotes and speaks
# anything INSIDE them, so every tag is lifted out and rewritten as prose.
# ---------------------------------------------------------------------------

PRONOUN = "He"  # current roster is all male voices; design overrides timbre

VERB_CUES = {
    "laugh": "laughs", "laughs": "laughs", "laughing": "laughs",
    "chuckle": "chuckles", "chuckles": "chuckles", "chuckling": "chuckles",
    "giggle": "giggles", "giggles": "giggles",
    "cackle": "cackles", "cackles": "cackles",
    "snicker": "snickers", "snickers": "snickers",
    "sigh": "sighs", "sighs": "sighs", "sighing": "sighs",
    "gasp": "gasps", "gasps": "gasps",
    "groan": "groans", "groans": "groans",
    "grunt": "grunts", "grunts": "grunts",
    "scoff": "scoffs", "scoffs": "scoffs", "scoffing": "scoffs",
    "sniffle": "sniffles", "sniffles": "sniffles",
    "snort": "snorts", "snorts": "snorts",
    "hum": "hums", "hums": "hums", "humming": "hums",
    "yawn": "yawns", "yawns": "yawns",
    "gulp": "gulps", "gulps": "gulps",
    "cough": "coughs", "coughs": "coughs",
    "mutter": "mutters", "mutters": "mutters", "muttering": "mutters",
    "stammer": "stammers", "stammers": "stammers", "stammering": "stammers",
    "sob": "sobs", "sobs": "sobs",
    "sniff": "sniffs", "sniffs": "sniffs",
}
PHRASE_CUES = {
    "clears throat": f"{PRONOUN} clears his throat.",
    "clears his throat": f"{PRONOUN} clears his throat.",
    "trails off": f"{PRONOUN} trails off nervously.",
    "long pause": "A long pause.",
    "pause": "A brief pause.",
    "pauses": "A brief pause.",
    "beat": "A brief pause.",
    "voice cracks": f"{PRONOUN}'s voice cracks.",
    "voice breaks": f"{PRONOUN}'s voice breaks.",
    "voice trembles": f"{PRONOUN}'s voice trembles.",
    "deep breath": f"{PRONOUN} takes a deep breath.",
    "under his breath": f"{PRONOUN} mutters under his breath.",
}
ADJ_CUES = {
    "angry": "angrily", "angrily": "angrily",
    "nervous": "nervously", "nervously": "nervously",
    "excited": "excitedly", "excitedly": "excitedly",
    "sad": "sadly", "sadly": "sadly",
    "happy": "happily", "happily": "happily",
    "calm": "calmly", "calmly": "calmly",
    "warm": "warmly", "warmly": "warmly",
    "cold": "coldly", "coldly": "coldly",
    "soft": "softly", "softly": "softly",
    "loud": "loudly", "loudly": "loudly",
    "slow": "slowly", "slowly": "slowly",
    "quick": "quickly", "quickly": "quickly",
    "proud": "proudly", "proudly": "proudly",
    "shy": "shyly", "shyly": "shyly",
    "grand": "grandly", "grandly": "grandly",
    "firm": "firmly", "firmly": "firmly",
    "gentle": "gently", "gently": "gently",
    "cheerful": "cheerfully", "cheerfully": "cheerfully",
    "panicked": "in a panic", "panicky": "in a panic",
    "sarcastic": "with dry sarcasm", "sarcastically": "with dry sarcasm",
    "smug": "smugly", "smugly": "smugly",
    "worried": "with worry", "worriedly": "with worry",
    "confident": "confidently", "confidently": "confidently",
}
SPECIAL_ADJ = {
    "whisper": f"{PRONOUN} speaks in a whisper.",
    "whispers": f"{PRONOUN} speaks in a whisper.",
    "whispering": f"{PRONOUN} speaks in a whisper.",
    "shout": f"{PRONOUN} raises his voice.",
    "shouts": f"{PRONOUN} raises his voice.",
    "shouting": f"{PRONOUN} raises his voice.",
    "yelling": f"{PRONOUN} raises his voice.",
}


def _adverbify(word):
    """Best-effort adjective -> adverb so unknown tags still read as prose."""
    if word.endswith("ly"):
        return word
    if word in ADJ_CUES:
        return ADJ_CUES[word]
    return f"in a {word} way"


_OFF_RE = re.compile(r"^(?:off|o\\.s\\.)(?:[- ]?(?:screen|camera|mic))?(?=$|[,;:])[,;:]?\\s*"
                     r"(?:from (?:the|another) [a-z ]+)?[,;:]?\\s*")


# A script note is half direction ("flat, clipped") and half comment for the
# reader ("the joke is the gear change"). Alli read a comment out loud
# (2026-12-21), so a clause that tells the story instead of the tone is dropped.
_COMMENT_RE = re.compile(
    r"^(?:the|he|she|they|it|this|that|nobody|nothing|never|and|then|to|from|because|as though|one word|cut off|does)\\b"
    r"|\\b(?:is|are|was|does|has|pause|pauses|beat|beats|before|after)\\b")


def _tone_only(raw):
    keep = []
    for clause in re.split(r"\\s*[.;:,]\\s+", raw):
        words = clause.split()
        sound = len(words) <= 3 and any(w in VERB_CUES for w in words)
        if clause and (sound or clause in PHRASE_CUES or not _COMMENT_RE.search(clause)):
            keep.append(re.sub(r" on the last clause$", "", clause))
    return ", ".join(keep)


def _raw_tag(inner):
    """The tag as plain prose. Quote marks go (anything in quotes is SPOKEN),
    and so does "off, from the next room": distance is the mix's job."""
    raw = re.sub("[\\u0022\\u201c\\u201d]|(?<![a-z])[\\u0027\\u2018\\u2019]|[\\u0027\\u2018\\u2019](?![a-z])", "", inner)
    raw = re.sub("\\\\s+[-\\u2013\\u2014]\\\\s+", ", ", raw).strip().strip(".!?,").lower()
    raw = _OFF_RE.sub("", raw).strip(" ,;")
    return raw if raw in PHRASE_CUES or raw in SPECIAL_ADJ else _tone_only(raw)


def tag_to_manner(inner):
    """How the line is said, as a clause for right before the first quote --
    or None when the tag is an action (a laugh, a pause) that needs a sentence."""
    raw = _raw_tag(inner)
    words = raw.split()
    if not raw or raw in PHRASE_CUES or raw in SPECIAL_ADJ:
        return None
    if len(words) == 1:
        return None if raw in VERB_CUES else ADJ_CUES.get(raw, raw)
    if len(words) <= 3 and any(w in VERB_CUES for w in words):
        return None
    return re.sub(r"[;:]", ",", raw)


def tag_to_direction(inner):
    """Rewrite one tag's contents as a DramaBox stage-direction sentence."""
    raw = _raw_tag(inner)
    if not raw:
        return ""
    if raw in PHRASE_CUES:
        return PHRASE_CUES[raw]
    if raw in SPECIAL_ADJ:
        return SPECIAL_ADJ[raw]
    words = raw.split()
    if len(words) == 1 and words[0] in VERB_CUES:
        return f"{PRONOUN} {VERB_CUES[words[0]]}."
    if len(words) == 1 and (words[0] in ADJ_CUES or words[0].endswith("ly")):
        return f"{PRONOUN} speaks {_adverbify(words[0])}."
    if words[0] in ("speaks", "says", "speaking", "voice"):
        return f"{PRONOUN} speaks {' '.join(words[1:])}." if len(words) > 1 else ""
    for w in words:
        if w.strip(",") in VERB_CUES:
            return f"{PRONOUN} {VERB_CUES[w.strip(',')]}."
    if len(words) > 1:
        return f"{PRONOUN} speaks, {raw}."
    return f"{PRONOUN} speaks {_adverbify(words[-1])}."


# Producible in-quote sounds — used only for tag-only lines (e.g. "[chuckles]")
# where there is no dialogue to speak but the tag should still be heard.
SOUND_TOKENS = {
    "laugh": "Hahaha", "laughs": "Hahaha", "laughing": "Hahaha",
    "chuckle": "Heh heh", "chuckles": "Heh heh",
    "giggle": "Hehehe", "giggles": "Hehehe",
    "cackle": "Hahaha", "cackles": "Hahaha", "snicker": "Heh", "snickers": "Heh",
    "sigh": "Ahhh", "sighs": "Ahhh", "groan": "Ughhh", "groans": "Ughhh",
    "gasp": "Ah", "gasps": "Ah", "hum": "Mmmm", "hums": "Mmmm",
    "sob": "Ahh", "sobs": "Ahh", "gulp": "Gulp",
}


def tag_to_sound(inner):
    """If a tag names a producible vocal sound, return its in-quote token."""
    w = inner.strip().strip(".!?,").lower().split()
    for tok in w:
        if tok in SOUND_TOKENS:
            return SOUND_TOKENS[tok]
    return None


# Any bracketed / starred / angled span is treated as a performance tag.
_TAG_RE = re.compile(r"\\[[^\\]]*\\]|\\([^)]*\\)|\\{[^}]*\\}|\\*[^*]*\\*|<[^>]*>")


def sanitize_line(text):
    """Split a raw script line into ordered (spoken_chunk | direction) parts."""
    segments, notes = [], []
    pos = 0
    for m in _TAG_RE.finditer(text):
        before = text[pos:m.start()]
        if before.strip():
            segments.append(("say", before.strip()))
        inner = m.group(0)[1:-1]           # drop the surrounding delimiters
        direction = tag_to_direction(inner)
        if direction:
            segments.append(("dir", direction))
            notes.append((m.group(0), direction))
        pos = m.end()
    tail = text[pos:]
    if tail.strip():
        segments.append(("say", tail.strip()))
    return segments, notes


# Script capitals mark stress, but the model misreads them: "FINES" came out as
# "fine ease", "KNEW" as "canoe" (S1E01, 2026-12-21). Real initials stay.
_INITIALS = {"AI", "CEO", "DJ", "DIY", "HR", "ID", "IOU", "OK", "PA", "PR", "TV", "UK", "VAT", "VIP"}


def _plain_caps(m):
    w = m.group(0)
    return w if w in _INITIALS else w.lower()


def _clean_spoken(s):
    """Tidy a spoken chunk: collapse whitespace, ensure it ends punctuated."""
    s = re.sub(r"\\s+", " ", s).strip(" ,;")
    s = re.sub(r"\\b[A-Z]{2,}\\b", _plain_caps, s)
    # a dash or dots at the edge made it add a word ("But the jar") or finish
    # a sentence that is meant to break off
    s = re.sub("^[-\u2013\u2014.\u2026 ]+(?=\\\\w)", "", s)
    s = re.sub("\\\\s*[-\u2013\u2014]+[.]?$", "...", s)
    if s and s[-1] not in ".!?":
        s += "."
    return s


def build_dramabox_prompt(design, text):
    """Assemble a DramaBox prompt: design + interleaved directions & quotes.

    Structure produced:
        <design>. [leading dirs] "<chunk1>" <dir> "<chunk2>" ...
    Guarantees the prompt ENDS on a closing quote (guide requirement) — a
    trailing direction is moved to just before the final quoted chunk.
    """
    # Tags that open the line and say HOW it is spoken join the description
    # as one clause: 'A posh man speaks, genuinely puzzled, "..."'.
    manner, opening = [], []
    while True:
        m = _TAG_RE.match(text.lstrip())
        if not m:
            break
        text = text.lstrip()[m.end():]
        clause = tag_to_manner(m.group(0)[1:-1])
        if clause:
            manner.append(clause)
        else:
            opening.append(m.group(0))
    text = " ".join(opening + [text.strip()]).strip()
    design = ", ".join([design.rstrip(". ,")] + manner)

    segments, notes = sanitize_line(text)
    notes = [("(delivery)", c) for c in manner] + notes

    says = [i for i, (k, _) in enumerate(segments) if k == "say"]
    if not says:
        # Tag-only line. Never speak the raw tag: utter its sound if producible,
        # otherwise keep the direction with a minimal neutral in-quote token.
        sound = None
        for m in _TAG_RE.finditer(text):
            sound = tag_to_sound(m.group(0)[1:-1])
            if sound:
                break
        if sound:
            return f'{design.rstrip(". ")}. "{sound}"', notes
        segments.append(("say", "Hmm"))
        says = [len(segments) - 1]

    # Move any trailing directions (after the last spoken chunk) to just before
    # that chunk, so the prompt terminates on a quote.
    last_say = says[-1]
    trailing = [seg for seg in segments[last_say + 1:] if seg[0] == "dir"]
    if trailing:
        segments = segments[:last_say] + trailing + [segments[last_say]]

    # a comma runs straight into the first quote; an action needs a full stop
    parts = [design + ("," if segments[0][0] == "say" else ".")]
    for kind, val in segments:
        if kind == "dir":
            parts.append(val)
        else:
            parts.append(f'"{_clean_spoken(val)}"')
    prompt = " ".join(p for p in parts if p)
    return prompt, notes


def line_seconds(prompt):
    """How long the quoted words take. DramaBox's own estimate leaves a short
    line two to four spare seconds, and the model fills them by reading its
    description aloud ("He in find posh British way. Who has been drinking the
    coffee?", S1E01 table read, 2026-12-21). Measured on four voices: this slot
    comes back clean."""
    spoken = " ".join(re.findall(r'"([^"]+)"', prompt))
    outside = re.sub(r'"[^"]*"', " ", prompt)
    actions = len(re.findall(r"\\bHe (?!speaks)|\\bA (?:brief|long) pause", outside))
    syllables = len(re.findall(r"[aeiouy]+", spoken.lower()))
    breaths = len(re.findall(r"[,;:.?!]\\s|\\.\\.\\.", spoken))
    return round(max(1.4, syllables / 4.3 + 0.7 + 0.25 * breaths + 0.8 * actions), 1)


# ---------------------------------------------------------------------------

sys.path.insert(0, REPO)
os.chdir(REPO)  # relative HF-cache/config lookups resolve from the repo
import json


def emit(**kw):
    print("@@AUREA " + json.dumps(kw), flush=True)


import torch, torchaudio
from src.inference_server import TTSServer
from src.model_downloader import get_all_paths

# CUDA on Windows, Metal on a Mac, CPU if the host offers neither.
DEVICE = ("cuda" if torch.cuda.is_available()
          else "mps" if hasattr(torch.backends, "mps") and torch.backends.mps.is_available()
          else "cpu")

print(f"[aurea-dbx] loading model on {DEVICE}", flush=True)
paths = get_all_paths()   # weights auto-cached under ~/.cache/dramabox
t0 = time.time()
server = TTSServer(checkpoint=paths["transformer"],
                   full_checkpoint=paths["audio_components"],
                   gemma_root=paths["gemma_root"], device=DEVICE,
                   compile_model=False)   # torch.compile needs Triton (absent on Windows and macOS)
print(f"[aurea-dbx] model loaded in {time.time()-t0:.1f}s", flush=True)
emit(ev="ready")


def progress(i, n, est):
    print(f"[aurea-dbx] chunk {i + 1}/{n} (~{est:.0f}s)", flush=True)


def take(req):
    text, out = req["text"], req["out"]
    dur_mult = float(req.get("durationMultiplier", 0.9))
    gen_dur = float(req.get("genDuration") or 0)
    prompt, notes = build_dramabox_prompt(req["design"], text)
    for tag, direction in notes:
        print(f"[aurea-dbx] tag {tag} -> performed: {direction}", flush=True)
    print(f"[aurea-dbx] prompt: {prompt}", flush=True)
    kwargs = dict(voice_ref=req.get("ref"), cfg_scale=float(req.get("cfgScale", 2.5)),
                  stg_scale=float(req.get("stgScale", 1.5)), duration_multiplier=dur_mult,
                  seed=int(req.get("seed", 42)), ref_duration=float(req.get("refDuration", 10)),
                  watermark=bool(req.get("watermark")),
                  denoise_ref=False,   # RE-USE (mamba-ssm) has no Windows wheel
                  progress_callback=progress)
    # past ~35 s DramaBox chunks the text itself and must size each chunk
    seconds = gen_dur or line_seconds(prompt) * dur_mult / 0.9
    if gen_dur > 0 or seconds < 35:
        kwargs["gen_duration"] = round(seconds, 1)
        print(f"[aurea-dbx] slot: {kwargs['gen_duration']}s", flush=True)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    server.generate_to_file(prompt=prompt, output=out, **kwargs)
    wav, rate = torchaudio.load(out)
    peak = float(wav.abs().max())
    if peak > 0.89:   # float wavs come back over full scale; -1 dBFS keeps them clean
        torchaudio.save(out, wav * (0.89 / peak), rate)
    print(f"[aurea-dbx] take: {text[:60]!r} -> {wav.shape[-1] / rate:.2f}s", flush=True)


# Read on the main thread, and only once the model is loaded: a second thread
# parked in a blocking stdin read hangs "import torch" on Windows. The loop
# ends, and the process with it, when Aurea closes or dies.
for line in sys.stdin:
    if not line.strip():
        continue
    req = json.loads(line)
    try:
        take(req)
        emit(ev="done", id=req["id"])
    except Exception as e:
        import traceback
        traceback.print_exc()
        emit(ev="error", id=req["id"], message=f"{type(e).__name__}: {e}")
        if "out of memory" in str(e).lower():
            os._exit(1)   # a fresh process is the only sure way to get it all back
    finally:
        if DEVICE == "cuda":
            torch.cuda.empty_cache()
`;

/** Per-character speaker clause, the opening of every prompt. SHORT on purpose:
 * the clone reference carries the timbre and the script's delivery note carries
 * the acting; a paragraph here is something for the model to read out. Ends in
 * a verb so the delivery and the quote follow as one sentence. */
export const DRAMABOX_DESIGNS: Record<string, string> = {
  sterling: "A refined, posh British man speaks",
  grant: "A calm man with a deep, steady voice speaks",
  milo: "An anxious young man with a slightly high voice speaks",
  bruno: "A gentle man with a low, warm voice speaks",
  jax: "A thoughtful man with a clear, airy voice speaks",
  barney: "A sly man with a smooth, slightly raspy drawl speaks",
  alli: "A precise man with a clipped, commanding voice speaks",
  silas: "A guarded man with a low, flat voice speaks",
  valentino: "A glamorous man with a warm, languid voice speaks",
  omar: "An elderly man with a deep, slow, gravelly voice speaks",
};

export const DRAMABOX_DESIGN_FALLBACK = "A person with a natural, clear voice speaks";
