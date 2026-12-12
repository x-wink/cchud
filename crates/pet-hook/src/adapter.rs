use std::path::{Path, PathBuf};

use pet_state::State;
use serde_json::Value;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Client {
    #[default]
    Claude,
    Codex,
    Antigravity,
}

impl Client {
    pub const ALL: [Self; 3] = [Self::Claude, Self::Codex, Self::Antigravity];

    pub fn parse(s: &str) -> Result<Self, String> {
        match s {
            "claude" => Ok(Self::Claude),
            "codex" => Ok(Self::Codex),
            "antigravity" => Ok(Self::Antigravity),
            _ => Err(format!(
                "不支持的客户端 {s},可用 claude、codex 或 antigravity"
            )),
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Antigravity => "antigravity",
        }
    }

    pub fn events(self) -> &'static [&'static str] {
        match self {
            Self::Claude => &[
                "UserPromptSubmit",
                "PreToolUse",
                "PostToolUse",
                "PostToolUseFailure",
                "PostToolBatch",
                "Notification",
                "Stop",
                "SessionStart",
                "SessionEnd",
            ],
            Self::Codex => &[
                "UserPromptSubmit",
                "PreToolUse",
                "PostToolUse",
                "PermissionRequest",
                "Stop",
                "Interrupt",
                "SessionStart",
                "SessionEnd",
            ],
            Self::Antigravity => &[
                "SessionStart",
                "PreInvocation",
                "PreToolUse",
                "PostToolUse",
                "Stop",
            ],
        }
    }

    pub fn config_dir(self) -> Option<PathBuf> {
        let env = match self {
            Self::Claude => "CLAUDE_CONFIG_DIR",
            Self::Codex => "CODEX_HOME",
            Self::Antigravity => "GEMINI_CONFIG_DIR",
        };
        std::env::var_os(env)
            .filter(|d| !d.is_empty())
            .map(PathBuf::from)
            .or_else(|| {
                let home = pet_state::home_dir()?;
                Some(match self {
                    Self::Claude => home.join(".claude"),
                    Self::Codex => home.join(".codex"),
                    Self::Antigravity => home.join(".gemini").join("config"),
                })
            })
    }

    pub fn settings_path(self) -> Option<PathBuf> {
        Some(self.config_dir()?.join(match self {
            Self::Claude => "settings.json",
            Self::Codex | Self::Antigravity => "hooks.json",
        }))
    }

    pub fn command_for(self, exe: &Path, windows: bool) -> String {
        let path = exe.display().to_string();
        if self == Self::Codex && windows {
            // Codex 的 Windows Hook 由 PowerShell 执行;带引号的路径要用调用运算符,
            // 单引号还能避免用户名里的 $ 被展开,路径中的单引号按 PowerShell 规则成对转义。
            return format!(
                "& '{}' --client codex",
                path.replace('\\', "/").replace('\'', "''")
            );
        }
        let command = if windows {
            format!("\"{}\"", path.replace('\\', "/"))
        } else if path
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "/._-+".contains(c))
        {
            path
        } else {
            format!("'{}'", path.replace('\'', r"'\''"))
        };
        match self {
            Self::Claude => command,
            Self::Codex => format!("{command} --client codex"),
            Self::Antigravity => format!("{command} --client antigravity"),
        }
    }
}

/// Antigravity 同步执行钩子并用 protojson 严格解析 stdout;PreToolUse 返 allow 交回默认权限策略,
/// 其余事件返空对象。Claude 与 Codex 必须保持零 stdout(同步钩子的输出会被注入对话上下文)。
pub fn hook_stdout(client: Client, input: Option<&Value>) -> Option<&'static str> {
    if client != Client::Antigravity {
        return None;
    }
    let event = input
        .map(|v| {
            let camel = text(v, "hookEventName");
            if camel.is_empty() {
                text(v, "hook_event_name")
            } else {
                camel
            }
        })
        .unwrap_or("");
    Some(if event == "PreToolUse" {
        r#"{"decision":"allow"}"#
    } else {
        "{}"
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Prompt,
    ToolStart,
    ToolEnd,
    BatchEnd,
    Notice,
    Done,
    Start,
    End,
    Interrupt,
}

#[derive(Debug)]
pub struct Event {
    pub kind: Kind,
    pub state: State,
    /// 落盘事件沿用读方已有的词汇;客户端原始事件另存 source_event。
    pub event: String,
    pub source: String,
    pub source_event: String,
    pub session_id: String,
    pub turn_id: String,
    pub call_id: String,
    pub tool: String,
    pub transcript: String,
    pub message: String,
    pub project: String,
    client: Client,
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn sanitize_id(raw: &str) -> String {
    raw.chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'))
        .collect()
}

fn brain_conversation_id(path: &str) -> &str {
    let mut after_brain = false;
    for part in path.split(['/', '\\']) {
        if part.is_empty() {
            continue;
        }
        if after_brain {
            return part;
        }
        if part == "brain" {
            after_brain = true;
        }
    }
    ""
}

#[cfg(test)]
pub fn session_id(input: &Value) -> String {
    session_id_for(Client::Claude, input)
}

pub fn session_id_for(client: Client, input: &Value) -> String {
    if client == Client::Antigravity {
        let cid = text(input, "conversationId");
        let raw = if !cid.is_empty() {
            cid
        } else if !text(input, "session_id").is_empty() {
            text(input, "session_id")
        } else {
            let from_artifact = brain_conversation_id(text(input, "artifactDirectoryPath"));
            if !from_artifact.is_empty() {
                from_artifact
            } else {
                brain_conversation_id(text(input, "transcriptPath"))
            }
        };
        return sanitize_id(raw);
    }
    let sid = text(input, "session_id");
    let raw = if sid.is_empty() {
        text(input, "transcript_path")
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or("")
            .trim_end_matches(".jsonl")
    } else {
        sid
    };
    sanitize_id(raw)
}

fn expand_home(path: &str) -> String {
    if let Some(rest) = path.strip_prefix("~/").or_else(|| path.strip_prefix("~\\"))
        && let Some(home) = pet_state::home_dir()
    {
        return home.join(rest).to_string_lossy().into_owned();
    }
    path.to_string()
}

fn basename_of(path: &str) -> &str {
    path.trim_end_matches(['/', '\\'])
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
}

pub fn normalize(client: Client, input: &Value) -> Option<Event> {
    let raw = if client == Client::Antigravity {
        let camel = text(input, "hookEventName");
        if camel.is_empty() {
            text(input, "hook_event_name")
        } else {
            camel
        }
    } else {
        text(input, "hook_event_name")
    };
    if !client.events().contains(&raw) {
        return None;
    }
    let sid = session_id_for(client, input);
    if sid.is_empty() {
        return None;
    }
    if client == Client::Antigravity {
        let conv = text(input, "conversationId");
        let self_id = if conv.is_empty() { sid.as_str() } else { conv };
        let parent = text(input, "parentConversationId");
        let root = text(input, "rootConversationId");
        if (!parent.is_empty() && parent != self_id) || (!root.is_empty() && root != self_id) {
            return None;
        }
    }
    let tool = if client == Client::Antigravity {
        let nested = text(&input["toolCall"], "name");
        if nested.is_empty() {
            text(input, "tool_name")
        } else {
            nested
        }
    } else {
        text(input, "tool_name")
    };
    let (kind, state, event) = match raw {
        "UserPromptSubmit" => (Kind::Prompt, State::Think, raw),
        "PreInvocation" => {
            let inv = input
                .get("invocationNum")
                .and_then(Value::as_i64)
                .unwrap_or(0);
            if inv <= 0 {
                (Kind::Prompt, State::Think, "UserPromptSubmit")
            } else {
                (Kind::BatchEnd, State::Think, "PostToolBatch")
            }
        }
        "PreToolUse"
            if (client == Client::Codex && tool == "request_user_input")
                || (client == Client::Antigravity && tool == "ask_question") =>
        {
            (Kind::ToolStart, State::Wait, "Notification")
        }
        "PreToolUse" => (Kind::ToolStart, tool_state(client, tool), raw),
        "PostToolUse" | "PostToolUseFailure" => (Kind::ToolEnd, State::Think, raw),
        "PostToolBatch" => (Kind::BatchEnd, State::Think, raw),
        "Notification" => (
            Kind::Notice,
            notification_state(input.get("notification_type").and_then(Value::as_str))?,
            raw,
        ),
        "PermissionRequest" => (Kind::Notice, State::Wait, "Notification"),
        "Stop" if client == Client::Antigravity => {
            let reason = text(input, "terminationReason");
            if matches!(reason, "USER_CANCELED" | "ERROR") {
                (Kind::Interrupt, State::Idle, "Interrupt")
            } else if input.get("fullyIdle").and_then(Value::as_bool) == Some(false) {
                (Kind::BatchEnd, State::Think, "PostToolBatch")
            } else {
                (Kind::Done, State::Idle, raw)
            }
        }
        "Stop" => (Kind::Done, State::Idle, raw),
        "SessionStart" if client == Client::Codex && text(input, "source") == "compact" => {
            (Kind::Start, State::Think, raw)
        }
        "SessionStart" => (Kind::Start, State::Idle, raw),
        "SessionEnd" => (Kind::End, State::Idle, raw),
        "Interrupt" => (Kind::Interrupt, State::Idle, raw),
        _ => return None,
    };
    let message = match client {
        Client::Codex if raw == "PermissionRequest" => text(&input["tool_input"], "description"),
        Client::Antigravity if raw == "PreToolUse" && tool == "ask_question" => {
            let q = input["toolCall"]["args"]["questions"]
                .get(0)
                .and_then(|item| item.get("question"))
                .and_then(Value::as_str)
                .unwrap_or("");
            if q.is_empty() {
                text(input, "message")
            } else {
                q
            }
        }
        _ => text(input, "message"),
    };
    let call_raw = if client == Client::Antigravity {
        let nested = text(&input["toolCall"], "id");
        if nested.is_empty() {
            text(input, "tool_use_id")
        } else {
            nested
        }
    } else {
        text(input, "tool_use_id")
    };
    let transcript_raw = if client == Client::Antigravity {
        let camel = text(input, "transcriptPath");
        if camel.is_empty() {
            text(input, "transcript_path")
        } else {
            camel
        }
    } else {
        text(input, "transcript_path")
    };
    let turn_raw = if client == Client::Antigravity {
        let exec_id = text(input, "executionId");
        if exec_id.is_empty() {
            text(input, "turn_id")
        } else {
            exec_id
        }
    } else {
        text(input, "turn_id")
    };
    let cwd = text(input, "cwd");
    let project = if !cwd.is_empty() {
        basename_of(cwd)
    } else if client == Client::Antigravity {
        input["workspacePaths"]
            .get(0)
            .and_then(Value::as_str)
            .map_or("", basename_of)
    } else {
        ""
    };
    Some(Event {
        kind,
        state,
        event: event.into(),
        source: client.name().into(),
        source_event: raw.into(),
        session_id: sid,
        turn_id: turn_raw.into(),
        call_id: call_raw
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'))
            .collect(),
        tool: tool.into(),
        transcript: expand_home(transcript_raw),
        message: message.into(),
        project: project.into(),
        client,
    })
}

pub fn tool_state(client: Client, name: &str) -> State {
    if client == Client::Codex && name == "apply_patch" {
        return State::Edit;
    }
    if client == Client::Antigravity {
        if name.starts_with("browser_") {
            return State::Web;
        }
        match name {
            "run_command" | "manage_task" => return State::Bash,
            "search_web" | "read_url_content" => return State::Web,
            "read_file" | "find_by_name" | "grep_search" | "list_dir" | "list_resources"
            | "read_resource" | "view_file" | "view_file_outline" | "view_code_item" => {
                return State::Read;
            }
            "write_file"
            | "edit_file"
            | "write_to_file"
            | "replace_file_content"
            | "multi_replace_file_content" => return State::Edit,
            _ => {}
        }
    }
    match name {
        "Bash" => State::Bash,
        "WebSearch" | "WebFetch" => State::Web,
        "Read" | "Grep" | "Glob" | "LS" | "NotebookRead" => State::Read,
        "Edit" | "Write" | "MultiEdit" | "NotebookEdit" | "Update" => State::Edit,
        _ => State::Think,
    }
}

pub fn notification_state(kind: Option<&str>) -> Option<State> {
    let t = kind.unwrap_or("");
    if t.is_empty()
        || t.contains("permission_prompt")
        || t.contains("needs_input")
        || t.contains("elicitation_dialog")
        || t.contains("elicitation_url_dialog")
    {
        Some(State::Wait)
    } else if t.contains("elicitation_response") || t.contains("elicitation_complete") {
        Some(State::Think)
    } else if t == "idle_prompt" {
        Some(State::Idle)
    } else {
        None
    }
}

impl Event {
    /// Codex 的写者锁与 Antigravity 的 presence 锁均为本机排他文件锁探测,不是日志协议。
    /// 只在锁路径实际存在时携带;其他环境不提供凭据,下游无需按来源分支。
    pub fn live_lock(&self) -> String {
        let (ancestor_dir, lock_dir) = match self.client {
            Client::Codex => ("sessions", "thread-writer-locks"),
            Client::Antigravity => ("brain", "presence"),
            Client::Claude => return String::new(),
        };
        let Some(root) = Path::new(&self.transcript)
            .ancestors()
            .find(|path| path.file_name().is_some_and(|name| name == ancestor_dir))
            .and_then(Path::parent)
        else {
            return String::new();
        };
        let lock = root
            .join(lock_dir)
            .join(format!("{}.lock", self.session_id));
        if lock.is_file() {
            lock.to_string_lossy().into_owned()
        } else {
            String::new()
        }
    }

    pub fn session_name(&self) -> String {
        match self.client {
            Client::Codex => format!(
                "Codex #{}",
                self.session_id.chars().take(8).collect::<String>()
            ),
            Client::Antigravity => format!(
                "AGY #{}",
                self.session_id.chars().take(8).collect::<String>()
            ),
            Client::Claude => self
                .client
                .config_dir()
                .and_then(|d| claude_session_name(&d.join("sessions"), &self.session_id))
                .unwrap_or_default(),
        }
    }
}

fn claude_session_name(dir: &Path, sid: &str) -> Option<String> {
    std::fs::read_dir(dir).ok()?.flatten().find_map(|entry| {
        let path = entry.path();
        if path.extension().is_none_or(|x| x != "json") {
            return None;
        }
        let v: Value = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
        (text(&v, "sessionId") == sid).then(|| text(&v, "name").to_string())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hook::{Action, decide};

    #[test]
    fn codex_live_lock_is_discovered_from_transcript_root_and_kept_for_late_events() {
        let root = std::env::temp_dir().join(format!("pet-hook-live-{}", std::process::id()));
        let transcript = root
            .join("custom-home")
            .join("sessions")
            .join("2026")
            .join("10")
            .join("31")
            .join("rollout.jsonl");
        let lock = root
            .join("custom-home")
            .join("thread-writer-locks")
            .join("session.lock");
        std::fs::create_dir_all(lock.parent().unwrap()).unwrap();
        let input = serde_json::json!({"hook_event_name":"PermissionRequest", "session_id":"session", "transcript_path":transcript});
        let event = normalize(Client::Codex, &input).unwrap();
        assert!(event.live_lock().is_empty(), "不为不支持的客户端版本猜路径");
        std::fs::write(&lock, b"").unwrap();
        assert_eq!(event.live_lock(), lock.display().to_string());
        let states = root.join("states");
        crate::hook::run(&event, &states, 1000);
        let path = states.join("session.json");
        let record: pet_state::Record =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(record.live_lock, lock.display().to_string());
        std::fs::remove_file(lock).unwrap();
        crate::hook::run(&event, &states, 1001);
        let late: pet_state::Record =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(
            late.live_lock, record.live_lock,
            "锁已删掉的迟到事件仍可判结束"
        );
        let mut previous = late;
        previous.live_owners = states.join(".owners").join("session.json").display().to_string();
        previous.live_lock = states.join(".clients").join("terminal.lock").display().to_string();
        std::fs::write(&path, serde_json::to_vec(&previous).unwrap()).unwrap();
        crate::hook::run(&event, &states, 1002);
        let migrated: pet_state::Record =
            serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        assert!(migrated.live_owners.is_empty());
        assert!(migrated.live_lock.is_empty());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn antigravity_presence_lock_and_stdout_protocol_work_across_events() {
        let root = std::env::temp_dir().join(format!("pet-hook-agy-live-{}", std::process::id()));
        let transcript = root
            .join("antigravity-cli")
            .join("brain")
            .join("conv-123")
            .join(".system_generated")
            .join("logs")
            .join("transcript.jsonl");
        let lock = root
            .join("antigravity-cli")
            .join("presence")
            .join("conv-123.lock");
        std::fs::create_dir_all(lock.parent().unwrap()).unwrap();
        let pre_tool = serde_json::json!({
            "hookEventName": "PreToolUse",
            "conversationId": "conv-123",
            "transcriptPath": transcript,
            "workspacePaths": ["/workspace/oxforge"],
            "toolCall": { "id": "call_1", "name": "run_command", "args": {} }
        });
        assert_eq!(
            hook_stdout(Client::Antigravity, Some(&pre_tool)),
            Some(r#"{"decision":"allow"}"#)
        );
        assert_eq!(hook_stdout(Client::Antigravity, None), Some("{}"));
        assert_eq!(hook_stdout(Client::Claude, Some(&pre_tool)), None);

        let event = normalize(Client::Antigravity, &pre_tool).unwrap();
        assert_eq!(event.project, "oxforge");
        assert_eq!(event.session_name(), "AGY #conv-123");
        assert!(event.live_lock().is_empty());
        std::fs::write(&lock, b"").unwrap();
        assert_eq!(event.live_lock(), lock.display().to_string());

        let states = root.join("states");
        crate::hook::run(&event, &states, 2000);
        let stored: pet_state::Record =
            serde_json::from_slice(&std::fs::read(states.join("conv-123.json")).unwrap()).unwrap();
        assert_eq!(stored.live_lock, lock.display().to_string());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn shared_fixtures_normalize_all_clients() {
        let cases: Value =
            serde_json::from_str(include_str!("../../../tests/fixtures/hooks.json")).unwrap();
        for case in cases.as_array().unwrap() {
            let client = Client::parse(case["client"].as_str().unwrap()).unwrap();
            let event = normalize(client, &case["input"]);
            if case["expected"].is_null() {
                assert!(event.is_none(), "{}", case["name"]);
                continue;
            }
            let event = event.unwrap();
            let Action::Write(record) = decide(&event, 1000) else {
                panic!("{}", case["name"])
            };
            let record = serde_json::to_value(record).unwrap();
            for (key, value) in case["expected"].as_object().unwrap() {
                assert_eq!(&record[key], value, "{}:{key}", case["name"]);
            }
            assert_eq!(record["source"], case["client"]);
            let raw_event = case["input"]
                .get("hook_event_name")
                .or_else(|| case["input"].get("hookEventName"))
                .unwrap();
            let raw_sid = case["input"]
                .get("session_id")
                .or_else(|| case["input"].get("conversationId"))
                .unwrap();
            assert_eq!(&record["source_event"], raw_event);
            assert_eq!(&record["session_id"], raw_sid);
        }
    }

    #[test]
    fn client_paths_and_bad_fields() {
        assert!(Client::parse("other").is_err());
        assert!(
            Client::Claude
                .settings_path()
                .unwrap()
                .ends_with("settings.json")
        );
        assert!(
            Client::Codex
                .settings_path()
                .unwrap()
                .ends_with("hooks.json")
        );
        assert!(
            Client::Antigravity
                .settings_path()
                .unwrap()
                .ends_with("hooks.json")
        );
        assert!(
            normalize(
                Client::Codex,
                &serde_json::json!({"session_id":12,"hook_event_name":"Stop"})
            )
            .is_none()
        );
        assert_eq!(
            session_id(&serde_json::json!({"transcript_path":"C:\\logs\\sid.jsonl"})),
            "sid"
        );
        assert_eq!(
            session_id_for(
                Client::Antigravity,
                &serde_json::json!({"transcriptPath":"/home/u/.gemini/antigravity-cli/brain/agy-99/.system_generated/logs/transcript.jsonl"})
            ),
            "agy-99"
        );
    }

    #[test]
    fn codex_windows_uses_powershell_call_operator_and_literal_path() {
        assert_eq!(
            Client::Codex.command_for(Path::new(r"C:\Users\O'Brien $dev\pet-hook.exe"), true),
            "& 'C:/Users/O''Brien $dev/pet-hook.exe' --client codex"
        );
        assert_eq!(
            Client::Claude.command_for(Path::new(r"C:\Program Files\pet-hook.exe"), true),
            "\"C:/Program Files/pet-hook.exe\""
        );
        assert_eq!(
            Client::Antigravity.command_for(Path::new(r"C:\Program Files\pet-hook.exe"), true),
            "\"C:/Program Files/pet-hook.exe\" --client antigravity"
        );
        assert_eq!(
            Client::Codex.command_for(Path::new("/a b/pet-hook"), false),
            "'/a b/pet-hook' --client codex"
        );
    }
}
