#!/usr/bin/env bash
# Zero day: puts the demo back to its starting point and takes a new ledger baseline.
#
#   sudo server/scripts/zero-day.sh ["note for the baseline"]
#
# 1. Stops the server, backs up its database and clears orders, order events, confirmations, paid sales,
#    sale splits, sales and payouts (ids start at 1 again). The gateway registry stays. Payments before this
#    ledger are not counted as sales (settings.payments_from_ledger).
# 2. Starts the server; snapshots the env file and the database next to the originals.
# 3. Writes a new docs/ledger/zero-day.json from the live USDC balances (the old one is kept as
#    zero-day-N.json) and rebuilds docs/ledger/money-flow.{html,pdf} with 0 steps.
#
# The cards are reset by hand (firmware console): Card A `stock-reset`, Card B `reboot` (its orders live in
# RAM). Money is not moved: top-ups to the machine wallet must be recorded with `record_deposit` before.
# Linux host only (systemd service stebritra-server); see deploy/README.md.
set -euo pipefail

DB=${DB_FILE:-/var/lib/stebritra-server/stebritra.db}
ENV_FILE=${ENV_FILE:-/root/secrets/stebritra/server.env}
SERVICE=stebritra-server
HERE=$(cd "$(dirname "$0")" && pwd)
STAMP=$(date -u +%Y%m%d-%H%M%S)
export PATH=/opt/node-24/bin:$PATH

open=$(sqlite3 "$DB" "SELECT count(*) FROM orders WHERE state NOT IN ('released', 'paid_out', 'payout_failed', 'rejected', 'expired')")
if [ "$open" != "0" ] && [ "${FORCE:-}" != "1" ]; then
  echo "zero-day: $open order(s) still open (escrow not finished). Finish them first or run with FORCE=1." >&2
  exit 1
fi

systemctl stop "$SERVICE"
sqlite3 "$DB" ".backup $DB.bak-$STAMP-before-zero-day"
sqlite3 "$DB" "BEGIN;
  DELETE FROM order_events; DELETE FROM confirmations; DELETE FROM payouts; DELETE FROM sale_splits;
  DELETE FROM paid_sales; DELETE FROM sales; DELETE FROM orders;
  DELETE FROM sqlite_sequence WHERE name IN ('orders','order_events','confirmations','payouts','sales','paid_sales','sale_splits');
  COMMIT;"
# Payments before now are not sales of the new period (the payment watcher looks back an hour after the restart).
rpc=$(grep -E '^SOROBAN_RPC_URL=' "$ENV_FILE" | cut -d= -f2- || true)
latest=$(curl -s -X POST "${rpc:-https://soroban-testnet.stellar.org}" -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"getLatestLedger"}' | sed -E 's/.*"sequence":([0-9]+).*/\1/')
case "$latest" in ''|*[!0-9]*) echo "zero-day: could not read the latest ledger; server not started" >&2; exit 1 ;; esac
sqlite3 "$DB" "CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  INSERT OR REPLACE INTO settings (key, value) VALUES ('payments_from_ledger', '$latest');"
echo "zero-day: payments from ledger $latest on count as sales"
systemctl start "$SERVICE"

sqlite3 "$DB" ".backup $DB.zero-day-$STAMP"
cp -p "$ENV_FILE" "$ENV_FILE.zero-day-$STAMP"
owner=$(stat -c %u:%g "$DB")
chown "$owner" "$DB.bak-$STAMP-before-zero-day" "$DB.zero-day-$STAMP"
chmod 600 "$DB.bak-$STAMP-before-zero-day" "$DB.zero-day-$STAMP"

cd "$HERE/.."
ZERO_DAY_NOTE="${1:-Server database cleared, cards reset; balances as on Stellar testnet at this moment.}" \
  ENV_FILE="$ENV_FILE" DB_FILE="$DB" npx tsx scripts/ledger-report.ts --zero-day --pdf

echo "zero-day: done. Now reset the cards (Card A: stock-reset, Card B: reboot) and commit docs/ledger."
