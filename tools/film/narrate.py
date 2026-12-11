#!/usr/bin/env python3
"""Runs on the office box with ~/chatterbox/venv/bin/python. English narration with Chatterbox Multilingual.

Usage: narrate.py lines.json out_dir

lines.json: [{"id": "s01", "text": "..."}]. The text is cut into chunks of whole sentences (at least MIN_WORDS words:
Chatterbox garbles very short inputs). Each chunk is generated on its own and kept as chunks/<id>_<k>.wav, with a
sanity check on its length (truncated speech or a long babbling tail are generated again with another seed).
verify.py (Whisper) deletes chunks whose words do not match; a rerun makes only the missing chunks.
Each scene is then joined into <id>.wav with <id>.json (chunk texts and start/end seconds, for subtitles).
"""
import json
import os
import re
import sys

import numpy as np
import soundfile as sf
import torch

PAUSE = 0.3        # seconds between chunks
MIN_WORDS = 6
WPS = 2.6          # expected speaking rate, words per second
TRIES = 4


def chunks_of(text):
    sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+", text) if s.strip()]
    out = []
    for s in sentences:
        if out and (len(out[-1].split()) < MIN_WORDS or len(s.split()) < MIN_WORDS):
            out[-1] = f"{out[-1]} {s}"
        else:
            out.append(s)
    return out


def plausible(seconds, words):
    expected = words / WPS
    return 0.6 * expected <= seconds <= 1.6 * expected + 1.0


def trim(wav, sr):
    idx = np.where(np.abs(wav) > 0.01)[0]
    return wav[max(idx[0] - int(0.05 * sr), 0): idx[-1] + int(0.12 * sr)] if len(idx) else wav


def main():
    lines = json.load(open(sys.argv[1]))
    out = sys.argv[2]
    cdir = os.path.join(out, "chunks")
    os.makedirs(cdir, exist_ok=True)
    plan = {l["id"]: chunks_of(l["text"]) for l in lines}
    json.dump(plan, open(os.path.join(out, "plan.json"), "w"), indent=1)
    missing = [(sid, k, t) for sid, cs in plan.items() for k, t in enumerate(cs) if not os.path.exists(os.path.join(cdir, f"{sid}_{k}.wav"))]
    print(f"{sum(map(len, plan.values())) - len(missing)} chunks done, {len(missing)} to go", flush=True)

    if missing:
        from chatterbox.mtl_tts import ChatterboxMultilingualTTS

        # NARRATE_DEVICE=cpu keeps it off the GPU (gpusira cpu lane: ComfyUI and Photalky keep the GPU)
        device = os.environ.get("NARRATE_DEVICE") or ("cuda" if torch.cuda.is_available() and torch.cuda.mem_get_info()[0] > 4 * 2**30 else "cpu")
        model = ChatterboxMultilingualTTS.from_pretrained(device=device)
        print(f"device: {device}", flush=True)
        attempts = json.load(open(os.path.join(out, "attempts.json"))) if os.path.exists(os.path.join(out, "attempts.json")) else {}
        for sid, k, text in missing:
            key = f"{sid}_{k}"
            best = None
            for t in range(TRIES):
                n = attempts.get(key, 0)
                attempts[key] = n + 1
                torch.manual_seed(1000 * k + 7 * n + int(sid[1:]))
                wav = model.generate(text, language_id="en", exaggeration=0.45, cfg_weight=0.5).squeeze(0).cpu().numpy()
                wav = trim(wav, model.sr)
                sec = len(wav) / model.sr
                ok = plausible(sec, len(text.split()))
                print(f"{key}: {sec:.1f} s for {len(text.split())} words{'' if ok else ' (implausible, again)'}", flush=True)
                if best is None or abs(sec - len(text.split()) / WPS) < abs(best[1] - len(text.split()) / WPS):
                    best = (wav, sec)
                if ok:
                    break
            sf.write(os.path.join(cdir, key + ".tmp.wav"), best[0], model.sr)
            os.replace(os.path.join(cdir, key + ".tmp.wav"), os.path.join(cdir, key + ".wav"))
            json.dump(attempts, open(os.path.join(out, "attempts.json"), "w"))

    # join scenes (always, so a replaced chunk updates its scene)
    for sid, cs in plan.items():
        parts, cues, t, sr = [], [], 0.0, None
        for k, text in enumerate(cs):
            wav, sr = sf.read(os.path.join(cdir, f"{sid}_{k}.wav"), dtype="float32")
            cues.append({"text": text, "start": round(t, 3), "end": round(t + len(wav) / sr, 3)})
            parts += [wav, np.zeros(int(PAUSE * sr), dtype=np.float32)]
            t += len(wav) / sr + PAUSE
        audio = np.concatenate(parts[:-1])
        sf.write(os.path.join(out, sid + ".wav"), audio, sr)
        json.dump({"cues": cues, "seconds": round(len(audio) / sr, 3)}, open(os.path.join(out, sid + ".json"), "w"))
    print(f"{len(plan)} scenes joined", flush=True)


if __name__ == "__main__":
    main()
