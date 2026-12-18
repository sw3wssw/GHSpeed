package main

// 实测层：不靠猜。真的从 GitHub 下载一段数据、真的敲一次上传入口。

import (
	"fmt"
	"io"
	"net/http"
	"time"
)

type speedResult struct {
	OK      bool
	Bytes   int64
	Elapsed time.Duration
	Err     string
}

func (s speedResult) KBps() float64 {
	if s.Elapsed <= 0 {
		return 0
	}
	return float64(s.Bytes) / 1024 / s.Elapsed.Seconds()
}

// measureDownload 从 GitHub 真实拉取一个仓库归档流，读满 2MB 就断开，
// 用真实字节数除以真实耗时，得到能拿去说事的下载速度。
func measureDownload() speedResult {
	const limit = 2 << 20

	client := newHTTPClient(20 * time.Second)
	req, err := newRequestGet("https://codeload.github.com/git/git/tar.gz/refs/heads/master")
	if err != nil {
		return speedResult{Err: "参数错误"}
	}
	req.Header.Set("Accept", "*/*")

	start := time.Now()
	resp, err := client.Do(req)
	if err != nil {
		return speedResult{Err: shortErr(err)}
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return speedResult{Err: fmt.Sprintf("HTTP %d", resp.StatusCode)}
	}

	n, cpErr := io.CopyN(io.Discard, resp.Body, limit)
	elapsed := time.Since(start)

	// 读满 limit 会返回 nil；文件本身更小会返回 EOF，两种都算成功
	if cpErr != nil && cpErr != io.EOF && cpErr != io.ErrUnexpectedEOF {
		return speedResult{Err: shortErr(cpErr)}
	}
	if n < 64*1024 {
		return speedResult{Bytes: n, Elapsed: elapsed, Err: "数据太少，测不准"}
	}
	return speedResult{OK: true, Bytes: n, Elapsed: elapsed}
}

// checkPushChannel 探一次 GitHub 的写入口。
// 未登录访问会返回 401，这恰恰说明这条路能走到 GitHub 的接收端。
func checkPushChannel() (bool, int, time.Duration) {
	client := newHTTPClient(10 * time.Second)
	req, err := newRequestGet("https://github.com/git/git.git/info/refs?service=git-receive-pack")
	if err != nil {
		return false, 0, 0
	}
	start := time.Now()
	resp, err := client.Do(req)
	if err != nil {
		return false, 0, 0
	}
	defer resp.Body.Close()
	lat := time.Since(start)
	ok := resp.StatusCode == 401 || resp.StatusCode == 200 || resp.StatusCode == 403
	return ok, resp.StatusCode, lat
}
