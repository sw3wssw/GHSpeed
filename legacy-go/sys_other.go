//go:build !windows

package main

import (
	"errors"
	"os"
	"os/exec"
	"os/signal"
	"syscall"
)

var errHandedOff = errors.New("handed off to elevated process")

func enableANSI()      {}
func isElevated() bool { return os.Geteuid() == 0 }
func relaunchAsAdmin() error {
	return errors.New("当前平台不支持自动提权")
}
func setConsoleTitle(t string) {}

func setCtrlHandler(fn func()) {
	ch := make(chan os.Signal, 1)
	signal.Notify(ch, syscall.SIGINT, syscall.SIGTERM, syscall.SIGHUP)
	go func() {
		<-ch
		fn()
	}()
}

func flushDNS() {
	_ = exec.Command("sh", "-c", "command -v resolvectl >/dev/null && resolvectl flush-caches").Run()
}

func detectSystemProxy() string {
	if os.Getenv("HTTPS_PROXY") != "" || os.Getenv("https_proxy") != "" {
		return "环境变量里有代理"
	}
	return ""
}

func openBrowser(url string) {
	_ = exec.Command("xdg-open", url).Start()
}
