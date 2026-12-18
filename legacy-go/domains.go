package main

// GitHub 全家桶域名清单 + 每个域名的内置候选 IP（在线源全挂时兜底）。
// 探测量控制：每个域名最多保留 maxCandidates 个候选。

import "strings"

const maxCandidates = 12

type domainSpec struct {
	Host  string
	IPs   []string
	Group string
}

var domains = []domainSpec{
	// 主站与接口
	{"github.com", []string{"140.82.112.3", "140.82.113.3", "140.82.114.3", "140.82.116.3", "20.205.243.166", "20.27.177.113"}, "主站"},
	{"www.github.com", []string{"140.82.112.3", "140.82.113.3", "20.205.243.166"}, "主站"},
	{"api.github.com", []string{"140.82.112.5", "140.82.113.5", "140.82.114.5", "20.205.243.168"}, "主站"},
	{"gist.github.com", []string{"140.82.112.4", "140.82.113.4", "20.205.243.167"}, "主站"},
	{"github.io", []string{"185.199.108.153", "185.199.109.153", "185.199.110.153", "185.199.111.153"}, "主站"},
	{"github.blog", []string{"185.199.108.153", "185.199.109.153"}, "主站"},
	{"githubstatus.com", []string{"140.82.112.17", "140.82.113.17"}, "主站"},
	{"uploads.github.com", []string{"140.82.112.3", "140.82.113.3", "20.205.243.166"}, "主站"},
	{"central.github.com", []string{"140.82.112.3", "140.82.113.3"}, "主站"},

	// 静态资源、头像、图片
	{"github.githubassets.com", []string{"185.199.108.154", "185.199.109.154", "185.199.110.154", "185.199.111.154"}, "页面资源"},
	{"avatars.githubusercontent.com", []string{"185.199.108.133", "185.199.109.133", "185.199.110.133", "185.199.111.133"}, "页面资源"},
	{"avatars0.githubusercontent.com", []string{"185.199.108.133", "185.199.111.133"}, "页面资源"},
	{"avatars1.githubusercontent.com", []string{"185.199.108.133", "185.199.111.133"}, "页面资源"},
	{"avatars2.githubusercontent.com", []string{"185.199.108.133", "185.199.111.133"}, "页面资源"},
	{"avatars3.githubusercontent.com", []string{"185.199.108.133", "185.199.111.133"}, "页面资源"},
	{"avatars4.githubusercontent.com", []string{"185.199.108.133", "185.199.111.133"}, "页面资源"},
	{"avatars5.githubusercontent.com", []string{"185.199.108.133", "185.199.111.133"}, "页面资源"},
	{"camo.githubusercontent.com", []string{"185.199.108.133", "185.199.111.133"}, "页面资源"},
	{"media.githubusercontent.com", []string{"185.199.108.133", "185.199.111.133"}, "页面资源"},
	{"user-images.githubusercontent.com", []string{"185.199.108.133", "185.199.111.133"}, "页面资源"},
	{"private-user-images.githubusercontent.com", []string{"185.199.108.133", "185.199.111.133"}, "页面资源"},
	{"objects.githubusercontent.com", []string{"185.199.108.133", "185.199.109.133", "185.199.110.133", "185.199.111.133"}, "页面资源"},

	// 代码、发布包、克隆下载
	{"raw.githubusercontent.com", []string{"185.199.108.133", "185.199.109.133", "185.199.110.133", "185.199.111.133"}, "代码与下载"},
	{"gist.githubusercontent.com", []string{"185.199.108.133", "185.199.111.133"}, "代码与下载"},
	{"codeload.github.com", []string{"140.82.112.9", "140.82.113.9", "140.82.114.9", "20.205.243.165"}, "代码与下载"},
	{"nodeload.github.com", []string{"140.82.112.9", "140.82.113.9"}, "代码与下载"},
	{"github-releases.githubusercontent.com", []string{"185.199.108.133", "185.199.111.133"}, "代码与下载"},
	{"release-assets.githubusercontent.com", []string{"185.199.108.133", "185.199.111.133"}, "代码与下载"},
	{"objects-origin.githubusercontent.com", []string{"185.199.108.133", "185.199.111.133"}, "代码与下载"},
	{"github.global.ssl.fastly.net", []string{"199.232.69.194", "151.101.0.194", "151.101.64.194", "151.101.128.194", "151.101.192.194"}, "代码与下载"},
	{"assets-cdn.github.com", []string{"185.199.108.153", "185.199.109.153", "185.199.110.153", "185.199.111.153"}, "代码与下载"},
	{"raw.github.com", []string{"185.199.108.133", "185.199.111.133"}, "代码与下载"},
}

func domainNames() []string {
	out := make([]string, 0, len(domains))
	for _, d := range domains {
		out = append(out, d.Host)
	}
	return out
}

// isGitHubHost 判断一条 hosts 记录是否属于 GitHub，用于清理冲突项。
func isGitHubHost(h string) bool {
	h = strings.ToLower(h)
	return strings.Contains(h, "github") ||
		strings.Contains(h, "githubusercontent") ||
		strings.HasPrefix(h, "ghcr.io")
}
