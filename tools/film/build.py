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
import re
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
CHROME = os.environ.get("CHROME", str(Path.home() / ".cache/ms-playwright/chromium-1259/chrome-linux64/chrome"))
EXPLORER = "https://stellar.expert/explorer/testnet/tx/"
SITE = "https://stebritra.com"
CHARS = REPO / "docs/explainer/characters"  # cartoon characters, shared with the explainer PDF
LOGO = REPO / "docs/brand/logo-light.png"  # brand colours (docs/brand/README.md): navy #101d2d, turquoise #2dd4bf


# ------------------------------------------------------------------ facts of the day (from the ledger)


def facts() -> dict:
    """Counts, one real transaction and the shares of one paid coffee order since the zero day, from
    docs/ledger/steps.json. scenes.json may use them as {cups}, {orders}, {paid_phrase}, {cups_n}, {orders_n},
    {paid_n}, {release_tx} and {pay_ref}, {pay_total}, {pay_supplier}, {pay_antennas}, {pay_platform}, {pay_tw}
    (dollar amounts like "$2.93"), and the grower's payouts in dong {po_usd}, {po_vnd}, {po_vnd_words}, {po_tx}."""
    steps = json.loads((REPO / "docs/ledger/steps.json").read_text())["steps"]
    sales = [x for x in steps if x["title"].endswith(": a customer pays for a cup")]
    orders = [x for x in steps if x["title"].endswith(": escrow created")]
    paid = [x for x in steps if x["title"].endswith(": escrow released and split")]
    many = lambda n, one, more: f"{n} {one if n == 1 else more}" if n else f"no {more}"
    if not paid:
        phrase = "none of them has been delivered yet"
    elif len(paid) == len(orders):
        phrase = "every one of them was delivered and paid" if len(paid) > 1 else "it was delivered and paid"
    else:
        phrase = f"{len(paid)} of them {'was' if len(paid) == 1 else 'were'} already delivered and paid"
    tx = (paid or sales or [{"hash": ""}])[0]["hash"]
    # the shares of the latest paid coffee order (the grower is the supplier shown in the payout scene)
    coffee = [x for x in paid if any(c["name"] == "Coffee supplier" for c in x["changes"])]
    pay = {"pay_ref": "-", "pay_total": "-", "pay_supplier": "-", "pay_antennas": "-", "pay_msgs": "-", "pay_platform": "-", "pay_tw": "-"}
    if coffee:
        ch = coffee[-1]["changes"]
        total = lambda pre: sum(float(c["change"]) for c in ch if c["name"].startswith(pre))
        usd = lambda v: f"${abs(v):.2f}"
        # messages whose antennas were paid: 3 since D-013 (order, acceptance, confirmation), 2 for orders paid before
        sup, ant = total("Coffee supplier"), total("Gateway owner")
        per = int((sup + ant) * 1e7) * 100 // 9700 / 1e7
        msgs = round(ant / per) if per else 0
        pay = {"pay_ref": coffee[-1]["title"].split(":")[0].replace("Order #", ""), "pay_total": usd(total("Escrow of order")),
               "pay_supplier": usd(sup), "pay_antennas": usd(ant), "pay_msgs": str(msgs),
               "pay_platform": usd(total("Platform")), "pay_tw": usd(total("Trustless Work"))}
    # the grower's payouts in Vietnamese dong (Fystack wallet -> Gaian; the dong side is Gaian's sandbox)
    pos = [x for x in steps if "Coffee supplier paid out" in x["title"]]
    po_usd = -sum(float(c["change"]) for x in pos for c in x["changes"] if c["name"] == "Coffee supplier")
    po_vnd = sum(int(m.group(1).replace(",", "")) for x in pos for m in [re.search(r"paid ([\d,]+) VND", x["text"])] if m)
    po = {"po_usd": f"${po_usd:.2f}", "po_vnd": f"{po_vnd:,}", "po_vnd_words": f"{po_vnd // 1000} thousand" if po_vnd else "-",
          "po_tx": pos[-1]["hash"] if pos else ""}
    return {"cups": many(len(sales), "cup of coffee", "cups of coffee"), "orders": many(len(orders), "supply order", "supply orders"),
            "paid_phrase": phrase, "cups_n": len(sales), "orders_n": len(orders), "paid_n": len(paid), "release_tx": tx, **pay, **po}


# Accounts shown in the balance slides, in this order: ledger name prefix -> plain name. Plumbing accounts (splitter,
# fee payer, machine owner, network fund, payout account) and retired wallets (the old coffee supplier wallet) are left
# out; so is any account that held nothing and did not change.
ACCOUNTS = [
    ("Customer", "Customer"),
    ("Machine wallet", "Coffee machine's wallet"),
    ("Platform", "Platform"),
    ("Gateway owner 1", "Antenna owner 1 (office gateway)"),  # emre-gateway-ucuncu
    ("Gateway owner 2", "Antenna owner 2 (home gateway)"),    # emre-gateway-one
    ("Gateway owner 3", "Antenna owner 3 (office gateway)"),  # emre-gateway-ofis
    ("Coffee supplier", "Coffee grower"),
    ("Service supplier", "Cups and milk supplier"),
    ("Escrow of order", "Safe boxes (open orders)"),
    ("Trustless Work", "Trustless Work (fees)"),
]
EXTERNAL = {"Trustless Work"}
ALWAYS = {"Gateway owner 1", "Gateway owner 2", "Gateway owner 3"}  # every antenna owner is shown, also with nothing earned  # a shared protocol account: only its change since the zero day is ours to show


def horizon_usdc(account: str) -> float | None:
    """USDC balance of a classic Stellar testnet account (public data)."""
    try:
        with urllib.request.urlopen(f"https://horizon-testnet.stellar.org/accounts/{account}", timeout=20) as r:
            bals = json.load(r)["balances"]
        return next(float(b["balance"]) for b in bals if b.get("asset_code") == "USDC")
    except Exception:
        return None


def balances() -> list[dict]:
    """Every account's USDC at the zero day and now, and the change: the zero-day snapshot (docs/ledger/zero-day.json)
    plus the sum of the ledger's changes. The customer is not in the snapshot; its start is its balance now on Stellar
    minus its changes."""
    zero = json.loads((REPO / "docs/ledger/zero-day.json").read_text())["usdc"]
    steps = json.loads((REPO / "docs/ledger/steps.json").read_text())["steps"]
    rows = []
    for pre, plain in ACCOUNTS:
        accts, change = set(), 0.0
        for st in steps:
            for c in st.get("changes", []):
                if c["name"].startswith(pre):
                    accts.add(c["account"]); change += float(c["change"])
        names = json.loads((REPO / "docs/ledger/steps.json").read_text())["names"]
        accts |= {a for a, n in names.items() if n.startswith(pre)}
        if pre in EXTERNAL:
            start = None
        elif pre == "Customer":
            now = sum(horizon_usdc(a) or 0.0 for a in accts if a.startswith("G"))
            start = now - change
        else:
            start = sum(float(zero.get(a, "0")) for a in accts)
        if (start or 0) == 0 and abs(change) < 0.005 and pre not in ALWAYS:
            continue
        rows.append({"name": plain, "start": start, "end": None if start is None else start + change, "change": change})
    return rows


def usd(v: float | None, sign: bool = False) -> str:
    if v is None:
        return "–"
    t = f"${abs(v):,.2f}"
    return (("+" if v > 0 else "−" if v < 0 else "") + t) if sign else ("−" + t if v < -0.004 else t)


def resolve(x, f: dict):
    if isinstance(x, str):
        return x.format_map(f) if "{" in x else x
    if isinstance(x, list):
        return [resolve(i, f) for i in x]
    if isinstance(x, dict):
        return {k: resolve(v, f) for k, v in x.items()}
    return x


FACTS = facts()
if any(sc["visual"].get("kind") == "accounts" for sc in SPEC["scenes"]):
    BALANCES = balances()
    spent = -next((r["change"] for r in BALANCES if r["name"] == "Customer"), 0.0)
    FACTS["cust_spent"] = f"${spent:,.0f}" if abs(spent - round(spent)) < 0.005 else f"${spent:,.2f}"
SPEC = resolve(SPEC, FACTS)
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
    "Machine wallet": ("#dcebf8", "#101d2d"),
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
h1 { font-size: 76px; margin: 0 0 50px; color: #101d2d; }
.note { margin-top: auto; font-size: 36px; color: #4a5a6c; }
.brand { position: absolute; right: 60px; bottom: 40px; font-size: 26px; color: #7a8796; letter-spacing: .1em; }
.chip { display: inline-block; border-radius: 40px; padding: 8px 30px; font-weight: bold; white-space: nowrap; }
table { border-collapse: collapse; font-size: 46px; }
td { padding: 16px 28px 16px 0; white-space: nowrap; }
.num { text-align: right; font-weight: bold; font-variant-numeric: tabular-nums; }
.pos { color: #1d6b37; } .neg { color: #a1261b; }
ul { font-size: 48px; line-height: 1.35; margin: 0; padding-left: 50px; }
li { margin-bottom: 26px; }
.bar { height: 34px; background: #2dd4bf; border-radius: 17px; }
.bar.s { background: #b8c7d6; }
table.accounts { font-size: 38px; }
table.accounts th { font-size: 30px; color: #4a5a6c; text-align: left; padding: 0 28px 10px 0; border-bottom: 3px solid #2dd4bf; }
table.accounts th.num { text-align: right; }
table.accounts td { padding: 9px 40px 9px 0; border-bottom: 1px solid #d5dde6; }
.cast { display: grid; grid-template-columns: repeat(3, 1fr); gap: 36px; }
.card { background: #fff; border-radius: 26px; padding: 34px; box-shadow: 0 6px 24px rgba(16,29,45,.12); font-size: 34px; }
.card b { display: block; font-size: 46px; color: #101d2d; margin-bottom: 10px; }
.flow { margin-top: 50px; display: flex; align-items: center; gap: 24px; font-size: 38px; }
.flow .st { background: #101d2d; color: #fff; border-radius: 22px; padding: 22px 30px; font-weight: bold; }
.flow .ar { font-size: 56px; color: #7a8796; }
.title { justify-content: center; align-items: center; text-align: center; background: #fff; border-bottom: 18px solid #2dd4bf; }
.title img { width: 1300px; margin-bottom: 50px; }
.title p { font-size: 46px; color: #101d2d; margin: 0 0 14px; }
.title p.url { font-size: 40px; color: #0f766e; font-weight: bold; }
"""


def slide_html(v: dict) -> str:
    k = v["kind"]
    if k == "title":
        inner = (f'<div class="frame title"><img src="file://{LOGO}" alt="{html.escape(v["title"])}">'
                 + "".join(f'<p class="{"url" if "." in s and " " not in s else ""}">{html.escape(s)}</p>' for s in v["sub"].split(" · "))
                 + "</div>")
        return f"<!doctype html><html><head><meta charset='utf-8'><style>{STYLE}</style></head><body>{inner}</body></html>"
    if k == "actors":
        inner = """<h1>The cast</h1><div class="cast">
<div class="card"><b>Card A · Türkiye</b>The machine's brain: counts sales and stock, signs orders and deliveries with its security chip</div>
<div class="card"><b>Card B · Vietnam</b>Coffee supplier's box: shows orders, signs “I accept” with its own chip</div>
<div class="card"><b>Card C · Türkiye</b>Supplier of cups, milk, water and cleaning (not connected today)</div></div>
<div class="flow"><span class="st">Cards</span><span class="ar">→</span><span class="st">LoRa radio</span><span class="ar">→</span>
<span class="st">Gateway</span><span class="ar">→</span><span class="st">Server</span><span class="ar">→</span><span class="st">Stellar blockchain</span></div>"""
    elif k == "accounts":  # every account's balance at the zero day (show: start) or with the end and the change (show: end)
        end = v.get("show") == "end"
        head = "<tr><th></th><th class='num'>Start</th>" + ("<th class='num'>End</th><th class='num'>Change</th>" if end else "") + "</tr>"
        rows = ""
        for r in BALANCES:
            cls = "pos" if r["change"] > 0.004 else "neg" if r["change"] < -0.004 else ""
            rows += (f"<tr><td>{html.escape(r['name'])}</td><td class='num'>{usd(r['start'])}</td>"
                     + (f"<td class='num'>{usd(r['end'])}</td><td class='num {cls}'>{usd(r['change'], True)}</td>" if end else "") + "</tr>")
        inner = f"<h1>{html.escape(v['title'])}</h1><table class='accounts'>{head}{rows}</table>"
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


CARTOON_STYLE = """
* { box-sizing: border-box; }
body { margin: 0; width: 1920px; height: 1080px; overflow: hidden; font-family: "DejaVu Sans", Arial, sans-serif; color: #1d2430;
  background: linear-gradient(180deg, #dff1ff 0%, #f4faff 62%, #e9dcc6 62%, #e3d2b6 100%); }
.title { position: absolute; left: 90px; top: 60px; font-size: 64px; font-weight: bold; color: #101d2d; }
.who { position: absolute; }
.who img { display: block; width: 100%; height: 100%; }
.name { position: absolute; transform: translateX(-50%); background: #101d2d; color: #fff; font-size: 30px; font-weight: bold;
  padding: 8px 20px; border-radius: 24px; white-space: nowrap; }
.say { position: absolute; background: #fff; border: 4px solid #2b2b2b; border-radius: 30px; padding: 22px 30px; font-size: 40px;
  font-weight: bold; max-width: 620px; line-height: 1.25; box-shadow: 0 6px 0 rgba(0,0,0,.08); }
.say::after { content: ""; position: absolute; bottom: -26px; left: 60px; border: 13px solid transparent; border-top: 22px solid #2b2b2b; }
.say.r::after { left: auto; right: 60px; }
.note { position: absolute; background: #fffdf5; border: 4px solid #2b2b2b; border-radius: 14px; padding: 20px 28px; font-size: 36px;
  line-height: 1.35; transform: rotate(-2deg); box-shadow: 6px 8px 0 rgba(0,0,0,.08); }
.note b { display: block; font-size: 40px; margin-bottom: 6px; }
.coin { position: absolute; width: 90px; height: 90px; border-radius: 50%; background: #ffd34d; border: 5px solid #2b2b2b; display: grid;
  place-items: center; font-size: 40px; font-weight: bold; transform: translate(-50%, -50%); }
.tag { position: absolute; transform: translate(-50%, -50%); background: #fff; border: 3px solid #2b2b2b; border-radius: 18px; padding: 6px 16px;
  font-size: 30px; font-weight: bold; white-space: nowrap; }
.tile { position: absolute; background: #fff; border: 4px solid #2b2b2b; border-radius: 28px; text-align: center; padding: 30px 20px; }
.tile .big { font-size: 150px; font-weight: bold; color: #101d2d; line-height: 1; }
.tile .small { font-size: 38px; margin-top: 14px; }
.check { position: absolute; font-size: 44px; font-weight: bold; background: #fff; border: 4px solid #2b2b2b; border-radius: 22px; padding: 18px 28px; }
.check::before { content: "✔ "; color: #1a7f37; }
.shares { position: absolute; background: #fff; border: 4px solid #2b2b2b; border-radius: 24px; overflow: hidden; font-size: 34px;
  box-shadow: 0 6px 0 rgba(0,0,0,.08); }
.shares .head { background: #101d2d; color: #fff; font-weight: bold; padding: 14px 24px; font-size: 32px; }
.shares .r { display: flex; justify-content: space-between; gap: 24px; padding: 10px 24px; border-top: 2px solid #e3e8ee; }
.shares .r:first-of-type { background: #d5f7f1; font-weight: bold; }
.shares .r b { font-variant-numeric: tabular-nums; }
"""


def cartoon_html(v: dict) -> str:
    """A cartoon scene: characters from docs/explainer/characters, speech bubbles, arrows, coins, notes and tiles.
    Positions are pixels on the 1920x1080 frame: a character stands with its feet at (x, y), h pixels tall."""
    e = html.escape
    parts = []
    if v.get("title"):
        parts.append(f'<div class="title">{e(v["title"])}</div>')
    svg = []
    for a in v.get("arrows", []):
        (x1, y1), (x2, y2) = a["from"], a["to"]
        c, w = a.get("color", "#2b2b2b"), a.get("width", 8)
        mx, my = (x1 + x2) / 2, min(y1, y2) - a.get("bend", 80)
        svg.append(f'<path d="M{x1} {y1} Q{mx} {my} {x2} {y2}" fill="none" stroke="{c}" stroke-width="{w}" stroke-linecap="round" '
                   f'stroke-dasharray="{a.get("dash", "none")}" marker-end="url(#head)"/>')
        if a.get("text"):
            parts.append(f'<div class="tag" style="left:{mx}px;top:{(my + (y1 + y2) / 2) / 2}px">{e(a["text"])}</div>')
    for w in v.get("waves", []):
        x, y = w
        # radio waves: three arcs opening to the right of (x, y)
        svg += [f'<path d="M{x} {y - 45 * i} A{45 * i} {45 * i} 0 0 1 {x} {y + 45 * i}" fill="none" stroke="#2dd4bf" stroke-width="7" '
                f'stroke-linecap="round" opacity="{1 - 0.25 * (i - 1)}"/>' for i in (1, 2, 3)]
    for c in v.get("cast", []):
        hgt = c.get("h", 460)
        wid = hgt * 0.8
        x, y = c["x"], c.get("y", 930)
        flip = ' style="transform:scaleX(-1)"' if c.get("flip") else ""
        parts.append(f'<div class="who" style="left:{x - wid / 2}px;top:{y - hgt}px;width:{wid}px;height:{hgt}px"><img src="file://{CHARS}/{c["c"]}.svg"{flip}></div>')
        if c.get("label"):
            parts.append(f'<div class="name" style="left:{x}px;top:{y + 14}px">{e(c["label"])}</div>')
        if c.get("say"):
            right = c.get("bubble", "right") == "left"
            bx = x - 560 if right else x - 60
            parts.append(f'<div class="say{" r" if right else ""}" style="left:{bx}px;bottom:{1080 - (y - hgt) + 40}px">{e(c["say"])}</div>')
    for n in v.get("notes", []):
        lines = "".join(f"<div>{e(t)}</div>" for t in n.get("lines", []))
        parts.append(f'<div class="note" style="left:{n["x"]}px;top:{n["y"]}px;width:{n.get("w", 520)}px"><b>{e(n["title"])}</b>{lines}</div>')
    for c in v.get("coins", []):
        parts.append(f'<div class="coin" style="left:{c[0]}px;top:{c[1]}px">$</div>')
    for t in v.get("tags", []):
        parts.append(f'<div class="tag" style="left:{t["x"]}px;top:{t["y"]}px">{e(t["text"])}</div>')
    for t in v.get("shares", []):  # a table of who gets how much: {x, y, w, title, rows: [[who, amount], ...]}
        rows = "".join(f'<div class="r"><span>{e(a)}</span><b>{e(b)}</b></div>' for a, b in t["rows"])
        parts.append(f'<div class="shares" style="left:{t["x"]}px;top:{t["y"]}px;width:{t.get("w", 520)}px"><div class="head">{e(t["title"])}</div>{rows}</div>')
    for t in v.get("tiles", []):
        parts.append(f'<div class="tile" style="left:{t["x"]}px;top:{t.get("y", 260)}px;width:{t.get("w", 500)}px">'
                     f'<div class="big">{e(str(t["big"]))}</div><div class="small">{e(t["small"])}</div></div>')
    for c in v.get("checks", []):
        parts.append(f'<div class="check" style="left:{c["x"]}px;top:{c["y"]}px">{e(c["text"])}</div>')
    over = ('<svg width="1920" height="1080" style="position:absolute;inset:0"><defs><marker id="head" viewBox="0 0 10 10" refX="6" refY="5" '
            'markerWidth="4" markerHeight="4" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" fill="#2b2b2b"/></marker></defs>'
            + "".join(svg) + "</svg>")
    return (f"<!doctype html><html><head><meta charset='utf-8'><style>{CARTOON_STYLE}</style></head><body>{over}"
            + "".join(parts) + f'<img src="file://{LOGO}" alt="SteBriTra" style="position:absolute;right:50px;top:36px;width:240px;border-radius:12px"></body></html>')


def chrome_shot(url: str, png: Path, wait_ms: int = 0) -> None:
    args = [CHROME, "--headless", "--no-sandbox", "--disable-gpu", "--hide-scrollbars", "--allow-file-access-from-files",
            "--window-size=1920,1080", f"--screenshot={png}"]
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
        elif v["type"] == "cartoon":
            h = d / f"{s['id']}.html"
            h.write_text(cartoon_html(v))
            chrome_shot(f"file://{h}", png)
        elif v["type"] == "map":
            # the live market page in film mode: the map alone, short labels open
            chrome_shot(f"{SITE}/map/?full#{v['view']}", png, 9000)
        elif v["type"] == "shot":
            if not v["tx"]:
                print(f"{s['id']}: skipped, no transaction yet (no sales since the zero day)", flush=True)
                continue
            marker = d / f"{s['id']}.tx"
            if not png.exists() or not marker.exists() or marker.read_text() != v["tx"]:
                chrome_shot(EXPLORER + v["tx"], png, 15000)
                marker.write_text(v["tx"])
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
    # chunks that do not match are made again. voice-scenes/ holds whole-scene takes (the chunked takes are in voice-kokoro/).
    py, vdir = f"{REMOTE}/venv/bin/python", f"{REMOTE}/voice-scenes"
    for round_ in range(1, 5):
        remote(f"{py} {REMOTE}/narrate.py {REMOTE}/lines.json {vdir}")
        if remote(f"{py} {REMOTE}/verify.py {vdir}", ok=(0, 3)) == 0:
            break
        print(f"round {round_}: some chunks did not match their text, making them again", flush=True)
    else:
        sys.exit("narration still has chunks that do not match their text (see voice-scenes/verify.json)")
    remote(f"{py} {REMOTE}/narrate.py {REMOTE}/lines.json {vdir}")  # join
    download("voice-scenes/", OUT / "voice")
    print(f"voice: {len(list((OUT / 'voice').glob('*.wav')))} scenes", flush=True)


def cmd_render() -> None:
    check_stop()
    missing = [s["id"] for s in SPEC["scenes"] if not (OUT / "voice" / f"{s['id']}.wav").exists()]
    if missing:
        sys.exit(f"narration missing for {missing}: run voice first")
    no_frame = [s["id"] for s in SPEC["scenes"] if s["visual"]["type"] != "still" and not (OUT / "frames" / f"{s['id']}.png").exists()]
    if no_frame:
        sys.exit(f"pictures missing for {no_frame}: run frames first")
    resolved = OUT / "spec" / "scenes.json"  # placeholders ({cups}, …) filled in, as narrated
    resolved.parent.mkdir(parents=True, exist_ok=True)
    resolved.write_text(json.dumps(SPEC, indent=1, ensure_ascii=False))
    upload(ROOT / "render.py", resolved)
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
        f"{SPEC['note']} Language: English. Format: 1920x1080, narration (Kokoro text-to-speech, voice af_heart),",
        "hand-drawn cartoon characters (`docs/explainer/characters`), the live market map and a real stellar.expert screenshot.",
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
            pic = f"Real screenshot: stellar.expert, transaction `{v['tx'][:8]}…`" if v["tx"] else "Real screenshot: stellar.expert (a transaction of the day)"
            onscreen = v.get("caption", "")
        elif v["type"] == "map":
            pic = f"Live market map (stebritra.com/map/, {v['view']} view)"
            onscreen = v.get("caption", "")
        elif v["type"] == "cartoon":
            pic = "Cartoon: " + ", ".join(c.get("label") or c["c"] for c in v.get("cast", []))
            bits = [v.get("title", "")] + [f"“{c['say']}”" for c in v.get("cast", []) if c.get("say")]
            bits += [n["title"] for n in v.get("notes", [])] + [c["text"] for c in v.get("checks", [])]
            bits += [f"{t['big']} {t['small']}" for t in v.get("tiles", [])]
            bits += [t["title"] + ": " + ", ".join(f"{a} {b}" for a, b in t["rows"]) for t in v.get("shares", [])] + [v.get("caption", "")]
            onscreen = " · ".join(b for b in bits if b)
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
            elif v["kind"] == "accounts":
                end = v.get("show") == "end"
                parts += [f"{r['name']} {usd(r['start'])}" + (f" → {usd(r['end'])} ({usd(r['change'], True)})" if end else "") for r in BALANCES]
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
