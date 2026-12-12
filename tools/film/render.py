#!/usr/bin/env python3
"""Runs on the office box (python3 + ffmpeg, no other dependencies). Builds the film from prepared pictures and
narration.

Usage: render.py work_dir
work_dir holds scenes.json, frames/<id>.png (slides and explorer screenshots, 1920x1080), stills/<name>.png
(AI illustrations) and voice/<id>.wav + <id>.json. Writes clips/<id>.mp4, then out/stebritra-film.mp4 and
out/stebritra-film.srt. Finished clips are reused, so a rerun resumes.
"""
import json
import re
import os
import subprocess
import sys

W, H, FPS = 1920, 1080, 30
LEAD, TAIL = 0.5, 0.7  # silence before and after each scene's narration (s)
FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"

work = os.path.abspath(sys.argv[1])  # absolute: the concat list resolves paths relative to its own folder
spec = json.load(open(os.path.join(work, "scenes.json")))
for d in ("clips", "out", "txt"):
    os.makedirs(os.path.join(work, d), exist_ok=True)
p = lambda *a: os.path.join(work, *a)


def run(args):
    r = subprocess.run(args, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
    if r.returncode:
        sys.exit(f"ffmpeg failed ({r.returncode}): {r.stderr.strip()[-2000:]}")


# Voice polish for the Kokoro narration (24 kHz): soxr upsampling, rumble cut, a little less boxiness and a little more
# presence, then gentle compression so quiet words stay audible. The whole film is loudness-normalised at the end.
VOICE_CHAIN = (
    "highpass=f=70,"
    "equalizer=f=300:t=q:w=1.2:g=-2,"
    "equalizer=f=3500:t=q:w=1.0:g=2.5,"
    "acompressor=threshold=-20dB:ratio=2.5:attack=8:release=180:makeup=2"
)


def text_file(name, text):
    f = p("txt", name)
    open(f, "w").write(text)
    return f


def caption_filters(scene, still):
    """Lower-third caption, plus an 'Illustration' tag on AI pictures."""
    v = scene["visual"]
    f = []
    if v.get("caption"):
        tf = text_file(scene["id"] + ".cap", v["caption"])
        f.append(
            f"drawbox=x=0:y=ih-150:w=iw:h=150:color=black@0.55:t=fill,"
            f"drawtext=fontfile={FONT}:textfile={tf}:fontsize=46:fontcolor=white:x=80:y=h-150+52"
        )
    if still:
        tf = text_file(scene["id"] + ".tag", "Illustration (AI-generated)")
        f.append(
            f"drawtext=fontfile={FONT}:textfile={tf}:fontsize=26:fontcolor=white@0.9:"
            f"box=1:boxcolor=black@0.45:boxborderw=12:x=w-tw-40:y=36"
        )
    return f


total = 0.0
srt, n = [], 0
listing = []
for scene in spec["scenes"]:
    sid, v = scene["id"], scene["visual"]
    meta = json.load(open(p("voice", sid + ".json")))
    dur = LEAD + meta["seconds"] + TAIL
    frames = int(round(dur * FPS))
    for c in meta["cues"]:
        n += 1
        a, b = total + LEAD + c["start"], total + LEAD + c["end"]
        ts = lambda x: f"{int(x // 3600):02d}:{int(x % 3600 // 60):02d}:{int(x % 60):02d},{int(round(x % 1 * 1000)) % 1000:03d}"
        text = re.sub(r"\s+([.,!?;:])", r"\1", c["text"])  # Kokoro's tokens can leave a space before punctuation
        srt.append(f"{n}\n{ts(a)} --> {ts(b)}\n{text}\n")
    total += dur
    clip = p("clips", sid + ".mp4")
    listing.append(f"file '{clip}'")
    if os.path.exists(clip):
        print(f"{sid}: reused", flush=True)
        continue
    still = v["type"] == "still"
    if still:
        src = p("stills", v["still"] + ".png")
        # slow push-in on the illustration
        base = (
            f"scale={W * 2}:{H * 2}:force_original_aspect_ratio=increase,crop={W * 2}:{H * 2},"
            f"zoompan=z='1+0.08*on/{frames}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d={frames}:s={W}x{H}:fps={FPS}"
        )
    elif v["type"] == "shot":
        src = p("frames", sid + ".png")
        # the explorer page: zoom on the transaction summary, slow pan down
        base = (
            f"crop=1440:810:240:40,scale={W * 2}:{H * 2},"
            f"zoompan=z='1.0+0.05*on/{frames}':x='iw/2-(iw/zoom/2)':y='(ih-ih/zoom)*0.3*on/{frames}':d={frames}:s={W}x{H}:fps={FPS}"
        )
    else:
        src = p("frames", sid + ".png")
        base = f"scale={W}:{H},zoompan=z='1+0.02*on/{frames}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d={frames}:s={W}x{H}:fps={FPS}"
    vf = ",".join([base, *caption_filters(scene, still), f"fade=t=in:st=0:d=0.35,fade=t=out:st={dur - 0.4:.3f}:d=0.4", "format=yuv420p"])
    run([
        "ffmpeg", "-y", "-loglevel", "error", "-loop", "1", "-framerate", str(FPS), "-i", src,
        "-i", p("voice", sid + ".wav"),
        "-filter_complex", f"[0:v]{vf}[v];[1:a]aresample=48000:resampler=soxr,{VOICE_CHAIN},adelay={int(LEAD * 1000)}:all=1,apad,atrim=0:{dur:.3f}[a]",
        "-map", "[v]", "-map", "[a]", "-t", f"{dur:.3f}", "-r", str(FPS),
        "-c:v", "libx264", "-preset", "medium", "-crf", "19", "-c:a", "aac", "-b:a", "192k", "-ac", "2", clip,
    ])
    print(f"{sid}: {dur:.1f} s", flush=True)

open(p("txt", "concat.txt"), "w").write("\n".join(listing) + "\n")
final = p("out", "stebritra-film.mp4")
# video copied; the narration is brought to a common speech loudness (-16 LUFS, peaks below -1.5 dBTP)
run(["ffmpeg", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", p("txt", "concat.txt"), "-c:v", "copy",
     "-af", "loudnorm=I=-16:TP=-1.5:LRA=11", "-ar", "48000", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", final])
open(p("out", "stebritra-film.srt"), "w").write("\n".join(srt))
print(f"film: {total:.1f} s, {len(spec['scenes'])} scenes -> {final}", flush=True)
