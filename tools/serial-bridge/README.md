# serial-bridge

Remote flashing and serial console for a card plugged into another PC (ESP32-S3 native USB).
Runs on that PC; the server reaches it through an SSH reverse tunnel. See the header of `bridge.py`.

```powershell
pip install pyserial
python bridge.py COM6
ssh -N -R 4810:127.0.0.1:4810 -R 4811:127.0.0.1:4811 root@<server>
```

On the server:

```sh
echo bootloader | nc -q1 localhost 4811          # into download mode, no buttons
python -m esptool --chip esp32s3 -p socket://localhost:4810 --before no_reset --after no_reset write_flash @flash_args
echo reset | nc -q1 localhost 4811               # start the application
```
