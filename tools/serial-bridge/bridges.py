#!/usr/bin/env python3
"""All serial bridges and their SSH tunnel in one command (one terminal instead of one per bridge and tunnel).

Runs on the PC the cards are plugged into:

    pip install pyserial
    python bridges.py                                  # COM6 -> 4810/4811 (Card A), COM7 -> 4820/4821 (Card B)
    python bridges.py COM6:4810 COM7:4820 COM8:4830    # other ports
    python bridges.py --server root@stebritra.com --key %USERPROFILE%\\.ssh\\stebritra_bridge

Starts one bridge.py per card and one SSH reverse tunnel that carries all their ports. If a bridge or the tunnel
stops (sleep, network change, server restart), it is started again after 5 s. Ctrl+C stops everything.

The tunnel should use an SSH key, not a password: a password would be asked again on every reconnect. The key is
added on the server with "restrict,port-forwarding,permitlisten=..." so it can only open these ports.
"""
import argparse
import os
import subprocess
import sys
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
stop = threading.Event()


def log(name, msg):
    print(f"{time.strftime('%H:%M:%S')} [{name}] {msg}", flush=True)


def keep_running(name, args):
    """Runs args, prefixes its output with name, restarts it 5 s after it ends."""
    while not stop.is_set():
        log(name, "start")
        try:
            p = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1)
        except OSError as e:
            log(name, f"cannot start: {e}")
            stop.wait(5)
            continue
        for line in p.stdout:
            line = line.rstrip()
            if line:
                print(f"[{name}] {line}", flush=True)
        p.wait()
        if not stop.is_set():
            log(name, f"stopped (exit {p.returncode}), again in 5 s")
            stop.wait(5)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("cards", nargs="*", default=["COM6:4810", "COM7:4820"], help="COMx:DATA_PORT (control port = data port + 1)")
    ap.add_argument("--server", default="root@stebritra.com")
    ap.add_argument("--key", default=os.path.join(os.path.expanduser("~"), ".ssh", "stebritra_bridge"))
    a = ap.parse_args()

    forwards = []
    for c in a.cards:
        com, port = c.split(":")
        port = int(port)
        threading.Thread(
            target=keep_running, args=(f"{com} {port}", [sys.executable, "-u", os.path.join(HERE, "bridge.py"), com, str(port)]), daemon=True
        ).start()
        for p in (port, port + 1):
            forwards += ["-R", f"{p}:127.0.0.1:{p}"]

    ssh = ["ssh", "-N", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3", "-o", "ExitOnForwardFailure=yes"]
    if os.path.exists(a.key):
        ssh += ["-i", a.key, "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=accept-new"]  # first run on a new PC: no prompt
    else:
        log("tunnel", f"no key at {a.key}: SSH will ask for the password on every (re)connect")
    threading.Thread(target=keep_running, args=("tunnel", ssh + forwards + [a.server]), daemon=True).start()

    try:
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        stop.set()
        log("all", "stopping")


if __name__ == "__main__":
    main()
