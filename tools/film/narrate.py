#!/usr/bin/env python3
"""Runs on the office box with ~/chatterbox/venv/bin/python. English narration with Chatterbox Multilingual.

Usage: narrate.py lines.json out_dir
lines.json: [{"id": "s01", "text": "..."}]. For each scene it writes <id>.wav (sentences joined with short pauses)
and <id>.json (sentence texts and their start/end seconds, for subtitles). Existing scenes are skipped, so a
rerun resumes. Long text is generated sentence by sentence: Chatterbox degrades on long inputs.
"""
import json
import os
import re
import sys

import numpy as np
import soundfile as sf
import torch
from chatterbox.mtl_tts import ChatterboxMultilingualTTS

PAUSE = 0.28  # seconds between sentences

lines = json.load(open(sys.argv[1]))
out = sys.argv[2]
os.makedirs(out, exist_ok=True)
todo = [l for l in lines if not os.path.exists(os.path.join(out, l["id"] + ".wav"))]
print(f"{len(lines) - len(todo)} done, {len(todo)} to go", flush=True)
if not todo:
    sys.exit(0)

device = "cuda" if torch.cuda.is_available() and torch.cuda.mem_get_info()[0] > 4 * 2**30 else "cpu"
model = ChatterboxMultilingualTTS.from_pretrained(device=device)
print(f"device: {device}", flush=True)
torch.manual_seed(7)

for line in todo:
    sentences = [s.strip() for s in re.split(r"(?<=[.!?:])\s+", line["text"]) if s.strip()]
    parts, cues, t = [], [], 0.0
    for s in sentences:
        wav = model.generate(s, language_id="en", exaggeration=0.45, cfg_weight=0.5).squeeze(0).cpu().numpy()
        # trim leading/trailing near-silence
        idx = np.where(np.abs(wav) > 0.01)[0]
        if len(idx):
            wav = wav[max(idx[0] - 1200, 0): idx[-1] + 2400]
        cues.append({"text": s, "start": round(t, 3), "end": round(t + len(wav) / model.sr, 3)})
        parts += [wav, np.zeros(int(PAUSE * model.sr), dtype=wav.dtype)]
        t += len(wav) / model.sr + PAUSE
    audio = np.concatenate(parts[:-1])
    tmp = os.path.join(out, line["id"] + ".tmp.wav")
    sf.write(tmp, audio, model.sr)
    json.dump({"cues": cues, "seconds": round(len(audio) / model.sr, 3)}, open(os.path.join(out, line["id"] + ".json"), "w"))
    os.replace(tmp, os.path.join(out, line["id"] + ".wav"))
    print(f"{line['id']}: {len(audio) / model.sr:.1f} s", flush=True)
