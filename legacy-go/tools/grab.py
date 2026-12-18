#!/usr/bin/env python3
"""在伪终端里跑 GHSpeed，按指定按键序列抓取每一帧的原始 ANSI 输出。

用法：
    python3 tools/grab.py                    # 只抓主页
    python3 tools/grab.py down enter         # 下移一次再回车，抓核对页
    python3 tools/grab.py enter --wait 6     # 回车后等 6 秒再抓（看加速中）

产出写到 /tmp/f_<末帧>.txt，再用 tools/render.py 转成 PNG。
"""
import os
import pty
import select
import sys
import time

BIN = os.environ.get("GH_BIN", "/tmp/gh")
KEYMAP = {
    "down": b"\x1b[B",
    "up": b"\x1b[A",
    "enter": b"\r",
    "q": b"q",
    "1": b"1",
    "2": b"2",
    "3": b"3",
}


def drain(fd, quiet=0.3, hard=5.0):
    """读到安静为止，最多等 hard 秒。"""
    buf = b""
    end = time.time() + hard
    while time.time() < end:
        r, _, _ = select.select([fd], [], [], quiet)
        if not r:
            break
        try:
            d = os.read(fd, 200000)
        except OSError:
            break
        if not d:
            break
        buf += d
    return buf


def grab(keys, wait=0.5, start_delay=0.9):
    pid, fd = pty.fork()
    if pid == 0:
        os.environ["TERM"] = "xterm-256color"
        os.execv(BIN, [BIN])
    time.sleep(start_delay)
    total = drain(fd)
    for k in keys:
        os.write(fd, KEYMAP.get(k, k.encode()))
        time.sleep(wait)
        total += drain(fd)
    try:
        os.write(fd, b"q")
    except OSError:
        pass
    time.sleep(0.2)
    try:
        os.close(fd)
    except OSError:
        pass
    return total


def last_frame(buf):
    i = buf.rfind(b"\x1b[H")
    return buf[i:] if i >= 0 else buf


if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    wait = 0.5
    if "--wait" in sys.argv:
        wait = float(sys.argv[sys.argv.index("--wait") + 1])
        args = [a for a in args if a != str(wait)]

    raw = grab(args, wait=wait)
    frame = last_frame(raw)
    name = os.environ.get("GH_OUT", "/tmp/f_grab.txt")
    open(name, "wb").write(frame)
    print("wrote", name, len(frame), "bytes")
