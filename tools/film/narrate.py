#!/usr/bin/env python3
"""Runs on the office box with the film's own venv (~/stebritra-film/venv: kokoro, CPU torch). English narration
with Kokoro-82M, one fixed voice (VOICE) for the whole film.

Usage: narrate.py lines.json out_dir

lines.json: [{"id": "c01", "text": "..."}]. Each scene is read in one piece, so Kokoro keeps the intonation across
its sentences (cutting a scene into chunks made the earlier narration sound choppy). Names Kokoro says wrongly get
their pronunciation from PRONOUNCE (misaki's "[word](/phonemes/)" form; the subtitles keep the written word).

Per scene: scenes/<id>.wav (trimmed), scenes/<id>.txt (the text it was made from, with the
pronunciations: a changed text or pronunciation is made again) and
scenes/<id>.cues.json (subtitle lines with start/end seconds, from Kokoro's word timestamps). verify.py (Whisper)
deletes a scene whose words do not match; a rerun makes it again at a slightly different speed (Kokoro is
deterministic). Finally every scene is written as <id>.wav plus <id>.json ({"cues", "seconds"}) for render.py.
"""
import json
import os
import re
import sys

import numpy as np
import soundfile as sf

VOICE = "af_heart"  # American English, female (chosen by Emre from five samples)
LANG = "a"          # Kokoro language code of the voice: a = American English
SPEED = 1.0         # natural pace; retries vary it a little (see speed_for)
SR = 24000          # Kokoro output rate
CUE_WORDS = 9       # a subtitle line ends at a sentence or clause end, or after about this many words

# Words the English G2P gets wrong: written form -> misaki phonemes. Applied before synthesis only.
PRONOUNCE = {
    "SteBriTra": "stˌɛbɹɪtɹˈA",  # first syllables of Stellar, Bridge, Trade: "steh-brih-tray"
    "İzmir": "ˈɪzmɪɹ",
    "Türkiye": "tˈɜɹkijˌA",
}


def speakable(text):
    for word, ph in PRONOUNCE.items():
        text = re.sub(rf"(?<![\w\[]){re.escape(word)}(?![\w\]])", f"[{word}](/{ph}/)", text)
    return text


def speed_for(attempt):
    return SPEED + (0.03 if attempt % 2 else -0.03) * ((attempt + 1) // 2)  # 1.00, 0.97, 1.03, 0.94, ...


def cues_from(tokens, offset, total):
    """Subtitle lines from Kokoro's tokens (text, start_ts, end_ts, whitespace), shifted by the trimmed lead-in."""
    cues, words, start, end = [], [], None, None
    for t in tokens:
        if t.start_ts is not None and start is None:
            start = t.start_ts
        if t.end_ts is not None:
            end = t.end_ts
        words.append(t.text + (t.whitespace or ""))
        n = len("".join(words).split())
        if t.text in {".", "!", "?"} or (t.text in {",", ";", ":"} and n >= 5) or n >= CUE_WORDS:
            if start is not None and end is not None:
                cues.append({"text": "".join(words).strip(), "start": round(max(start - offset, 0), 3), "end": round(min(end - offset, total), 3)})
            words, start, end = [], None, None
    if words and "".join(words).strip():
        last = cues[-1]["end"] if cues else 0.0
        cues.append({"text": "".join(words).strip(), "start": round(start - offset if start is not None else last, 3), "end": round(total, 3)})
    for c in cues:  # Kokoro's tokens can leave a space before punctuation
        c["text"] = re.sub(r"\s+([.,!?;:])", r"\1", c["text"])
    # a line of one or two words would flash by: join it to the line before
    merged = []
    for c in cues:
        if merged and len(c["text"].split()) <= 2 and len(merged[-1]["text"].split()) + len(c["text"].split()) <= CUE_WORDS + 3:
            merged[-1] = {"text": f"{merged[-1]['text']} {c['text']}", "start": merged[-1]["start"], "end": c["end"]}
        else:
            merged.append(c)
    return merged


def make(pipe, text, speed):
    audio, tokens, t0 = [], [], 0.0
    for r in pipe(speakable(text), voice=VOICE, speed=speed, split_pattern=None):
        a = r.audio.numpy()
        for t in r.tokens or []:  # timestamps of later segments continue after the earlier ones
            if t.start_ts is not None:
                t.start_ts += t0
            if t.end_ts is not None:
                t.end_ts += t0
            tokens.append(t)
        audio.append(a)
        t0 += len(a) / SR
    wav = np.concatenate(audio)
    idx = np.where(np.abs(wav) > 0.01)[0]
    lead = max(idx[0] - int(0.05 * SR), 0) if len(idx) else 0
    tail = idx[-1] + int(0.15 * SR) if len(idx) else len(wav)
    wav = wav[lead:tail]
    return wav, cues_from(tokens, lead / SR, len(wav) / SR)


def main():
    lines = json.load(open(sys.argv[1]))
    out = sys.argv[2]
    sdir = os.path.join(out, "scenes")
    os.makedirs(sdir, exist_ok=True)
    plan = {l["id"]: [l["text"]] for l in lines}  # one piece per scene (verify.py reads plan.json)
    json.dump(plan, open(os.path.join(out, "plan.json"), "w"), indent=1)
    for sid, (plain,) in plan.items():
        text = speakable(plain)
        wav, txt = os.path.join(sdir, f"{sid}.wav"), os.path.join(sdir, f"{sid}.txt")
        if os.path.exists(wav) and (not os.path.exists(txt) or open(txt).read() != text):
            os.remove(wav)
        if not os.path.exists(txt) or open(txt).read() != text:
            open(txt, "w").write(text)
    missing = [sid for sid in plan if not os.path.exists(os.path.join(sdir, f"{sid}.wav"))]
    print(f"{len(plan) - len(missing)} scenes done, {len(missing)} to go", flush=True)

    if missing:
        from kokoro import KPipeline

        pipe = KPipeline(lang_code=LANG, repo_id="hexgrad/Kokoro-82M")
        apath = os.path.join(out, "attempts.json")
        attempts = json.load(open(apath)) if os.path.exists(apath) else {}
        for sid in missing:
            n = attempts.get(sid, 0)
            attempts[sid] = n + 1
            speed = speed_for(n)
            wav, cues = make(pipe, plan[sid][0], speed)
            print(f"{sid}: {len(wav) / SR:.1f} s, {len(cues)} subtitle lines (speed {speed:.2f})", flush=True)
            sf.write(os.path.join(sdir, sid + ".tmp.wav"), wav, SR)
            json.dump(cues, open(os.path.join(sdir, sid + ".cues.json"), "w"), indent=1)
            os.replace(os.path.join(sdir, sid + ".tmp.wav"), os.path.join(sdir, sid + ".wav"))
            json.dump(attempts, open(apath, "w"))

    for sid in plan:
        src = os.path.join(sdir, f"{sid}.wav")
        if not os.path.exists(src):
            continue
        wav, _ = sf.read(src, dtype="float32")
        sf.write(os.path.join(out, sid + ".wav"), wav, SR)
        cues = json.load(open(os.path.join(sdir, sid + ".cues.json")))
        json.dump({"cues": cues, "seconds": round(len(wav) / SR, 3)}, open(os.path.join(out, sid + ".json"), "w"))
    print(f"{len(plan)} scenes written", flush=True)


if __name__ == "__main__":
    main()
