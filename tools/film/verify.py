#!/usr/bin/env python3
"""Runs on the office box with the film's own venv (faster-whisper). Checks every narration chunk against its text.

Usage: verify.py out_dir      (out_dir as for narrate.py: plan.json, chunks/<id>_<k>.wav)

Transcribes each chunk with Whisper (small.en, CPU) and compares the words with the text. A chunk that does not
match (more than MAX_MISSED script words missed, or MAX_EXTRA words too many) is deleted, so the next narrate.py run makes it again. Prints the bad chunks and
writes verify.json; exits 0 when all match, 3 otherwise.
"""
import difflib
import json
import os
import re
import sys
import wave

import numpy as np
from faster_whisper import WhisperModel

MAX_MISSED = 1  # script words not heard or heard as something else
MAX_EXTRA = 2   # words heard that are not in the script (a babbling tail, a repeated phrase)


def load16k(path):
    """16 kHz mono float32 from a 16-bit PCM wav (read here: faster-whisper's own decoder needs a PyAV version
    that this venv does not have)."""
    with wave.open(path) as w:
        sr, ch = w.getframerate(), w.getnchannels()
        a = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768
    if ch > 1:
        a = a.reshape(-1, ch).mean(axis=1)
    n = int(len(a) * 16000 / sr)
    return np.interp(np.linspace(0, len(a) - 1, n), np.arange(len(a)), a).astype(np.float32)


ONES = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split()
TENS = "_ _ twenty thirty forty fifty sixty seventy eighty ninety".split()


def say(n):
    """Integer to English words (Whisper writes numbers as digits, the script spells them out)."""
    if n < 20:
        return ONES[n]
    if n < 100:
        return TENS[n // 10] + ("" if n % 10 == 0 else " " + ONES[n % 10])
    if n < 1000:
        return ONES[n // 100] + " hundred" + ("" if n % 100 == 0 else " " + say(n % 100))
    return say(n // 1000) + " thousand" + ("" if n % 1000 == 0 else " " + say(n % 1000))


def money(m):
    d, c = int(m.group(1).replace(",", "")), m.group(2)
    if c is None:
        return f" {say(d)} dollars "
    c = int((c + "0")[:2])
    if d == 0:
        return f" {say(c)} cents "
    return f" {say(d)} {'dollar' if d == 1 else 'dollars'} {say(c) if c else ''} "


# Words that carry no meaning for the check, or that differ only in how a number is said.
IGNORE = {"a", "an", "and", "the", "dollar", "dollars", "cent", "cents", "percent", "hundred"}


def words(t):
    t = t.lower().replace("stebritra", "steb").replace("ü", "u").replace("turkey", "turkiye")
    t = re.sub(r"\$([0-9][0-9,]*)(?:\.([0-9]{1,2}))?", money, t)
    t = re.sub(r"([0-9]+)\s*%", lambda m: f" {say(int(m.group(1)))} percent ", t)
    t = re.sub(r"[0-9]+", lambda m: f" {say(int(m.group(0)))} ", t)
    t = t.replace("-", " ")
    return [w for w in re.findall(r"[a-z]+", t) if w not in IGNORE]


out = sys.argv[1]
plan = json.load(open(os.path.join(out, "plan.json")))
model = WhisperModel("small.en", device="cpu", compute_type="int8")
report, bad = {}, []
for sid, cs in plan.items():
    for k, text in enumerate(cs):
        f = os.path.join(out, "chunks", f"{sid}_{k}.wav")
        if not os.path.exists(f):
            continue
        segs, _ = model.transcribe(load16k(f), language="en", beam_size=5, initial_prompt="SteBriTra, Stellar, LoRa, USDC, Trustless Work, Türkiye")
        heard = " ".join(s.text for s in segs).strip()
        a, b = words(text), words(heard)
        missed = extra = 0
        for op, i1, i2, j1, j2 in difflib.SequenceMatcher(None, a, b, autojunk=False).get_opcodes():
            if op in ("replace", "delete"):
                missed += i2 - i1
            if op in ("replace", "insert"):
                extra += max(0, (j2 - j1) - (i2 - i1))
        report[f"{sid}_{k}"] = {"text": text, "heard": heard, "missed": missed, "extra": extra}
        if missed > MAX_MISSED or extra > MAX_EXTRA:
            bad.append(f"{sid}_{k}")
            os.remove(f)
            print(f"BAD {sid}_{k} (missed {missed}, extra {extra}): heard {heard!r}", flush=True)
json.dump(report, open(os.path.join(out, "verify.json"), "w"), indent=1)
print(f"{len(report)} chunks checked, {len(bad)} bad", flush=True)
sys.exit(3 if bad else 0)
