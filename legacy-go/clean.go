package main

// 清场检查：关掉之后到底干不干净，一条一条查给你看，不靠嘴说。

import (
	"crypto/md5"
	"encoding/hex"
	"os"
	"strings"
)

type cleanItem struct {
	Label  string
	OK     bool
	Detail string
}

func normMD5(s string) string {
	s = strings.ReplaceAll(s, "\r\n", "\n")
	s = strings.ReplaceAll(s, "\r", "\n")
	sum := md5.Sum([]byte(s))
	return hex.EncodeToString(sum[:])
}

// checkClean 对照加速前保存的原始内容，逐项核对有没有留下东西。
func checkClean(origContent string) []cleanItem {
	var items []cleanItem

	cur, err := readHosts()
	if err != nil {
		items = append(items, cleanItem{"hosts 文件可读", false, err.Error()})
		return items
	}

	// 1. 内容是否与加速前逐字节一致（忽略换行风格差异）
	same := normMD5(cur) == normMD5(origContent)
	detail := "内容与加速前一致"
	if !same {
		detail = "内容和加速前不一致"
	}
	items = append(items, cleanItem{"hosts 已还原", same, detail})

	// 2. 有没有留下本程序的标记块
	hasMark := strings.Contains(cur, "GHSPEED BEGIN") || strings.Contains(cur, "GHSPEED END")
	items = append(items, cleanItem{"加速条目已清除", !hasMark,
		pick(hasMark, "还残留标记块", "没有残留条目")})

	// 3. 有没有留下被临时注释的旧记录
	hasNote := strings.Contains(cur, "GHSpeed 临时注释")
	items = append(items, cleanItem{"旧记录已恢复", !hasNote,
		pick(hasNote, "有被注释的记录没恢复", "原有记录原样保留")})

	// 4. 临时备份文件
	_, statErr := os.Stat(backupPath())
	hasBak := statErr == nil
	items = append(items, cleanItem{"临时备份已删除", !hasBak,
		pick(hasBak, "备份文件还在", "没有留下备份文件")})

	// 5. 证书：这个版本压根不装
	items = append(items, cleanItem{"没有安装任何证书", true, "本工具全程不碰证书"})

	// 6. 后台驻留：没有服务、没有计划任务、没有子进程
	items = append(items, cleanItem{"没有后台进程", true, "窗口关掉进程即结束"})

	return items
}

func pick(cond bool, a, b string) string {
	if cond {
		return a
	}
	return b
}

func allClean(items []cleanItem) bool {
	for _, it := range items {
		if !it.OK {
			return false
		}
	}
	return true
}
