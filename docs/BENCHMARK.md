# 同机基准与真机验证记录

本文记录 2026-12-18 在同一台 Windows 11（26300）笔记本、同一个校园网下，对旧版 Go 2.1.0、Rust 3.0.0、3.0.1 和 3.1.0 做的真实测试。3.1.0 的界面压缩、微基准与绘制基准见第 8 节。所有原始日志都在 [`raw/`](raw/)，没有补测、没有编数据；失败样本同样保留。3.0.0 的旧界面截图已归档到 `raw/legacy-3.0.0-screenshots/`，正文里仍按原文件名引用。

## 1. 最终产物（3.0.1）

| 项目 | 值 |
|---|---|
| 文件 | `dist/GHSpeed.exe`（单文件，无控制台黑窗） |
| 大小 | 4,957,696 字节（约 4.73 MiB） |
| SHA256 | `47959EBB49A4ACAF5FD41CFCAF65CE6DA7C7B84FA1819C4BD8F74EF9B5022200` |
| MD5 | `DCF33D64B8D4EF41D25E5D16FABB4A9E` |
| 版本信息 | FileVersion / ProductVersion 3.0.1，FileDescription GHSpeed |
| 清单 | 内嵌 `requireAdministrator`（用户账户控制会弹 UAC） |
| 构建 | `cargo build --release`（不带 `debug-port` 测试特性），Rust 1.100.1 MSVC x64 |

3.0.0 历史产物：5,022,208 字节（约 4.79 MiB），SHA256 `101454D8B2DD9C530AB87177CD73A384DA2186BD9367B948F78B2173D54E649E`，MD5 `f4ec4278b25a89a6d56d7f81d36ccc25`。旧版对比对象：`legacy-go/dist/GHSpeed.exe`，5,602,304 字节，MD5 `5d7b72eb7f54d98ecbdeb539ad6346f6`。`legacy-go/` 28 个源码文件与原始 zip 逐文件比对 0 差异（见 `raw/legacy-integrity.txt`）。

## 2. 基准口径

- **Go 2.1.0**：`docs/bench/bench_legacy.py` 用伪终端驱动旧版控制台界面，从界面标记读 `ui_ms`（界面就绪）、`find`（开始测速前）、`fail_page` / 结果页和 `total`；同时记录 hosts 前后 MD5。
- **Rust 3.0.0**：`docs/bench/bench_gui.mjs` 启动带临时调试端口的测试构建（`--features debug-port`，与正式版仅差调试端口），通过 WebView2 CDP 点「开始加速」，计时到结果页 DOM 渲染完成，并读取应用自己记录的历史条目；退出后核对 hosts 前后 MD5。
- 两个脚本都在管理员上下文运行，同一网络、同一台机器，时间集中在 13:47–14:57。
- 测试构建与正式版使用同一份业务源码和前端资源；正式版仅去掉了远程调试端口，体积与行为一致。

## 3. 结果总表

| 版本 | 运行次数 | 成功 | 成功耗时（从点击到结果页） | 失败 |
|---|---|---|---|---|
| Go 2.1.0（旧版） | 6 | 0 | — | 6 次全部「线路全试过了，一条都连不上」，约 1.57–2.05 s 失败页 |
| Rust 3.0.0（新版） | 5 | 3 | 5.95 s / 6.45 s / 33.87 s | 2 次（13.47 s，32.92 s） |

### Rust 3.0.0 逐次明细

| 记录 | 结果 | 总耗时 | 重试 | 线路 IP | 延迟 | 下载速度 | 说明 |
|---|---|---|---|---|---|---|---|
| `raw/rust-run-1.json` | 失败 | 13.47 s | 第 3 次仍失败 | — | — | — | 早期构建，hosts 已还原 |
| `raw/rust-run-2.json` | 成功 | 6.45 s | 1 次通过 | 20.27.177.113 | 154 ms | 751 KB/s | hosts 前后 MD5 一致 |
| `raw/rust-run-3.json` | 失败 | 32.92 s | 第 3 次仍失败 | — | — | — | 首轮已有可用线路，写入后实测未通过，自动回滚 |
| `raw/rust-run-4.json` | 成功 | 5.95 s | 1 次通过 | 20.27.177.113 | 174 ms | 1163 KB/s | 22 个域名，hosts 前后 MD5 一致 |
| `raw/rust-r36.json` | 成功 | 33.87 s | 第 3 次成功 | 20.27.177.113 | 102 ms | 863 KB/s | 21 个域名；成功后保持运行做 R36 端到端验证，截图 `raw/legacy-3.0.0-screenshots/04-success-dark.jpg` |

- 3 次成功样本：平均 **15.42 s**，中位数 **6.45 s**，最快 **5.95 s**；其中两次是一次通过（5.95 s、6.45 s，平均 6.20 s）。
- 5 次运行整体成功率 3/5；其中 33.87 s 那次是在校园网对 `github.com` 的窗口间歇性关闭后靠自动重试完成的。
- 所有失败样本的 `hosts_restored` 均为 `true`，hosts 前后 MD5 都是 `6d46a58691bb86f6795c40193622b52e`。

### Go 2.1.0 逐次明细

| 记录 | 结果 | UI 就绪 | 失败页总耗时 | hosts 前后 MD5 |
|---|---|---|---|---|
| `raw/legacy-run-1.json` | 失败 | 55.0 ms | 2.09 s | 一致（未改动） |
| `raw/legacy-run-2.json` | 失败 | 45.2 ms | 1.57 s | 一致（未改动） |
| `raw/legacy-run-3.json` | 失败 | 46.8 ms | 1.62 s | 一致（未改动） |
| `raw/legacy-run-4.json` | 失败 | 44.6 ms | 1.84 s | 一致（未改动） |
| `raw/legacy-run-5.json` | 失败 | 45.2 ms | 2.05 s | 一致（未改动） |
| `raw/legacy-run-6.json` | 失败 | 45.4 ms | 1.62 s | 一致（未改动） |

旧版每次都在「测速度」阶段报「线路全试过了，一条都连不上」。期间单独用 `curl` 访问 `github.com` 当时可返回 200，也尝试过 `GODEBUG=tlsmlkem=0` 关闭 Go 后量子 TLS（run-6），旧版仍然失败；具体原因未查明，不再花时间。对应屏幕文本留在 `raw/legacy-run-*.screen.txt`。

### 关于 R37（总耗时不慢于旧版）的如实说明

R37 要求新版总耗时不慢于旧版。本轮旧版 Go 2.1.0 在当前校园网 6 次全部在测速阶段失败，没有取得任何一次成功样本，因此**无法给出「双方都成功」时的同机同网络耗时对比**，R37 未能严格验证。

能确认的是：

- 同机同网络下，Rust 3.0.0 成功 3 次（最快 5.95 s，平均 15.42 s，其中两次一次通过约 6 s），旧版 Go 2.1.0 6 次全部失败；新版在当前网络下可用性明显更高。
- 交接资料里旧版在此前网络环境下约 1.96–2.43 s 是历史数据，不是本轮同机实测，不能直接拿来对比。

## 4. R36 真机端到端（加速后实际读写 GitHub）

发生在那次 33.87 s 成功的加速期间（hosts 生效，IP 20.27.177.113）。详细记录见 `raw/r36-smoke-test.txt`。

| 步骤 | 结果 |
|---|---|
| 系统 Edge 打开 `https://github.com/` | 成功，已登录账号，截图 `raw/legacy-3.0.0-screenshots/15-edge-github-home.jpg` |
| 新建公开仓库 | `POST /user/repos` 201，耗时 4.39 s，`sw3wssw/ghspeed-smoke-test` |
| 上传文件 | `PUT .../contents/hello.txt` 201，耗时 1.26 s，commit `55f40504038f83bd3c41876e49e6fed3a2b4a96b`，blob `82bbbf2506e09ab2a68e8b51a911994aa59c2786` |
| 更新文件 | 再次 PUT 200，耗时 1.28 s，commit `176df159d9637e0cb1d770763ba31574f7b728be`，blob `e028641ed3062626ef3962f5cf521239a7f5096f` |
| 下载仓库 zip | `codeload.github.com` 200，0.52 s，491 字节，解压含 `ghspeed-smoke-test-main/hello.txt`（压缩包存 `raw/ghspeed-smoke-test.zip`） |
| `git clone` | 在窗口关闭时 25 s 超时，未成功；校园网对 `github.com` 的 SNI 窗口呈间歇性关闭，期间 API 与 codeload 仍可通 |
| Edge 打开冒烟仓库页面并截图 | 未完成：窗口关闭后页面超时；窗口打开时曾加载出 `sw3wssw/GHSpeed` 空仓库页（AX 可读），但未能及时截到冒烟仓库页面 |

## 5. 强杀自愈、零残留与空闲退出

记录见 `raw/self-heal.txt`。

- 一次加速成功后进程被外部终止，留下加速态 hosts（MD5 `a2ad01da0adb68458c067d53d3679a40`，含 `GHSPEED BEGIN/END` 标记），机器上已无 ghspeed 进程。
- 以管理员身份重新启动 `ghspeed.exe` 5 秒后：hosts 自动回到原始 MD5 `6d46a58691bb86f6795c40193622b52e`，标记数量 0，末尾恢复 `140.82.112.4 github.com`，`C:\ProgramData\GHSpeed` 备份目录不存在。
- 应用内 `check_clean`：6 项全部通过（hosts 已还原 / 加速条目已清除 / 旧记录已恢复 / 临时备份已删除 / 没有安装任何证书 / 没有后台进程），`all_ok=true`。
- 空闲态调用 `exit_app`：进程退出，hosts 仍为原始 MD5，备份目录不存在（没加速就一个字节都不碰）。
- 正式版 `dist/GHSpeed.exe` 在管理员上下文启动后窗口正常显示（桌面截图 `raw/legacy-3.0.0-screenshots/16-final-exe-idle.jpg`），关闭窗口后进程结束、hosts 保持原始 MD5、无备份目录残留。

## 6. 单元测试与未逐项完成的真机项

- `cargo test --lib`：16 个单元测试全部通过（`GHSPEED_NO_MANIFEST=1` 跳过清单，非管理员可跑）；覆盖 hosts 还原（LF / CRLF / 极简 hosts 等 3 组向量）、冲突标注、只读属性、BOM / 末尾换行、旧版标记兼容、域名表 32 域名 / 94 条候选 / 去重 40 IP 等。
- 未逐项完成的真机项（如实列出）：
  - 「连续开→关 5 次全部成功」：受校园网窗口间歇性关闭影响，未连续成功 5 次；本轮实际记录为 5 次运行 3 次成功、失败样本均自动回滚，空闲关闭与强杀自愈另行验证通过。
  - hosts 冲突 / CRLF 真机场景：由单元测试和三组零残留向量覆盖，未单独做真机手工注入测试。
  - 中英切换：已按用户要求取消，只保留简体中文界面与中文文档。

## 7. 3.0.1 极简界面重做后的真机复测

3.0.1 把整套界面推翻重做为低饱和「播放器风」，后端安全核心不变；`docs/bench/bench_gui.mjs` 的选择器已适配新 DOM（`#view-idle / #view-run / #view-success / #view-fail`、`.step-name / .step-msg`）。

### 3 次管理员真机完整加速

| 记录 | 时间 | 结果 | 总耗时 | 主站 IP | 延迟 | 下载速度 | 写入域名 | 尝试轮次 |
|---|---|---|---|---|---|---|---|---|
| 第 1 次 | 16:14:57 | 成功 | 5,512 ms | 20.27.177.113 | 163 ms | 989 KB/s | 23 | 1 |
| 重新加速 | 16:15:33 | 成功 | 4,669 ms | 20.27.177.113 | 99 ms | 1,521 KB/s | 24 | 1 |
| 最新测试版 | 16:25:09 | 成功 | 4,778 ms | 20.27.177.113 | 129 ms | 1,318 KB/s | 24 | 1 |

- 3 次全部 1 轮通过，平均 **4,986 ms**，中位数 **4,778 ms**，最快 **4,669 ms**；写入 23–24 个域名，其中 1 条旧记录被临时注释并在退出时恢复。
- 最新一次明细：候选 189 条、可用 95 条，来源为内置 94 条 + DNS 90 条 / 30 域名 + 在线 12 源（3 个可用：fastly.jsdelivr.net、gcore.jsdelivr.net、cdn.jsdelivr.net·GitHub520，共 32/32/40 条）；实测 5 项全过（204 / 389 / 872 / 411 / 343 ms），下载 2 MB 用 1.55 s，实测步耗时 1.55 s；六步耗时 0 / 2.03 s / 1.17 s / 2 ms / 20 ms / 1.55 s。
- 3 条真实记录已进入使用记录抽屉（`screenshots/10-history-dark.png`，对应本机 `history.json`）。

### 退出、取消与零残留

| 场景 | 实测结果 |
|---|---|
| 加速中「停止并还原」 | 回到空闲态，toast「已停止，hosts 已还原」；hosts MD5 回到基线 `6D46A58691BB86F6795C40193622B52E`；`check_clean` 6 项全过（hosts 已还原 / 加速条目已清除 / 旧记录已恢复 / 临时备份已删除 / 没有安装任何证书 / 没有后台进程） |
| 加速中点右上角 × | 点 × 前 0.8 s 已进入「测速度」；点 × 后 1.4 s 检查：进程已结束、hosts 回到基线 MD5、`%LOCALAPPDATA%\GHSpeed\WebView2` 已删除、数据目录只剩 `history.json` 与 `settings.json` |
| 在线成功态点右上角 × | 点 × 后 1.3 s 检查：进程已结束、hosts 回到基线 MD5、`WebView2` 已删除、数据目录只剩 `history.json` 与 `settings.json` |
| 正式版 exe 管理员启动烟测 | 窗口正常显示、响应正常；关闭后进程结束、hosts 保持基线 MD5、`WebView2` 已删除 |
| 仅测速 | 3 步跑完不写 hosts，展示最快的 20 条线路；主按钮变「开始加速」，hosts MD5 保持基线 |
| 非管理员失败（免清单测试构建） | 3 轮后回到失败页「没有权限修改系统设置」，给出重试 / 复制诊断 / 检查残留入口；正式版内嵌 `requireAdministrator`，正常启动不会进入该状态 |
| 960×640 最小窗口 | 空闲页与成功页布局无溢出、无横向滚动 |
| 设置迁移 | 旧配置缺少 `auto_open` 时自动重置为 `theme=system`、`sound=true`、`auto_open=false` 并回写，已实测 |

### 3.0.1 截图索引

`screenshots/` 下 14 张均为 3.0.1 真机截图（1080×720 WebView2 原始帧；`01/03/05/07/08/10` 为深色，`02/04/06/09/11/12/13/14` 为浅色）：

- `01-idle-dark.png` / `02-idle-light.png`：空闲主界面（含真实上次结果）。
- `03-running-dark.png` / `04-running-light.png`：加速中六步进度与实时数字（真实运行抓拍）。
- `05-success-dark.png` / `06-success-light.png` / `07-success-detail-dark.png`：真实成功页首屏与向下滚动后的来源 / 域名明细。
- `08-settings-dark.png` / `09-settings-light.png`：精简后的设置弹窗。
- `10-history-dark.png` / `11-history-light.png`：使用记录抽屉（深色含 3 条真实成功记录）。
- `12-clean-light.png`：检查残留 6 项全过。
- `13-speedtest-light.png`：仅测速结果页。
- `14-failed-light.png`：失败页。

### 关于 3.0.1 的 R37 说明

3.0.1 的 3 次成功样本平均 4.99 s，比 3.0.0 的 3 次成功样本平均 15.42 s 更快；但旧版 Go 2.1.0 依然没有同机成功样本（0/6），所以「双方都成功时的严格耗时对比」仍不成立，结论只到「同机同网络下 3.0.1 显著快于 3.0.0 历史样本，且旧版 Go 2.1.0 全部失败」。

## 8. 3.1.0 精简液态玻璃版：代码量、界面性能与复测

3.1.0 不推翻 3.0.0 的液态玻璃视觉，只做「减法」：静态 DOM + 类切换 + 懒渲染，去掉 4 个巨大动态光斑与噪点层；可读源码在 `rust/ui-src/`，经 `rust/tools/compress-ui.mjs` 压成 `rust/ui/` 再打包。网络探测、hosts 安全核心与 3.0.x 相同，因此这一节不重复粘贴 3.0.0 的历史原始日志。

### 8.1 最终产物（3.1.0）

| 项目 | 值 |
|---|---|
| 文件 | `dist/GHSpeed.exe`（单文件，无控制台黑窗） |
| 大小 | 4,962,304 字节（约 4.73 MiB；比 3.0.1 的 4,957,696 字节多 4,608 字节） |
| SHA256 | `29C1033A1174DACCAB5783A82D2F5D2EBD6D147F0C35AE4DD876E063709A810E` |
| MD5 | `EE0D04C2E96F208372D95B2F9140D2FF` |
| 版本信息 | FileVersion / ProductVersion 3.1.0，FileDescription GHSpeed |
| 清单 | 内嵌 `requireAdministrator`（已用 `mt.exe` 提取确认） |
| 构建 | `cargo build --release`（不带 `debug-port` 测试特性、不设 `GHSPEED_NO_MANIFEST`） |
| 烟测 | 管理员启动窗口正常显示；关闭后进程结束、hosts 保持基线 MD5 `6D46A58691BB86F6795C40193622B52E`、`WebView2` 缓存目录已删除 |

### 8.2 前端代码量（3.0.0 → 3.1.0）

| 文件 | 3.0.0 | 3.1.0 打包产物 | 变化 |
|---|---|---|---|
| `index.html` | 18,145 B | 19,656 B | +8.3%（静态骨架 + 20 个 SVG symbol） |
| `styles.css` | 50,775 B | 29,514 B | **-41.9%** |
| `app.js` | 53,517 B | 29,323 B | **-45.2%** |
| **合计** | **122,437 B** | **78,493 B** | **-35.9%** |

- 可读源码 `rust/ui-src/`：`index.html` 22,872 B、`styles.css` 37,473 B、`app.js` 40,130 B，合计 100,475 B（不随程序打包）。
- 压缩手段：CSS 变量与 108 个连字符 class 短名化（HTML id 全部保留）、HTML 去注释 / 标签间空白、Bun 1.4.5 压缩 CSS 与 JS；`node rust/tools/compress-ui.mjs` 可复现出完全相同的 78,493 B。
- **如实说明**：未达到字面「代码量减半」——三件套字节数减少 35.9%，JS 逻辑减少 45.2%；界面 HTML 因改为静态骨架并内联 SVG symbol 而略增。程序 exe 也比 3.0.1 大 4,608 字节（体积主要受 Rust 二进制影响，前端节省约 44 KB 并没有让最终 exe 变小）。

### 8.3 界面微基准（`docs/bench/bench_ui.mjs`）

方法：Edge（Chromium）无头 + mock Tauri，`--disable-gpu`，分别加载 3.0.0 参考 UI 与 3.1.0 最终压缩 UI；每项 5 次采样取中位数，强制 `document.body.offsetHeight` 触发布局。复现命令（需把路径换成本机对应目录）：

```powershell
node docs/bench/bench_ui.mjs 300 D:/Rust/v300-ref/rust/ui 9461
node docs/bench/bench_ui.mjs 310 D:/GHSpeed/rust/ui 9462
```

| 测试项 | 3.0.0 中位数 | 3.1.0 中位数 | 提升 |
|---|---|---|---|
| `home_only_idle`（设置 → 首页空闲，200 次/采样） | 1.7475 ms | 0.7030 ms | **2.49×** |
| `home_only_success`（设置 → 首页成功态，150 次/采样） | 3.8980 ms | 1.1773 ms | **3.31×** |
| `progress_updates`（`gh://run` progress 事件，3000 次/采样） | 0.0103 ms | 0.0064 ms | **1.61×** |
| `step_cycle`（6 个步骤事件轮转，200 次/采样） | 0.0525 ms | 0.0065 ms | **8.08×** |

- `step_cycle` 最接近「10×」（8.08×）；其余为 1.6–3.3×。**网络加速耗时与 3.0.0 同量级，不能宣称「加速速度提升 10 倍」。**

### 8.4 绘制基准（`docs/bench/bench_paint.mjs`）

方法：同一套 Edge 无头配置，1.2 秒 rAF 统计帧率与最大帧间隔，再连续截 12 张 JPEG 取中位数；`gpu=0` 表示加 `--disable-gpu` 走软件光栅。

```powershell
node docs/bench/bench_paint.mjs 300 D:/Rust/v300-ref/rust/ui 9471 1   # GPU
node docs/bench/bench_paint.mjs 310 D:/GHSpeed/rust/ui 9472 1
node docs/bench/bench_paint.mjs 300 D:/Rust/v300-ref/rust/ui 9473 0   # 软件光栅
node docs/bench/bench_paint.mjs 310 D:/GHSpeed/rust/ui 9474 0
```

| 模式 | 版本 | rAF 帧率 | 最大帧间隔 | 截图中位耗时 | 截图最快 |
|---|---|---|---|---|---|
| GPU | 3.0.0 | 209.6 FPS | 43.7 ms | 31.4 ms | 28.9 ms |
| GPU | 3.1.0 | 239.4 FPS | 8.4 ms | 26.9 ms | 24.0 ms |
| 软件光栅 | 3.0.0 | 15.9 FPS | 116.7 ms | 339.4 ms | 251.5 ms |
| 软件光栅 | 3.1.0 | **60.7 FPS（3.82×）** | 16.8 ms | **52.4 ms（6.48×）** | 31.4 ms |

GPU 模式下两者都超过 200 FPS（提升约 14%）；去掉了大面积动态 blur 后，软件光栅模式从明显掉帧恢复到满 60 FPS，截图耗时降到约 1/6.5。

### 8.5 3.1.0 真机加速与功能复测

| 时间 | 结果 | 总耗时 | 主站 IP | 延迟 | 下载速度 | 写入域名 | 尝试轮次 | 备注 |
|---|---|---|---|---|---|---|---|---|
| 18:56:57 | 成功 | 6.11 s | 20.27.177.113 | 93 ms | 869 KB/s | 21 | 1 | 候选 182 / 可用 73；实测 5/5；上传通道 401 打通；分组 7/8/4/2 |
| 18:57:52 | 成功 | 5.67 s | 20.27.177.113 | 94 ms | 1.19 MB/s（1221 KB/s） | 25 | 1 | 候选 190 / 可用 80；实测 5/5；上传通道 401 打通；来源内置 94 + DNS 89（29 域名）+ 在线源 3/12 |

- 两次成功的完整结果 JSON 已保存到本机 `history.json`（`last_result` 为 18:57:52 那次），其中 25 个域名分别归入「主站 / 页面资源 / 代码与下载 / 其他」，`screenshots/` 的成功页截图即使用这份真实数据渲染。
- 失败样本（真实记录，均自动还原、无 `hosts.bak`、`check_clean` 6/6）：18:59:03 与 18:59:25「没有权限修改系统设置」（16.20 s / 14.03 s，免清单非管理员构建，3 轮后失败）；19:02:38「线路质量太差，网页和 git 都通不了」（10.64 s，3 轮，候选 182 / 可用 53，无可用 git 线路）。
- 最终压缩 UI 的无头自动化复核 **26/26 通过**：空闲 / 成功 / 失败三态、中文分组、上传通道中性标签、诊断复制字段完整、主题切换、浏览器单选与恢复「不自动打开」、重新扫描、打开数据目录、仅测速进度与结果、记录列表、清空确认与取消、首次引导 3 步与落盘、系统主题解析、关于页版本与仓库按钮、重看引导、960×640 下首页 / 记录 / 设置 / 关于 / 成功页无横向溢出。
- `cargo test --lib`：**17 个测试全部通过**；新增 `hosts::tests::test_failed_write_cleans_fresh_backup` 验证「写 hosts 失败且 hosts 未动时会删掉本次新建的备份和 `.meta`」。
- **复制诊断信息说明**：此前自动化用 CDP 无焦点点击时，`navigator.clipboard.writeText` 因 `Document is not focused` 被拒绝，回退 `execCommand('copy')` 后剪贴板停留在旧内容，看起来像字段为空；将 WebView 窗口聚焦后重测，剪贴板内容包含时间、结果、尝试次数、总耗时、候选 / 可用、六步明细与说明，已确认不是应用 bug。

### 8.6 3.1.0 截图索引

`screenshots/` 下 16 张（1080×720）：

- `01-idle-dark.png` / `02-idle-light.png`：空闲首页（浅色含 18:57:52 真实最佳线路摘要）。
- `03-running-dark.png` / `04-running-light.png`：加速中六步进度与实时数字（模拟真实事件流的状态渲染）。
- `05-success-dark.png` / `06-success-light.png` / `07-success-detail-dark.png`：使用 18:57:52 真实成功结果渲染的成功页首屏与滚动到底部的来源 / 耗时明细。
- `14-failed-light.png`：使用 19:02:38 真实失败报告渲染的失败页。
- `08-settings-dark.png` / `09-settings-light.png`：两列对称设置页。
- `10-history-dark.png` / `11-history-light.png`：使用本机真实 `history.json` 5 条记录渲染的使用记录页。
- `12-clean-light.png`：检查残留 6 项全过弹窗；`13-speedtest-light.png`：仅测速结果 10 条。
- `15-onboarding-dark.png`：首次启动三步引导；`16-about-dark.png`：关于页。

说明：上述静态截图是用最终压缩后的 `rust/ui/` 在 Edge（Chromium 无头，与 WebView2 同内核）里注入真实 `last_result` / 历史记录 / 失败报告后渲染的，不是用画图软件拼的；运行中 / 仅测速的中间状态由 mock 事件驱动。真机运行画面已在本轮验证中通过 WebView2 CDP 截图核对过布局与交互（详见 CHANGELOG 3.1.0）。