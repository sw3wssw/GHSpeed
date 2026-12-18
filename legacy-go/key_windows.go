//go:build windows

package main

import (
	"os"
	"syscall"
	"unsafe"
)

var (
	procGetConsoleModeIn = kernel32.NewProc("GetConsoleMode")
	procSetConsoleModeIn = kernel32.NewProc("SetConsoleMode")
	initedRaw            bool
	savedInputMode       uint32
)

// initRawKey 关掉行缓冲和回显，做到按一个键就响应，不用回车。
func initRawKey() {
	h, _ := syscall.GetStdHandle(syscall.STD_INPUT_HANDLE)
	var mode uint32
	r, _, _ := procGetConsoleModeIn.Call(uintptr(h), uintptr(unsafe.Pointer(&mode)))
	if r == 0 {
		return
	}
	savedInputMode = mode
	const enableLineInput = 0x0002
	const enableEchoInput = 0x0004
	procSetConsoleModeIn.Call(uintptr(h), uintptr(mode&^(enableLineInput|enableEchoInput)))
	initedRaw = true
}

func restoreRawKey() {
	if !initedRaw {
		return
	}
	h, _ := syscall.GetStdHandle(syscall.STD_INPUT_HANDLE)
	procSetConsoleModeIn.Call(uintptr(h), uintptr(savedInputMode))
	initedRaw = false
}

// readKey 直接读一个按键。方向键在 Windows 上以 0x00 或 0xE0 开头。
func readKey() keyCode {
	var b [1]byte
	if _, err := os.Stdin.Read(b[:]); err != nil {
		return keyNone
	}
	switch b[0] {
	case 0x0d, 0x0a:
		return keyEnter
	case 0x1b:
		return keyEsc
	case 0x00, 0xe0:
		var c [1]byte
		if _, err := os.Stdin.Read(c[:]); err != nil {
			return keyNone
		}
		switch c[0] {
		case 0x48:
			return keyUp
		case 0x50:
			return keyDown
		case 0x4b:
			return keyLeft
		case 0x4d:
			return keyRight
		}
		return keyNone
	case 0x08:
		return keyEsc
	}
	return runeKey(b[0])
}
