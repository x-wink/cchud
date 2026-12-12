// cchud — Codex CLI 状态栏提供方（newline-delimited MCP over stdio，适配 Codex 0.171+ tui_extensions_statusline）。
// 与 hud.js 共用 hud-core.js 的三行小兽像素造型、进度条与配置；通过 pet-hook --client codex 状态文件细分工具动作。
const path = require("path");
const readline = require("readline");
const { loadConfig } = require("./config");
const {
  WAIT_HEX,
  renderSprite,
  bar,
  levelHex,
  fmtT,
  fmtCtxLimit,
  formatModelLabel,
  resolveSpeedBadge,
  readHookRecord,
} = require("./hud-core");

const URI = "ui://cchud/footer";
const TOOL = {
  name: "statusline",
  title: "cchud 小螃蟹",
  description: "Show the three-line cchud pixel pet, context window, 5h and 7d rate limits in the Codex footer.",
  inputSchema: { type: "object", properties: {} },
  annotations: { readOnlyHint: true },
  _meta: {
    "openai/ui": { entrypoints: [{ type: "statusline", resourceUri: URI }] },
  },
};

function span(text, color) {
  const props = { preserveWhitespace: true };
  if (color) props.color = color;
  return { type: "text", props, children: [text] };
}

function lineNode(children) {
  return { type: "text", props: { preserveWhitespace: true }, children };
}

function resolveCodexLimits(account, nowMs = Date.now()) {
  const list = Array.isArray(account && account.rate_limits) ? account.rate_limits : [];
  if (!list.length) return {};
  const snap = list.find((r) => r && r.limit_id === "codex" && (r.primary_limit || r.secondary_limit))
    || list.find((r) => r && (r.primary_limit || r.secondary_limit));
  if (!snap) return {};
  const windows = [snap.primary_limit, snap.secondary_limit].filter((w) => w && typeof w.used_percent === "number");
  let fiveW = windows.find((w) => w.window_minutes != null && w.window_minutes >= 240 && w.window_minutes <= 360);
  let sevenW = windows.find((w) => w.window_minutes != null && w.window_minutes >= 1440);
  if (!fiveW && snap.primary_limit && typeof snap.primary_limit.used_percent === "number" && snap.primary_limit !== sevenW) {
    fiveW = snap.primary_limit;
  }
  if (!sevenW && snap.secondary_limit && typeof snap.secondary_limit.used_percent === "number" && snap.secondary_limit !== fiveW) {
    sevenW = snap.secondary_limit;
  }
  return {
    five: fiveW ? Math.max(0, fiveW.used_percent) : undefined,
    fiveR: fiveW && fiveW.resets_at ? fmtT(fiveW.resets_at, nowMs) : "",
    seven: sevenW ? Math.max(0, sevenW.used_percent) : undefined,
    sevenR: sevenW && sevenW.resets_at ? fmtT(sevenW.resets_at, nowMs) : "",
  };
}

function resolveCodexPose(snapshot, cfg, nowMs = Date.now()) {
  const fake = process.env.HUD_FAKE_STATE;
  if (fake) return fake === "busy" ? "think" : fake;
  const thread = (snapshot && snapshot.thread) || {};
  const sid = String(thread.id || "").replace(/[^\w.-]/g, "");
  const runState = String((thread.agent && thread.agent.state) || "");
  if (runState === "ready") return "idle";
  const hook = readHookRecord(cfg.stateDir, sid);
  const freshHook = hook && nowMs - hook.ts <= 600000;
  // Codex 的 waiting 表示等待后台终端命令完成，属忙碌子态；真实待确认由钩子写入的 wait 驱动。
  if (runState === "working" || runState === "thinking" || runState === "starting" || runState === "waiting") {
    return freshHook && hook.state !== "idle" ? hook.state : "think";
  }
  return freshHook ? hook.state : "idle";
}

function renderCodexTree(snapshot = {}, cfg = loadConfig(), nowMs = Date.now()) {
  const thread = snapshot.thread || {};
  const pose = resolveCodexPose(snapshot, cfg, nowMs);
  const sprite = renderSprite(pose, "codex", cfg);
  const dim = "status-metadata";

  // 第 1 行：小兽头部 + 头顶徽标 + 状态文字
  const row1 = lineNode([span(sprite.rows[0] + "  " + sprite.label, sprite.hex)]);

  // 第 2 行：小兽躯干 + ctx / 5h / 7d 三段进度条
  const cx = (thread.usage && thread.usage.context) || {};
  let ctx = cx.used_percentage;
  if (ctx == null && cx.context_window_size && cx.used_tokens != null) {
    ctx = (cx.used_tokens / cx.context_window_size) * 100;
  }
  const ctxCap = fmtCtxLimit(cx.context_window_size);
  const { five, fiveR, seven, sevenR } = resolveCodexLimits(snapshot.account, nowMs);
  const row2Parts = [span(sprite.rows[1] + "  ", sprite.hex)];
  const metricGroups = [];
  const pushMetric = (name, p, note) => {
    const v = Math.round(p);
    const items = [span(`${name} ${bar(v)} ${v}%`, levelHex(v))];
    if (note) items.push(span(` ${note}`, dim));
    metricGroups.push(items);
  };
  if (ctx != null) pushMetric("ctx", ctx, ctxCap);
  if (five != null) pushMetric("5h", five, fiveR ? `↻${fiveR}` : "");
  if (seven != null) pushMetric("7d", seven, sevenR ? `↻${sevenR}` : "");
  metricGroups.forEach((group, idx) => {
    if (idx > 0) row2Parts.push(span("  ·  ", dim));
    row2Parts.push(...group);
  });
  const row2 = lineNode(row2Parts);

  // 第 3 行：小兽脚部 + 模型（带推理档位与 Fast/Ultrafast 闪电）+ 花费 + 项目名与会话短 id
  const m = thread.model || {};
  const modelLabel = formatModelLabel(m.display_name || m.id || "", m.reasoning_level);
  const speed = resolveSpeedBadge({
    serviceTier: m.service_tier,
    serviceTierName: m.service_tier_display_name,
  });
  const cost = thread.usage && thread.usage.cost && typeof thread.usage.cost.total_cost_usd === "number"
    ? thread.usage.cost.total_cost_usd
    : undefined;
  const tailSpans = [];
  const pushTail = (txt, color = dim) => {
    if (!txt) return;
    if (tailSpans.length) tailSpans.push(span(" ", dim));
    tailSpans.push(span(txt, color));
  };
  pushTail(modelLabel, dim);
  pushTail(speed, WAIT_HEX);
  if (cost != null) pushTail("$" + cost.toFixed(2), dim);

  const cwd = (thread.workspace && thread.workspace.cwd) || "";
  const proj = cwd ? path.basename(cwd.replace(/[\\/]+$/, "")) : "";
  const sid = String(thread.id || "").replace(/[^\w.-]/g, "");
  const idBits = [];
  if (cfg.projectName && proj) idBits.push(proj);
  if (cfg.sessionId && sid) idBits.push("#" + sid.slice(0, cfg.sessionIdLen));
  const idText = idBits.join(" ");

  const row3Parts = [span(sprite.rows[2] + "  ", sprite.hex)];
  if (tailSpans.length) row3Parts.push(...tailSpans);
  if (tailSpans.length && idText) row3Parts.push(span("  ·  ", dim));
  if (idText) row3Parts.push(span(idText, dim));
  const row3 = lineNode(row3Parts);

  return {
    type: "col",
    props: { gap: 0 },
    children: [row1, row2, row3],
  };
}

function respond(method, params = {}, cfg = loadConfig()) {
  if (method === "initialize") {
    return {
      protocolVersion: "2025-06-18",
      capabilities: { tools: {}, resources: {} },
      serverInfo: { name: "cchud", version: "0.2.0" },
    };
  }
  if (method === "ping") return {};
  if (method === "tools/list") return { tools: [TOOL] };
  if (method === "tools/call") {
    if (params.name !== TOOL.name) {
      const err = new Error("Unknown tool name");
      err.code = -32602;
      throw err;
    }
    return { content: [{ type: "text", text: `The statusline resource is ${URI}.` }] };
  }
  if (method === "resources/list") {
    return { resources: [{ name: "footer", uri: URI, mimeType: "application/json" }] };
  }
  if (method === "resources/templates/list") {
    return { resourceTemplates: [] };
  }
  if (method === "resources/read") {
    if (params.uri !== URI) {
      const err = new Error("Unknown resource URI");
      err.code = -32602;
      throw err;
    }
    const snapshot = (params._meta && params._meta["com.openai/codex-statusline-state"]) || {};
    return {
      contents: [
        {
          uri: URI,
          mimeType: "application/json",
          text: JSON.stringify(renderCodexTree(snapshot, cfg)),
        },
      ],
    };
  }
  const err = new Error("Method not found");
  err.code = -32601;
  throw err;
}

function serve() {
  const cfg = loadConfig();
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    let req;
    try {
      req = JSON.parse(line);
    } catch {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }) + "\n");
      return;
    }
    if (!req || typeof req !== "object" || typeof req.method !== "string") {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } }) + "\n");
      return;
    }
    // JSON-RPC 通知（如 notifications/initialized）没有 id，按规范不能回复
    if (!Object.prototype.hasOwnProperty.call(req, "id")) return;
    const reply = { jsonrpc: "2.0", id: req.id };
    try {
      reply.result = respond(req.method, req.params || {}, cfg);
    } catch (e) {
      reply.error = { code: e.code || -32602, message: e.message || "Invalid parameters" };
    }
    process.stdout.write(JSON.stringify(reply) + "\n");
  });
}

if (require.main === module) {
  serve();
}

module.exports = { URI, TOOL, renderCodexTree, resolveCodexLimits, resolveCodexPose, respond };
