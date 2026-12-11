# Ledger report

`money-flow.pdf` explains, step by step, every USDC movement since the starting point in `zero-day.json`: one step
per Stellar transaction (customer payment, escrow, delivery confirmation, release and split, payout), with the
balance of each account before and after, and a final check against the balances on Stellar testnet.

A new zero day (everything back to the start, steps and sale numbers from 1 again):
`sudo server/scripts/zero-day.sh "note"` clears the server database (backup kept), takes a new `zero-day.json` from
the live balances (the old one is kept as `zero-day-N.json`) and rebuilds the PDF with 0 steps. Then reset the cards
by hand (Card A `stock-reset`, Card B `reboot`) and commit `docs/ledger`.

`zero-day.json` is the current starting point (zero day 2, after the machine wallet with `split_sale`).
`zero-day-1.json` is the first one, with the replaced wallet; run with `BASELINE=docs/ledger/zero-day-1.json` to see
that period. `manual.json` holds steps done by hand and names of accounts no longer in the env file.

Rebuild it after each demo run (on the server host; it reads the server env file and database):

```sh
cd server
npm run ledger -- --pdf
```

Windows (PowerShell), with the env file and a copy of the database:

```powershell
cd server
$env:DB_FILE="C:\path\stebritra.db"; $env:CHROME="C:\Program Files\Google\Chrome\Application\chrome.exe"
npm run ledger -- --pdf
```

`transactions.json` caches every transaction the report has read, so the report can be rebuilt after the RPC
history window (about 7 days on testnet) has passed. Commit it together with the PDF.
