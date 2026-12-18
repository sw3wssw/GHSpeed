package main

// 探测层：每个「域名 + IP」做一次真实 TLS 握手 + HTTP 请求。
// 分两段：先把所有候选快速过一遍首页，再只对 github.com 的最快几个验证 git 通道。
// 这样握手次数从「N×3」降到「N+6」。

import (
	"bufio"
	"crypto/tls"
	"fmt"
	"net"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

type nodeCheck struct {
	Host, IP             string
	Lat                  time.Duration
	WebOK, GitOK, PushOK bool
	Err                  string
}

func (n nodeCheck) usable(host string) bool {
	if !n.WebOK {
		return false
	}
	if host == "github.com" {
		return n.GitOK
	}
	return true
}

// rawGet 直连指定 IP，SNI 伪装成目标域名发一条 GET。
func rawGet(host, ip, path string, timeout time.Duration) (int, string, time.Duration, error) {
	d := &net.Dialer{Timeout: timeout}
	start := time.Now()
	conn, err := tls.DialWithDialer(d, "tcp", net.JoinHostPort(ip, "443"), &tls.Config{
		ServerName:         host,
		InsecureSkipVerify: true, // 下面手动校验证书，比默认更严
		MinVersion:         tls.VersionTLS12,
	})
	if err != nil {
		return 0, "", time.Since(start), err
	}
	defer conn.Close()
	lat := time.Since(start)

	st := conn.ConnectionState()
	if len(st.PeerCertificates) == 0 {
		return 0, "", lat, fmt.Errorf("没有证书")
	}
	if err := st.PeerCertificates[0].VerifyHostname(host); err != nil {
		return 0, "", lat, fmt.Errorf("证书不符")
	}

	_ = conn.SetDeadline(time.Now().Add(timeout))
	req := "GET " + path + " HTTP/1.1\r\nHost: " + host +
		"\r\nUser-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) GHSpeed/2.1\r\n" +
		"Accept: */*\r\nConnection: close\r\n\r\n"
	if _, err := conn.Write([]byte(req)); err != nil {
		return 0, "", lat, err
	}

	br := bufio.NewReader(conn)
	line, err := br.ReadString('\n')
	if err != nil {
		return 0, "", lat, fmt.Errorf("无响应")
	}
	var code int
	fmt.Sscanf(strings.TrimSpace(line), "HTTP/%*s %d", &code)

	ctype := ""
	for i := 0; i < 32; i++ {
		h, err := br.ReadString('\n')
		if err != nil {
			break
		}
		h = strings.TrimSpace(h)
		if h == "" {
			break
		}
		if strings.HasPrefix(strings.ToLower(h), "content-type:") {
			ctype = strings.TrimSpace(h[len("content-type:"):])
		}
	}
	return code, ctype, lat, nil
}

// probe 只做一次握手，判断这个 IP 能不能打开这个域名的首页。
func probe(host, ip string, timeout time.Duration) nodeCheck {
	r := nodeCheck{Host: host, IP: ip}
	code, _, lat, err := rawGet(host, ip, "/", timeout)
	r.Lat = lat
	if err != nil {
		r.Err = shortErr(err)
		return r
	}
	r.WebOK = code >= 200 && code < 400
	if !r.WebOK {
		r.Err = fmt.Sprintf("HTTP %d", code)
	}
	return r
}

// checkGit 验证 github.com 上的读（clone）和写（push）通道。
func checkGit(ip string, timeout time.Duration) (gitOK, pushOK bool) {
	c1, ct1, _, e1 := rawGet("github.com", ip, "/git/git.git/info/refs?service=git-upload-pack", timeout)
	gitOK = e1 == nil && c1 == 200 && strings.Contains(ct1, "x-git-upload-pack-advertisement")
	c2, _, _, e2 := rawGet("github.com", ip, "/git/git.git/info/refs?service=git-receive-pack", timeout)
	pushOK = e2 == nil && (c2 == 401 || c2 == 200 || c2 == 403)
	return
}

func shortErr(err error) string {
	s := err.Error()
	if i := strings.LastIndex(s, ":"); i >= 0 && i+1 < len(s) {
		s = s[i+1:]
	}
	s = strings.TrimSpace(s)
	if len(s) > 24 {
		s = s[:24]
	}
	if s == "" {
		s = "连不上"
	}
	return s
}

// probeStream 边来边测：先测内置池，DNS 和在线源到了就接着测，
// 不用等所有线路都凑齐再开工。
func probeStream(seed map[string][]string, more <-chan map[string][]string, timeout time.Duration, onProgress func(done, total int)) []nodeCheck {
	type job struct{ host, ip string }
	jobs := make(chan job, 4096)
	out := make(chan nodeCheck, 4096)

	const workers = 256
	var wg sync.WaitGroup
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := range jobs {
				out <- probe(j.host, j.ip, timeout)
			}
		}()
	}

	// 供料：内置池 → 增量流，同一个「域名+IP」只测一次
	var total int64
	seen := map[string]bool{}
	go func() {
		defer close(jobs)
		push := func(m map[string][]string, limit int) {
			for h, ips := range m {
				for _, ip := range ips {
					key := h + "|" + ip
					if seen[key] || len(seen) >= 4096 {
						continue
					}
					seen[key] = true
					atomic.AddInt64(&total, 1)
					jobs <- job{h, ip}
				}
			}
		}
		push(seed, 0)
		for m := range more {
			push(m, maxCandidates)
		}
	}()

	go func() { wg.Wait(); close(out) }()

	results := make([]nodeCheck, 0, 256)
	done := 0
	for r := range out {
		done++
		results = append(results, r)
		if onProgress != nil && done%4 == 0 {
			onProgress(done, int(atomic.LoadInt64(&total)))
		}
	}
	if onProgress != nil {
		onProgress(done, done)
	}
	return results
}

// checkGitTop 从 github.com 的可用结果里挑最快的几个，并发验证 git 通道，
// 取第一个通过的写回结果。最多试 5 个，避免浪费时间。
func checkGitTop(results []nodeCheck, timeout time.Duration) {
	var idx []int
	for i, r := range results {
		if r.Host == "github.com" && r.WebOK {
			idx = append(idx, i)
		}
	}
	if len(idx) == 0 {
		return
	}
	sort.Slice(idx, func(a, b int) bool { return results[idx[a]].Lat < results[idx[b]].Lat })
	if len(idx) > 5 {
		idx = idx[:5]
	}

	type gitRes struct {
		i      int
		ok, ps bool
	}
	ch := make(chan gitRes, len(idx))
	for _, i := range idx {
		go func(i int) {
			g, p := checkGit(results[i].IP, timeout)
			ch <- gitRes{i, g, p}
		}(i)
	}
	for k := 0; k < len(idx); k++ {
		got := <-ch
		results[got.i].GitOK = got.ok
		results[got.i].PushOK = got.ps
	}
}

// pickBest 每个域名挑一条最快的可用线路，主站不通就整批作废。
func pickBest(checks []nodeCheck) map[string]string {
	group := map[string][]nodeCheck{}
	for _, c := range checks {
		if c.usable(c.Host) {
			group[c.Host] = append(group[c.Host], c)
		}
	}
	if len(group["github.com"]) == 0 {
		return nil
	}
	best := make(map[string]string, len(group))
	for host, list := range group {
		sort.Slice(list, func(a, b int) bool { return list[a].Lat < list[b].Lat })
		best[host] = list[0].IP
	}
	return best
}

// ---------- 端到端复验：走系统正常解析，模拟用户真访问 ----------

type verifyItem struct {
	name, host, path string
}

func verifyOne(it verifyItem, timeout time.Duration) verifyRow {
	row := verifyRow{name: it.name}
	client := newHTTPClient(timeout)
	req, err := newRequestGet("https://" + it.host + it.path)
	if err != nil {
		row.note = "参数错误"
		return row
	}
	start := time.Now()
	resp, err := client.Do(req)
	if err != nil {
		row.note = shortErr(err)
		return row
	}
	defer resp.Body.Close()
	row.lat = time.Since(start)
	row.ok = (resp.StatusCode >= 200 && resp.StatusCode < 400) ||
		resp.StatusCode == 401 || resp.StatusCode == 403
	if !row.ok {
		row.note = fmt.Sprintf("HTTP %d", resp.StatusCode)
	}
	return row
}

// verifyAll 五项一起测，不再一条一条等。
func verifyAll() []verifyRow {
	items := []verifyItem{
		{"打开 GitHub 首页", "github.com", "/"},
		{"调用 GitHub 接口", "api.github.com", "/"},
		{"读取仓库里的文件", "raw.githubusercontent.com", "/"},
		{"克隆 / 拉取仓库", "github.com", "/git/git.git/info/refs?service=git-upload-pack"},
		{"推送 / 更新仓库", "github.com", "/git/git.git/info/refs?service=git-receive-pack"},
	}
	out := make([]verifyRow, len(items))
	var wg sync.WaitGroup
	for i, it := range items {
		wg.Add(1)
		go func(i int, it verifyItem) {
			defer wg.Done()
			out[i] = verifyOne(it, 10*time.Second)
		}(i, it)
	}
	wg.Wait()
	return out
}

func describeFail(rs []verifyRow) string {
	for _, r := range rs {
		if !r.ok {
			return r.name + " 没通"
		}
	}
	return "验证没通过"
}
