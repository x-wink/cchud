# CLAUDE.md

给 Claude Code / Codex / Antigravity 在本仓库工作时的指引。

通用协作约定（语言、提交粒度与推送时机、注释与文档风格、危险动作授权）见全局规则入口（`~/.claude/CLAUDE.md` / `~/.codex/AGENTS.md` / `~/.gemini/AGENTS.md`），是单一事实来源。本文件只写 cchud 特有的部分，不复述全局条目——复述必然漂移。

## 这是什么

`cchud` 是给 **Claude Code / Codex / Antigravity CLI (`agy`)** 三端共用的状态栏像素小兽，外加可选的通知钩子与实时状态源。`hud.js`（Claude Code / `agy`）输出三行真彩色 ANSI 状态栏，`codex-hud.js`（Codex 0.171+）经本地 stdio MCP 输出同款三行真彩色 UI 树，`hud-core.js` 收敛共用的像素造型、进度条与客户端主题色（忙碌态默认 Claude 陶土橙 `#d97757`、Codex 亮白 `#f4f4f5`、Antigravity 蓝紫 `#818cf8`，休息绿 `#4ade80`，等确认黄 `#facc15`）；`notify.js` 弹桌面通知 + 播提示音，`state.js` / `pet-hook` 把钩子事件记成状态文件，`pet-state` 是与桌宠共用的落盘契约。Node 侧**零依赖**、无构建步骤、无 `package.json`。README 与全部代码注释为中文。

## 跑起来 / 调试

Node 入口可直接运行。验证与构建：

```sh
cargo test --workspace --locked
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo build -p pet-hook --locked
CCHUD_TEST_PET_HOOK="$PWD/target/debug/pet-hook" node --test tests/hooks.test.js
```

Node 18+ 的内置测试器读取 `tests/fixtures/hooks.json`，Rust 同读这些夹具。指定二进制时还测试真实 CLI 的安装、委托与跨实现落盘一致；测试只碰临时目录，不弹通知。

手工预览可往 stdin 喂假的会话 JSON：

```sh
# 状态栏 —— 用假状态渲染（HUD_FAKE_STATE=busy|idle|bash|read|web|edit|wait 强制小兽姿态）
echo '{"context_window":{"used_percentage":42},"rate_limits":{"five_hour":{"used_percentage":63}},"model":{"display_name":"Opus 5"},"cost":{"total_cost_usd":1.23}}' | HUD_FAKE_STATE=busy node hud.js

# 通知 —— j.hook_event_name 选分支（"Notification" vs 其他 = Stop）；
# Notification 还要看 notification_type，只有阻断类才真的弹（见下方适配层）
echo '{"session_id":"t1","cwd":"/some/proj","hook_event_name":"Notification","notification_type":"permission_prompt","message":"needs Bash"}' | node notify.js

# 钩子状态源 —— 先模拟一个钩子事件，再用它渲染（CCHUD_STATE_DIR 把状态目录指到别处）
echo '{"hook_event_name":"PreToolUse","session_id":"t1","tool_name":"Bash"}' | CCHUD_STATE_DIR=/tmp/s node state.js
echo '{"session_id":"t1","transcript_path":"/tmp/t1.jsonl"}' | CCHUD_STATE_DIR=/tmp/s node hud.js

# 重新生成 preview.png 所截自的预览页
node tools/preview.js   # 输出 tools/preview.html
```

在 Windows 的 Git Bash 里跑这些命令时注意：`$TEMP` 之类含反斜杠的路径传给 `node -e` 会被吞掉转义符（`C:\Users\...` 变成 `C:Users...`），改用正斜杠路径。

## 架构

客户端差异集中在 `hook-adapter.js` / `crates/pet-hook/src/adapter.rs`，下游只消费归一事件，禁止在状态写入与通知里添加客户端分支。`config.js` 负责配置并为 Claude HUD 转导出旧的辅助函数。

- **`hud-core.js` / `hud.js` / `codex-hud.js`** —— `hud-core.js` 提供三端共用的小兽七态像素表（12 列固定宽度）、进度条、时间格式化、`.calls` 并行活动读取与按端忙碌色（`claudeColor` / `codexColor` / `agyColor`）；`hud.js` 是 Claude Code 与 Antigravity CLI 的 ANSI `statusLine` 入口，`codex-hud.js` 是 Codex 0.171+ `tui_extensions_statusline` 的 newline-delimited stdio MCP 提供方（输出 `col(gap:0)` + `preserveWhitespace:true` 的三行 `UiTree`）。状态解析优先采用 `pet-hook` / `state.js` 刚写入的钩子状态文件（含 `.calls` 并行调用活动标记）；Antigravity 与 Codex 下还融合宿主的实时运行态（Antigravity 的 `tool_confirmation_pending` 即刻变黄 `wait`，`ask_question` 阻断由钩子驱动，`reviewing` 表示本轮写过 Artifact 后的闲置审阅提示、按休息态处理；Codex 的 `waiting` 表示等待后台终端命令完成、按忙碌态处理，真实等确认由钩子驱动，`idle` / `ready` 即刻回绿），并分别解析 `agy` 的 `quota`（按激活模型自动匹配 `gemini-*` 或 `3p-*` 组）与 Codex 的 `account.rate_limits`（按 `window_minutes` 匹配 `5h` 与 `7d` 窗口）。Claude Code 无钩子时回落到扫 transcript（`j.transcript_path`）末尾约 40 行找最后一个有意义事件——assistant 的 `tool_use`/`thinking` → 忙，assistant 的 `text` → 闲，`user` 角色 → 忙（**不是**看文件 mtime，那会把「刚干完」判错），并用中断标记与 `IDLE_AFTER_MS` 补钩子盲区。颜色：忙 = 按客户端（Claude 橙 `#d97757`、Codex 白 `#f4f4f5`、Antigravity 蓝紫 `#818cf8`），闲 = 绿 `#4ade80`，等确认 = 黄 `#facc15`。待办从 transcript 读（Claude Task 事件，回落 `TodoWrite` 或 Antigravity `update_steps`）。尾行末尾是会话名（`config.js` 的 `agentInfo`，仅 Claude Code 读取**派生名**），非派生名及 Codex / Antigravity 统一回落项目名 + 会话短 id。`sessionRef` 打开时补 `[3bbce9]`，默认关。
- **`state.js` / `hook-state.js`** —— 前者是兼容入口：默认 Claude，`--client codex|antigravity` 指定其他客户端；本机有 `pet-hook` 就携原始输入与客户端标识委托，启动失败或旧二进制拒绝新参数时回退 Node 写方。后者消费归一事件，原子写 `<stateDir>/<session_id>.json`，维护 `.calls` 与 `.done` 并行调用配对，轮次结束/中断清理标记，会话结束删档。Claude 与 Codex 保持零 stdout；Antigravity 同步钩子按 protojson 严格解析 stdout，仅在 `--client antigravity` 时输出最小 JSON 应答（`PreToolUse` 回 `{"decision":"allow"}` 交回默认权限策略，其余事件与忽略输入回 `{}`）。
- **`notify.js`** —— 消费归一事件，只在 `done` 与 `wait` 时通知；未知事件、中断、子代理结束与闲置提醒静默（`--client antigravity` 时同样输出最小 JSON 应答）。`notificationFor()` 是可测试的纯决策出口。系统适配仍为 Windows PowerShell Toast + SoundPlayer、macOS osascript、Linux notify-send + paplay。不用 detached + unref，Windows 会在父进程退出时回收子进程。
- **`config.js`** —— 配置优先级为 CLI > 环境变量 > 文件 > `DEFAULTS`。文件依次找 `--config` / `$CCHUD_CONFIG`、脚本旁 `cchud.config.json`、`~/.cchud.json`。新增项加进 `DEFAULTS`，布尔项记得归一。`doneTitle` / `needTitle` 替换 `{name}`。
- **Hook 适配层** —— Claude 的通知分类、工具名与活跃会话登记只在适配层解释；Codex 把 `PermissionRequest` 归一为 `Notification/wait`、`apply_patch` 为 `edit`，阻断输入工具进入 wait，`Interrupt` 为无完成通知的 idle，轮内 compact 后保持 think，身份为 `Codex #短id`。Antigravity 读驼峰 protojson（`hookEventName`、`conversationId`、`toolCall`、`workspacePaths`、`executionId`），忽略与当前会话不同的 `parentConversationId` / `rootConversationId` 子代理事件（外部命令钩子会剥离 `internal_only` 的 `parentConversationId`，靠 `rootConversationId` 识别）；`PreInvocation` 首步归一为 `UserPromptSubmit/think`、后续步为 `PostToolBatch/think`，`ask_question` 为 `Notification/wait`（取首题作提示），`Stop` 在 `USER_CANCELED`/`ERROR` 时归一为 `Interrupt/idle`、在 `fullyIdle: false`（后台任务或子代理仍在跑）时保持 `PostToolBatch/think`，身份为 `AGY #短id`。两端均不读 Claude 登记。
- **`crates/pet-hook`** —— `adapter.rs` 提供各客户端的配置路径、事件集合、输入归一、stdout 应答与身份；`hook.rs` 只管归一事件与落盘；`setup.rs` 负责共用安装流程。`setup` 默认只装 Claude，`--client codex|antigravity|all` 显式扩展，备份、幂等、卸载只删自己的条目。Codex 写 `$CODEX_HOME/hooks.json`，安装后用户需 `/hooks` 信任，`SessionEnd` 同步且三秒超时，其余状态钩子异步；Antigravity 写 `$GEMINI_CONFIG_DIR/hooks.json`（默认 `~/.gemini/config/hooks.json`，CLI / App / IDE 共用）的顶层命名 bundle `"pet-hook"`（`SessionStart`/`PreInvocation`/`Stop` 为扁平 handler 数组，`PreToolUse`/`PostToolUse` 带 `matcher: "*"` 包装）。
- **`crates/pet-state`** —— 字段只加不减、缺省可读；`event` 保留现有消费者识别的词汇，`source` / `source_event` / `session_id` / `turn_id` 只供溯源。可选 `live_lock` 由适配层探测，共用 `session_alive` 检查操作系统锁，确认结束才让读方离队；未知保守保留，不改变七态与调用标记契约。边界见 [会话活性说明](docs/roadmaps/session-liveness.md)。
- **`hud.sh`** —— macOS/Linux 启动器，只是 `exec node hud.js`。Windows 直接调 `node hud.js`（见 README）。

## 约定

- 终端输出用真彩色 ANSI（`\x1b[38;2;r;g;b`）与 Unicode 方块字符；`hud.js` 里的小兽艺术字（`row1`/`row2`/`row3`）**对齐敏感**——列宽由 `padW` 手工调过，改动务必小心。
- Claude Code 传入的一切都当作不可信 / 可能残缺：每个 `JSON.parse` 与文件读取都包在 try/catch 里，出错退化成空值或缺字段，绝不抛异常。
- `cchud.config.json` 与 `.cchud.json` 已 gitignore（用户本地配置）；要提交示例改动请改 `cchud.config.example.json`。
- 涉及 Claude Code 自身行为（钩子事件、`notification_type` 取值、字段结构）的判断，别凭记忆写——从本机 `claude.exe` 里查证（`grep -a` 能直接搜到字符串与相邻代码），版本差异很大。
