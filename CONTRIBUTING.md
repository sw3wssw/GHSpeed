# 参与贡献

谢谢你愿意帮 GHSpeed 变得更好！提 Issue、改代码、补文档都欢迎。

## 提 Issue

- 用仓库自带的模板（Bug 反馈 / 功能建议）。
- 反馈问题时请写清楚：Windows 版本（10 还是 11）、当时是不是校园网、报错页面截图或「复制诊断信息」的内容。
- 不要贴自己的 GitHub 密码、令牌、Cookie。

## 提 Pull Request

1. Fork 本仓库，从 `main` 拉一个分支，例如 `fix/hosts-crlf`。
2. 只改必要的东西，一个 PR 只做一件事。
3. 改到 `rust/src-tauri/src/hosts.rs`（hosts 安全核心）时，必须保证 `cargo test` 全部通过：
   ```powershell
   # 单元测试不需要管理员权限：用 GHSPEED_NO_MANIFEST=1 关掉 requireAdministrator 清单
   $env:GHSPEED_NO_MANIFEST = '1'
   cd rust/src-tauri
   cargo test --lib
   ```
   三组零残留向量（LF / CRLF / 极简 hosts）的还原 MD5 和字节数一个都不能变。
4. 改界面时编辑 `rust/ui-src/`，再运行 `node rust/tools/compress-ui.mjs` 重新生成 `rust/ui/`（需要 Bun，默认 `D:/Tools/bun/bun.exe`，可用 `BUN_EXE` 覆盖）；提交前自己跑一遍 `cargo build --release`，并在真机上点一遍「开始加速 → 退出」，确认 hosts 还原干净。
5. Commit 信息用大白话写清楚改了什么；PR 描述里说清楚「为什么改」和「怎么验证的」。

## 红线（PR 不会被合并的情况）

- 安装证书、装驱动、设系统代理、写服务 / 计划任务 / 开机自启、常驻托盘或后台。
- 界面或 README 联网加载字体、图标、脚本、样式。
- 加入遥测、统计、广告，或往第三方服务器传数据。
- 改动 `legacy-go/` 目录（那是 2.1.0 的历史存档，必须原样保留）。
- 把协议改成允许售卖（本项目是 MIT + Commons Clause，禁止售卖）。

## 目录速览

| 路径 | 是什么 |
|---|---|
| `rust/src-tauri/src/` | Rust 后端：`hosts` 安全核心、`probe` 探测、`sources` 线路来源、`verify` 实测、`domains` 域名、`winsys` 系统层、`pipeline` 主流程、`lib.rs` 命令层 |
| `rust/ui-src/` | 3.1 可读前端源码（未压缩、带注释），改界面在这里改 |
| `rust/ui/` | 随程序打包的压缩前端（`index.html`、`styles.css`、`app.js`，由 `rust/tools/compress-ui.mjs` 生成） |
| `rust/tools/` | 开发辅助：`compress-ui.mjs` 前端压缩、图标生成器、CDP 截图小工具 |
| `rust/src-tauri/icons/` | 程序图标（液态玻璃风，多尺寸 ico + png） |
| `legacy-go/` | 2.1.0 旧版 Go 工程，原样存档 |
| `docs/BENCHMARK.md` | 同机 Go vs Rust 基准、界面性能基准、零残留实测 |
| `docs/raw/` | 上述实测的原始日志 |
| `docs/bench/` | 可复现基准脚本：`bench_gui.mjs`（真机）、`bench_ui.mjs` / `bench_paint.mjs`（界面） |
| `screenshots/` | 3.1 截图（16 张） |