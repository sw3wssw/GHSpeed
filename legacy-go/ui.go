package main

// 终端基础设施：颜色、行内标记、字符宽度、按键、帧缓冲。

import (
	"bufio"
	"fmt"
	"os"
	"strings"
)

func fg(r, g, b int) string { return fmt.Sprintf("\033[38;2;%d;%d;%dm", r, g, b) }
func bg(r, g, b int) string { return fmt.Sprintf("\033[48;2;%d;%d;%dm", r, g, b) }

const cReset = "\033[0m"
const cBold = "\033[1m"

var (
	colGreen  = fg(63, 185, 80)
	colGreen2 = fg(35, 134, 54)
	colMint   = fg(56, 211, 193)
	colGray   = fg(139, 148, 158)
	colFaint  = fg(84, 92, 102)
	colWhite  = fg(235, 241, 248)
	colYellow = fg(227, 179, 65)
	colRed    = fg(248, 81, 73)
	bgSel     = bg(20, 38, 28)
)

// 行内标记：{g}绿 {m}青 {w}白 {y}黄 {r}红 {f}暗 {d}更暗 {c}蓝 {b}粗 {s}选中底 {.}复位

var markMap = map[byte]string{
	'g': colGreen, 'm': colMint, 'w': colWhite, 'y': colYellow, 'r': colRed,
	'f': colFaint, 'd': colGray, 'c': colFaint, 'b': cBold, 's': bgSel, '.': cReset,
}

// mark 把 {x} 换成 ANSI 转义序列。
func mark(s string) string {
	if !strings.ContainsRune(s, '{') {
		return s
	}
	var b strings.Builder
	b.Grow(len(s) + 32)
	for i := 0; i < len(s); i++ {
		if s[i] == '{' && i+2 < len(s) && s[i+2] == '}' {
			if seq, ok := markMap[s[i+1]]; ok {
				b.WriteString(seq)
				i += 2
				continue
			}
		}
		b.WriteByte(s[i])
	}
	return b.String()
}

// plain 去掉标记，只留人眼可见的字。
func plain(s string) string {
	if !strings.ContainsRune(s, '{') {
		return s
	}
	var b strings.Builder
	b.Grow(len(s))
	for i := 0; i < len(s); i++ {
		if s[i] == '{' && i+2 < len(s) && s[i+2] == '}' {
			if _, ok := markMap[s[i+1]]; ok {
				i += 2
				continue
			}
		}
		b.WriteByte(s[i])
	}
	return b.String()
}

func runeWidth(r rune) int {
	switch {
	case r < 0x1100:
		return 1
	case r <= 0x115F,
		r >= 0x2E80 && r <= 0x303E,
		r >= 0x3041 && r <= 0x33FF,
		r >= 0x3400 && r <= 0x4DBF,
		r >= 0x4E00 && r <= 0x9FFF,
		r >= 0xA000 && r <= 0xA4CF,
		r >= 0xAC00 && r <= 0xD7A3,
		r >= 0xF900 && r <= 0xFAFF,
		r >= 0xFE30 && r <= 0xFE6F,
		r >= 0xFF00 && r <= 0xFF60,
		r >= 0xFFE0 && r <= 0xFFE6:
		return 2
	}
	return 1
}

func displayWidth(s string) int {
	w := 0
	for _, r := range s {
		w += runeWidth(r)
	}
	return w
}

func spaces(n int) string {
	if n <= 0 {
		return ""
	}
	return strings.Repeat(" ", n)
}

// ---------- 按键 ----------

type keyCode int

const (
	keyNone keyCode = iota
	keyUp
	keyDown
	keyLeft
	keyRight
	keyEnter
	keyEsc
	runeBase = 1000
)

func runeKey(b byte) keyCode         { return keyCode(int(b) + runeBase) }
func (k keyCode) isRune(b byte) bool { return int(k) == int(b)+runeBase }

// ---------- 帧缓冲 ----------

var frameBuf = bufio.NewWriterSize(os.Stdout, 64*1024)

func printRaw(s string) { _, _ = frameBuf.WriteString(s) }
func flushFrame()       { _ = frameBuf.Flush() }
