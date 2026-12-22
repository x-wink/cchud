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
  assert.equal(a["pet-hook"].SessionStart[0].timeout, 15);
  assert.equal(a["pet-hook"].PreToolUse[0].matcher, "*");
  assert.match(a["pet-hook"].PreToolUse[0].hooks[0].command, /--client antigravity$/);
  assert.equal(a["pet-hook"].PreToolUse[0].hooks[0].timeout, 15);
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
    context_window: { used_percentage: 14.2, context_window_size: 1048576 },
    quota: {
      "gemini-5h": { remaining_fraction: 0.67, reset_in_seconds: 11700 },
      "gemini-weekly": { remaining_fraction: 0.91, reset_in_seconds: 597600 },
      "3p-5h": { remaining_fraction: 0.2, reset_in_seconds: 3600 },
      "3p-weekly": { remaining_fraction: 0.6, reset_in_seconds: 172800 },
    },
    cost: { total_usd: 0.42 },
    agent_state: "tool_use",
  };

  // 正例 1: Gemini 模型匹配 gemini-5h(33%) + gemini-weekly(9%)，钩子细分出 bash >_，小兽为蓝紫色 #818cf8，尾行含 ✓1/3、$0.42 与 oxforge #d7ee8195
  const raw1 = runHud(basePayload);
  assert.match(raw1, /\x1b\[38;2;129;140;248m/, "Antigravity 忙碌态应为蓝紫色 #818cf8");
  const lines1 = stripAnsi(raw1).trimEnd().split("\n");
  assert.equal(lines1.length, 3);
  assert.match(lines1[0], />_.*跑命令/);
  assert.match(lines1[1], /ctx ▰▱▱▱▱▱ 14% 1M/);
  assert.match(lines1[1], /5h ▰▰▱▱▱▱ 33% ↻3h15m/);
  assert.match(lines1[1], /7d ▰▱▱▱▱▱ 9% ↻6d22h/);
  assert.match(lines1[2], /✓1\/3/);
  assert.match(lines1[2], /Gemini 4 Carbon \(High\) \$0\.42/);
  assert.match(lines1[2], /oxforge #d7ee8195/);
  assert.doesNotMatch(lines1[2], /claude-leak/);

  // Claude 默认忙碌态保持陶土橙 #d97757，且支持 fast_mode: true (⚡) 与 effort.level
  const claudeRaw = spawnSync(
    process.execPath,
    [path.resolve(__dirname, "../hud.js")],
    {
      input: JSON.stringify({
        model: { display_name: "Opus 5.5" },
        context_window: { used_percentage: 25, context_window_size: 200000 },
        fast_mode: true,
        effort: { level: "high" },
        cost: { total_cost_usd: 1.5 },
      }),
      encoding: "utf8",
      env: { ...process.env, HUD_FAKE_STATE: "think" },
    },
  ).stdout;
  assert.match(claudeRaw, /\x1b\[38;2;217;119;87m/, "Claude 忙碌态应保持陶土橙 #d97757");
  assert.match(claudeRaw, /\x1b\[38;2;250;204;21m⚡/, "Claude fast_mode 应亮黄色闪电");
  assert.match(stripAnsi(claudeRaw), /ctx ▰▰▱▱▱▱ 25% 200k/);
  assert.match(stripAnsi(claudeRaw), /Opus 5\.5 \(high\) ⚡ \$1\.50/);

  // Antigravity 无括号模型名自动补 model.effort，且显示 Shift+Tab 的 cycle_mode (auto/plan)
  const agyModeLines = stripAnsi(
    runHud({
      ...basePayload,
      model: { id: "Orchestrator", display_name: "Orchestrator", effort: "low" },
      cycle_mode: "auto",
    }),
  ).trimEnd().split("\n");
  assert.match(agyModeLines[2], /Orchestrator \(low\) \[auto\] \$0\.42/);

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

  // 反例: agent_state 为 idle 或 reviewing（Artifact 审阅可用，不阻断流程）时，即使钩子档仍残留 bash，状态栏也立即回绿休息 zᶻ
  for (const quietState of ["idle", "reviewing"]) {
    const rawQuiet = runHud({ ...basePayload, agent_state: quietState });
    assert.match(rawQuiet, /\x1b\[38;2;74;222;128m/, `agent_state=${quietState} 应回绿休息`);
    const linesQuiet = stripAnsi(rawQuiet).trimEnd().split("\n");
    assert.match(linesQuiet[0], /zᶻ.*休息中/, `agent_state=${quietState} 不应误报待确认`);
  }

  // 正例 3: ask_question 阻断仍处于 tool_use，由钩子写入 wait 变黄；随后会话进入 reviewing 时回绿
  writeState(
    normalizeHook(
      {
        hookEventName: "PreToolUse",
        conversationId: sid,
        transcriptPath: transcript,
        toolCall: { id: "c-ask", name: "ask_question", args: { questions: [{ question: "确认发布？" }] } },
      },
      "antigravity",
    ),
    { ...cfg, stateDir },
  );
  const rawAsk = runHud({ ...basePayload, agent_state: "tool_use" });
  assert.match(rawAsk, /\x1b\[38;2;250;204;21m/, "ask_question 在 tool_use 下应亮黄等确认");
  assert.match(stripAnsi(rawAsk).trimEnd().split("\n")[0], /!.*等确认/);

  const rawReviewAfterAsk = runHud({ ...basePayload, agent_state: "reviewing" });
  assert.match(rawReviewAfterAsk, /\x1b\[38;2;74;222;128m/, "进入 reviewing 后应解除残留 wait 回绿");
  assert.match(stripAnsi(rawReviewAfterAsk).trimEnd().split("\n")[0], /zᶻ.*休息中/);

  // 边界正例: 若 reviewing 与 tool_confirmation_pending 同时为真，后者优先仍报黄色等确认
  const rawReviewConfirm = runHud({ ...basePayload, agent_state: "reviewing", tool_confirmation_pending: true });
  assert.match(rawReviewConfirm, /\x1b\[38;2;250;204;21m/);
  assert.match(stripAnsi(rawReviewConfirm).trimEnd().split("\n")[0], /!.*等确认/);
});

test("hud.js 大 transcript 逆序分块读取:跨块 update_steps、伪命中跳过与 Claude 尾部推断", (t) => {
  const dir = temporary(t);
  const stateDir = path.join(dir, "states");
  fs.mkdirSync(stateDir, { recursive: true });
  const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");
  const runHud = (payload) => {
    const res = spawnSync(process.execPath, [path.resolve(__dirname, "../hud.js")], {
      input: JSON.stringify(payload),
      encoding: "utf8",
      env: { ...process.env, CCHUD_STATE_DIR: stateDir },
    });
    assert.equal(res.status, 0, res.stderr);
    return stripAnsi(res.stdout).trimEnd().split("\n");
  };

  // Antigravity 大文件(>300KB):早于两个 128KB 块的真实 update_steps + 跨块超长多字节行 + 末尾伪命中文本
  const agyTranscript = path.join(dir, "agy-large.jsonl");
  const bigPad = "中文填充".repeat(45000); // >540KB 单行，强制跨越多个 128KB 块与多字节边界
  const agyLines = [
    JSON.stringify({
      step_index: 1,
      tool_calls: [{
        name: "update_steps",
        args: {
          steps: JSON.stringify([
            { status: "done", title: "一" },
            { status: "skipped", title: "二" },
            { status: "in_progress", title: "三" },
          ]),
        },
      }],
    }),
    JSON.stringify({ step_index: 2, text: bigPad }),
    JSON.stringify({ step_index: 3, text: "普通日志里提到 update_steps 但不是 tool_calls" }),
  ];
  fs.writeFileSync(agyTranscript, agyLines.join("\r\n") + "\r\n");

  const agyOut = runHud({
    product: "antigravity",
    conversation_id: "large-agy",
    transcript_path: agyTranscript,
    agent_state: "idle",
    model: { display_name: "Gemini 4" },
  });
  assert.match(agyOut[2], /✓2\/3/, "应跨块跳过伪命中并命中早前的真实 update_steps");

  // 反例: 大文件只有伪命中、没有真实 update_steps，应安全退化且无待办段
  const agyNoSteps = path.join(dir, "agy-no-steps.jsonl");
  fs.writeFileSync(
    agyNoSteps,
    [
      JSON.stringify({ step_index: 1, text: bigPad }),
      JSON.stringify({ step_index: 2, text: "只有文字 update_steps" }),
    ].join("\n") + "\n",
  );
  const agyEmptyOut = runHud({
    product: "antigravity",
    conversation_id: "large-agy-empty",
    transcript_path: agyNoSteps,
    agent_state: "idle",
    model: { display_name: "Gemini 4" },
  });
  assert.doesNotMatch(agyEmptyOut[2], /✓/);

  // Claude 大文件:开头 TaskCreate/TaskUpdate + 中间跨块填充 + 末尾 Bash 工具调用与中断标记
  const claudeTranscript = path.join(dir, "claude-large.jsonl");
  const baseClaudeLines = [
    JSON.stringify({
      message: {
        role: "assistant",
        content: [
          { type: "tool_use", name: "TaskCreate", input: { subject: "A" } },
          { type: "tool_use", name: "TaskCreate", input: { subject: "B" } },
          { type: "tool_use", name: "TaskUpdate", input: { taskId: "1", status: "completed" } },
        ],
      },
    }),
    JSON.stringify({ message: { role: "assistant", content: [{ type: "text", text: "填充".repeat(40000) }] } }),
    JSON.stringify({ message: { role: "assistant", content: [{ type: "tool_use", name: "Bash", input: { command: "ls" } }] } }),
  ];
  fs.writeFileSync(claudeTranscript, baseClaudeLines.join("\n") + "\n");
  const claudeOut = runHud({
    session_id: "large-claude",
    transcript_path: claudeTranscript,
    model: { display_name: "Opus" },
  });
  assert.match(claudeOut[0], />_.*跑命令/, "无钩子大文件尾部状态推断应命中末尾 Bash");
  assert.match(claudeOut[2], /✓1\/2/, "头部 TaskCreate/TaskUpdate 应完整重放");

  // 追加用户中断标记后应通过尾部读取立即回绿休息
  fs.appendFileSync(
    claudeTranscript,
    JSON.stringify({ timestamp: new Date().toISOString(), message: { role: "user", content: "[Request interrupted by user]" } }) + "\n",
  );
  const claudeInterrupted = runHud({
    session_id: "large-claude",
    transcript_path: claudeTranscript,
    model: { display_name: "Opus" },
  });
  assert.match(claudeInterrupted[0], /zᶻ.*休息中/);
});

test("codex-hud.js 实现 Codex MCP 状态栏协议:亮白小兽、双窗口限额、钩子细分动作与状态压制", (t) => {
  const dir = temporary(t);
  const stateDir = path.join(dir, "states");
  fs.mkdirSync(stateDir, { recursive: true });
  const sid = "01a2632d-acb2-77e0-860c-42ebe0f34ba7";

  // 写入一条 Codex apply_patch -> edit 钩子状态
  writeState(
    normalizeHook(
      {
        hook_event_name: "PreToolUse",
        session_id: sid,
        cwd: "/Users/mac/workspace/oxforge",
        tool_name: "apply_patch",
        tool_use_id: "call-patch-1",
      },
      "codex",
    ),
    { ...cfg, stateDir },
  );

  const nowSec = Math.floor(Date.now() / 1000);
  const makeSnapshot = (runState, tier = "default", tierName = undefined) => ({
    account: {
      rate_limits: [
        {
          limit_id: "codex",
          limit_name: "Codex",
          primary_limit: { used_percent: 45.2, window_minutes: 300, resets_at: nowSec + 7200 },
          secondary_limit: { used_percent: 18.4, window_minutes: 10080, resets_at: nowSec + 5 * 86400 },
        },
      ],
    },
    thread: {
      id: sid,
      name: null,
      agent: { state: runState },
      model: {
        display_name: "gpt-6.2-sol",
        provider: "openai",
        reasoning_level: "high",
        service_tier: tier,
        ...(tierName ? { service_tier_display_name: tierName } : {}),
      },
      workspace: { cwd: "/Users/mac/workspace/oxforge" },
      usage: {
        context: { used_percentage: 32.1, context_window_size: 1000000, used_tokens: 321000 },
        cost: { total_cost_usd: 0.85 },
      },
    },
  });

  const requests = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
    { jsonrpc: "2.0", method: "notifications/initialized" }, // 无 id 通知不应产生回包
    { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
    {
      jsonrpc: "2.0",
      id: 3,
      method: "resources/read",
      params: { uri: "ui://cchud/footer", _meta: { "com.openai/codex-statusline-state": makeSnapshot("working") } },
    },
    {
      jsonrpc: "2.0",
      id: 4,
      method: "resources/read",
      params: { uri: "ui://cchud/footer", _meta: { "com.openai/codex-statusline-state": makeSnapshot("waiting", "priority", "Fast") } },
    },
    {
      jsonrpc: "2.0",
      id: 5,
      method: "resources/read",
      params: { uri: "ui://cchud/footer", _meta: { "com.openai/codex-statusline-state": makeSnapshot("ready", "ultrafast", "Ultrafast") } },
    },
    {
      jsonrpc: "2.0",
      id: 6,
      method: "resources/read",
      params: { uri: "ui://unknown/footer" },
    },
  ];

  const proc = spawnSync(process.execPath, [path.resolve(__dirname, "../codex-hud.js")], {
    input: requests.map((r) => JSON.stringify(r)).join("\n") + "\n",
    encoding: "utf8",
    env: { ...process.env, CCHUD_STATE_DIR: stateDir },
  });
  assert.equal(proc.status, 0, proc.stderr);
  assert.equal(proc.stderr, "");

  const replies = proc.stdout.trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(replies.length, 6, "6 条带 id 请求对应 6 条回包,通知不回包");
  assert.equal(replies[0].result.serverInfo.name, "cchud");
  assert.equal(replies[1].result.tools[0]._meta["openai/ui"].entrypoints[0].resourceUri, "ui://cchud/footer");

  const flattenText = (node) => {
    if (typeof node === "string") return node;
    if (!node || !Array.isArray(node.children)) return "";
    return node.children.map(flattenText).join("");
  };

  // id=3: working + apply_patch 钩子 => 亮白色 #f4f4f5 的 edit 姿态(I 敲键盘) + ctx/5h/7d + 模型推理档位
  const treeWorking = JSON.parse(replies[2].result.contents[0].text);
  assert.equal(treeWorking.type, "col");
  assert.equal(treeWorking.props.gap, 0);
  assert.equal(treeWorking.children.length, 3);
  assert.equal(treeWorking.children[0].children[0].props.color, "#f4f4f5");
  const textWorking = treeWorking.children.map(flattenText);
  assert.match(textWorking[0], /I.*敲键盘/);
  assert.match(textWorking[1], /ctx ▰▰▱▱▱▱ 32% 1M.*5h ▰▰▰▱▱▱ 45% ↻2h0m.*7d ▰▱▱▱▱▱ 18% ↻5d0h/);
  assert.match(textWorking[2], /gpt-6\.2-sol \(high\) \$0\.85  ·  oxforge #01a2632d/);

  // id=4: waiting（等待后台终端）+ priority(Fast) => 仍属忙碌态，保持亮白 #f4f4f5 与钩子 edit 动作，尾行带亮黄闪电 ⚡
  const treeWaiting = JSON.parse(replies[3].result.contents[0].text);
  assert.equal(treeWaiting.children[0].children[0].props.color, "#f4f4f5");
  assert.match(flattenText(treeWaiting.children[0]), /I.*敲键盘/);
  assert.match(flattenText(treeWaiting.children[2]), /gpt-6\.2-sol \(high\) ⚡ \$0\.85/);
  assert.ok(treeWaiting.children[2].children.some((n) => n.props?.color === "#facc15" && n.children?.[0] === "⚡"));

  // id=5: 反例 ready + ultrafast => 即使钩子档仍是 edit,状态栏立即回绿色 #4ade80 休息 zᶻ，尾行带双闪电 ⚡⚡
  const treeReady = JSON.parse(replies[4].result.contents[0].text);
  assert.equal(treeReady.children[0].children[0].props.color, "#4ade80");
  assert.match(flattenText(treeReady.children[0]), /zᶻ.*休息中/);
  assert.match(flattenText(treeReady.children[2]), /gpt-6\.2-sol \(high\) ⚡⚡ \$0\.85/);

  // id=6: 反例 非法 URI 返回 -32602
  assert.equal(replies[5].error.code, -32602);

  // 反例：无钩子时 Codex 的 waiting（等待后台终端）回落亮白 ? 思考中，不误判为黄色 wait
  const { renderCodexTree } = require("../codex-hud");
  const noHookWaiting = renderCodexTree(
    {
      ...makeSnapshot("waiting"),
      thread: { ...makeSnapshot("waiting").thread, id: "no-hook-session" },
    },
    { ...cfg, stateDir },
  );
  assert.equal(noHookWaiting.children[0].children[0].props.color, "#f4f4f5");
  assert.match(flattenText(noHookWaiting.children[0]), /\?.*思考中/);

  // 正例：真实 PermissionRequest 钩子写入 wait 后，working / waiting 下亮黄色 #facc15 ! 等确认，ready 时立即回绿
  writeState(
    normalizeHook({ hook_event_name: "PermissionRequest", session_id: sid, tool_name: "Bash" }, "codex"),
    { ...cfg, stateDir },
  );
  const hookWait = renderCodexTree(makeSnapshot("working"), { ...cfg, stateDir });
  assert.equal(hookWait.children[0].children[0].props.color, "#facc15");
  assert.match(flattenText(hookWait.children[0]), /!.*等确认/);
  const hookWaitCleared = renderCodexTree(makeSnapshot("ready"), { ...cfg, stateDir });
  assert.equal(hookWaitCleared.children[0].children[0].props.color, "#4ade80");
  assert.match(flattenText(hookWaitCleared.children[0]), /zᶻ.*休息中/);
});
