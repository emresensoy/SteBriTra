# provision-card

Registers the SE050 public key of Card A in the machine wallet contract (`set_device`).
Runs on the host that holds the server env file (`server/.env`); needs Node.js 24 and the `stellar` CLI.

1. On the card's serial console (see `firmware/README.md`): `pubkey` and `sign-test`.
2. Check (no transaction):

   ```sh
   cd tools/provision-card
   npm run provision -- --pubkey <PUBKEY hex> --sigtest "<SIGTEST message hex> <SIGTEST signature hex>"
   ```

   It checks that the key is a valid P-256 point and that the card's test signature verifies and is low-S,
   then prints the device currently registered in the wallet.
3. Register: the same command with `--yes`. The contract's message counter starts again at 0.
4. On the card's console run `counter <n>` with the value the tool prints (the previous counter). The wallet
   keys orders by order ref only, and the server keys them by device id and ref: refs used by earlier orders
   (for example by the simulator) are taken, and a new order with such a ref is rejected (`OrderExists`) or
   ignored as a duplicate.

After registration the simulator key is no longer accepted (`tools/simulate` refuses to run). To go back
to the simulator, register `SIM_DEVICE_PUBLIC_KEY` the same way (the simulator has no `sign-test`; use
`stellar contract invoke ... set_device` directly).
