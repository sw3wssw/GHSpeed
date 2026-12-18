package main

// 真机验证：改完能不能百分百还原。用真实的文件读写跑，不模拟。

import (
	"crypto/md5"
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func md5of(b []byte) string {
	s := md5.Sum(b)
	return hex.EncodeToString(s[:])
}

func runRoundTrip(t *testing.T, name, original string) {
	t.Helper()

	dir := t.TempDir()
	hp := filepath.Join(dir, "hosts")
	t.Setenv("GHSPEED_HOSTS", hp)
	_ = os.Remove(backupPath())

	if err := os.WriteFile(hp, []byte(original), 0644); err != nil {
		t.Fatalf("准备文件失败: %v", err)
	}
	before, _ := os.ReadFile(hp)
	beforeSum := md5of(before)

	// 写入
	n, conflicts, err := applyHosts(map[string]string{
		"github.com":                "140.82.113.3",
		"api.github.com":            "140.82.113.5",
		"raw.githubusercontent.com": "185.199.108.133",
	})
	if err != nil {
		t.Fatalf("写入失败: %v", err)
	}
	mid, _ := os.ReadFile(hp)
	if !strings.Contains(string(mid), "GHSPEED BEGIN") {
		t.Fatal("写入后没找到标记块")
	}
	if strings.Contains(string(mid), "\r\r\n") {
		t.Fatal("写入后出现了 CRCRLF，换行被重复转换")
	}
	t.Logf("%s：写入 %d 条，处理冲突 %d 条，文件 %d → %d 字节", name, n, conflicts, len(before), len(mid))

	// 还原
	if err := restoreHosts(); err != nil {
		t.Fatalf("还原失败: %v", err)
	}
	after, _ := os.ReadFile(hp)
	afterSum := md5of(after)

	if beforeSum != afterSum {
		t.Fatalf("%s：还原后内容不一致\n期望 %q\n实际 %q", name, string(before), string(after))
	}
	t.Logf("%s：还原后 MD5 一致 %s", name, afterSum)

	// 备份文件必须没了
	if _, err := os.Stat(backupPath()); !os.IsNotExist(err) {
		t.Fatal("备份文件没删掉")
	}

	// 清场核对全过
	items := checkClean(original)
	for _, it := range items {
		if !it.OK {
			t.Fatalf("清场核对未通过：%s（%s）", it.Label, it.Detail)
		}
	}
	t.Logf("%s：清场核对 %d 项全部通过", name, len(items))
}

func TestRestoreLF(t *testing.T) {
	orig := "# 用户自己的 hosts\n127.0.0.1 localhost\n\n# 以前某个工具留下的\n140.82.112.3 github.com\n185.199.108.133 raw.githubusercontent.com\n"
	runRoundTrip(t, "LF 换行", orig)
}

func TestRestoreCRLF(t *testing.T) {
	orig := "# Copyright (c) 1993-2009 Microsoft Corp.\r\n127.0.0.1 localhost\r\n\r\n# 旧记录\r\n140.82.112.3 github.com\r\n"
	runRoundTrip(t, "CRLF 换行", orig)
}

func TestRestoreEmptyish(t *testing.T) {
	orig := "127.0.0.1 localhost\n"
	runRoundTrip(t, "极简 hosts", orig)
}
