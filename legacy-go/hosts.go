package main

// hosts 文件操作：备份、写入、还原、自愈，以及把用户原有的 GitHub 条目临时注释掉。

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
)

const (
	markBegin = "# >>> GHSPEED BEGIN 自动生成，关闭程序自动删除 >>>"
	markEnd   = "# <<< GHSPEED END <<<"
	noteBegin = "# [GHSpeed 临时注释，退出时自动恢复] "
)

func isWindows() bool { return runtime.GOOS == "windows" }

// toCRLF 先归一化再转，避免原本就是 CRLF 的内容被转成 CRCRLF。
func toCRLF(s string) string {
	s = strings.ReplaceAll(s, "\r\n", "\n")
	s = strings.ReplaceAll(s, "\r", "\n")
	return strings.ReplaceAll(s, "\n", "\r\n")
}

func hostsPath() string {
	// 自测时可以用环境变量指定一个临时文件，避免动真系统文件
	if p := os.Getenv("GHSPEED_HOSTS"); p != "" {
		return p
	}
	if isWindows() {
		return filepath.Join(os.Getenv("SystemRoot"), "System32", "drivers", "etc", "hosts")
	}
	return "/etc/hosts"
}

func backupPath() string {
	return filepath.Join(os.TempDir(), "ghspeed_hosts.bak")
}

func readHosts() (string, error) {
	b, err := os.ReadFile(hostsPath())
	if err != nil {
		return "", err
	}
	return string(b), nil
}

// stripBlock 移除本程序写入的标记块，同时恢复被临时注释的用户条目。
func stripBlock(content string) string {
	lines := strings.Split(strings.ReplaceAll(content, "\r\n", "\n"), "\n")
	var out []string
	inBlock := false
	for _, l := range lines {
		t := strings.TrimSpace(l)
		switch {
		case strings.HasPrefix(t, "# >>> GHSPEED BEGIN"):
			inBlock = true
		case strings.HasPrefix(t, "# <<< GHSPEED END"):
			inBlock = false
		case inBlock:
			// 跳过块内内容
		case strings.HasPrefix(t, noteBegin):
			out = append(out, strings.TrimPrefix(t, noteBegin))
		default:
			out = append(out, l)
		}
	}
	// 去掉尾部多余空行
	for len(out) > 0 && strings.TrimSpace(out[len(out)-1]) == "" {
		out = out[:len(out)-1]
	}
	return strings.Join(out, "\n")
}

// neutralizeConflicts 把用户原有指向 GitHub 的记录注释掉，否则会和本程序争抢优先级。
func neutralizeConflicts(content string) (string, int) {
	var out []string
	n := 0
	for _, l := range strings.Split(content, "\n") {
		t := strings.TrimSpace(l)
		if t == "" || strings.HasPrefix(t, "#") {
			out = append(out, l)
			continue
		}
		body := t
		if i := strings.Index(body, "#"); i >= 0 {
			body = strings.TrimSpace(body[:i])
		}
		f := strings.Fields(body)
		if len(f) >= 2 {
			hit := false
			for _, h := range f[1:] {
				if isGitHubHost(h) {
					hit = true
					break
				}
			}
			if hit {
				out = append(out, noteBegin+t)
				n++
				continue
			}
		}
		out = append(out, l)
	}
	return strings.Join(out, "\n"), n
}

// applyHosts 备份原文件并写入加速条目，返回写入条数和被注释的冲突条数。
func applyHosts(mapping map[string]string) (int, int, error) {
	if !isWindows() && os.Getenv("GHSPEED_HOSTS") == "" && os.Getenv("GHSPEED_WRITE") == "" {
		// 非 Windows 的自测环境不真改系统文件
		return len(mapping), 0, nil
	}

	orig, err := readHosts()
	if err != nil {
		return 0, 0, fmt.Errorf("读不到 hosts 文件：%v", err)
	}
	if _, statErr := os.Stat(backupPath()); os.IsNotExist(statErr) {
		if err := os.WriteFile(backupPath(), []byte(orig), 0644); err != nil {
			return 0, 0, fmt.Errorf("备份失败：%v", err)
		}
	}

	clean := stripBlock(orig)
	clean, conflicts := neutralizeConflicts(clean)

	keys := make([]string, 0, len(mapping))
	for h := range mapping {
		keys = append(keys, h)
	}
	sort.Strings(keys)

	var sb strings.Builder
	sb.WriteString(strings.TrimRight(clean, "\n"))
	sb.WriteString("\n\n")
	sb.WriteString(markBegin + "\n")
	for _, h := range keys {
		sb.WriteString(fmt.Sprintf("%s %s\n", mapping[h], h))
	}
	sb.WriteString(markEnd + "\n")

	content := toCRLF(sb.String())
	if err := os.WriteFile(hostsPath(), []byte(content), 0644); err != nil {
		return 0, 0, fmt.Errorf("写不进去，通常是权限不够：%v", err)
	}
	return len(mapping), conflicts, nil
}

// restoreHosts 用备份原样还原，并删掉备份。
func restoreHosts() error {
	if !isWindows() && os.Getenv("GHSPEED_HOSTS") == "" && os.Getenv("GHSPEED_WRITE") == "" {
		return nil
	}
	bak, err := os.ReadFile(backupPath())
	if err != nil {
		// 没有备份：只有在真的留下过痕迹时才动文件，否则一根手指都不碰
		cur, rerr := readHosts()
		if rerr != nil {
			return nil
		}
		if !strings.Contains(cur, "# >>> GHSPEED BEGIN") && !strings.Contains(cur, noteBegin) {
			return nil
		}
		_ = os.WriteFile(hostsPath(), []byte(toCRLF(stripBlock(cur))), 0644)
		return nil
	}
	// 备份就是原始字节，原样写回，一个字节都不改
	if err := os.WriteFile(hostsPath(), bak, 0644); err != nil {
		return fmt.Errorf("还原失败：%v", err)
	}
	_ = os.Remove(backupPath())
	return nil
}

// healOnStartup 上次被强杀留下的残局，启动时先收拾干净。
func healOnStartup() bool {
	if !isWindows() && os.Getenv("GHSPEED_HOSTS") == "" && os.Getenv("GHSPEED_WRITE") == "" {
		return false
	}
	if _, err := os.Stat(backupPath()); err == nil {
		_ = restoreHosts()
		return true
	}
	cur, err := readHosts()
	if err == nil && (strings.Contains(cur, "# >>> GHSPEED BEGIN") || strings.Contains(cur, noteBegin)) {
		_ = os.WriteFile(hostsPath(), []byte(toCRLF(stripBlock(cur))), 0644)
		return true
	}
	return false
}
