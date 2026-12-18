#!/usr/bin/env python3
"""GHSpeed 2.1.0（Go 旧版）同机基准：用 ConPTY 驱动旧版交互界面，按屏幕特征字计时。

用法（需管理员权限，旧版要写 hosts）：
    python bench_legacy.py <输出 json> [屏幕原始日志 txt]

计时口径：
    - ui_ms     进程启动 → 首屏「主页」出现
    - find_ms   按下回车 → 「找线路」完成
    - probe_ms  按下回车 → 「测速度」完成
    - pick_ms   按下回车 → 「挑最快的」完成
    - write_ms  按下回车 → 「写进系统」完成
    - flush_ms  按下回车 → 「刷新缓存」完成
    - total_ms  按下回车 → 「实测」完成（成功）或「没成功」出现（失败）
"""
import hashlib
import json
import os
import re
import socket
import sys
import threading
import time

from winpty import PtyProcess

BIN = os.environ.get("GH_BIN", r"D:\GHSpeed\legacy-go\dist\GHSpeed.exe")
HOSTS = os.path.join(os.environ.get("SystemRoot", r"C:\Windows"), "System32", "drivers", "etc", "hosts")
TIMEOUT = 120.0
ANSI_RE = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]")


def hosts_snapshot():
    try:
        b = open(HOSTS, "rb").read()
        return b, hashlib.md5(b).hexdigest()
    except OSError:
        return b"", ""


def tcp_rtt(ip):
    vals = []
    for _ in range(3):
        t = time.perf_counter()
        try:
            s = socket.create_connection((ip, 443), timeout=1.5)
            s.close()
            vals.append(round((time.perf_counter() - t) * 1000, 1))
        except OSError:
            pass
        time.sleep(0.05)
    if not vals:
        return None
    vals.sort()
    return vals[len(vals) // 2]


def main():
    out_path = sys.argv[1] if len(sys.argv) > 1 else None
    log_path = sys.argv[2] if len(sys.argv) > 2 else None
    hosts_before, md5_before = hosts_snapshot()

    chunks = []
    lock = threading.Lock()
    spawned_at = time.perf_counter()
    proc = PtyProcess.spawn([BIN], cwd=os.path.dirname(BIN), env=dict(os.environ), dimensions=(34, 140))
    stop = threading.Event()

    def reader():
        while not stop.is_set():
            try:
                d = proc.read(8192)
            except (EOFError, OSError):
                break
            if not d:
                time.sleep(0.01)
                continue
            with lock:
                chunks.append((time.perf_counter(), d))

    th = threading.Thread(target=reader, daemon=True)
    th.start()

    def snapshot():
        with lock:
            raw = "".join(c[1] for c in chunks)
        return raw, ANSI_RE.sub("", raw)

    marks = {}
    outcome = None
    fail_reason = ""
    parsed = {}

    # 等首屏
    deadline = spawned_at + 15
    while time.perf_counter() < deadline:
        _, txt = snapshot()
        if "主页" in txt and "GHSpeed" in txt:
            marks["ui_ms"] = round((time.perf_counter() - spawned_at) * 1000, 1)
            break
        time.sleep(0.02)
    time.sleep(0.15)
    _, _ = snapshot()

    t0 = time.perf_counter()
    proc.write("\r")
    sent_at = t0

    def mark(name, pat, text):
        if name not in marks and re.search(pat, text, re.S):
            marks[name] = round((time.perf_counter() - sent_at) * 1000, 1)

    while time.perf_counter() - t0 < TIMEOUT:
        raw, txt = snapshot()
        mark("find", r"找线路\s*完成", txt)
        mark("probe", r"测速度\s*完成", txt)
        mark("pick", r"挑最快的\s*完成", txt)
        mark("write", r"写进系统\s*完成", txt)
        mark("flush", r"刷新缓存\s*完成", txt)
        if "fail_page" not in marks and "没成功" in txt:
            marks["fail_page"] = round((time.perf_counter() - sent_at) * 1000, 1)
            marks["total"] = marks["fail_page"]
            outcome = "failed"
            m = re.search(r"原因\s+([^\r\n]+)", txt)
            if m:
                fail_reason = m.group(1).strip()
            break
        if "verify_done" not in marks and re.search(r"实测\s*完成", txt) and "Enter 看结果" in txt:
            marks["verify_done"] = round((time.perf_counter() - sent_at) * 1000, 1)
            marks["total"] = marks["verify_done"]
            outcome = "success"
            break
        time.sleep(0.015)

    raw, txt = snapshot()
    # 解析旧版展示的文字
    m = re.search(r"测速度\s+完成\s+(\d+)\s*条可用\s*·\s*([\d.]+)\s*秒", txt)
    if m:
        parsed["alive"] = int(m.group(1))
        parsed["probe_report_sec"] = float(m.group(2))
    m = re.search(r"挑最快的\s+完成\s+(\d+)\s*个域名\s*·\s*主站走\s+([0-9.]+)", txt)
    if m:
        parsed["domains"] = int(m.group(1))
        parsed["picked_ip"] = m.group(2)
    m = re.search(r"写进系统\s+完成\s+写入\s+(\d+)\s*条", txt)
    if m:
        parsed["written"] = int(m.group(1))
    m = re.search(r"实测\s+完成\s+下载\s+([\d.]+)\s*MB\s*/\s*([\d.]+)\s*秒\s*/\s*(\d+)\s*KB/s", txt)
    if m:
        parsed["download_mb"] = float(m.group(1))
        parsed["download_sec"] = float(m.group(2))
        parsed["download_kbps"] = int(m.group(3))
    elif "下载测速失败" in txt:
        parsed["download_note"] = "下载测速失败"
    if "先用内置" in txt:
        m = re.search(r"先用内置\s+(\d+)\s*条", txt)
        if m:
            parsed["seed_count"] = int(m.group(1))

    # 读取 hosts 里的 github.com
    hosts_mid, md5_mid = hosts_snapshot()
    mid_txt = hosts_mid.decode("utf-8", "replace")
    m = re.search(r"(?m)^\s*([0-9.]+)\s+github\.com\b", mid_txt)
    if m:
        parsed["hosts_github_ip"] = m.group(1)
        parsed["tcp_rtt_ms"] = tcp_rtt(m.group(1))

    # 关闭旧版进程（让它自己走完退出清理）
    if outcome == "success":
        proc.write("\r")  # 看结果页
        for _ in range(100):
            _, t2 = snapshot()
            if "全部打通" in t2 or "实测结果" in t2:
                break
            time.sleep(0.03)
        time.sleep(0.1)
        proc.write("\r")  # 回主页（旧版此时会用默认浏览器打开 github.com）
        time.sleep(0.7)
        for _ in range(10):
            if not proc.isalive():
                break
            proc.write("q")
            time.sleep(0.25)
    else:
        proc.write("\r")  # 回主页
        time.sleep(0.25)
        for _ in range(10):
            if not proc.isalive():
                break
            proc.write("q")
            time.sleep(0.25)

    if proc.isalive():
        try:
            proc.terminate()
        except Exception:
            pass
    stop.set()

    time.sleep(0.3)
    hosts_after, md5_after = hosts_snapshot()

    _, clean = snapshot()
    if log_path:
        os.makedirs(os.path.dirname(log_path), exist_ok=True)
        with open(log_path, "w", encoding="utf-8") as f:
            f.write(clean)

    result = {
        "tool": "go-2.1.0",
        "bin": BIN,
        "started_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        "outcome": outcome or "timeout",
        "fail_reason": fail_reason,
        "marks_ms": marks,
        "parsed": parsed,
        "hosts_before_md5": md5_before,
        "hosts_mid_md5": md5_mid,
        "hosts_after_md5": md5_after,
        "hosts_restored": md5_before == md5_after,
    }
    text = json.dumps(result, ensure_ascii=False, indent=2)
    if out_path:
        os.makedirs(os.path.dirname(out_path), exist_ok=True)
        with open(out_path, "w", encoding="utf-8") as f:
            f.write(text + "\n")
    print(text)


if __name__ == "__main__":
    main()