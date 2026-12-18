package main

// 线路来源：并发拉取公开 hosts 数据源，同时用本机 DNS 和内置池兜底。
// 拿够就开跑，不等最慢的那个源。

import (
	"bufio"
	"context"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

var hostSources = []string{
	"https://gitlab.com/ineo6/hosts/-/raw/master/hosts",
	"https://cdn.jsdelivr.net/gh/ineo6/hosts@master/hosts",
	"https://fastly.jsdelivr.net/gh/ineo6/hosts@master/hosts",
	"https://gcore.jsdelivr.net/gh/ineo6/hosts@master/hosts",
	"https://testingcf.jsdelivr.net/gh/ineo6/hosts@master/hosts",
	"https://raw.gitmirror.com/ineo6/hosts/master/hosts",
	"https://ghproxy.net/https://raw.githubusercontent.com/ineo6/hosts/master/hosts",
	"https://gh-proxy.com/https://raw.githubusercontent.com/ineo6/hosts/master/hosts",
	"https://raw.gitmirror.com/521xueweihan/GitHub520/main/hosts",
	"https://cdn.jsdelivr.net/gh/521xueweihan/GitHub520@main/hosts",
	"https://hub.gitmirror.com/https://raw.githubusercontent.com/ineo6/hosts/master/hosts",
	"https://raw.kgithub.com/ineo6/hosts/master/hosts",
}

const (
	sourceBudget = 1000 * time.Millisecond // 拉源最多等这么久
	sourceEnough = 3                       // 拿到这么多个源就不再等
)

func newHTTPClient(timeout time.Duration) *http.Client {
	return &http.Client{
		Timeout: timeout,
		Transport: &http.Transport{
			Proxy:                 nil,
			DialContext:           (&net.Dialer{Timeout: timeout}).DialContext,
			TLSHandshakeTimeout:   timeout,
			ResponseHeaderTimeout: timeout,
			DisableKeepAlives:     true,
		},
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) > 4 {
				return io.EOF
			}
			return nil
		},
	}
}

// fetchSources 并发拉所有源，够数就走，或者到点就走。
func fetchSources() map[string][]string {
	client := newHTTPClient(3 * time.Second)
	ch := make(chan map[string][]string, len(hostSources))
	for _, u := range hostSources {
		go func(u string) { ch <- fetchOne(client, u) }(u)
	}

	merged := map[string][]string{}
	got, ok := 0, 0
	deadline := time.After(sourceBudget)
	for i := 0; i < len(hostSources); i++ {
		select {
		case r := <-ch:
			got++
			if len(r) == 0 {
				continue
			}
			ok++
			for h, ips := range r {
				merged[h] = append(merged[h], ips...)
			}
			if ok >= sourceEnough {
				return merged
			}
		case <-deadline:
			return merged
		}
		if got == len(hostSources) {
			break
		}
	}
	return merged
}

func fetchOne(client *http.Client, u string) map[string][]string {
	req, err := http.NewRequest("GET", u, nil)
	if err != nil {
		return nil
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) GHSpeed/2.1")
	resp, err := client.Do(req)
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 512*1024))
	if err != nil {
		return nil
	}
	return parseHostsBody(string(body))
}

// parseHostsBody 解析 hosts 文本：IP host1 host2 ...
func parseHostsBody(body string) map[string][]string {
	res := map[string][]string{}
	sc := bufio.NewScanner(strings.NewReader(body))
	sc.Buffer(make([]byte, 64*1024), 1024*1024)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if i := strings.Index(line, "#"); i >= 0 {
			line = strings.TrimSpace(line[:i])
		}
		f := strings.Fields(line)
		if len(f) < 2 || net.ParseIP(f[0]) == nil {
			continue
		}
		for _, h := range f[1:] {
			h = strings.ToLower(strings.TrimSpace(h))
			if h == "" || !strings.Contains(h, ".") {
				continue
			}
			res[h] = append(res[h], f[0])
		}
	}
	return res
}

// seedFast 立刻给出能上手的东西：内置 IP 池，外加 DNS 和在线源的增量通道。
// 探测不用等它们，谁先到就先测谁。
func seedFast() (map[string][]string, chan map[string][]string) {
	base := map[string][]string{}
	for _, d := range domains {
		base[d.Host] = append(base[d.Host], d.IPs...)
	}
	more := make(chan map[string][]string, 2)
	var wg sync.WaitGroup
	wg.Add(2)
	go func() { defer wg.Done(); more <- seedFromDNS(domainNames()) }()
	go func() { defer wg.Done(); more <- fetchSources() }()
	go func() { wg.Wait(); close(more) }()
	return base, more
}

// mergeInto 把新拿到的候选并进总表，按 ip 去重。
func mergeInto(dst map[string][]string, seen map[string]map[string]bool, src map[string][]string) int {
	added := 0
	for h, ips := range src {
		h = strings.ToLower(strings.TrimSpace(h))
		if h == "" {
			continue
		}
		if seen[h] == nil {
			seen[h] = map[string]bool{}
		}
		for _, ip := range ips {
			if net.ParseIP(ip) == nil || strings.Contains(ip, ":") || seen[h][ip] {
				continue
			}
			if len(dst[h]) >= maxCandidates {
				continue
			}
			seen[h][ip] = true
			dst[h] = append(dst[h], ip)
			added++
		}
	}
	return added
}

// seedFromDNS 用本机 DNS 补充候选。
func seedFromDNS(hosts []string) map[string][]string {
	res := map[string][]string{}
	var mu sync.Mutex
	var wg sync.WaitGroup
	for _, h := range hosts {
		wg.Add(1)
		go func(host string) {
			defer wg.Done()
			ctx, cancel := context.WithTimeout(context.Background(), 600*time.Millisecond)
			defer cancel()
			ips, err := net.DefaultResolver.LookupHost(ctx, host)
			if err != nil {
				return
			}
			mu.Lock()
			defer mu.Unlock()
			for _, ip := range ips {
				if net.ParseIP(ip) != nil && !strings.Contains(ip, ":") {
					res[host] = append(res[host], ip)
				}
			}
		}(h)
	}
	wg.Wait()
	return res
}

func totalCount(m map[string][]string) int {
	n := 0
	for _, v := range m {
		n += len(v)
	}
	return n
}

func newRequestGet(url string) (*http.Request, error) {
	req, err := http.NewRequest("GET", url, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) GHSpeed/2.1")
	req.Header.Set("Accept", "*/*")
	return req, nil
}
