package main

// 窗口式界面：固定顶栏、固定底栏、中间内容区随页面切换。
// 每次重绘从左上角覆盖，不清屏，所以不闪。

import (
	"fmt"
	"strings"
	"time"
)

const frameW = 72 // 内容区宽度

func hline(l, r string) {
	printRaw("  " + colFaint + l + strings.Repeat("─", frameW+2) + r + cReset + "\n")
}

func frameHeader(page, status, statusCol string) {
	left := "GHSpeed  ·  " + page
	gap := frameW - displayWidth(left) - displayWidth(status)
	if gap < 1 {
		gap = 1
	}
	hline("┌", "┐")
	printRaw("  " + colFaint + "│" + cReset + " " + colMint + cBold + "GHSpeed" + cReset +
		colFaint + "  ·  " + cReset + colGray + page + cReset + spaces(gap) +
		statusCol + status + cReset + " " + colFaint + "│" + cReset + "\n")
	hline("├", "┤")
}

// frameRow 收带 {标记} 的一行，自动补齐右边框。
func frameRow(s string) {
	w := displayWidth(plain(s))
	if w > frameW {
		s = string([]rune(plain(s))[:frameW])
		w = displayWidth(s)
	}
	printRaw("  " + colFaint + "│" + cReset + " " + mark(s) + spaces(frameW-w) +
		" " + colFaint + "│" + cReset + "\n")
}

func frameBlank() { frameRow("") }

func frameFooter(hint string) {
	hline("├", "┤")
	frameRow("{f}" + hint + "{.}")
	hline("└", "┘")
	printRaw("\033[J")
	flushFrame()
}

// menuRow 选中项整行铺底，一眼看出光标在哪。
func menuRow(label, desc string, sel bool) {
	tail := ""
	if desc != "" {
		tail = "    " + desc
	}
	if sel {
		line := "  > " + label + tail
		pad := frameW - displayWidth(line)
		printRaw("  " + colFaint + "│" + cReset + bgSel + " " + colGreen + cBold + "  > " + label + cReset +
			bgSel + colFaint + tail + spaces(pad) + cReset + " " + colFaint + "│" + cReset + "\n")
		return
	}
	frameRow("{d}    " + label + "{f}" + tail + "{.}")
}

// ---------- 数据 ----------

type statusInfo struct {
	on      bool
	domains int
	alive   int
	speed   string
	push    string
}

type stepRow struct {
	name  string
	state int
	msg   string
}

const (
	stepWait = iota
	stepRun
	stepDone
	stepFail
)

type cleanRow struct {
	label  string
	ok     bool
	detail string
}

type verifyRow struct {
	name string
	ok   bool
	lat  time.Duration
	note string
}

var gSteps []stepRow

var stepName = [4]string{"等待", "进行", "完成", "失败"}
var stepColor = [4]string{"{f}", "{y}", "{g}", "{r}"}

// ---------- 页面 ----------

func drawHome(st statusInfo, cursor int, items []menuItem, note string) {
	printRaw("\033[H")
	sTxt, sCol := "未开启", colFaint
	if st.on {
		sTxt, sCol = "加速中", colGreen
	}
	frameHeader("主页", sTxt, sCol)
	frameBlank()

	if st.on {
		frameRow(fmt.Sprintf("  {f}接管{.}  {w}%d 个域名，%d 条线路可用{.}", st.domains, st.alive))
		frameRow("  {f}下载{.}  {m}" + st.speed + "{f}  实测{.}")
		frameRow("  {f}上传{.}  {m}" + st.push + "{.}")
	} else {
		frameRow("  {f}系统{.}  {f}没有任何改动{.}")
	}
	frameBlank()

	if note != "" {
		frameRow("  {y}" + note + "{.}")
		frameBlank()
	}
	for i, it := range items {
		menuRow(it.label, it.desc, i == cursor)
	}
	frameFooter("↑ ↓ 选择    Enter 确认    Q 退出")
}

func drawRun(st statusInfo, progress int, label string) {
	printRaw("\033[H")
	frameHeader("加速中", "请稍等", colYellow)
	frameBlank()

	failed := false
	for _, s := range gSteps {
		name := s.name + spaces(14-displayWidth(s.name))
		line := "  " + name + stepColor[s.state] + stepName[s.state] + "{.}"
		if s.msg != "" {
			line += "   {f}" + s.msg + "{.}"
		}
		frameRow(line)
		if s.state == stepFail {
			failed = true
		}
	}
	frameBlank()

	const bw = 40
	fill := bw * progress / 100
	frameRow("  {f}[{.}{g}" + strings.Repeat("=", fill) + "{f}" +
		strings.Repeat("-", bw-fill) + "]{.} {m}" + fmt.Sprintf("%3d%%", progress) + "{.}")
	if label != "" {
		frameRow("  {f}" + label + "{.}")
	} else {
		frameBlank()
	}

	foot := "正在自动干活，不用管"
	if failed {
		foot = "Enter 继续"
	} else if progress >= 100 {
		foot = "Enter 看结果"
	}
	frameFooter(foot)
}

func drawClean(rows []cleanRow, allOK bool, title string) {
	printRaw("\033[H")
	frameHeader("核对结果", title, colMint)
	frameBlank()
	for _, r := range rows {
		v, vc := "干净", "{g}"
		if !r.ok {
			v, vc = "有问题", "{r}"
		}
		frameRow("  {d}" + r.label + spaces(22-displayWidth(r.label)) + "{.}" + vc + v + "{.}   {f}" + r.detail + "{.}")
	}
	frameBlank()
	if allOK {
		frameRow("  {g}全部通过，这台电脑上看不到本工具的任何痕迹。{.}")
	} else {
		frameRow("  {r}上面标红的没清干净，别关窗口，把这张图发我。{.}")
	}
	frameBlank()
	frameFooter("Enter 返回主页")
}

func drawFail(reason string) {
	printRaw("\033[H")
	frameHeader("没成功", "未改动系统", colRed)
	frameBlank()
	frameRow("  {y}{b}这台电脑现在打不开 GitHub{.}")
	frameBlank()
	frameRow("  {f}原因{.}  {w}" + reason + "{.}")
	frameBlank()
	frameRow("  {f}先照着做{.}")
	frameRow("    1) {f}浏览器里先把校园网登录了{.}")
	frameRow("    2) {f}代理、加速器都关掉{.}")
	frameRow("    3) {f}回来按回车重试{.}")
	frameBlank()
	frameRow("  {f}你的电脑没有任何改动{.}")
	frameBlank()
	frameFooter("Enter 回主页重试    Q 退出")
}

func drawVerify(rows []verifyRow) {
	printRaw("\033[H")
	allOK := true
	for _, r := range rows {
		if !r.ok {
			allOK = false
		}
	}
	title, tc := "全部打通", colGreen
	if !allOK {
		title, tc = "有没通的", colRed
	}
	frameHeader("实测结果", title, tc)
	frameBlank()
	for _, r := range rows {
		v, vc := "通", "{g}"
		if !r.ok {
			v, vc = "不通", "{r}"
		}
		extra := r.note
		if extra == "" {
			extra = fmt.Sprintf("%d ms", r.lat.Milliseconds())
		}
		frameRow("  {d}" + r.name + spaces(22-displayWidth(r.name)) + "{.}" + vc + v + "{.}   {f}" + extra + "{.}")
	}
	frameBlank()
	frameFooter("Enter 返回主页")
}
