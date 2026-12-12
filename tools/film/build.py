#!/usr/bin/env python3
"""SteBriTra film pipeline. scenes.json is the single source: narration, pictures and captions.

  python3 tools/film/build.py screenplay   # docs/film/screenplay.md from scenes.json
  python3 tools/film/build.py frames       # slides and stellar.expert screenshots (local headless Chrome)
  python3 tools/film/build.py stills       # AI illustrations on the office ComfyUI      (gpusira, gpu lane)
  python3 tools/film/build.py voice        # narration with Chatterbox on the office box (gpusira, cpu lane: on
                                           # the CPU, so it does not wait for ComfyUI; ~20 s per sentence)
  python3 tools/film/build.py render       # ffmpeg on the office box, film back here    (gpusira, cpu lane)

GPU and office steps run through the shared queue, for example:
  gpusira add --project stebritra --note "[film/stills]" -- python3 tools/film/build.py stills
They follow the gpusira job contract: GPUSIRA_STOP is checked before each unit (exit 75), finished outputs are
kept, so a rerun resumes. Output: tools/film/out/ (not in git); the film is out/stebritra-film.mp4.
"""
import html
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent
REPO = ROOT.parents[1]
OUT = ROOT / "out"
SPEC = json.loads((ROOT / "scenes.json").read_text())
OFFICE = "emre@192.168.2.9"
SSH_KEY = "/root/.ssh/id_ed25519_office"
COMFY = "http://192.168.2.9:8188"
REMOTE = "stebritra-film"  # under the office user's home
CHROME = os.environ.get("CHROME", str(Path.home() / ".cache/ms-playwright/chromium-1243/chrome-linux64/chrome"))
EXPLORER = "https://stellar.expert/explorer/testnet/tx/"
SSH = ["ssh", "-i", SSH_KEY, "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", OFFICE]


def stopped() -> bool:
    f = os.environ.get("GPUSIRA_STOP")
    return bool(f) and os.path.exists(f)


def check_stop() -> None:
    if stopped():
        print("stop requested", flush=True)
        sys.exit(75)


def progress(done: int, total: int) -> None:
    if os.environ.get("GPUSIRA_JOB"):
        subprocess.run(["gpusira", "progress", str(done), str(total)], check=False, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


# ------------------------------------------------------------------ slides

CHIP = {
    "Customer": ("#ece4f7", "#4b2a7a"),
    "Machine wallet": ("#dcebf8", "#0b3d63"),
    "Platform": ("#e1f3e6", "#1d6b37"),
    "Gateway owner": ("#fff0cc", "#7a5300"),
    "Coffee supplier": ("#f3e2d3", "#6b3a12"),
    "Service supplier": ("#d9f1f1", "#105c5c"),
    "Safe box": ("#e8e8e8", "#333"),
    "Trustless Work": ("#fbe1e6", "#7a1f33"),
}


def chip(name: str, size: int = 40) -> str:
    bg, fg = next((c for k, c in CHIP.items() if name.startswith(k)), ("#eee", "#333"))
    return f'<span class="chip" style="background:{bg};color:{fg};font-size:{size}px">{html.escape(name)}</span>'


def money_cell(v: str) -> str:
    n = float(v)
    cls = "pos" if n > 0 else "neg" if n < 0 else ""
    shown = v if v.startswith(("+", "-")) else v
    return f'<td class="num {cls}">{html.escape(shown.replace("-", "−"))} USDC</td>'


STYLE = """
* { box-sizing: border-box; }
body { margin: 0; width: 1920px; height: 1080px; font-family: "DejaVu Sans", Arial, sans-serif; color: #1d2430;
  background: linear-gradient(135deg, #f7fafc 0%, #e8f0f7 100%); overflow: hidden; }
.frame { position: absolute; inset: 0; padding: 90px 130px; display: flex; flex-direction: column; }
h1 { font-size: 76px; margin: 0 0 50px; color: #0b3d63; }
.note { margin-top: auto; font-size: 36px; color: #4a5a6c; }
.brand { position: absolute; right: 60px; bottom: 40px; font-size: 26px; color: #7a8796; letter-spacing: .1em; }
.chip { display: inline-block; border-radius: 40px; padding: 8px 30px; font-weight: bold; white-space: nowrap; }
table { border-collapse: collapse; font-size: 46px; }
td { padding: 16px 28px 16px 0; white-space: nowrap; }
.num { text-align: right; font-weight: bold; font-variant-numeric: tabular-nums; }
.pos { color: #1d6b37; } .neg { color: #a1261b; }
ul { font-size: 48px; line-height: 1.35; margin: 0; padding-left: 50px; }
li { margin-bottom: 26px; }
.bar { height: 34px; background: #13789a; border-radius: 17px; }
.bar.s { background: #b8c7d6; }
.cast { display: grid; grid-template-columns: repeat(3, 1fr); gap: 36px; }
.card { background: #fff; border-radius: 26px; padding: 34px; box-shadow: 0 6px 24px rgba(11,61,99,.12); font-size: 34px; }
.card b { display: block; font-size: 46px; color: #0b3d63; margin-bottom: 10px; }
.flow { margin-top: 50px; display: flex; align-items: center; gap: 24px; font-size: 38px; }
.flow .st { background: #0b3d63; color: #fff; border-radius: 22px; padding: 22px 30px; font-weight: bold; }
.flow .ar { font-size: 56px; color: #7a8796; }
.title { justify-content: center; align-items: center; text-align: center;
  background: linear-gradient(135deg, #0b3d63, #13789a); color: #fff; }
.title h1 { color: #fff; font-size: 150px; margin-bottom: 30px; }
.title p { font-size: 42px; opacity: .9; }
"""


def slide_html(v: dict) -> str:
    k = v["kind"]
    if k == "title":
        inner = f'<div class="frame title"><h1>{html.escape(v["title"])}</h1><p>{html.escape(v["sub"])}</p></div>'
        return f"<!doctype html><html><head><meta charset='utf-8'><style>{STYLE}</style></head><body>{inner}</body></html>"
    if k == "actors":
        inner = """<h1>The cast</h1><div class="cast">
<div class="card"><b>Card A · Türkiye</b>The machine's brain: counts sales and stock, signs orders and deliveries with its security chip</div>
<div class="card"><b>Card B · Vietnam</b>Coffee supplier's box: shows orders, signs “I accept” with its own chip</div>
<div class="card"><b>Card C · Türkiye</b>Supplier of cups, milk, water and cleaning (not connected today)</div></div>
<div class="flow"><span class="st">Cards</span><span class="ar">→</span><span class="st">LoRa radio</span><span class="ar">→</span>
<span class="st">Gateway</span><span class="ar">→</span><span class="st">Server</span><span class="ar">→</span><span class="st">Stellar blockchain</span></div>"""
    elif k == "bullets":
        inner = f"<h1>{html.escape(v['title'])}</h1><ul>" + "".join(f"<li>{html.escape(i)}</li>" for i in v["items"]) + "</ul>"
    elif k == "money":
        rows = "".join(f"<tr><td>{chip(n)}</td>{money_cell(a)}</tr>" for n, a in v["rows"])
        inner = f"<h1>{html.escape(v['title'])}</h1><table>{rows}</table>"
    elif k == "orders":
        rows = "".join(
            f"<tr><td><b>{html.escape(r)}</b></td><td>{html.escape(w)}</td><td class='num' style='color:#4a5a6c'>{html.escape(t)}</td>"
            f"<td class='num'>{html.escape(u)} USDC</td></tr>"
            for r, w, t, u in v["rows"]
        )
        inner = f"<h1>{html.escape(v['title'])}</h1><table>{rows}</table>"
    elif k == "balances":
        mx = max(float(n) for _, _, n in v["rows"]) or 1
        rows = ""
        for name, s, n in v["rows"]:
            width = 700 * float(n) / mx
            start = "" if v.get("start_only") else f"<td class='num' style='color:#7a8796;font-weight:normal'>{s} →</td>"
            rows += f"<tr><td>{chip(name, 36)}</td>{start}<td class='num'>{n} USDC</td><td><div class='bar' style='width:{max(width, 6):.0f}px'></div></td></tr>"
        inner = f"<h1>{html.escape(v['title'])}</h1><table>{rows}</table>"
    else:
        raise ValueError(k)
    note = f'<p class="note">{html.escape(v["note"])}</p>' if v.get("note") else ""
    return (
        f"<!doctype html><html><head><meta charset='utf-8'><style>{STYLE}</style></head><body>"
        f'<div class="frame">{inner}{note}</div><div class="brand">STEBRITRA · STELLAR TESTNET</div></body></html>'
    )


def chrome_shot(url: str, png: Path, wait_ms: int = 0) -> None:
    args = [CHROME, "--headless", "--no-sandbox", "--disable-gpu", "--hide-scrollbars", "--window-size=1920,1080", f"--screenshot={png}"]
    if wait_ms:
        args.append(f"--virtual-time-budget={wait_ms}")
    subprocess.run(args + [url], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=120)


def cmd_frames() -> None:
    d = OUT / "frames"
    d.mkdir(parents=True, exist_ok=True)
    for s in SPEC["scenes"]:
        v, png = s["visual"], d / f"{s['id']}.png"
        if v["type"] == "slide":
            h = d / f"{s['id']}.html"
            h.write_text(slide_html(v))
            chrome_shot(f"file://{h}", png)
        elif v["type"] == "shot" and not png.exists():
            chrome_shot(EXPLORER + v["tx"], png, 15000)
        else:
            continue
        print(f"{s['id']}: {png.name}", flush=True)


# ------------------------------------------------------------------ stills (office ComfyUI, SDXL)

NEGATIVE = "text, letters, watermark, logo, signature, cartoon, drawing, painting, blurry, deformed, extra fingers, people faces close-up"


def sdxl_graph(prompt: str, seed: int, prefix: str) -> dict:
    return {
        "1": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "RealVisXL_V5.0_fp16.safetensors"}},
        "2": {"class_type": "CLIPTextEncode", "inputs": {"text": prompt, "clip": ["1", 1]}},
        "3": {"class_type": "CLIPTextEncode", "inputs": {"text": NEGATIVE, "clip": ["1", 1]}},
        "4": {"class_type": "EmptyLatentImage", "inputs": {"width": 1344, "height": 768, "batch_size": 1}},
        "5": {
            "class_type": "KSampler",
            "inputs": {"model": ["1", 0], "positive": ["2", 0], "negative": ["3", 0], "latent_image": ["4", 0], "seed": seed,
                       "steps": 30, "cfg": 5.0, "sampler_name": "dpmpp_2m", "scheduler": "karras", "denoise": 1.0},
        },
        "6": {"class_type": "VAEDecode", "inputs": {"samples": ["5", 0], "vae": ["1", 2]}},
        "7": {"class_type": "SaveImage", "inputs": {"images": ["6", 0], "filename_prefix": prefix}},
    }


def http_json(url: str, body: dict | None = None) -> dict:
    req = urllib.request.Request(url, data=json.dumps(body).encode() if body is not None else None, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read())


def cmd_stills() -> None:
    d = OUT / "stills"
    d.mkdir(parents=True, exist_ok=True)
    items = list(SPEC["stills"].items())
    done = sum((d / f"{n}.png").exists() for n, _ in items)
    progress(done, len(items))
    for i, (name, prompt) in enumerate(items):
        png = d / f"{name}.png"
        if png.exists():
            continue
        check_stop()
        pid = http_json(f"{COMFY}/prompt", {"prompt": sdxl_graph(prompt, 1000 + i, f"stebritra/{name}"), "client_id": "stebritra"})["prompt_id"]
        while True:
            h = http_json(f"{COMFY}/history/{pid}")
            if pid in h:
                break
            time.sleep(2)
        img = next(o["images"][0] for o in h[pid]["outputs"].values() if o.get("images"))
        q = urllib.parse.urlencode({"filename": img["filename"], "subfolder": img["subfolder"], "type": img["type"]})
        with urllib.request.urlopen(f"{COMFY}/view?{q}", timeout=60) as r:
            png.with_suffix(".tmp").write_bytes(r.read())
        png.with_suffix(".tmp").rename(png)
        done += 1
        progress(done, len(items))
        print(f"{name}: done", flush=True)


# ------------------------------------------------------------------ office box helpers


def remote(cmd: str, ok: tuple[int, ...] = (0,)) -> int:
    """Runs a command on the office box; kills it and exits 75 when gpusira asks to stop. Returns its exit code
    (exits with it unless it is in ok)."""
    p = subprocess.Popen(SSH + [cmd])
    while p.poll() is None:
        if stopped():
            p.terminate()
            subprocess.run(SSH + [f"pkill -f '{REMOTE}/' || true"], check=False)
            sys.exit(75)
        time.sleep(2)
    if p.returncode not in ok:
        sys.exit(p.returncode)
    return p.returncode


def upload(*paths: Path, dest: str = "") -> None:
    subprocess.run(SSH + [f"mkdir -p {REMOTE}/{dest}"], check=True)
    # a directory's contents go into dest (rsync needs the trailing slash, which Path drops)
    srcs = [f"{p}/" if p.is_dir() else str(p) for p in paths]
    subprocess.run(["rsync", "-a", "-e", f"ssh -i {SSH_KEY} -o BatchMode=yes", *srcs, f"{OFFICE}:{REMOTE}/{dest}"], check=True)


def download(src: str, dest: Path) -> None:
    dest.mkdir(parents=True, exist_ok=True)
    subprocess.run(["rsync", "-a", "-e", f"ssh -i {SSH_KEY} -o BatchMode=yes", f"{OFFICE}:{REMOTE}/{src}", f"{dest}/"], check=True)


def cmd_voice() -> None:
    check_stop()
    lines = [{"id": s["id"], "text": s["narration"]} for s in SPEC["scenes"]]
    (OUT / "lines.json").parent.mkdir(parents=True, exist_ok=True)
    (OUT / "lines.json").write_text(json.dumps(lines, indent=1))
    upload(ROOT / "narrate.py", ROOT / "verify.py", OUT / "lines.json")
    # narrate with Kokoro, then check every chunk with Whisper (both in the film's own venv on the office box, CPU);
    # chunks that do not match are made again. voice-kokoro/ keeps these apart from the earlier Chatterbox takes.
    py, vdir = f"{REMOTE}/venv/bin/python", f"{REMOTE}/voice-kokoro"
    for round_ in range(1, 5):
        remote(f"{py} {REMOTE}/narrate.py {REMOTE}/lines.json {vdir}")
        if remote(f"{py} {REMOTE}/verify.py {vdir}", ok=(0, 3)) == 0:
            break
        print(f"round {round_}: some chunks did not match their text, making them again", flush=True)
    else:
        sys.exit("narration still has chunks that do not match their text (see voice-kokoro/verify.json)")
    remote(f"{py} {REMOTE}/narrate.py {REMOTE}/lines.json {vdir}")  # join
    download("voice-kokoro/", OUT / "voice")
    print(f"voice: {len(list((OUT / 'voice').glob('*.wav')))} scenes", flush=True)


def cmd_render() -> None:
    check_stop()
    missing = [s["id"] for s in SPEC["scenes"] if not (OUT / "voice" / f"{s['id']}.wav").exists()]
    if missing:
        sys.exit(f"narration missing for {missing}: run voice first")
    upload(ROOT / "render.py", ROOT / "scenes.json")
    upload(OUT / "frames/", dest="frames")
    upload(OUT / "stills/", dest="stills")
    upload(OUT / "voice/", dest="voice")
    # scenes.json or pictures may have changed: clips are rebuilt every time (rendering takes a few minutes)
    subprocess.run(SSH + [f"rm -rf {REMOTE}/clips"], check=True)
    remote(f"python3 {REMOTE}/render.py {REMOTE}")
    download("out/", OUT)
    print(f"film: {OUT / 'stebritra-film.mp4'}", flush=True)


# ------------------------------------------------------------------ screenplay


def cmd_screenplay() -> None:
    lines = [
        f"# {SPEC['title']}",
        "",
        "Screenplay of the explainer film. Generated from `tools/film/scenes.json` by `python3 tools/film/build.py screenplay`;",
        "edit the JSON, not this file. The film itself is built by the same tool (see its docstring).",
        "",
        f"{SPEC['note']} Language: English. Format: 1920x1080, narration (Chatterbox), slides, real stellar.expert",
        "screenshots and AI illustrations, each marked “Illustration (AI-generated)” on screen.",
        "",
        "| # | Picture | Narration | On screen |",
        "|---|---|---|---|",
    ]
    for i, s in enumerate(SPEC["scenes"], 1):
        v = s["visual"]
        if v["type"] == "still":
            pic = f"Illustration: {SPEC['stills'][v['still']]}"
            onscreen = v.get("caption", "")
        elif v["type"] == "shot":
            pic = f"Real screenshot: stellar.expert, transaction `{v['tx'][:8]}…`"
            onscreen = v.get("caption", "")
        else:
            pic = f"Slide ({v['kind']})"
            parts = [v.get("title", "")]
            if v["kind"] == "money":
                parts += [f"{n} {a}" for n, a in v["rows"]]
            elif v["kind"] == "orders":
                parts += [f"{r} {w}: {t} = {u} USDC" for r, w, t, u in v["rows"]]
            elif v["kind"] == "balances":
                parts += [f"{n} {sv} → {nv}" for n, sv, nv in v["rows"]]
            elif v["kind"] == "bullets":
                parts += v["items"]
            elif v["kind"] == "title":
                parts += [v["sub"]]
            if v.get("note"):
                parts.append(v["note"])
            onscreen = " · ".join(p for p in parts if p)
        cell = lambda t: t.replace("|", "\\|").replace("\n", " ")
        lines.append(f"| {i} | {cell(pic)} | {cell(s['narration'])} | {cell(onscreen)} |")
    out = REPO / "docs/film/screenplay.md"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text("\n".join(lines) + "\n")
    print(f"wrote {out.relative_to(REPO)}")


if __name__ == "__main__":
    import urllib.parse  # noqa: F401  (used by cmd_stills)

    cmds = {"frames": cmd_frames, "stills": cmd_stills, "voice": cmd_voice, "render": cmd_render, "screenplay": cmd_screenplay}
    if len(sys.argv) != 2 or sys.argv[1] not in cmds:
        sys.exit(__doc__)
    cmds[sys.argv[1]]()
