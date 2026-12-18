//go:build windows

package main

import (
	"errors"
	"os"
	"os/exec"
	"strings"
	"syscall"
	"unsafe"
)

var errHandedOff = errors.New("handed off to elevated process")

var (
	kernel32           = syscall.NewLazyDLL("kernel32.dll")
	procSetConsoleMode = kernel32.NewProc("SetConsoleMode")
	procGetConsoleMode = kernel32.NewProc("GetConsoleMode")
	procSetCtrlHandler = kernel32.NewProc("SetConsoleCtrlHandler")
	procSetTitle       = kernel32.NewProc("SetConsoleTitleW")
	procSetOutputCP    = kernel32.NewProc("SetConsoleOutputCP")
	procSetInputCP     = kernel32.NewProc("SetConsoleCP")
	shell32            = syscall.NewLazyDLL("shell32.dll")
	procShellExec      = shell32.NewProc("ShellExecuteW")
)

const enableVirtualTerminal = 0x0004

// enableANSI 打开控制台 ANSI 转义，颜色才生效。
func enableANSI() {
	// 先把控制台切到 UTF-8，否则中文在中文版 Windows 上会显示成乱码
	procSetOutputCP.Call(65001)
	procSetInputCP.Call(65001)

	h, _ := syscall.GetStdHandle(syscall.STD_OUTPUT_HANDLE)
	var mode uint32
	r, _, _ := procGetConsoleMode.Call(uintptr(h), uintptr(unsafe.Pointer(&mode)))
	if r == 0 {
		return
	}
	procSetConsoleMode.Call(uintptr(h), uintptr(mode|enableVirtualTerminal))
}

// isElevated 用 net session 探测是否管理员。
func isElevated() bool {
	cmd := exec.Command("net", "session")
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	return cmd.Run() == nil
}

// relaunchAsAdmin 以管理员身份重新拉起自身。
func relaunchAsAdmin() error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	verb, _ := syscall.UTF16PtrFromString("runas")
	file, _ := syscall.UTF16PtrFromString(exe)
	r, _, _ := procShellExec.Call(0, uintptr(unsafe.Pointer(verb)),
		uintptr(unsafe.Pointer(file)), 0, 0, 1)
	if r <= 32 {
		return errors.New("已取消管理员授权")
	}
	return errHandedOff
}

// setCtrlHandler 捕获关窗 / Ctrl+C，保证清理跑完再退出。
func setCtrlHandler(fn func()) {
	cb := syscall.NewCallback(func(ctrlType uint32) uintptr {
		fn()
		return 0
	})
	procSetCtrlHandler.Call(cb, 1)
}

func setConsoleTitle(t string) {
	p, _ := syscall.UTF16PtrFromString(t)
	procSetTitle.Call(uintptr(unsafe.Pointer(p)))
}

// flushDNS 让系统立刻忘掉旧解析结果。
func flushDNS() {
	cmd := exec.Command("ipconfig", "/flushdns")
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	_ = cmd.Run()
}

// detectSystemProxy 看系统有没有开着代理。开着的话 hosts 加速可能被绕过。
func detectSystemProxy() string {
	cmd := exec.Command("reg", "query",
		`HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings`, "/v", "ProxyEnable")
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	out, err := cmd.Output()
	if err != nil {
		return ""
	}
	if strings.Contains(strings.ToLower(string(out)), "reg_dword") &&
		strings.Contains(string(out), "0x1") {
		return "系统代理开着"
	}
	return ""
}

// openBrowser 用系统默认浏览器打开网址。
func openBrowser(url string) {
	cmd := exec.Command("rundll32", "url.dll,FileProtocolHandler", url)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	_ = cmd.Start()
}
