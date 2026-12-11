#!/usr/bin/env python3
"""Serial bridge for remote flashing and console access to an ESP32-S3 with native USB (USB Serial/JTAG).

Runs on the PC the card is plugged into. Two TCP ports on 127.0.0.1 (reach them through an SSH tunnel):

  DATA_PORT  (default 4810)  raw serial bytes, both directions. esptool: --port socket://localhost:4810
  CTRL_PORT  (default 4811)  one text command per connection: "bootloader", "reset" or "status".

The COM port disappears for a moment whenever the chip resets (USB re-enumeration). The bridge reopens
it automatically, so no button presses are needed. The reset sequences are the ones esptool uses for
USB Serial/JTAG when the port is local.

    pip install pyserial
    python bridge.py COM6
    ssh -N -R 4810:127.0.0.1:4810 -R 4811:127.0.0.1:4811 user@server
"""
import socket
import sys
import threading
import time

import serial

PORT_NAME = sys.argv[1] if len(sys.argv) > 1 else "COM6"
DATA_PORT = int(sys.argv[2]) if len(sys.argv) > 2 else 4810
CTRL_PORT = DATA_PORT + 1

lock = threading.Lock()
ser = None          # current serial.Serial or None
client = None       # current data socket or None


def log(msg):
    print(time.strftime("%H:%M:%S"), msg, flush=True)


def open_port():
    global ser
    while True:
        try:
            # DTR / RTS released before opening: on this chip DTR drives GPIO0 and RTS the reset, and
            # pyserial would assert both on open (the chip would then boot into download mode).
            s = serial.Serial()
            s.port, s.baudrate, s.timeout = PORT_NAME, 115200, 0.05
            s.dtr, s.rts = False, False
            s.open()
            with lock:
                ser = s
            log(f"{PORT_NAME} open")
            return
        except (serial.SerialException, OSError):
            time.sleep(0.3)


def close_port():
    global ser
    with lock:
        s, ser = ser, None
    if s:
        try:
            s.close()
        except Exception:
            pass


def serial_reader():
    while True:
        if ser is None:
            open_port()
        try:
            data = ser.read(4096)
        except (serial.SerialException, OSError, AttributeError, TypeError):
            log(f"{PORT_NAME} lost; reopening")
            close_port()
            continue
        if data and client:
            try:
                client.sendall(data)
            except OSError:
                pass


def write_serial(data):
    for _ in range(50):  # up to ~5 s while the port comes back after a reset
        with lock:
            s = ser
        if s:
            try:
                s.write(data)
                return
            except (serial.SerialException, OSError):
                close_port()
        time.sleep(0.1)


def data_server():
    global client
    srv = socket.socket()
    srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind(("127.0.0.1", DATA_PORT))
    srv.listen(1)
    log(f"data port {DATA_PORT}")
    while True:
        conn, _ = srv.accept()
        if client:
            try:
                client.close()
            except OSError:
                pass
        client = conn
        log("data client connected")
        try:
            while True:
                data = conn.recv(4096)
                if not data:
                    break
                write_serial(data)
        except OSError:
            pass
        if client is conn:
            client = None
        log("data client disconnected")


def run_sequence(steps):
    """steps: ("rts" | "dtr", bool) or ("sleep", seconds). Same order as esptool."""
    with lock:
        s = ser
    if not s:
        return False
    try:
        for op, v in steps:
            if op == "sleep":
                time.sleep(v)
            elif op == "dtr":
                s.dtr = v
            else:
                s.rts = v
                s.dtr = s.dtr  # Windows propagates DTR only when RTS is set (esptool does the same)
    except (serial.SerialException, OSError):
        pass  # the port vanishes during the reset; that is expected
    return True


# esptool 4.x USBJTAGSerialReset (into the ROM download mode) and HardReset(uses_usb=True).
BOOTLOADER = [("rts", False), ("dtr", False), ("sleep", 0.1),
              ("dtr", True), ("rts", False), ("sleep", 0.1),
              ("rts", True), ("dtr", False), ("rts", True), ("sleep", 0.1),
              ("dtr", False), ("rts", False)]
HARD_RESET = [("rts", True), ("sleep", 0.2), ("rts", False), ("sleep", 0.2)]


def ctrl_server():
    srv = socket.socket()
    srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind(("127.0.0.1", CTRL_PORT))
    srv.listen(1)
    log(f"control port {CTRL_PORT}")
    while True:
        conn, _ = srv.accept()
        try:
            cmd = conn.recv(100).decode(errors="replace").strip()
            if cmd == "bootloader":
                ok = run_sequence(BOOTLOADER)
            elif cmd == "reset":
                ok = run_sequence(HARD_RESET)
            elif cmd == "status":
                ok = ser is not None
            else:
                conn.sendall(b"unknown command\n")
                continue
            log(f"control: {cmd} -> {'ok' if ok else 'port not open'}")
            conn.sendall(b"ok\n" if ok else b"port not open\n")
        except OSError:
            pass
        finally:
            conn.close()


if __name__ == "__main__":
    threading.Thread(target=serial_reader, daemon=True).start()
    threading.Thread(target=ctrl_server, daemon=True).start()
    try:
        data_server()
    except KeyboardInterrupt:
        pass
