# Ledger report

`money-flow.pdf` explains, step by step, every USDC movement since the starting point in `zero-day.json`: one step
per Stellar transaction (customer payment, escrow, delivery confirmation, release and split, payout), with the
balance of each account before and after, and a final check against the balances on Stellar testnet.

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
