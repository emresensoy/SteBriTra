#!/usr/bin/env python3
"""Pre-commit check: fails if a secret value from the env files appears in the staged diff.

Only keys that hold secrets are checked (*_SECRET, *_KEY, *_TOKEN, *PASSWORD*, *PRIVATE*).
Values are never printed; only the key name is reported.
Install: ln -sf ../../tools/check-secrets.py .git/hooks/pre-commit
Env files: SECRET_ENV_FILES (colon separated), default server/.env plus the files next to it.
"""
import os
import re
import subprocess
import sys

root = subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True).stdout.strip()
default = os.path.realpath(os.path.join(root, "server", ".env"))
files = os.environ.get("SECRET_ENV_FILES", "").split(":") if os.environ.get("SECRET_ENV_FILES") else []
if not files and os.path.exists(default):
    d = os.path.dirname(default)
    files = [os.path.join(d, f) for f in os.listdir(d) if f.endswith(".env")]

secret_key = re.compile(r"(_SECRET|_KEY|_TOKEN|PASSWORD|PRIVATE)")
values = {}
for f in files:
    try:
        for line in open(f, encoding="utf-8"):
            m = re.match(r"^([A-Z0-9_]+)=(.*)$", line.rstrip("\n"))
            if m and secret_key.search(m.group(1)) and len(m.group(2).strip()) >= 12:
                values[m.group(1)] = m.group(2).strip()
    except OSError:
        pass

diff = subprocess.run(["git", "diff", "--cached", "-U0"], capture_output=True, text=True).stdout
hits = sorted(k for k, v in values.items() if v in diff)
if hits:
    print("check-secrets: staged changes contain the value of: " + ", ".join(hits), file=sys.stderr)
    sys.exit(1)
print(f"check-secrets: ok ({len(values)} secret values checked)")
