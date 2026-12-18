//go:build !windows

package main

import (
	"os"
	"syscall"
	"unsafe"
)

type termios struct {
	Iflag  uint32
	Oflag  uint32
	Cflag  uint32
	Lflag  uint32
	Line   uint8
	Cc     [32]uint8
	Ispeed uint32
	Ospeed uint32
}

var (
	savedTermios termios
	initedRaw    bool
)

const (
	tcgets = 0x5401
	tcsets = 0x5402
	icanon = 0x0002
	echo   = 0x0008
)

func ioctlTermios(fd int, req uintptr, t *termios) error {
	_, _, errno := syscall.Syscall(syscall.SYS_IOCTL, uintptr(fd), req, uintptr(unsafe.Pointer(t)))
	if errno != 0 {
		return errno
	}
	return nil
}

func initRawKey() {
	if err := ioctlTermios(0, tcgets, &savedTermios); err != nil {
		return
	}
	t := savedTermios
	t.Lflag &^= icanon | echo
	if err := ioctlTermios(0, tcsets, &t); err != nil {
		return
	}
	initedRaw = true
}

func restoreRawKey() {
	if !initedRaw {
		return
	}
	_ = ioctlTermios(0, tcsets, &savedTermios)
	initedRaw = false
}

func readKey() keyCode {
	var b [1]byte
	if _, err := os.Stdin.Read(b[:]); err != nil {
		return keyNone
	}
	switch b[0] {
	case 0x0d, 0x0a:
		return keyEnter
	case 0x1b:
		var seq [2]byte
		if _, err := os.Stdin.Read(seq[:]); err != nil {
			return keyEsc
		}
		if seq[0] != '[' {
			return keyEsc
		}
		switch seq[1] {
		case 'A':
			return keyUp
		case 'B':
			return keyDown
		case 'C':
			return keyRight
		case 'D':
			return keyLeft
		}
		return keyNone
	case 0x03:
		return keyEsc
	case 0x7f:
		return keyEsc
	}
	return runeKey(b[0])
}
