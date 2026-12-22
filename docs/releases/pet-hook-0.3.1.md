# pet-hook 0.3.1

修复 Antigravity CLI 状态栏误报待确认态、大日志文件读取卡顿，以及 macOS 下钩子偶发超时被强杀的问题。

- 修正 `hud.js` 对 Antigravity `agent_state: "reviewing"` 的映射：会话生成过 Artifact 并已停稳时不再误报黄色「等确认」，回落绿色休息态；真实的工具权限确认（`tool_confirmation_pending`）与 `ask_question` 提问仍由实时态与钩子驱动变黄。
- 优化 `hud.js` 大 `transcript.jsonl` 读取：Antigravity `update_steps` 与 Claude 尾部状态/中断推断改用逆序分块扫描原始 `Buffer`，避免每轮刷新全量解码数 MB 日志。
- 将 `pet-hook setup --client antigravity` 写入的钩子超时从 `5` 秒上调至 `15` 秒，避免 macOS 系统策略偶发 5 秒以上缓存未命中核验导致钩子被 `SIGKILL` 强杀；旧配置重新执行 `setup` 即可幂等升级。
- 在 CI 发布流中为 macOS（含交叉编译的 Intel `x86_64`）发行产物增加 ad-hoc `codesign` 签名与严格校验。

升级后可运行 `pet-hook setup --client antigravity` 将已有 `~/.gemini/config/hooks.json` 超时升级为 15 秒；接入说明见 [README](https://github.com/x-wink/cchud/blob/pet-hook-v0.3.1/README.md)。

提供 macOS Apple Silicon、macOS Intel、Windows x86_64、Linux x86_64 二进制与 `SHA256SUMS`。
