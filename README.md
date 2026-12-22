# cchud

> Claude Code 状态栏小兽 —— 一只会随状态切换姿势的像素小兽，外加上下文 / 用量 / 模型 / 花费一目了然。

`cchud` 是给 **Claude Code / Codex / Antigravity CLI (`agy`)** 三端共用的状态栏像素小兽：三端共用同一状态目录、七态契约、实时通知与三行终端状态栏（忙碌态默认按客户端配色：Claude 陶土橙 `#d97757`、Codex 亮白 `#f4f4f5`、Antigravity 蓝紫 `#818cf8`；休息绿 `#4ade80`；等确认黄 `#facc15`）。

## 效果

![cchud 状态栏预览](preview.png)

上图为同一脚本在六种状态下的实际输出：**思考中 / 跑命令 / 翻找文件 / 联网搜索 / 敲键盘**（橙色，小兽站立，头顶 badge 区分在干什么）与**等你输入**（绿色，小兽蜷缩低头打盹）。

显示内容：

- **小兽姿势 + 颜色 + 头顶 badge** —— 当前在干什么：思考 `?` / 跑命令 `>_` / 翻找 `⌕` / 搜索 `@` / 敲键盘 `I` / 等你 `zᶻ`，注册[实时状态源](#实时状态源hooks可选)后还有黄色的等确认 `!`。默认读会话日志的最后一个有意义事件推断（比看文件 mtime 更准，详见[状态推断的原理与限制](#状态推断的原理与限制)）；注册实时状态源后改由 hooks 即时驱动。
- **ctx** —— 上下文窗口占用百分比，后跟暗灰窗口上限小字（如 `200k`、`1M`）。
- **5h / 7d** —— 5 小时 / 7 天用量额度，带重置倒计时（`↻`）。
- **进度条颜色** —— 绿(<60%) / 黄(60-85%) / 红(≥85%)。
- **尾行** —— 待办完成数（`✓3/5`）、模型名（自动补齐 `effort` / `reasoning_level` 推理档位；Claude Code `/fast` 与 Codex `Fast` 模式亮起黄色 `⚡`，Codex `Ultrafast` 亮起 `⚡⚡`，Antigravity 非默认执行模式显示 `[auto]` / `[plan]` / `[accept-edits]`）、本次花费、累计时长，末尾是**会话名**（跨会话通信用的寻址代号，见[多会话辨识](#多会话辨识会话名--寻址代号)）。待办兼容三套机制：Claude 新版 **Task 系统**（`TaskCreate`/`TaskUpdate` 事件流，正序重放重建任务与状态）优先，其次老版 **TodoWrite** 快照与 Antigravity **update_steps** 快照。此外若有「比主日志更新的活动子代理日志」（`<主会话id>/subagents/agent-*.jsonl`），优先取它的待办，否则用主会话自己的。

## 安装

需要本机有 [Node.js](https://nodejs.org/)（任意较新版本即可，脚本无依赖）。

把仓库克隆到任意位置：

```sh
git clone https://github.com/x-wink/cchud.git
```

然后编辑 `~/.claude/settings.json`，加入 `statusLine` 字段。

### macOS / Linux

```jsonc
{
  "statusLine": {
    "type": "command",
    "command": "/path/to/cchud/hud.sh",
    "refreshInterval": 2
  }
}
```

记得给启动器加可执行权限：`chmod +x /path/to/cchud/hud.sh`。

### Windows

直接用 `node` 调用 `hud.js`（注意 JSON 里反斜杠要转义）：

```jsonc
{
  "statusLine": {
    "type": "command",
    "command": "node \"C:\\path\\to\\cchud\\hud.js\"",
    "refreshInterval": 2
  }
}
```

保存后重启 Claude Code（或新开会话）即可生效。

## 提醒（可选）

`notify.js` 可在 Claude Code 需要你时弹**桌面通知 + 播提示音**，方便你挂着别的事时被叫回来。它借助 Claude Code 的两类钩子，并用不同提示音区分场景，凭声音即可分辨：

| 钩子           | 触发时机                       | 提示音（Windows）              |
| -------------- | ------------------------------ | ------------------------------ |
| `Stop`         | 答完、把控制权交还给你         | 前台提示音 `Windows Foreground.wav` |
| `Notification` | **卡住了，必须你操作才能继续** | 铃声 `Ring01.wav`              |

`Notification` 事件的具体事由（如「需要授权使用 Bash」）由 Claude Code 通过 stdin 的 `message` 给出，直接作通知正文。

只有**真正阻断流程**的 `Notification` 才会响（授权 / 选择 / 输入对话框），判定与状态栏的「等确认」同一套口径，见[什么算「等确认」](#什么算等确认)。其余一律静默——尤其是闲置提醒 `idle_prompt`：它在会话闲置到阈值（默认 75 分钟）时发出，文案是 "Claude is waiting for your input"，但那时候会话**已经答完并通知过你一次了**，再响一次铃只会让你白跑一趟。

跨平台：Windows 用 PowerShell WinRT Toast + 系统提示音，macOS 用 `osascript`，Linux 用 `notify-send` + `paplay`。

在 `settings.json` 里和 `statusLine` 同级加入 `hooks`（两类指向同一个脚本，脚本内部按事件类型自动区分）：

```jsonc
{
  "hooks": {
    "Stop": [
      { "hooks": [{ "type": "command", "command": "node \"C:\\path\\to\\cchud\\notify.js\"" }] }
    ],
    "Notification": [
      { "hooks": [{ "type": "command", "command": "node \"C:\\path\\to\\cchud\\notify.js\"" }] }
    ]
  }
}
```

通知标题里会带上项目名与会话名（见[多会话辨识](#多会话辨识会话名--寻址代号)），多个会话同时跑时一眼能认出是谁在叫你。Windows 上若通知没弹出，检查「设置 → 系统 → 通知」与「专注助手 / 勿扰模式」是否屏蔽了通知（提示音不受勿扰影响，仍会响）。

## pet-hook：Rust 版钩子写方（oxforge pet 桌宠共用）

`crates/pet-hook` 是 `state.js` 的 Rust 继任：同一口径、写同一个状态目录（`~/.cchud/state`，可经 `CCHUD_STATE_DIR` 或 `~/.cchud.json` 的 `stateDir` 改），`hud.js` 照读，
[oxforge-pet 桌宠](https://oxforge.xwink.fun/pet/) 也读它。它单文件、不依赖 Node、不往 stdout 写，跑在你的权限下，所以连同契约包 `crates/pet-state` 一起开源在这里。

```sh
brew install x-wink/tap/pet-hook                               # macOS / Linux;桌宠本体是 brew install --cask x-wink/tap/oxforge-pet
cargo install --git https://github.com/x-wink/cchud pet-hook   # 或从 Releases 取平台二进制,改名为 pet-hook(.exe)放进 PATH
pet-hook setup            # 把九个事件的钩子幂等写进 ~/.claude/settings.json（写前备份 .bak）
pet-hook setup --dry-run  # 只看会改什么;--uninstall 只删自己加的;--settings <路径> 另指
```

`setup` 认 `CLAUDE_CONFIG_DIR`，会把旧的 `pet --hook` 注册换成自己的路径，别的钩子与键序原样保留。手工注册的等价写法见下一节，把 `state.js` 换成 `pet-hook` 的绝对路径即可。
已经注册着 `state.js` 的不用改：它发现本机有 `pet-hook`（`PET_HOOK` 环境变量、`PATH`、`~/.cargo/bin`）就整段委托给它，没有才自己写——两套写方只有一份口径。

## Codex 接入（实时状态与通知）

实现状态、验证与交接见 [兼容路线图](docs/roadmaps/claude-codex-hooks.md)。

安装本仓构建的 `pet-hook` 后执行：

```sh
pet-hook setup --client codex --dry-run
pet-hook setup --client codex
# 同时安装 Claude Code / Codex / Antigravity：pet-hook setup --client all
# 卸载 Codex：pet-hook setup --client codex --uninstall
```

缺省的 `pet-hook setup` 仍只配置 Claude Code。Codex 写 `$CODEX_HOME/hooks.json`（默认 `~/.codex/hooks.json`），Claude 写 `$CLAUDE_CONFIG_DIR/settings.json`（默认 `~/.claude/settings.json`）；`--settings <配置.json>` 可为单个客户端另指文件。安装幂等、保留别人的配置、已有文件写前备份为同名 `.bak`。Codex 接入需要 `pet-hook 0.2.0` 或更新版本。

Codex 新开会话后需要在 **`/hooks` 审查并信任**这些钩子，否则不会运行。若配置关闭了 `[features].hooks`，需要先启用。见 [Codex 官方 Hooks 文档](https://learn.chatgpt.com/docs/hooks)。

| 行为 | Claude Code | Codex | 共用结果 |
| --- | --- | --- | --- |
| 提交 | `UserPromptSubmit` | `UserPromptSubmit` | `think` |
| 工具开始 | `PreToolUse` | `PreToolUse` | 按工具分态；Codex `apply_patch` 为 `edit`、shell 为 `Bash` |
| 工具结束 | `PostToolUse` / `PostToolUseFailure` | `PostToolUse`，含命令失败 | `think`；并行调用标记保留仍在跑的调用 |
| 审批 / 输入 | 阻断类 `Notification` | `PermissionRequest` / `request_user_input` 工具开始 | `wait`，提示需要处理 |
| 答完 | `Stop` | `Stop` | `idle`，提示答完 |
| 中断 | HUD / 桌宠的 Claude 日志兜底 | `Interrupt` | Codex 立即 `idle`、清调用标记，不提示答完 |
| 结束 | `SessionEnd` | `SessionEnd` | 清理会话档与调用标记 |

Codex 的 `PermissionRequest` 表示进入审批流程，其他 Hook 可能自动放行；这时 `wait` 可能短暂出现，后续工具结束事件会解除。同步输入工具 `request_user_input` 会提示需要处理，异步提问不算阻断。托管网页搜索不发工具 Hook，不能保证显示 `web`；经 shell 读文件仍显示 `bash`。`SessionStart` 的 `compact` 来源表示轮内压缩后继续，保持 `think`。子代理结束不算主会话答完。会话身份显示项目名与 `Codex #短id`，不读取 Claude 的会话登记。

直接关闭终端窗口可能来不及运行 `SessionEnd`。适配层在检测到 Codex 写者锁时把可选 `live_lock` 凭据写入状态，桌宠在共享后台卸载会话并释放锁后退场。Codex 0.172.0 默认在最后一个订阅者离开且会话空闲 60 秒后卸载。详见 [会话活性说明](docs/roadmaps/session-liveness.md)。

Codex `0.171.0+` 同样支持通过实验特性 `tui_extensions_statusline` 挂载同款三行小兽状态栏（`codex-hud.js`，常驻本地 stdio MCP 提供方，亮白色小兽 + `ctx / 5h / 7d` 双窗口限额 + `pet-hook` 实时动作）。在 `~/.codex/config.toml` 中加入：

```toml
[features]
tui_extensions_statusline = true

[tui]
status_line_provider = { server = "cchud", tool = "statusline" }

[mcp_servers.cchud]
command = "node"
args = ["/path/to/cchud/codex-hud.js"]
```

重启 Codex 后即自动显示（也可在 `/statusline` → `Choose a status line provider` 中查看或切换）。

如需桌面通知，在 Codex 的 `hooks.json` 已有 `hooks` 下合并下列条目，保留 `setup` 写入的状态钩子。通知仍需 Node：

```json
{
  "hooks": {
    "Stop": [{ "hooks": [{ "type": "command", "command": "node \"/path/to/cchud/notify.js\" --client codex", "async": true }] }],
    "PermissionRequest": [{ "hooks": [{ "type": "command", "command": "node \"/path/to/cchud/notify.js\" --client codex", "async": true }] }],
    "PreToolUse": [{ "matcher": "^request_user_input$", "hooks": [{ "type": "command", "command": "node \"/path/to/cchud/notify.js\" --client codex", "async": true }] }]
  }
}
```

不装 Rust 写方时，也能把 Codex 上述八类事件的状态命令手动注册为 `node "/path/to/cchud/state.js" --client codex`。工具事件不加 matcher。`SessionEnd` 同步且 `timeout: 3`，其他事件可加 `async: true`；`state.js` 发现新版 `pet-hook` 就委托，旧二进制拒绝客户端参数或启动失败则回退 Node 写方。两条链路的事件语义由同一批夹具校验。

状态档的 `event` 是共用语义，保留现有读方识别的事件词汇（如审批归一为 `Notification`）；`source`、`source_event`、`session_id`、可选的 `turn_id` 用于溯源。新增字段可缺省，旧状态档与旧读方仍可用。各客户端差异集中在 `hook-adapter.js` 与 `crates/pet-hook/src/adapter.rs`，状态写入与通知不判断客户端。

## Antigravity 接入（实时状态与通知）

Antigravity CLI（`agy`）、桌面 App 与 IDE 共用全局钩子配置 `~/.gemini/config/hooks.json`（可通过 `GEMINI_CONFIG_DIR` 改配置目录；注意 `~/.gemini/antigravity-cli/settings.json` 不会加载钩子）：

```sh
pet-hook setup --client antigravity --dry-run
pet-hook setup --client antigravity
# 卸载 Antigravity：pet-hook setup --client antigravity --uninstall
```

Antigravity 的 `hooks.json` 顶层是命名钩子集，`setup` 只维护其中的 `"pet-hook"` 条目，保留同一文件里的其他钩子集（Antigravity 接入需要 `pet-hook 0.3.0` 或更新版本）：

- `SessionStart`、`PreInvocation`、`Stop` 为扁平 handler 数组；`PreToolUse`、`PostToolUse` 带 `matcher: "*"` 分组包装。
- Antigravity 同步执行钩子并用 protojson 解析 stdout：`--client antigravity` 对 `PreToolUse` 输出 `{"decision":"allow"}`（交回后续钩子与默认权限策略，不绕过授权门禁），其余事件输出 `{}`。
- `PreInvocation` 首步（`invocationNum == 0`）记为 `UserPromptSubmit/think`，后续步记为 `PostToolBatch/think` 清理上一批被拒调用；`PreToolUse` 按工具分流到 `bash`（`run_command` / `manage_task`）、`read`（`read_file` / `grep_search` 等）、`web`（`search_web` / `read_url_content` / `browser_*`）、`edit`（`edit_file` / `write_file` 等），`ask_question` 进入黄色 `wait` 并展示首题文案。
- `Stop` 在 `fullyIdle: false`（后台异步命令或子代理仍在运行、等待唤醒）时保持 `think` 不提前报答完；`USER_CANCELED` 与 `ERROR` 记为 `Interrupt/idle` 且静默；与当前会话不同的 `rootConversationId` / `parentConversationId` 子代理事件直接忽略，不抢主会话状态。会话身份显示项目名与 `AGY #短id`。
- Antigravity 没有 `SessionEnd` 钩子，但打开会话期间持有 `<appDataDir>/presence/<conversationId>.lock` 排他锁；适配层从 `transcriptPath` 的 `brain` 祖先定位该锁写入 `live_lock`，会话关闭释放锁后桌宠即刻退场。

Antigravity CLI（`agy`）同样支持挂载同款三行小兽状态栏（自动按当前所选模型组匹配 `gemini-*` 或 `3p-*` 的 **5h + 7d 双进度条**、融合 `pet-hook` 工具姿态与授权/提问确认黄色告警、不把 Artifact 审阅提示 `reviewing` 误报为待确认、展示 `update_steps` 待办进度与花费）。在 `~/.gemini/antigravity-cli/settings.json` 中配置：

```json
{
  "statusLine": {
    "type": "command",
    "command": "node \"/path/to/cchud/hud.js\"",
    "enabled": true
  },
  "usageIndicators": []
}
```

> 若 Node 由 `nvs` / `nvm` 管理、不在非交互 `sh -c` 的默认 `PATH` 中，将 `command` 中的 `node` 写为 `which node` 查到的绝对路径。

如需桌面通知，可在 `~/.gemini/config/hooks.json` 新增独立命名钩子集：

```json
{
  "cchud-notify": {
    "Stop": [{ "type": "command", "command": "node \"/path/to/cchud/notify.js\" --client antigravity", "timeout": 15 }],
    "PreToolUse": [{ "matcher": "ask_question", "hooks": [{ "type": "command", "command": "node \"/path/to/cchud/notify.js\" --client antigravity", "timeout": 15 }] }]
  }
}
```

## 实时状态源（hooks，可选）

默认的状态推断靠扫会话日志，受「落盘时机」限制——比如思考内容要整块结束才写入，思考期间状态栏拿不到任何新信息。`state.js` 提供另一条实时链路：注册为一组 Claude Code 钩子后，Claude Code 会在**事件发生的瞬间**同步调用它，它把「此刻在干嘛」写进 `~/.cchud/state/<会话id>.json`，`hud.js` 发现该文件后即优先采用（日志推断退为兜底）。收益：

- **按下回车立刻进入「思考中」**——不用等任何内容落盘；
- **工具执行前就切好姿态**——`PreToolUse` 带确切工具名，长命令全程姿态正确；
- **新增黄色「等确认 `!`」状态**——终端弹出必须你操作才能继续的交互（授权 / 选择 / 输入）时整只小兽变黄，这是日志推断给不了的。判定口径见[什么算「等确认」](#什么算等确认)。

在 `settings.json` 的 `hooks` 里把下列事件都指向 `state.js`（`Stop` / `Notification` 与 notify.js 并存，同一事件的 `hooks` 数组可以放多个命令）。全部加 `"async": true`：钩子在后台跑、完全不阻塞 Claude Code 主流程——代价是极小概率相邻事件写入乱序、状态短暂偏差，下个事件自然纠正，对状态展示这种「尽力而为」的用途是正确取舍：

```jsonc
{
  "hooks": {
    "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "node \"C:\\path\\to\\cchud\\state.js\"", "async": true }] }],
    "PreToolUse":       [{ "hooks": [{ "type": "command", "command": "node \"C:\\path\\to\\cchud\\state.js\"", "async": true }] }],
    "PostToolUse":      [{ "hooks": [{ "type": "command", "command": "node \"C:\\path\\to\\cchud\\state.js\"", "async": true }] }],
    "SessionStart":     [{ "hooks": [{ "type": "command", "command": "node \"C:\\path\\to\\cchud\\state.js\"", "async": true }] }],
    "SessionEnd":       [{ "hooks": [{ "type": "command", "command": "node \"C:\\path\\to\\cchud\\state.js\"", "async": true }] }],
    "Stop": [
      { "hooks": [
        { "type": "command", "command": "node \"C:\\path\\to\\cchud\\notify.js\"" },
        { "type": "command", "command": "node \"C:\\path\\to\\cchud\\state.js\"", "async": true }
      ] }
    ],
    "Notification": [
      { "hooks": [
        { "type": "command", "command": "node \"C:\\path\\to\\cchud\\notify.js\"" },
        { "type": "command", "command": "node \"C:\\path\\to\\cchud\\state.js\"", "async": true }
      ] }
    ]
  }
}
```

细节与兜底（实现见 `state.js` / `hud.js` 的 `resolveState`）：

- 用户**中断 / 秒取消不触发任何钩子**，hook 状态会停在忙态。`hud.js` 用日志里的中断标记（比 hook 事件新即回休息）和 60 秒悬挂超时兜底，行为与纯日志推断一致。「等确认」同样过这道检查——ESC 掉授权对话框不发钩子，不兜底就会一直黄着。
- 状态文件比日志旧超过 10 分钟视为**钩子失联**（如中途卸载），自动退回日志推断；超过 24 小时的陈旧状态文件会被顺手清理。
- 状态目录可用 `stateDir` 配置（`CCHUD_STATE_DIR` / 配置文件同名字段）。

## 什么算「等确认」

黄色的「等确认 `!`」只有一个含义：**终端弹出了必须你操作才能往下走的交互，Claude 的流程被阻断在这里**。不阻断流程的通知一律不算。

Claude Code 的 `Notification` 钩子并不只在「需要你」时触发，它用 `notification_type` 区分事由。判定表（实现见 `config.js` 的 `notificationState`，`state.js` 与 `notify.js` 共用同一份，保证状态栏和提示音口径一致）：

| `notification_type`                          | 含义                     | 状态     | 响铃 |
| -------------------------------------------- | ------------------------ | -------- | ---- |
| `permission_prompt` / `worker_permission_prompt` | 授权对话框，**阻断**     | 等确认 🟡 | ✅   |
| `elicitation_dialog` / `elicitation_url_dialog`  | 输入对话框，**阻断**     | 等确认 🟡 | ✅   |
| `agent_needs_input`                          | 代理要你输入，**阻断**   | 等确认 🟡 | ✅   |
| `elicitation_response` / `elicitation_complete`  | 你已答复，阻断解除       | 思考中 🟠 | —    |
| `idle_prompt`                                | 闲置到阈值的提醒，不阻断 | 休息中 🟢 | —    |
| `auth_success` / `agent_completed` / `push_notification` / `computer_use_exit` | 杂项，与「谁在等谁」无关 | 不改变   | —    |

老版本 Claude Code 不带 `notification_type` 字段（那时 `Notification` 本就只在需要用户时触发），缺字段时视同「等确认」。

**`idle_prompt` 尤其要单独拎出来说**：它是会话闲置到阈值（`CLAUDE_CODE_IDLE_THRESHOLD_MINUTES`，默认 75 分钟）后发的提醒，文案就叫 "Claude is waiting for your input"——听起来像在等你，其实**恰恰是最闲的时候**，没有任何东西被阻断。把它算作「等确认」会让一类会话全程误报：你让 A 会话去指挥 B 会话干活，A 派完活就空等结果，闲够 75 分钟后整个等待期都停在黄色，而它本该是绿色的休息中。

「等确认」的退出同样靠钩子：你答复后的 `PostToolUse` / `elicitation_response` 会把状态推走。若你直接 **ESC 掉对话框**——这不触发任何钩子——`hud.js` 用 transcript 里的中断标记兜底回「休息中」（见 `resolveState`）。

## 多会话辨识（会话名 = 寻址代号）

多开会话时，尾行末尾显示**会话名**——就是 Claude Code 里跨会话通信用的那个代号，`Message from @xwink-console-7a`、`sent to xwink-console-7a`、`ListAgents` 里的名字，都是同一串：

```
✓3/5  ·  Opus 5 $1.23 ⧗2h  ·  xwink-console-7a
                              ~~~~~~~~~~~~~~~~
                                  会话名
```

来源是 `~/.claude/sessions/<pid>.json`（`CLAUDE_CONFIG_DIR` 生效）里的 `name`。**原样显示、不截断、不加任何前缀**——照着念能指认、复制出来就能直接给这个会话派活。

多会话协作时的典型用法：指挥会话要给某个终端派活，你把它状态栏上的名字念给指挥会话，它就能 `SendMessage` 过去。

**只显示自动派生的名字**（`xwink-console-7a` 这种「项目目录名 + 随机后缀」）。会话一旦有了自动标题或被 `/rename`，Claude Code 会把那个名字写进**终端标题栏**，状态栏再印一遍就是重复——那时尾行改回**项目名 + 会话短 id**（`xwink-console #0fb4082f`，会话 id 前 8 位 = UUID 第一段），代号照着标题栏念即可。

- 读不到会话名时（旧版 Claude Code、非 CLI 入口）也走这条回落。
- 打开 `sessionRef` 会补上 `ListAgents` 里的那截 ref：派生名后面跟 `cchud-96 [3bbce9]`，回落时则用它替掉短 id（`xwink-console [ed8eb7]`）。ref = `sha256("session:" + 该会话的 messaging socket 路径)` 的十六进制前 6 位，照抄 Claude Code 的算法算出来，同名会话靠它区分。
- 通知 toast 里则**总是带会话名**（超过 12 字截断）：toast 不在终端里，看不到标题栏。

各段都能单独关掉，见下方配置表的 `sessionName` / `sessionRef` / `projectName` / `sessionId` / `sessionIdLen`。

## 自定义称呼与文案

小兽的称呼、状态栏两种状态文本、通知标题/正文都可自定义。称呼默认为 **小螃蟹**。解析优先级：**CLI 参数 > 环境变量 > 配置文件 > 默认值**。

| 字段         | 默认值              | 用途                          |
| ------------ | ------------------- | ----------------------------- |
| `name`       | `小螃蟹`            | 称呼，用于通知标题里的 `{name}` |
| `busyLabel`  | `吭哧吭哧 …`        | 状态栏「忙碌」文本            |
| `idleLabel`  | `zᶻ  ✓ 等你`        | 状态栏「等你」文本            |
| `waitLabel`  | `等确认 …`          | 状态栏「等授权/等输入」文本（需注册[实时状态源](#实时状态源hooks可选)） |
| `claudeColor`| `#d97757`           | Claude Code 忙碌态小兽颜色（陶土橙） |
| `codexColor` | `#f4f4f5`           | Codex 忙碌态小兽颜色（亮白）  |
| `agyColor`   | `#818cf8`           | Antigravity 忙碌态小兽颜色（蓝紫） |
| `doneTitle`  | `{name} · 等你了`   | 通知标题（答完）              |
| `doneBody`   | `答完了，回来看看 ✓`| 通知正文（答完）              |
| `needTitle`  | `{name} · 需要你`   | 通知标题（需要授权/等待输入） |
| `needBody`   | `需要你处理一下`    | 通知正文兜底（Claude 未给 message 时） |
| `sessionName`| `true`              | 尾行 / 通知标题是否显示会话名（见[多会话辨识](#多会话辨识会话名--寻址代号)） |
| `sessionRef` | `false`             | 会话名后是否再补一截 ref（`[3bbce9]`，同名会话消歧用） |
| `projectName`| `true`              | 取不到会话名时的回落：尾行显示项目目录名 |
| `sessionId`  | `true`              | 取不到会话名时的回落：尾行显示会话短 id |
| `sessionIdLen`| `8`                | 会话短 id 取前几位（2–36，默认 8 = UUID 第一段） |
| `sessionsDir`| `~/.claude/sessions`| Claude Code 活跃会话的登记目录（会话名与 ref 从这里读） |

**配置文件（推荐，一次配置两个脚本共用）**：把 `cchud.config.example.json` 复制为 `cchud.config.json`（脚本同目录）或 `~/.cchud.json`，按需修改。也可用 `--config <path>` 或环境变量 `CCHUD_CONFIG` 指定路径。

**命令行参数**（写进 `settings.json` 的 command 里）：

```jsonc
"command": "node \"C:\\path\\to\\cchud\\hud.js\" --name 大龙虾 --idle-label \"钳子等你~\""
```

**环境变量**：`CCHUD_NAME`、`CCHUD_BUSY_LABEL`、`CCHUD_IDLE_LABEL` 等（字段名大写下划线）。

## 状态推断的原理与限制

未注册[实时状态源](#实时状态源hooks可选)时，小兽的姿态通过**读取会话日志（transcript）的最后一个有意义事件**推断——而非看文件 mtime：

- assistant 调 `Bash` → 跑命令 `>_`；调 `Read/Grep/Glob` 等 → 翻找中 `⌕`；调 `WebSearch/WebFetch` → 搜索中 `@`；调 `Edit/Write` 等 → 敲键盘 `I`；仅思考或调其他工具 → 思考中 `?`；给出完整文字回复 → 休息中 `zᶻ`。
- 工具结果（`tool_result`）会被跳过、回溯到对应的工具调用判断姿态；中断标记 `[Request interrupted by user…]` 会被识别为「休息中」。
- 同一轮里「开场白文字」与随后的工具调用是**分开落盘**的两条记录：只有 `stop_reason` 为收尾（`end_turn`）的文字才算「答完 → 休息中」；若仍是 `tool_use`（或记录尚未写完），说明后面还要继续调工具，判为忙——避免长任务里开场白先落盘、工具调用还没落盘时**误判成休息**。

### 建议开启定期刷新（`refreshInterval`）

Claude Code 的状态栏默认**只在「有新助手消息」时刷新**——你**提交消息**这个动作本身不触发刷新。所以不加配置时，从你发消息到 Claude 开始响应的这段时间，状态栏会冻结在上一帧（看起来像「装睡」）。在 `statusLine` 里加上 `refreshInterval`（单位秒，最小 1）让它定期重绘即可解决（安装示例里已包含）。

### 已知限制（受 Claude Code 机制约束，非脚本能完全消除）

1. **短操作的姿态只会一闪而过**：assistant 消息要整条生成完才落盘，读一个文件、跑一条快命令这类毫秒级动作，对应姿态往往来不及显示。只有长任务（耗时命令、大范围检索）才会稳定停在对应姿态。
2. **「正在等待响应」与「提交后秒取消」无法即时区分**：Claude Code 取消时既不触发任何 hook，也不在日志留下可识别痕迹，两者的日志状态完全一致。为避免秒取消后**永久**卡在「思考中」，脚本采用兜底——一条用户输入悬挂超过 **60 秒**仍无任何响应跟进，即判定为已取消 / 久挂并回到「休息中」（`claude --resume` 回来也借此自愈）。代价是秒取消后需等这段时间才回休息；阈值在 `hud.js` 的 `IDLE_AFTER_MS` 可调。

## 调试

事件回归与静态检查：

```sh
cargo test --workspace --locked
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo build -p pet-hook --locked
CCHUD_TEST_PET_HOOK="$PWD/target/debug/pet-hook" node --test tests/hooks.test.js
```

Node 测试使用内置测试器，无第三方依赖；需要 Node 18 或更新版本。`CCHUD_TEST_PET_HOOK` 指向刚构建的二进制时，还会验证两端安装、静默委托与 Rust / Node 落盘一致。测试只用临时目录，不改实际客户端配置、不弹通知。

不接 Claude Code 时，可手动喂一段假 JSON 预览效果：

```sh
echo '{"context_window":{"used_percentage":42},"rate_limits":{"five_hour":{"used_percentage":63}},"model":{"display_name":"Opus 4.8"},"cost":{"total_cost_usd":1.23}}' | HUD_FAKE_STATE=busy node hud.js
```

环境变量 `HUD_FAKE_STATE=busy|idle|bash|read|web|edit|wait` 可强制小兽进入指定状态，方便调试。

模拟钩子事件验证实时状态源（`CCHUD_STATE_DIR` 可把状态文件指到临时目录）：

```sh
echo '{"hook_event_name":"PreToolUse","session_id":"test","tool_name":"Bash"}' | node state.js
cat ~/.cchud/state/test.json   # {"state":"bash","event":"PreToolUse","tool":"Bash","ts":…}
```

生成预览页面（README 顶部的 `preview.png` 即截自此页面的终端元素）：

```sh
node tools/preview.js   # 输出 tools/preview.html，用浏览器打开即可预览两种状态
```

## 终端建议

状态栏用到真彩色 ANSI（`38;2;r;g;b`）和 Unicode 方块字符。在 Windows Terminal、VS Code 集成终端、iTerm2 等现代终端显示最佳；老式 conhost（cmd.exe 默认窗口）可能配色或对齐不理想。

## License

MIT
