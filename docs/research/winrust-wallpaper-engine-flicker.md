# WinRust 与 Wallpaper Engine 闪烁：上游调查

核对日期：2026-12-26。当前最相关的上游问题是 **#1232**；官方承认该组合会闪烁，但公开描述比本机现象更宽，不能据此认定完全相同。

| 一手来源 | 核对结果 |
| --- | --- |
| [WinRust v0.8.8](https://github.com/HuhDept/WinRust/releases/tag/v0.8.8)、[v0.8.9](https://github.com/HuhDept/WinRust/releases/tag/v0.8.9) | 两版均在 **Known issues** 写有 “Flicker with Wallpaper Engine (#1232)”，并非已修复。v0.8.9 另有跨显示器移动窗口闪烁的修复 [#2121](https://github.com/HuhDept/WinRust/pull/2121)，与静止桌面上的组件闪烁不同。 |
| [Issue #1232](https://github.com/HuhDept/WinRust/issues/1232) | 尚未关闭。报告者在 WinRust v0.8.7 + Steam Wallpaper Engine 上看到登录后壁纸与 WinRust 静态背景争夺桌面宿主，Wallpaper Engine 反复重启、闪烁。[项目成员回复](https://github.com/HuhDept/WinRust/issues/1232#issuecomment-8010282073) 表示当时未修复。 |
| [PR #2967](https://github.com/HuhDept/WinRust/pull/2967) | 明确针对 #1232。提案为 Windows 11 24H2+ 改用单一桌面壁纸宿主，并调整层级与接管顺序；作者指出旧路径可能有双宿主冲突和两秒一次的全屏缓冲重建。查询时仍开放、未合并，[有要求修改的审查](https://github.com/HuhDept/WinRust/pull/2967#pullrequestreview-6513134467)；作者未在活动桌面会话里实测 Steam Wallpaper Engine 登录接管。 |
| [PR #2529](https://github.com/HuhDept/WinRust/pull/2529) | 是另一条已合并的 Windows 10 兼容修复，实测系统为 22H2；不能把它当作本机 Windows 11 26H2 的 #1232 已修复。 |

本机 Windows 11 26H2（26300.9974）运行 `rust-explorer.exe` 和 Wallpaper Engine；运行中的 WinRust 桌面二进制未提供可核实的版本字段。2026-12-26 17:46:37（本地）主屏组件闪烁时，ETL 记录到主屏硬件合成层两次裁剪变化，间隔约 6.5 毫秒，Wallpaper Engine 画面参与了合成；万象未重设区域，未观察到 Wallpaper Engine 反复重启。上游 #1232 和本机证据均指向桌面宿主与壁纸合成的交互，但不证明是同一条触发链。原始证据仍留在本地 `%LOCALAPPDATA%\NexusHub\flicker-captures\desktop-flicker-20261226-094642-834Z.etl`，未纳入仓库或上传。

跟踪 #2967 的合并、发布后，可在保持万象悬停修复的情况下，用相同主屏壁纸和组件布局复测。未安装或运行上游 PR 构建。
