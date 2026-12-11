# setup-testnet

Creates the SteBriTra testnet accounts, adds a USDC trustline to each and buys test USDC on the testnet DEX (XLM → USDC path payment).
Idempotent: run it again at any time; finished steps are skipped.

Accounts: fee payer, machine owner, platform, fund, three gateway owners, service provider (Card C), payout account.
Secrets and addresses are written to `server/.env` (`<NAME>_SECRET`, `<NAME>_ADDRESS`). Only addresses are printed.
The script refuses to run unless `STELLAR_NETWORK=testnet`.

Requires Node.js 24.

Linux / macOS:

```sh
cd tools/setup-testnet
npm ci
npm start
```

Windows (PowerShell):

```powershell
cd tools\setup-testnet
npm ci
npm start
```

Use another env file with `ENV_FILE=/path/to/.env npm start` (PowerShell: `$env:ENV_FILE="C:\path\.env"; npm start`).
