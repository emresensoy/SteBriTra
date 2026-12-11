# se05x-nano

Host library for the NXP SE050 secure element, used by `components/secure-element`.

- Source: NXP Plug and Trust nano package, https://github.com/NXPPlugNTrust/nano-package,
  commit `26d55b43225bc84de364057660cba676fa69f6e4` (2026-07-10). License: Apache-2.0 (`LICENSE.txt`).
- Copied unchanged: `lib/apdu/` (APDU layer and T=1 over I2C glue; only `se05x_scp03.h` from `scp03/`,
  because `se05x_tlv.c` includes it) and `lib/t1oi2c/`.
- Written for this project: `port/` (ESP-IDF I2C, sleep, logging and mutex), based on the upstream
  Linux port. `sm_i2c.h` and `sm_timer.h` are the upstream headers.
- Built with a plain session (no Platform SCP03, no EC key session). See the root README for what this
  means for security.
