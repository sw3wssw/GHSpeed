package main

// 主流程：一个窗口，几个页面，方向键选，回车确认。

import (
	"fmt"
	"os"
	"sync"
	"time"
)

var (
	gOn        bool
	gDomains   int
	gAlive     int
	gSpeed     string
	gPush      string
	gOrigHosts string
	gProxyWarn string

	gProgress      int
	gProgressLabel string

	cleanupOnce sync.Once
)

const probeTimeout = 800 * time.Millisecond

func silentClean() {
	cleanupOnce.Do(func() {
		_ = restoreHosts()
		flushDNS()
	})
}

func main() {
	enableANSI()
	setConsoleTitle("GHSpeed · GitHub 开关")
	initRawKey()

	healed := healOnStartup()
	setCtrlHandler(func() {
		restoreRawKey()
		silentClean()
		os.Exit(0)
	})

	if b, err := readHosts(); err == nil {
		gOrigHosts = b
	}

	note := ""
	if healed {
		note = "上次没正常关闭，已自动恢复"
	}
	gProxyWarn = detectSystemProxy()

	loop(note)

	restoreRawKey()
	silentClean()
	printRaw("\n  " + colGreen + "已恢复系统原样，什么都没留下。" + cReset + "\n")
	flushFrame()
}

// ---------- 主页 ----------

type menuItem struct {
	label, desc string
	action      int
}

const (
	actTurnOn = iota
	actTurnOff
	actCheck
	actExit
)

func buildMenu() []menuItem {
	if gOn {
		return []menuItem{
			{"重新测速", "换更快的线路", actTurnOn},
			{"关闭并恢复", "立刻还原系统", actTurnOff},
			{"退出", "关掉也会还原", actExit},
		}
	}
	return []menuItem{
		{"开始加速", "自动挑最快的", actTurnOn},
		{"检查残留", "看有没有留下东西", actCheck},
		{"退出", "", actExit},
	}
}

func loop(bootNote string) {
	cursor := 0
	for {
		items := buildMenu()
		if cursor >= len(items) {
			cursor = len(items) - 1
		}
		setConsoleTitle("GHSpeed · 主页")
		drawHome(currentStatus(), cursor, items, bootNote)
		bootNote = ""
		if gProxyWarn != "" {
			bootNote = "系统代理开着，先关掉更稳"
		}

		k := readKey()
		if n, ok := digitIndex(k); ok && n < len(items) {
			cursor = n
			k = keyEnter
		}
		switch {
		case k == keyUp:
			if cursor--; cursor < 0 {
				cursor = len(items) - 1
			}
		case k == keyDown:
			if cursor++; cursor >= len(items) {
				cursor = 0
			}
		case k == keyEnter:
			switch items[cursor].action {
			case actTurnOn:
				doTurnOn()
			case actTurnOff:
				doTurnOff()
			case actCheck:
				doCheck()
			case actExit:
				return
			}
		case k == keyEsc || k.isRune('q') || k.isRune('Q'):
			return
		}
	}
}

func digitIndex(k keyCode) (int, bool) {
	for i := 1; i <= 3; i++ {
		if k.isRune(byte('0' + i)) {
			return i - 1, true
		}
	}
	return 0, false
}

func currentStatus() statusInfo {
	return statusInfo{on: gOn, domains: gDomains, alive: gAlive, speed: gSpeed, push: gPush}
}

// ---------- 开 ----------

func markStep(i, state int, msg string) {
	if i < len(gSteps) {
		gSteps[i].state = state
		gSteps[i].msg = msg
	}
}

func redrawRun() {
	setConsoleTitle("GHSpeed · 加速中")
	drawRun(currentStatus(), gProgress, gProgressLabel)
}

func waitEnter() {
	k := readKey()
	for k != keyEnter && k != keyEsc && !k.isRune('q') {
		k = readKey()
	}
}

func showFailPage(reason string) {
	setConsoleTitle("GHSpeed · 没成功")
	drawFail(reason)
	waitEnter()
}

func doTurnOn() {
	wasOn := gOn

	gSteps = []stepRow{{name: "找线路"}, {name: "测速度"}, {name: "挑最快的"},
		{name: "写进系统"}, {name: "刷新缓存"}, {name: "实测"}}
	gProgress, gProgressLabel = 0, ""
	redrawRun()

	// 1 找线路：内置池先上，在线源和 DNS 边到边测，不等
	markStep(0, stepRun, "内置线路先测，在线源边到边加")
	redrawRun()
	t0 := time.Now()
	seed, more := seedFast()
	seedCount := totalCount(seed)
	markStep(0, stepDone, fmt.Sprintf("先用内置 %d 条，其余边到边加", seedCount))
	gProgress = 15
	redrawRun()

	// 2 测速度：一条线路只握一次手，边来边测
	markStep(1, stepRun, "")
	lastPct := -10
	checks := probeStream(seed, more, probeTimeout, func(done, total int) {
		if total <= 0 {
			return
		}
		pct := 15 + 45*done/total
		if pct < 15 {
			pct = 15
		}
		if pct-lastPct >= 2 || done == total {
			lastPct = pct
			gProgress = pct
			gProgressLabel = fmt.Sprintf("已测 %d / %d 条", done, total)
			redrawRun()
		}
	})
	alive := 0
	for _, c := range checks {
		if c.WebOK {
			alive++
		}
	}
	if alive == 0 {
		markStep(1, stepFail, "全部连不上")
		gProgressLabel = ""
		redrawRun()
		showFailPage("线路全试过了，一条都连不上")
		return
	}
	markStep(1, stepDone, fmt.Sprintf("%d 条可用 · %.1f 秒", alive, time.Since(t0).Seconds()))
	gProgress, gProgressLabel = 60, ""
	redrawRun()

	// 3 挑最快的：只对主站最快的几个验 git 通道
	markStep(2, stepRun, "")
	redrawRun()
	checkGitTop(checks, probeTimeout)
	best := pickBest(checks)
	if best == nil {
		markStep(2, stepFail, "没有线路能同时打开网页和 git")
		redrawRun()
		showFailPage("线路质量太差，网页和 git 都通不了")
		return
	}
	markStep(2, stepDone, fmt.Sprintf("%d 个域名 · 主站走 %s", len(best), best["github.com"]))
	gProgress = 70
	redrawRun()

	// 4 写进系统
	markStep(3, stepRun, "")
	redrawRun()
	n, conflicts, err := applyHosts(best)
	if err != nil {
		markStep(3, stepFail, "没有权限，需要管理员")
		redrawRun()
		showFailPage("没有权限修改系统设置")
		return
	}
	msg := fmt.Sprintf("写入 %d 条", n)
	if conflicts > 0 {
		msg += fmt.Sprintf("，处理 %d 条旧记录", conflicts)
	}
	markStep(3, stepDone, msg)
	gProgress = 82
	redrawRun()

	// 5 刷新缓存
	markStep(4, stepRun, "")
	redrawRun()
	flushDNS()
	markStep(4, stepDone, "已刷新")
	gProgress = 88
	redrawRun()

	// 6 实测：验证、测速、上传入口三件事一起跑
	markStep(5, stepRun, "三件事一起测")
	redrawRun()

	var vres []verifyRow
	var sp speedResult
	var pushOK bool
	var pushCode int
	var wg sync.WaitGroup
	wg.Add(3)
	go func() { defer wg.Done(); vres = verifyAll() }()
	go func() { defer wg.Done(); sp = measureDownload() }()
	go func() { defer wg.Done(); pushOK, pushCode, _ = checkPushChannel() }()
	wg.Wait()

	okAll := true
	for _, r := range vres {
		if !r.ok {
			okAll = false
			break
		}
	}
	if !okAll {
		markStep(5, stepFail, describeFail(vres))
		gProgress = 100
		redrawRun()
		silentClean()
		gOn = false
		showFailPage(describeFail(vres))
		return
	}

	if sp.OK {
		gSpeed = fmt.Sprintf("%.0f KB/s", sp.KBps())
		markStep(5, stepDone, fmt.Sprintf("下载 %.1f MB / %.1f 秒 / %.0f KB/s",
			float64(sp.Bytes)/1024/1024, sp.Elapsed.Seconds(), sp.KBps()))
	} else {
		gSpeed = "测不出"
		markStep(5, stepDone, "下载测速失败："+sp.Err)
	}
	gPush = "通道不通"
	if pushOK {
		gPush = "通道正常"
	}
	gProgress = 100
	redrawRun()

	gOn = true
	gDomains = n
	gAlive = alive

	waitEnter()
	showVerifyPage(vres, pushCode, pushOK)

	if !wasOn {
		openBrowser("https://github.com")
	}
}

func showVerifyPage(results []verifyRow, pushCode int, pushOK bool) {
	rows := make([]verifyRow, 0, len(results)+2)
	rows = append(rows, results...)
	note := fmt.Sprintf("HTTP %d，登录后即可推送", pushCode)
	if !pushOK {
		note = "上传入口没响应"
	}
	rows = append(rows,
		verifyRow{name: "实际下载速度", ok: gSpeed != "测不出", note: gSpeed},
		verifyRow{name: "上传通道", ok: pushOK, note: note},
	)
	setConsoleTitle("GHSpeed · 实测结果")
	drawVerify(rows)
	waitEnter()
}

// ---------- 关 ----------

func toCleanRows(items []cleanItem) []cleanRow {
	out := make([]cleanRow, 0, len(items))
	for _, it := range items {
		out = append(out, cleanRow{label: it.Label, ok: it.OK, detail: it.Detail})
	}
	return out
}

func doCheck() {
	items := checkClean(gOrigHosts)
	setConsoleTitle("GHSpeed · 核对结果")
	drawClean(toCleanRows(items), allClean(items), "当前状态")
	waitEnter()
}

func doTurnOff() {
	err := restoreHosts()
	flushDNS()
	gOn = false
	gDomains = 0
	gAlive = 0
	gSpeed = ""
	gPush = ""

	items := checkClean(gOrigHosts)
	title := "已关闭"
	if err != nil {
		title = "关闭时出错"
	}
	setConsoleTitle("GHSpeed · 核对结果")
	drawClean(toCleanRows(items), allClean(items), title)
	waitEnter()
}
