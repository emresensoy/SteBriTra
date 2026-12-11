# serial-bridge

Remote flashing and serial console for a card plugged into another PC (ESP32-S3 native USB).
Runs on that PC; the server reaches it through an SSH reverse tunnel. See the header of `bridge.py`.

```powershell
pip install pyserial
python bridge.py COM6
ssh -N -R 4810:127.0.0.1:4810 -R 4811:127.0.0.1:4811 root@<server>
```

All cards and the tunnel in one terminal (restarts a bridge or the tunnel when it stops):

```powershell
python bridges.py                    # COM6 -> 4810/4811, COM7 -> 4820/4821, tunnel to root@stebritra.com
```

It uses the key `%USERPROFILE%\.ssh\stebritra_bridge` (no passphrase, so reconnects need no typing). Create it once
and send the `.pub` line to the server admin, who adds it to `/root/.ssh/authorized_keys` limited to these ports (no shell, no other port):

```powershell
ssh-keygen -t ed25519 -N "" -f $env:USERPROFILE\.ssh\stebritra_bridge
type $env:USERPROFILE\.ssh\stebritra_bridge.pub
```

```
command="/bin/false",restrict,port-forwarding,permitlisten="4810",permitlisten="4811",permitlisten="4820",permitlisten="4821" ssh-ed25519 AAAA... stebritra-bridge
```

On the server:

```sh
echo bootloader | nc -q1 localhost 4811          # into download mode, no buttons
python -m esptool --chip esp32s3 -p socket://localhost:4810 --before no_reset --after no_reset write_flash @flash_args
echo reset | nc -q1 localhost 4811               # start the application
```
