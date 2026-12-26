# WinRust 桌面空白右键：上游调查

**结论：** 在本次检索的 `HuhDept/WinRust` 公开 Issue/PR 中，未找到可供工作台向 WinRust **桌面空白右键**注册任意动作或子菜单的已发布接口，也未找到直接针对这个菜单的运行时注入方案。文件或文件夹右键支持 Shell 项，不代表桌面空白支持。

| 一手来源 | 核对结果 |
| --- | --- |
| [Issue #351](https://github.com/HuhDept/WinRust/issues/351) | 用户提出类似 Nilesoft Shell 的统一菜单和外部命令配置，并指出桌面/文件夹空白菜单和文件项菜单是分开的。维护者以近期未计划关闭，但明确欢迎 PR。 |
| [PR #1498](https://github.com/HuhDept/WinRust/pull/1498) · [实际补丁](https://github.com/HuhDept/WinRust/pull/1498/files) | 查询时仍开放。给文件、文件夹、文件夹空白菜单提供自定义动作或本地 EXE。`plugins/rust-explorer/src/desktop/menu.rs` 用 `!desk()` 同时限制自定义项显示和动作分发，因此照原样合并也不覆盖桌面空白。 |
| [PR #982](https://github.com/HuhDept/WinRust/pull/982) · [合入提交](https://github.com/HuhDept/WinRust/commit/88c0200) | 桌面与文件夹背景的「新建」子菜单读取 Windows `ShellNew` 文件类型，不是任意应用菜单。该 PR 不执行 `Handler` / `Command` 类型的条目。 |
| [PR #381](https://github.com/HuhDept/WinRust/pull/381) | 已合入，允许给桌面图标右键菜单应用 WinRust 主题；桌面图标右键与背景菜单仍是两条路径，不是背景菜单扩展。 |
| [Issue #553](https://github.com/HuhDept/WinRust/issues/553) | 已完成的桌面空白菜单整理，讨论的是 WinRust 内建菜单的分组，而非第三方扩展。 |

如果要争取上游支持，最贴近已有工作的切入点是讨论给 #1498 的用户菜单设置增加独立的「桌面空白」范围，不是要求上游内置万象工作台。即使未来支持本地 EXE，也要单独核对多个动作/子菜单、按需显示及退出后的处理，不假设已经具备。

未部署 PR 构建，未修改或运行 WinRust 代码。
