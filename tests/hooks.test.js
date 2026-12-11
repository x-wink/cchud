const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { normalizeHook, identity, hookClient, hookReply, liveLock } = require("../hook-adapter");
const { decide, writeState, titleFor } = require("../hook-state");
const { notificationFor } = require("../notify");
const { loadConfig } = require("../config");
const cases = require("./fixtures/hooks.json");
const cfg = loadConfig([], {});

function temporary(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cchud-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("Codex 写者锁由适配层探测，迟到事件保留凭据，旧版无凭据", (t) => {
  const root = temporary(t);
  const transcript = path.join(root, "custom-home", "sessions", "2026", "10", "31", "rollout.jsonl");
  const lock = path.join(root, "custom-home", "thread-writer-locks", "session.lock");
  const event = normalizeHook({ hook_event_name: "PermissionRequest", session_id: "session", transcript_path: transcript }, "codex");
  assert.equal(liveLock(event), undefined);
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  fs.writeFileSync(lock, "");
  assert.equal(liveLock(event), lock);
  const options = { ...cfg, stateDir: path.join(root, "states") };
  writeState(event, options, 1000);
  const state = path.join(options.stateDir, "session.json");
  assert.equal(JSON.parse(fs.readFileSync(state)).live_lock, lock);
  fs.unlinkSync(lock);
  writeState(event, options, 1001);
  assert.equal(JSON.parse(fs.readFileSync(state)).live_lock, lock);
  const previous = JSON.parse(fs.readFileSync(state));
  previous.live_owners = path.join(options.stateDir, ".owners", "session.json");
  previous.live_lock = path.join(options.stateDir, ".clients", "terminal.lock");
  fs.writeFileSync(state, JSON.stringify(previous));
  writeState(event, options, 1002);
  const migrated = JSON.parse(fs.readFileSync(state));
  assert.equal(migrated.live_owners, undefined);
  assert.equal(migrated.live_lock, undefined);
  assert.equal(liveLock({ ...event, source: "claude" }), undefined);

  const agyTranscript = path.join(root, "antigravity-cli", "brain", "conv-agy", ".system_generated", "logs", "transcript.jsonl");
  const agyLock = path.join(root, "antigravity-cli", "presence", "conv-agy.lock");
  const agyEvent = normalizeHook({ hookEventName: "PreToolUse", conversationId: "conv-agy", transcriptPath: agyTranscript, toolCall: { id: "c1", name: "run_command" } }, "antigravity");
  assert.equal(liveLock(agyEvent), undefined);
  fs.mkdirSync(path.dirname(agyLock), { recursive: true });
  fs.writeFileSync(agyLock, "");
  assert.equal(liveLock(agyEvent), agyLock);
  writeState(agyEvent, options, 2000);
  const agyState = path.join(options.stateDir, "conv-agy.json");
  assert.equal(JSON.parse(fs.readFileSync(agyState)).live_lock, agyLock);
  fs.unlinkSync(agyLock);
  writeState(agyEvent, options, 2001);
  assert.equal(JSON.parse(fs.readFileSync(agyState)).live_lock, agyLock);
});

for (const c of cases) test(c.name, () => {
  const event = normalizeHook(c.input, c.client);
  if (!c.expected) {
    assert.equal(event, undefined);
    assert.equal(notificationFor(event, cfg), undefined);
    return;
  }
  const record = decide(event, 1000);
  for (const [key, value] of Object.entries(c.expected)) assert.equal(record[key], value, key);
  assert.equal(record.source, c.client);
  assert.equal(record.source_event, c.input.hook_event_name || c.input.hookEventName);
  assert.equal(record.session_id, c.input.session_id || c.input.conversationId);
  const notice = notificationFor(event, cfg);
  assert.equal(Boolean(notice), event.kind === "done" || c.expected.state === "wait");
  if (notice && c.expected.state === "wait") {
    const expectedBody = c.input.message
      || c.input.tool_input?.description
      || c.input.toolCall?.args?.questions?.[0]?.question
      || cfg.needBody;
    assert.equal(notice.body, expectedBody);
  }
});

test("两端采用同一个会话身份出口且不串读 Claude 登记", (t) => {
  const dir = temporary(t);
  fs.writeFileSync(path.join(dir, "123.json"), JSON.stringify({ sessionId: "same-id", name: "Claude 会话", messagingSocketPath: "/tmp/socket" }));
  fs.writeFileSync(path.join(dir, "broken.json"), "不是 JSON");
  const event = (client) => normalizeHook({ hook_event_name: "Stop", hookEventName: "Stop", session_id: "same-id", conversationId: "same-id" }, client);
  const options = { ...cfg, sessionsDir: dir, sessionName: true, sessionRef: true };
  assert.equal(identity(event("claude"), options).name, "Claude 会话");
  assert.equal(identity(event("claude"), options).ref.length, 6);
  assert.equal(identity(event("codex"), options).name, "Codex #same-id");
  assert.equal(identity(event("codex"), options).ref, undefined);
  assert.equal(identity(event("antigravity"), options).name, "AGY #same-id");
  assert.equal(identity(event("antigravity"), options).ref, undefined);
  assert.equal(identity(event("claude"), { ...options, sessionName: false }).name, "");
  assert.equal(hookClient([]), "claude");
  assert.equal(hookClient(["--client", "codex"]), "codex");
  assert.equal(hookClient(["--client", "antigravity"]), "antigravity");
  assert.equal(hookReply({ hookEventName: "PreToolUse" }, "antigravity"), '{"decision":"allow"}');
  assert.equal(hookReply({ hookEventName: "Stop" }, "antigravity"), "{}");
  assert.equal(hookReply({ hook_event_name: "PreToolUse" }, "codex"), undefined);
  assert.equal(normalizeHook({}, hookClient(["--client"])), undefined);
  assert.equal(titleFor("ox", "oxforge-3"), "ox / oxforge-3");
  assert.equal(titleFor("xwink-console", "xwink-console-7a"), "xwink-consol…");
});

test("坏字段退化且 Windows transcript 回落能取到会话标识", () => {
  const e = normalizeHook({ hook_event_name: "Stop", transcript_path: "C:\\logs\\sid.jsonl", cwd: "C:\\work\\demo\\" });
  assert.equal(e.session_id, "sid");
  assert.equal(e.project, "demo");
  assert.equal(normalizeHook({ hook_event_name: "Stop", session_id: 12, transcript_path: {} }), undefined);
  assert.equal(normalizeHook({ hook_event_name: "Stop", session_id: "s" }, "unknown"), undefined);
});

test("并行调用、逆序返回、等确认、中断与会话结束", (t) => {
  const dir = temporary(t), options = { ...cfg, stateDir: dir };
  const emit = (hook_event_name, tool_name = "", tool_use_id = "") => {
    const e = normalizeHook({ session_id: "s", hook_event_name, tool_name, tool_use_id, cwd: "/demo" }, "codex");
    writeState(e, options);
  };
  const read = () => JSON.parse(fs.readFileSync(path.join(dir, "s.json"), "utf8"));
  emit("PreToolUse", "Bash", "a");
  emit("PreToolUse", "apply_patch", "b");
  emit("PostToolUse", "Bash", "a");
  assert.equal(fs.readFileSync(path.join(dir, "s.calls", "b"), "utf8"), "edit");
  emit("PostToolUse", "apply_patch", "b");
  emit("PostToolUse", "Bash", "c");
  emit("PreToolUse", "Bash", "c");
  assert.deepEqual(fs.readdirSync(path.join(dir, "s.calls")), []);
  emit("PreToolUse", "Bash", "d");
  emit("PermissionRequest", "Bash");
  assert.equal(read().state, "wait");
  assert.equal(read().event, "Notification");
  emit("Interrupt");
  assert.equal(read().state, "idle");
  assert.equal(read().say, "");
  assert.equal(fs.existsSync(path.join(dir, "s.calls")), false);
  emit("PreToolUse", "Bash", "e");
  emit("SessionEnd");
  assert.equal(fs.existsSync(path.join(dir, "s.json")), false);
  assert.equal(fs.existsSync(path.join(dir, "s.calls")), false);
});

test("Node 入口在旧二进制拒绝 Codex 参数时回退且保持静默", (t) => {
  const dir = temporary(t);
  const result = spawnSync(process.execPath, [path.resolve(__dirname, "../state.js"), "--client", "codex"], {
    input: JSON.stringify({ hook_event_name: "PreToolUse", session_id: "fallback", tool_name: "apply_patch" }),
    // node 不认识 --client,模拟已安装的旧版 pet-hook 拒绝新参数。
    env: { ...process.env, PET_HOOK: process.execPath, CCHUD_STATE_DIR: dir }, encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  const record = JSON.parse(fs.readFileSync(path.join(dir, "fallback.json"), "utf8"));
  assert.equal(record.state, "edit");
  assert.equal(record.source, "codex");

  const agy = spawnSync(process.execPath, [path.resolve(__dirname, "../state.js"), "--client", "antigravity"], {
    input: JSON.stringify({ hookEventName: "PreToolUse", conversationId: "agy-fallback", workspacePaths: ["/work/oxforge"], toolCall: { id: "c1", name: "run_command" } }),
    env: { ...process.env, PET_HOOK: process.execPath, CCHUD_STATE_DIR: dir }, encoding: "utf8",
  });
  assert.equal(agy.status, 0, agy.stderr);
  assert.equal(agy.stdout, '{"decision":"allow"}\n');
  assert.equal(agy.stderr, "");
  const agyRecord = JSON.parse(fs.readFileSync(path.join(dir, "agy-fallback.json"), "utf8"));
  assert.equal(agyRecord.state, "bash");
  assert.equal(agyRecord.source, "antigravity");
});

test("损坏与未知输入不会触发通知或产生状态", (t) => {
  const dir = temporary(t);
  for (const script of ["state.js", "notify.js"]) {
    for (const input of ["不是 JSON", "null", JSON.stringify({ session_id: "s", hook_event_name: "Unknown" })]) {
      const result = spawnSync(process.execPath, [path.resolve(__dirname, "..", script), "--client", "codex"], {
        input, encoding: "utf8", env: { ...process.env, CCHUD_STATE_DIR: dir },
      });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");

      const agy = spawnSync(process.execPath, [path.resolve(__dirname, "..", script), "--client", "antigravity"], {
        input, encoding: "utf8", env: { ...process.env, CCHUD_STATE_DIR: dir },
      });
      assert.equal(agy.status, 0, agy.stderr);
      assert.equal(agy.stdout, "{}\n");
      assert.equal(agy.stderr, "");
    }
  }
  assert.deepEqual(fs.readdirSync(dir), []);
});

const binary = process.env.CCHUD_TEST_PET_HOOK;
test("安装命令隔离三端配置,支持预览、备份、幂等与卸载", { skip: !binary }, (t) => {
  const dir = temporary(t);
  const claude = path.join(dir, "claude"), codex = path.join(dir, "codex"), agy = path.join(dir, "gemini-config");
  const env = { ...process.env, CLAUDE_CONFIG_DIR: claude, CODEX_HOME: codex, GEMINI_CONFIG_DIR: agy };
  const run = (args) => {
    const result = spawnSync(binary, ["setup", ...args], { env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  run(["--client", "all", "--dry-run"]);
  assert.equal(fs.existsSync(claude), false);
  assert.equal(fs.existsSync(codex), false);
  assert.equal(fs.existsSync(agy), false);
  assert.match(run(["--client", "all"]), /\/hooks/);
  const cp = path.join(claude, "settings.json"), xp = path.join(codex, "hooks.json"), ap = path.join(agy, "hooks.json");
  const c = JSON.parse(fs.readFileSync(cp)), x = JSON.parse(fs.readFileSync(xp)), a = JSON.parse(fs.readFileSync(ap));
  assert.equal(Object.keys(c.hooks).length, 9);
  assert.equal(Object.keys(x.hooks).length, 8);
  assert.equal(Object.keys(a["pet-hook"]).length, 5);
  assert.match(a["pet-hook"].SessionStart[0].command, /--client antigravity$/);
  assert.equal(a["pet-hook"].PreToolUse[0].matcher, "*");
  assert.match(a["pet-hook"].PreToolUse[0].hooks[0].command, /--client antigravity$/);
  assert.equal(x.hooks.Notification, undefined);
  assert.equal(x.hooks.SessionEnd[0].hooks[0].async, false);
  assert.match(x.hooks.Stop[0].hooks[0].command, /--client codex$/);
  assert.equal(x.statusLine, undefined);
  const before = fs.readFileSync(xp, "utf8");
  assert.match(run(["--client", "codex"]), /无需改动/);
  assert.equal(fs.readFileSync(xp, "utf8"), before);
  assert.match(run(["--client", "antigravity"]), /无需改动/);
  run(["--client", "antigravity", "--uninstall"]);
  assert.deepEqual(JSON.parse(fs.readFileSync(ap)), {});
  x.hooks.Stop.push({ hooks: [{ type: "command", command: "other-tool" }] });
  fs.writeFileSync(xp, JSON.stringify(x));
  run(["--client", "codex", "--uninstall"]);
  assert.equal(JSON.parse(fs.readFileSync(xp)).hooks.Stop[0].hooks[0].command, "other-tool");
  assert.equal(JSON.parse(fs.readFileSync(xp + ".bak")).hooks.Stop.length, 2);
  assert.equal(fs.readFileSync(cp, "utf8"), JSON.stringify(c, null, 2) + "\n");
  const invalid = path.join(dir, "invalid.json");
  fs.writeFileSync(invalid, "不是 JSON");
  const failure = spawnSync(binary, ["setup", "--client", "codex", "--settings", invalid], { env, encoding: "utf8" });
  assert.equal(failure.status, 1);
  assert.equal(fs.readFileSync(invalid, "utf8"), "不是 JSON");
  assert.equal(fs.existsSync(invalid + ".bak"), false);
});

test("Rust 与 Node 对同一批夹具落盘一致", { skip: !binary }, (t) => {
  const dir = temporary(t);
  for (const c of cases) {
    const result = spawnSync(binary, ["--client", c.client], {
      input: JSON.stringify(c.input), encoding: "utf8", env: { ...process.env, CCHUD_STATE_DIR: dir },
    });
    assert.equal(result.status, 0, result.stderr);
    const expectedStdout = c.client === "antigravity" ? hookReply(c.input, c.client) + "\n" : "";
    assert.equal(result.stdout, expectedStdout, c.name);
    assert.equal(result.stderr, "");
    const sid = c.input?.session_id || c.input?.conversationId || "test-session";
    const file = path.join(dir, `${sid}.json`);
    if (c.expected) {
      const record = JSON.parse(fs.readFileSync(file, "utf8"));
      const expected = decide(normalizeHook(c.input, c.client), record.ts);
      assert.deepEqual({ ...record, title: "", turn_id: record.turn_id || "" }, { ...expected, turn_id: expected.turn_id || "" }, c.name);
      fs.unlinkSync(file);
    } else assert.equal(fs.existsSync(file), false, c.name);
  }
  const result = spawnSync(process.execPath, [path.resolve(__dirname, "../state.js"), "--client", "codex"], {
    input: JSON.stringify({ hook_event_name: "Stop", session_id: "delegated" }),
    env: { ...process.env, PET_HOOK: binary, CCHUD_STATE_DIR: dir }, encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "delegated.json"), "utf8")).source, "codex");

  const agyDelegated = spawnSync(process.execPath, [path.resolve(__dirname, "../state.js"), "--client", "antigravity"], {
    input: JSON.stringify({ hookEventName: "PreToolUse", conversationId: "delegated-agy", toolCall: { id: "t1", name: "edit_file" } }),
    env: { ...process.env, PET_HOOK: binary, CCHUD_STATE_DIR: dir }, encoding: "utf8",
  });
  assert.equal(agyDelegated.status, 0, agyDelegated.stderr);
  assert.equal(agyDelegated.stdout, '{"decision":"allow"}\n');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "delegated-agy.json"), "utf8")).source, "antigravity");
});

test("hud.js 兼容 Antigravity statusLine:双配额组切换、实时姿态融合、update_steps 待办与不串读 Claude 登记", (t) => {
  const dir = temporary(t);
  const stateDir = path.join(dir, "states");
  const claudeSessions = path.join(dir, "claude-sessions");
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(claudeSessions, { recursive: true });
  const sid = "d7ee8195-6260-431f-be88-1a962ea7e54e";
  fs.writeFileSync(
    path.join(claudeSessions, "1.json"),
    JSON.stringify({ sessionId: sid, name: "claude-leak", nameSource: "derived" }),
  );
  const transcript = path.join(dir, "brain", sid, ".system_generated", "logs", "transcript.jsonl");
  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  fs.writeFileSync(
    transcript,
    JSON.stringify({
      step_index: 2,
      source: "model",
      tool_calls: [{
        name: "update_steps",
        args: {
          steps: JSON.stringify([
            { status: "done", title: "第一步" },
            { status: "in_progress", title: "第二步" },
            { status: "pending", title: "第三步" },
          ]),
        },
      }],
    }) + "\n",
  );

  // 写入一条活动中的 run_command -> bash 钩子状态
  writeState(
    normalizeHook(
      {
        hookEventName: "PreToolUse",
        conversationId: sid,
        transcriptPath: transcript,
        workspacePaths: ["/Users/mac/workspace/oxforge"],
        toolCall: { id: "c1", name: "run_command" },
      },
      "antigravity",
    ),
    { ...cfg, stateDir },
  );

  const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");
  const runHud = (payload) => {
    const res = spawnSync(
      process.execPath,
      [path.resolve(__dirname, "../hud.js"), "--sessions-dir", claudeSessions],
      {
        input: JSON.stringify(payload),
        encoding: "utf8",
        env: { ...process.env, CCHUD_STATE_DIR: stateDir },
      },
    );
    assert.equal(res.status, 0, res.stderr);
    return res.stdout;
  };

  const basePayload = {
    product: "antigravity",
    session_id: sid,
    conversation_id: sid,
    transcript_path: transcript,
    workspace: { current_dir: "/Users/mac/workspace/oxforge", project_dir: "/Users/mac/workspace/oxforge" },
    model: { id: "Gemini 4 Carbon (High)", display_name: "Gemini 4 Carbon (High)" },
    context_window: { used_percentage: 14.2 },
    quota: {
      "gemini-5h": { remaining_fraction: 0.67, reset_in_seconds: 11700 },
      "gemini-weekly": { remaining_fraction: 0.91, reset_in_seconds: 597600 },
      "3p-5h": { remaining_fraction: 0.2, reset_in_seconds: 3600 },
      "3p-weekly": { remaining_fraction: 0.6, reset_in_seconds: 172800 },
    },
    cost: { total_usd: 0.42 },
    agent_state: "tool_use",
  };

  // 正例 1: Gemini 模型匹配 gemini-5h(33%) + gemini-weekly(9%)，钩子细分出 bash >_，尾行含 ✓1/3、$0.42 与 oxforge #d7ee8195
  const lines1 = stripAnsi(runHud(basePayload)).trimEnd().split("\n");
  assert.equal(lines1.length, 3);
  assert.match(lines1[0], />_.*跑命令/);
  assert.match(lines1[1], /ctx ▰▱▱▱▱▱ 14%/);
  assert.match(lines1[1], /5h ▰▰▱▱▱▱ 33% ↻3h15m/);
  assert.match(lines1[1], /7d ▰▱▱▱▱▱ 9% ↻6d22h/);
  assert.match(lines1[2], /✓1\/3/);
  assert.match(lines1[2], /Gemini 4 Carbon \(High\) \$0\.42/);
  assert.match(lines1[2], /oxforge #d7ee8195/);
  assert.doesNotMatch(lines1[2], /claude-leak/);

  // 正例 2: 切到 Claude 模型时自动读取 3p-5h(80%) + 3p-weekly(40%)，tool_confirmation_pending 立即变黄等确认 !
  const raw2 = runHud({
    ...basePayload,
    model: { id: "Claude Opus 5.5", display_name: "Claude Opus 5.5" },
    tool_confirmation_pending: true,
  });
  assert.match(raw2, /\x1b\[38;2;250;204;21m/);
  const lines2 = stripAnsi(raw2).trimEnd().split("\n");
  assert.match(lines2[0], /!.*等确认/);
  assert.match(lines2[1], /5h ▰▰▰▰▰▱ 80% ↻1h0m/);
  assert.match(lines2[1], /7d ▰▰▱▱▱▱ 40% ↻2d0h/);

  // 反例: agent_state 为 idle 时即使钩子档仍残留 bash(如刚按 Esc/Ctrl+C)，状态栏也立即回绿休息 zᶻ
  const lines3 = stripAnsi(runHud({ ...basePayload, agent_state: "idle" })).trimEnd().split("\n");
  assert.match(lines3[0], /zᶻ.*休息中/);
});
