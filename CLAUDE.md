# SteBriTra — rules for Claude sessions

Hackathon: Build Your Bridge (Stellar Passport, not DoraHacks). Deadline 2026-12-21 05:59 Europe/Istanbul. Submission notes: `docs/build-your-bridge.md`; `docs/dorahack.md` is a separate DoraHacks BUIDL text.
`ARCHITECTURE.md` is the binding specification. Read it before changing structure, formats or flows.

## Language
- Talk to Emre in Turkish; technical terms stay English.
- Code, comments, commit messages, README and docs are English.
- Answer first, short. State assumptions at the top ("Varsayımlar:") in 1-3 lines.

## Secrets
- The repository is public. Never commit secrets. The pre-commit hook `tools/check-secrets.py` blocks staged secret values;
  install it in a fresh clone: `ln -sf ../../tools/check-secrets.py .git/hooks/pre-commit`.
- Server secrets live in `/root/secrets/stebritra/server.env` (600). `server/.env` is a symlink to it.
- Never print secret values in output, logs, commits, README or chat.
- Sandbox / testnet only. Never send requests to Gaian or Fystack production.

## Needs Emre's approval first
- Rewriting git history, deleting files.
- Moving money (except contract deploys and testnet funding through friendbot).
- Creating accounts, wallets, users, applications or webhooks on external services (Fystack, TTN, Gaian, GitHub).
- Flashing or monitoring a board: ask for the serial port first.

## Honesty
- Never present a simulated part as real. `ARCHITECTURE.md` section 10 goes into the README.
- If an integration fails, switch to the fallback and say so. No silent mocks.

## GitHub
- Repo `emresensoy/SteBriTra`. Commit author (repo-local): `Emre Şensoy <emresensoy@gmail.com>`.
- For gh commands use the `emresensoy` account: `GH_TOKEN=$(gh auth token --user emresensoy) gh ...`.

## Build commands
Node.js 24 is in `/opt/node-24/bin` (system node is 20, EOL; do not change the system default):
`export PATH=/opt/node-24/bin:$PATH`.
- Contracts: `cd contracts && cargo test && stellar contract build`
- Testnet setup: `cd tools/setup-testnet && npm start && npm run deploy`
- Server: `cd server && npm test`. On this host it runs as the systemd service `stebritra-server` on 127.0.0.1:8790
  behind nginx at https://stebritra.com (see `deploy/README.md`). After a server or web change: `systemctl restart stebritra-server`
  (web files are served from disk, no restart needed for them). Do not also run `npm start` on 8790. DB: `/var/lib/stebritra-server/stebritra.db`.
- Simulator: `cd tools/simulate && npm test && npm run sim -- demo`
- Firmware: `cd firmware && idf.py build`
