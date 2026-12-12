#!/usr/bin/env python3
"""Runs on the office box with the film's own venv (~/stebritra-film/venv: kokoro, CPU torch). English narration
with Kokoro-82M, one fixed voice (VOICE) for the whole film.

Usage: narrate.py lines.json out_dir

lines.json: [{"id": "s01", "text": "..."}]. The text is cut into chunks of whole sentences (at least MIN_WORDS words,
so subtitles do not flash). Each chunk is generated on its own and kept as chunks/<id>_<k>.wav. verify.py (Whisper)
deletes chunks whose words do not match; a rerun makes only the missing chunks, at a slightly different speed (Kokoro
is deterministic, so the same speed would give the same audio). Each scene is then joined into <id>.wav with <id>.json
(chunk texts and start/end seconds, for subtitles).
"""
import json
import os
import re
import sys

import numpy as np
import soundfile as sf

VOICE = "af_heart"  # American English, female (chosen by Emre from five samples)
LANG = "a"          # Kokoro language code of the voice: a = American English
SPEED = 0.95
SR = 24000          # Kokoro output rate
PAUSE = 0.35        # seconds between chunks
MIN_WORDS = 6


def chunks_of(text):
    sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+", text) if s.strip()]
    out = []
    for s in sentences:
        if out and (len(out[-1].split()) < MIN_WORDS or len(s.split()) < MIN_WORDS):
            out[-1] = f"{out[-1]} {s}"
        else:
            out.append(s)
    return out


def trim(wav):
    idx = np.where(np.abs(wav) > 0.01)[0]
    return wav[max(idx[0] - int(0.05 * SR), 0): idx[-1] + int(0.12 * SR)] if len(idx) else wav


def main():
    lines = json.load(open(sys.argv[1]))
    out = sys.argv[2]
    cdir = os.path.join(out, "chunks")
    os.makedirs(cdir, exist_ok=True)
    plan = {l["id"]: chunks_of(l["text"]) for l in lines}
    json.dump(plan, open(os.path.join(out, "plan.json"), "w"), indent=1)
    # a chunk whose text changed since it was made is made again (<id>_<k>.txt keeps the text of each chunk)
    for sid, cs in plan.items():
        for k, t in enumerate(cs):
            wav, txt = os.path.join(cdir, f"{sid}_{k}.wav"), os.path.join(cdir, f"{sid}_{k}.txt")
            if os.path.exists(wav) and (not os.path.exists(txt) or open(txt).read() != t):
                os.remove(wav)
            if not os.path.exists(txt) or open(txt).read() != t:
                open(txt, "w").write(t)
    missing = [(sid, k, t) for sid, cs in plan.items() for k, t in enumerate(cs) if not os.path.exists(os.path.join(cdir, f"{sid}_{k}.wav"))]
    print(f"{sum(map(len, plan.values())) - len(missing)} chunks done, {len(missing)} to go", flush=True)

    if missing:
        from kokoro import KPipeline

        pipe = KPipeline(lang_code=LANG, repo_id="hexgrad/Kokoro-82M")
        apath = os.path.join(out, "attempts.json")
        attempts = json.load(open(apath)) if os.path.exists(apath) else {}
        for sid, k, text in missing:
            key = f"{sid}_{k}"
            n = attempts.get(key, 0)
            attempts[key] = n + 1
            speed = SPEED + (0.03 if n % 2 else -0.03) * ((n + 1) // 2)  # 0.95, 0.98, 0.92, 1.01, ...
            wav = trim(np.concatenate([a.numpy() for _, _, a in pipe(text, voice=VOICE, speed=speed)]))
            print(f"{key}: {len(wav) / SR:.1f} s for {len(text.split())} words (speed {speed:.2f})", flush=True)
            sf.write(os.path.join(cdir, key + ".tmp.wav"), wav, SR)
            os.replace(os.path.join(cdir, key + ".tmp.wav"), os.path.join(cdir, key + ".wav"))
            json.dump(attempts, open(apath, "w"))

    # join scenes (always, so a replaced chunk updates its scene)
    for sid, cs in plan.items():
        parts, cues, t = [], [], 0.0
        for k, text in enumerate(cs):
            wav, _ = sf.read(os.path.join(cdir, f"{sid}_{k}.wav"), dtype="float32")
            cues.append({"text": text, "start": round(t, 3), "end": round(t + len(wav) / SR, 3)})
            parts += [wav, np.zeros(int(PAUSE * SR), dtype=np.float32)]
            t += len(wav) / SR + PAUSE
        audio = np.concatenate(parts[:-1])
        sf.write(os.path.join(out, sid + ".wav"), audio, SR)
        json.dump({"cues": cues, "seconds": round(len(audio) / SR, 3)}, open(os.path.join(out, sid + ".json"), "w"))
    print(f"{len(plan)} scenes joined", flush=True)


if __name__ == "__main__":
    main()
