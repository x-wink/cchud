// cchud — Claude Code / Antigravity CLI 状态栏小兽
// 由 statusLine 通过 stdin 传入会话 JSON，输出三行带颜色的状态。
// Codex 状态栏入口见同目录 codex-hud.js（共用 hud-core.js 的同一套小兽造型、颜色与进度条）。
const fs = require("fs");
const path = require("path");
const { loadConfig, toolState, agentInfo, brainConversationId, hookClient } = require("./config");
const {
  WAIT_HEX,
  hexToAnsi,
  renderSprite,
  bar,
  levelAnsi,
  fmtT,
  fmtD,
  fmtCtxLimit,
  formatModelLabel,
  resolveSpeedBadge,
  readHookRecord,
} = require("./hud-core");

const CFG = loadConfig();
let s = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => (s += d));
process.stdin.on("end", () => {
  let j = {};
  try {
    j = JSON.parse(s || "{}");
  } catch (e) {}

  const R = "\x1b[0m",
    D = "\x1b[2m";

  const BUF_TASK_CREATE = Buffer.from("TaskCreate");
  const BUF_TASK_UPDATE = Buffer.from("TaskUpdate");
  const BUF_TODO_WRITE = Buffer.from("TodoWrite");
  const BUF_UPDATE_STEPS = Buffer.from("update_steps");

  // 从文件尾部按块读原始字节，只在换行边界切分，避免大 transcript 全量解码与内存峰值。
  function forEachTailChunk(file, onChunk, chunkSize = 131072) {
    let fd;
    try {
      fd = fs.openSync(file, "r");
      let pos = fs.fstatSync(fd).size;
      if (!pos) return;
      let carry = Buffer.alloc(0);
      while (pos > 0) {
        const len = Math.min(chunkSize, pos);
        pos -= len;
        const buf = Buffer.allocUnsafe(len);
        const n = fs.readSync(fd, buf, 0, len, pos);
        if (n <= 0) break;
        const slice = n === len ? buf : buf.subarray(0, n);
        const combined = carry.length ? Buffer.concat([slice, carry]) : slice;
        let start = 0;
        if (pos > 0) {
          const firstNl = combined.indexOf(10);
          if (firstNl < 0) {
            carry = combined;
            continue;
          }
          carry = firstNl > 0 ? Buffer.from(combined.subarray(0, firstNl)) : Buffer.alloc(0);
          start = firstNl + 1;
        } else {
          carry = Buffer.alloc(0);
        }
        if (start < combined.length && onChunk(combined, start) === true) return;
      }
    } catch (e) {
    } finally {
      if (fd !== undefined) {
        try {
          fs.closeSync(fd);
        } catch (e) {}
      }
    }
  }

  function forEachChunkLineReverse(combined, start, onLine) {
    let end = combined.length;
    while (end > start) {
      const nl = combined.lastIndexOf(10, end - 1);
      const lineStart = nl >= start ? nl + 1 : start;
      if (end > lineStart) {
        const lineEnd = combined[end - 1] === 13 ? end - 1 : end;
        if (lineEnd > lineStart && onLine(combined.subarray(lineStart, lineEnd)) === true) return true;
      }
      end = nl >= start ? nl : start;
    }
    return false;
  }

  function readTailLines(file, maxLines) {
    const out = [];
    forEachTailChunk(
      file,
      (combined, start) =>
        forEachChunkLineReverse(combined, start, (lineBuf) => {
          out.push(lineBuf.toString("utf8"));
          return out.length >= maxLines;
        }),
      65536,
    );
    return out;
  }

  function parseSnapshotTodos(line, allowTodoWrite) {
    let o;
    try {
      o = JSON.parse(line);
    } catch (e) {
      return null;
    }
    if (allowTodoWrite) {
      const c = o.message && o.message.content;
      if (Array.isArray(c)) {
        const tw = c.find((x) => x && x.type === "tool_use" && x.name === "TodoWrite");
        if (tw && tw.input && Array.isArray(tw.input.todos)) return tw.input.todos;
      }
    }
    if (Array.isArray(o.tool_calls)) {
      const us = [...o.tool_calls].reverse().find((x) => x && x.name === "update_steps");
      if (us && us.args && us.args.steps != null) {
        let steps = us.args.steps;
        if (typeof steps === "string") {
          try { steps = JSON.parse(steps); } catch (e) { steps = null; }
        }
        if (Array.isArray(steps)) {
          return steps.map((st) => ({
            status: st && (st.status === "done" || st.status === "skipped" || st.status === "completed") ? "completed" : "pending",
          }));
        }
      }
    }
    return null;
  }

  function readSnapshotTodosTail(file, needles, allowTodoWrite) {
    let found = null;
    forEachTailChunk(file, (combined, start) => {
      if (!needles.some((n) => combined.indexOf(n, start) >= 0)) return false;
      return forEachChunkLineReverse(combined, start, (lineBuf) => {
        if (!needles.some((n) => lineBuf.includes(n))) return false;
        const todos = parseSnapshotTodos(lineBuf.toString("utf8"), allowTodoWrite);
        if (todos) {
          found = todos;
          return true;
        }
        return false;
      });
    });
    return found;
  }

  function readTodos(tp, agyOnly) {
    if (!tp) return null;
    try {
      // Antigravity 只使用 update_steps 完整快照且子代理独立成目录，逆序分块找到最新一条即停。
      if (agyOnly) return readSnapshotTodosTail(tp, [BUF_UPDATE_STEPS], false);

      // 从单个日志文件还原任务列表(统一返回 [{status}…])。兼容三套机制:
      //   1. Claude 新版 Task 系统:TaskCreate / TaskUpdate 事件流正序重放;
      //   2. Claude 老版 TodoWrite:单条 tool_use 携带完整 todos 快照;
      //   3. Antigravity update_steps:tool_calls 携带完整 steps 快照(JSON 字符串或数组)。
      const fromFile = (file) => {
        let buf;
        try {
          buf = fs.readFileSync(file);
        } catch (e) {
          return null;
        }
        if (buf.includes(BUF_TASK_CREATE) || buf.includes(BUF_TASK_UPDATE)) {
          const tasks = new Map();
          let seq = 0,
            batchStart = 1,
            prevCreate = false,
            pos = 0;
          while (pos < buf.length) {
            const nl = buf.indexOf(10, pos);
            const rawEnd = nl < 0 ? buf.length : nl;
            const lineEnd = rawEnd > pos && buf[rawEnd - 1] === 13 ? rawEnd - 1 : rawEnd;
            const lineBuf = buf.subarray(pos, lineEnd);
            pos = nl < 0 ? buf.length : nl + 1;
            if (!lineBuf.length || (!lineBuf.includes(BUF_TASK_CREATE) && !lineBuf.includes(BUF_TASK_UPDATE))) {
              continue;
            }
            let o;
            try {
              o = JSON.parse(lineBuf.toString("utf8"));
            } catch (e) {
              continue;
            }
            const c = o.message && o.message.content;
            if (!Array.isArray(c)) continue;
            for (const x of c) {
              if (!x || x.type !== "tool_use") continue;
              if (x.name === "TaskCreate") {
                if (!prevCreate) batchStart = seq + 1;
                tasks.set(String(++seq), "pending");
                prevCreate = true;
              } else if (x.name === "TaskUpdate" && x.input && x.input.taskId != null && x.input.status) {
                const id = String(x.input.taskId);
                if (tasks.has(id)) tasks.set(id, x.input.status);
                prevCreate = false;
              }
            }
          }
          if (tasks.size)
            return [...tasks.entries()]
              .filter(([id]) => Number(id) >= batchStart)
              .map(([, status]) => ({ status }));
        }
        if (!buf.includes(BUF_TODO_WRITE) && !buf.includes(BUF_UPDATE_STEPS)) return null;
        let found = null;
        forEachChunkLineReverse(buf, 0, (lineBuf) => {
          if (!lineBuf.includes(BUF_TODO_WRITE) && !lineBuf.includes(BUF_UPDATE_STEPS)) return false;
          const todos = parseSnapshotTodos(lineBuf.toString("utf8"), true);
          if (todos) {
            found = todos;
            return true;
          }
          return false;
        });
        return found;
      };
      const sub = tp.replace(/\.jsonl$/, "") + "/subagents";
      let active = null,
        mtime = 0;
      try {
        const mainMtime = fs.statSync(tp).mtimeMs;
        for (const f of fs.readdirSync(sub)) {
          if (!f.endsWith(".jsonl")) continue;
          const fp = path.join(sub, f);
          const mt = fs.statSync(fp).mtimeMs;
          if (mt > mainMtime && mt > mtime) {
            active = fp;
            mtime = mt;
          }
        }
      } catch (e) {}
      return (active && fromFile(active)) || fromFile(tp);
    } catch (e) {}
    return null;
  }

  const IDLE_AFTER_MS = 60000;
  const HOOK_STALE_MS = 600000;

  function inferState(tp) {
    const fake = process.env.HUD_FAKE_STATE;
    if (fake) return fake === "busy" ? "think" : fake;
    if (!tp) return "idle";
    try {
      for (const line of readTailLines(tp, 40)) {
        let o;
        try {
          o = JSON.parse(line);
        } catch (e) {
          continue;
        }
        if (o.isMeta) continue;
        const m = o.message;
        if (!m || !m.role) continue;
        if (m.role === "assistant" && Array.isArray(m.content)) {
          const tus = m.content.filter((c) => c && c.type === "tool_use");
          if (tus.length) return toolState(tus[tus.length - 1].name);
          if (m.content.some((c) => c && c.type === "text" && (c.text || "").trim())) {
            return m.stop_reason && m.stop_reason !== "tool_use" ? "idle" : "think";
          }
          if (m.content.some((c) => c && c.type === "thinking")) return "think";
        }
        if (m.role === "user") {
          const texts = Array.isArray(m.content)
            ? m.content.filter((c) => c && c.type === "text").map((c) => c.text || "")
            : typeof m.content === "string"
              ? [m.content]
              : [];
          if (texts.some((t) => /^\s*\[Request interrupted by user/i.test(t))) return "idle";
          const isToolResult =
            Array.isArray(m.content) && m.content.some((c) => c && c.type === "tool_result");
          if (isToolResult) continue;
          const uts = Date.parse(o.timestamp || "");
          if (uts && Date.now() - uts > IDLE_AFTER_MS) return "idle";
          return "think";
        }
      }
    } catch (e) {}
    return "idle";
  }

  function interruptedSince(tp, ts) {
    if (!tp) return false;
    try {
      for (const line of readTailLines(tp, 40)) {
        let o;
        try {
          o = JSON.parse(line);
        } catch (e) {
          continue;
        }
        const uts = Date.parse((o && o.timestamp) || "");
        if (uts && uts <= ts) break;
        const m = o && o.message;
        if (!m || m.role !== "user") continue;
        const texts = Array.isArray(m.content)
          ? m.content.filter((c) => c && c.type === "text").map((c) => c.text || "")
          : typeof m.content === "string"
            ? [m.content]
            : [];
        if (texts.some((t) => /^\s*\[Request interrupted by user/i.test(t))) return true;
      }
    } catch (e) {}
    return false;
  }

  function resolveState(tp, sid) {
    if (process.env.HUD_FAKE_STATE) return inferState(tp);
    const hook = readHookRecord(CFG.stateDir, sid);
    if (!hook) return inferState(tp);
    let mt = 0;
    try {
      mt = fs.statSync(tp).mtimeMs;
    } catch (e) {}
    if (mt - hook.ts > HOOK_STALE_MS) return inferState(tp);
    if (hook.state === "idle") return hook.state;
    if (interruptedSince(tp, hook.ts)) return "idle";
    if (hook.state === "wait") return hook.state;
    if (hook.event === "UserPromptSubmit" && Date.now() - hook.ts > IDLE_AFTER_MS && mt <= hook.ts + 2000)
      return "idle";
    return hook.state;
  }

  function resolveAgyState(tp, sid) {
    if (process.env.HUD_FAKE_STATE) return inferState(tp);
    if (j.tool_confirmation_pending) return "wait";
    // Antigravity 在本轮写过 Artifact 且已停稳时会上报 reviewing（ReviewAvailable），不阻断流程，按休息态处理；
    // 真正的提问阻断（ask_question）仍处于 tool_use，由下方 freshHook 置 wait。
    if (j.agent_state === "idle" || j.agent_state === "error" || j.agent_state === "reviewing") return "idle";
    const hook = readHookRecord(CFG.stateDir, sid);
    let mt = 0;
    try {
      if (tp) mt = fs.statSync(tp).mtimeMs;
    } catch (e) {}
    const freshHook = hook && (!mt || mt - hook.ts <= HOOK_STALE_MS);
    if (j.agent_state === "working" || j.agent_state === "tool_use" || j.agent_state === "initializing") {
      return freshHook && hook.state !== "idle" ? hook.state : "think";
    }
    return freshHook ? hook.state : "idle";
  }

  function resolveQuotaLimits(payload) {
    if (payload.rate_limits) {
      const fh = payload.rate_limits.five_hour || {};
      const sd = payload.rate_limits.seven_day || {};
      return {
        five: fh.used_percentage,
        fiveR: fmtT(fh.resets_at),
        seven: sd.used_percentage,
        sevenR: fmtT(sd.resets_at),
      };
    }
    const quota = payload.quota;
    if (!quota || typeof quota !== "object") return {};
    const modelKey = String(((payload.model || {}).id || (payload.model || {}).display_name || "")).toLowerCase();
    const prefer3p = /\b(claude|gpt|o[134]|sonnet|opus|haiku)\b|^3p[-_]/i.test(modelKey);
    const prefixes = prefer3p ? ["3p-", "claude-", "gemini-"] : ["gemini-", "3p-"];
    const valid = (b) => b && !b.disabled && typeof b.remaining_fraction === "number";
    const pickBucket = (suffixes, pattern) => {
      for (const p of prefixes) {
        for (const sf of suffixes) {
          if (valid(quota[p + sf])) return quota[p + sf];
        }
      }
      for (const [k, b] of Object.entries(quota)) {
        if (pattern.test(k) && valid(b)) return b;
      }
      return null;
    };
    const toLimit = (b) => {
      if (!b) return { used: undefined, reset: "" };
      const used = Math.max(0, Math.min(100, (1 - b.remaining_fraction) * 100));
      const resetTs = typeof b.reset_in_seconds === "number" && b.reset_in_seconds > 0
        ? Date.now() + b.reset_in_seconds * 1000
        : (b.reset_time ? Date.parse(b.reset_time) : 0);
      return { used, reset: fmtT(resetTs) };
    };
    const fh = toLimit(pickBucket(["5h", "five_hour", "five-hour"], /(^|[-_])(5h|five[-_]?hour)$/i));
    const sd = toLimit(pickBucket(["weekly", "7d", "seven_day", "seven-day"], /(^|[-_])(weekly|7d|seven[-_]?day)$/i));
    return { five: fh.used, fiveR: fh.reset, seven: sd.used, sevenR: sd.reset };
  }

  const isAgy = j.product === "antigravity" || Boolean(j.quota || j.agent_state || j.conversation_id);
  const explicitClient = process.env.HUD_CLIENT || (process.argv.includes("--client") ? hookClient() : "");
  const client = explicitClient || (isAgy ? "antigravity" : "claude");

  const cw = j.context_window || {};
  let ctx = cw.used_percentage;
  if (ctx == null && cw.context_window_size && cw.total_input_tokens != null)
    ctx = (cw.total_input_tokens / cw.context_window_size) * 100;
  const ctxCap = fmtCtxLimit(cw.context_window_size);
  const { five, fiveR, seven, sevenR } = resolveQuotaLimits(j);
  const modelObj = j.model || {};
  const effortLevel = (j.effort && j.effort.level) || modelObj.effort || "";
  const model = formatModelLabel(modelObj.display_name || modelObj.id || "", effortLevel);
  const speed = resolveSpeedBadge({
    fastMode: j.fast_mode,
    speed: j.speed,
    serviceTier: j.service_tier || modelObj.service_tier,
    serviceTierName: modelObj.service_tier_display_name,
  });
  const cycleMode = isAgy && typeof j.cycle_mode === "string" ? j.cycle_mode.trim() : "";
  const rawCost = (j.cost || {}).total_cost_usd != null ? j.cost.total_cost_usd : (j.cost || {}).total_usd;
  const cost = typeof rawCost === "number" ? rawCost : undefined,
    dur = fmtD((j.cost || {}).total_duration_ms);
  const tp = j.transcript_path,
    todos = readTodos(tp, isAgy);

  const sid = String(
    j.session_id || j.conversation_id || brainConversationId(tp) || (tp ? path.basename(tp, ".jsonl") : ""),
  ).replace(/[^\w.-]/g, "");
  const state = isAgy ? resolveAgyState(tp, sid) : resolveState(tp, sid);
  const sprite = renderSprite(state, client, CFG);
  const lc = sprite.ansi;
  const row1 = lc + sprite.rows[0] + R;
  const row2 = lc + sprite.rows[1] + R;
  const row3 = lc + sprite.rows[2] + R;
  const label = lc + sprite.label + R;

  const sep = "  " + D + "·" + R + "  ";
  const seg = (name, p, note) => {
    const v = Math.round(p);
    return levelAnsi(v) + name + " " + bar(v) + " " + v + "%" + R + (note ? " " + D + note + R : "");
  };
  const segs = [];
  if (ctx != null) segs.push(seg("ctx", ctx, ctxCap));
  if (five != null) segs.push(seg("5h", five, fiveR ? "↻" + fiveR : ""));
  if (seven != null) segs.push(seg("7d", seven, sevenR ? "↻" + sevenR : ""));
  const info2 = segs.join(sep);

  const todoDone = todos ? todos.filter((t) => t && t.status === "completed").length : 0;
  const todoSeg =
    todos && todos.length > 1 && todoDone < todos.length
      ? D + "✓" + todoDone + "/" + todos.length + R
      : "";
  const fastAnsi = hexToAnsi(WAIT_HEX);
  const tail = [];
  if (model) tail.push(D + model + R);
  if (speed) tail.push(fastAnsi + speed + R);
  if (cycleMode) tail.push(D + "[" + cycleMode + "]" + R);
  if (cost != null) tail.push(D + "$" + cost.toFixed(2) + R);
  if (dur) tail.push(D + "⧗" + dur + R);

  const projDir = (j.workspace || {}).project_dir || j.cwd || "";
  const proj = projDir ? path.basename(projDir) : "";
  const agent = (client === "claude" && CFG.sessionName && agentInfo(sid, CFG.sessionsDir)) || {};
  const idBits = [];
  if (agent.derived && agent.name) {
    idBits.push(agent.name + (CFG.sessionRef && agent.ref ? " [" + agent.ref + "]" : ""));
  } else {
    if (CFG.projectName && proj) idBits.push(proj);
    if (CFG.sessionRef && agent.ref) idBits.push("[" + agent.ref + "]");
    else if (CFG.sessionId && sid) idBits.push("#" + sid.slice(0, CFG.sessionIdLen));
  }
  const info3 = [todoSeg, tail.join(" "), idBits.length ? D + idBits.join(" ") + R : ""]
    .filter(Boolean)
    .join(sep);

  process.stdout.write(row1 + "  " + label + "\n" + row2 + "  " + info2 + "\n" + row3 + "  " + info3 + "\n");
});
