#!/usr/bin/env python3
"""量 GHSpeed 从「按下回车」到「出结果」用了多久。

它不去读日志，而是盯着屏幕内容找特征字：
    - 出现「找线路...完成」记下找线路耗时
    - 出现「全部连不上」或「没成功」记下总耗时

用法：python3 tools/bench.py
"""
import os
import pty
import re
import select
import time

BIN = os.environ.get("GH_BIN", "/tmp/gh")
TIMEOUT = 120


def bench():
    pid, fd = pty.fork()
    if pid == 0:
        os.environ["TERM"] = "xterm-256color"
        os.execv(BIN, [BIN])
    time.sleep(0.8)

    def drain(t=0.15):
        b = b""
        while True:
            r, _, _ = select.select([fd], [], [], t)
            if not r:
                break
            try:
                d = os.read(fd, 200000)
            except OSError:
                break
            if not d:
                break
            b += d
        return b

    drain()
    t0 = time.time()
    os.write(fd, b"\r")

    marks = {}
    buf = b""
    while time.time() - t0 < TIMEOUT:
        buf += drain()
        s = re.sub(r"\x1b\[[0-9;]*[a-zA-Z]", "", buf.decode("utf-8", "replace"))
        for key, pat in (("找线路", r"找线路.*完成"), ("全部连不上", "全部连不上"), ("没成功", "没成功")):
            if key not in marks and re.search(pat, s):
                marks[key] = round(time.time() - t0, 2)
        if "没成功" in marks:
            break

    try:
        os.write(fd, b"q")
    except OSError:
        pass
    time.sleep(0.2)
    try:
        os.close(fd)
    except OSError:
        pass
    return marks


if __name__ == "__main__":
    print("marks:", bench())
