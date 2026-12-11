# simulate

Machine card simulator, for testing without hardware. It runs the machine role's stock rules (`ARCHITECTURE.md` 6.2), signs order and confirmation messages with a software P-256 key (`SIM_DEVICE_PRIVATE_KEY`, created by `tools/setup-testnet` deploy) and posts TTN-shaped uplinks to the server webhook.

What is simulated: the card, its key (not the SE050), the LoRa radio and the gateway metadata.
What is real: the server, the contracts, Trustless Work, Reflector and Gaian on testnet / sandbox.
Every request carries `x-stebritra-simulated: 1`. The server marks those orders as simulated and sends no downlinks for them.
The simulator stops if the wallet contract holds another key (a real card is provisioned).

```sh
cd tools/simulate
npm ci
npm test                     # stock rules: expected demo sequence
npm run sim -- status
npm run sim -- sale 10       # sale 10 places the coffee order and the cups + milk order
npm run sim -- confirm       # long press: confirm all open orders
npm run sim -- demo          # 20 sales, then confirm
npm run sim -- reset         # full stock, no open orders
```

Options: `--gateway <ttn gateway id>` sets the gateway in the fake `rx_metadata`. `SERVER_URL` overrides the server address.
Windows (PowerShell): the same commands.
