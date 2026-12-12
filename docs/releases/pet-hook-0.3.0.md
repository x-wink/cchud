# pet-hook 0.3.0

Claude Code / Codex / Antigravity 三端共用实时状态源与统一状态栏，新增会话活性锁，桌宠异常退出即退场。

- 新增 Antigravity（CLI / App / IDE）全套钩子适配、protojson stdout 应答与配置安装（`pet-hook setup --client antigravity`，`--client all` 覆盖三端）。
- 通过 `rootConversationId` / `parentConversationId` 过滤 Antigravity 子代理事件，避免子代理退出后在桌宠残留睡眠小兽或误报通知。
- 新增会话活性凭据（`live_lock`）：探测 Codex 写者锁（`thread-writer-locks`）与 Antigravity `presence` 排他锁，异常退出后自动退场且兼容 Codex 远控。
- 统一三端三行真彩色状态栏（新增 Codex MCP 提供方 `codex-hud.js` 与共用核心 `hud-core.js`、`hud.js` 适配 Antigravity 双配额与实时姿态、加速闪电、推理档位、执行模式与上下文上限），并修正 Codex `waiting`（等待后台终端）误判黄色待确认态。
- 修复 Windows 下 Rust 单元测试与 Clippy 全目标检查。

升级后可按需运行 `pet-hook setup --client antigravity` 或 `pet-hook setup --client codex`，再新开会话；接入说明见 [README](https://github.com/x-wink/cchud/blob/pet-hook-v0.3.0/README.md)。

提供 macOS Apple Silicon、macOS Intel、Windows x86_64、Linux x86_64 二进制与 `SHA256SUMS`。
