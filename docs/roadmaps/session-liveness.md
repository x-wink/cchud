# 会话退出后的活性凭据

## 现状与原因

Codex 的 `SessionEnd` 正常关闭时负责删档，但直接关闭终端窗口可能没有执行完结束钩子。状态过期只能回 idle，不能证明会话已经退出；只按状态文件数量排队会让桌宠保留多只小号。

Codex 后台加载会话时持有 `thread-writer-locks/<session_id>.lock` 排他锁，卸载后锁释放或路径消失。适配层仅在路径实际存在时记录这项凭据，因为它属于 Codex 的本机实现。Codex 0.172.0 默认在最后一个订阅者离开且会话空闲 60 秒后卸载。因此直接关窗口后，桌宠会在后台卸载会话后退场。手机仍在订阅或任务仍在运行时，桌宠继续显示。 [Codex 会话生命周期](https://learn.chatgpt.com/docs/app-server#unsubscribe-from-a-loaded-thread)

Antigravity 没有 `SessionEnd` 钩子，但会话打开期间进程持有 `<appDataDir>/presence/<conversationId>.lock` 排他锁，会话退出后立即释放锁。适配层从 `transcriptPath` 的 `brain` 祖先定位 `<appDataDir>` 并写入同一 `live_lock` 字段，下游读方无需区分客户端即可在会话关闭后退场。

## 实现

- Rust 与 Node 的客户端适配层分别从 `transcript_path` 的 `sessions` 祖先（Codex → `thread-writer-locks`）或 `transcriptPath` 的 `brain` 祖先（Antigravity → `presence`）定位实际数据根，兼容自定义目录。
- 版本 1 的状态记录支持可缺省的 `live_lock`。晚到事件保留此前同来源、同 transcript 的写者锁凭据，避免卸载后凭据丢失。读方仍可读取含 `live_owners` 的旧记录，写方收到新事件时使用写者锁。
- 共用 `pet-state::session_alive` 检查操作系统锁：锁仍持有为活动，已释放或文件消失为结束；缺凭据、权限错误和不支持检查均返回未知，保守保留。
- 读方不按客户端分支：凭据确认已结束时直接从会话队列移除，不变成 idle 小号。活着的 wait 不因等待时间长而清除。
- 旧版 Codex 没有凭据时沿用已有兜底。历史无凭据残留需要核对并备份清理。

## 验证

测试覆盖持锁、锁释放或消失、检查错误、旧记录迁移、迟到事件与 Rust / Node 一致性。桌宠消费端在 oxforge 的 `apps/pet/src/source.rs`，过滤已结束会话并保留活动 wait。
