// 三端状态栏共用的小兽像素造型、颜色、进度条、倒计时与实时钩子读取。
// hud.js（Claude Code / Antigravity CLI 的 ANSI 三行输出）与 codex-hud.js（Codex 的 MCP UiTree 输出）共用此文件。
const fs = require("fs");
const path = require("path");

const IDLE_HEX = "#4ade80"; // 绿 = 休息中
const WAIT_HEX = "#facc15"; // 黄 = 等确认

// 小兽姿态表（对齐敏感，列宽由 ARTW + BADGEW 固定为 12 列）：
//   基底=初始「忙碌」站立形象。部位：眼=row1 的 ▛▜ 下角负空间、手=row2 两端 ▝▘、脚=row3。
//   每个忙态只改一处：bash 改脚；read/web 改眼；edit 改手。idle 用蜷缩睡姿。
const POSES = {
  idle: { kind: "idle", labelKey: "idleLabel", badge: "zᶻ", rows: ["  ▗▄▄▄▄▄▖", "  ▜█▆█▆█▛", "   ▔▔ ▔▔"] },
  think: { kind: "busy", labelKey: "busyLabel", badge: "?", rows: [" ▐▛███▜▌", "▝▜█████▛▘", "  ▘▘ ▝▝"] },
  bash: { kind: "busy", labelKey: "bashLabel", badge: ">_", rows: [" ▐▛███▜▌", "▝▜█████▛▘", " ▘▘   ▝▝"] },
  read: { kind: "busy", labelKey: "readLabel", badge: "⌕", rows: [" ▐▀███▀▌", "▝▜█████▛▘", "  ▘▘ ▝▝"] },
  web: { kind: "busy", labelKey: "webLabel", badge: "@", rows: [" ▐▀███▀▌", "▝▜█████▛▘", "  ▘▘ ▝▝"] },
  edit: { kind: "busy", labelKey: "editLabel", badge: "I", rows: [" ▐▛███▜▌", "▗▜█████▛▖", "  ▘▘ ▝▝"] },
  wait: { kind: "wait", labelKey: "waitLabel", badge: "!", rows: [" ▐▛███▜▌", "▝▜█████▛▘", "  ▘▘ ▝▝"] },
};

const ARTW = 9;
const BADGEW = 3;

function padW(str, w) {
  return str + " ".repeat(Math.max(0, w - [...str].length));
}

function busyHexFor(client, cfg) {
  if (client === "codex") return cfg.codexColor;
  if (client === "antigravity") return cfg.agyColor;
  return cfg.claudeColor;
}

function hexToAnsi(hex) {
  const h = /^#[0-9a-fA-F]{6}$/.test(hex) ? hex.slice(1) : "d97757";
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `\x1b[38;2;${r};${g};${b}m`;
}

function renderSprite(state, client, cfg) {
  const pose = POSES[state] || POSES.think;
  const hex = pose.kind === "idle" ? IDLE_HEX : pose.kind === "wait" ? WAIT_HEX : busyHexFor(client, cfg);
  const bx = pose.badge ? " " + pose.badge : "";
  return {
    hex,
    ansi: hexToAnsi(hex),
    label: cfg[pose.labelKey],
    rows: [
      padW(padW(pose.rows[0], ARTW) + bx, ARTW + BADGEW),
      padW(pose.rows[1], ARTW + BADGEW),
      padW(pose.rows[2], ARTW + BADGEW),
    ],
  };
}

function bar(p, w = 6) {
  const f = Math.round((Math.max(0, Math.min(100, p)) / 100) * w);
  return "▰".repeat(f) + "▱".repeat(w - f);
}

function levelAnsi(p) {
  return p >= 85 ? "\x1b[91m" : p >= 60 ? "\x1b[93m" : "\x1b[92m";
}

function levelHex(p) {
  return p >= 85 ? "#f87171" : p >= 60 ? "#facc15" : "#4ade80";
}

function fmtT(ts, nowMs = Date.now()) {
  if (!ts) return "";
  const ms = ts > 1e12 ? ts : ts * 1000;
  const d = ms - nowMs;
  if (d <= 0) return "";
  const m = Math.round(d / 60000);
  return m >= 1440
    ? Math.floor(m / 1440) + "d" + Math.floor((m % 1440) / 60) + "h"
    : m >= 60
      ? Math.floor(m / 60) + "h" + (m % 60) + "m"
      : m + "m";
}

function fmtD(ms) {
  if (!ms) return "";
  const m = Math.round(ms / 60000);
  return m >= 60 ? Math.floor(m / 60) + "h" + (m % 60) + "m" : m + "m";
}

function fmtCtxLimit(tokens) {
  if (typeof tokens !== "number" || !Number.isFinite(tokens) || tokens <= 0) return "";
  if (tokens % 1048576 === 0) return tokens / 1048576 + "M";
  if (tokens >= 1000000) {
    const m = Math.round((tokens / 1000000) * 10) / 10;
    return (Number.isInteger(m) ? String(m) : m.toFixed(1)) + "M";
  }
  if (tokens >= 1000) {
    const k = tokens % 1024 === 0 && tokens % 1000 !== 0 ? tokens / 1024 : Math.round(tokens / 1000);
    return k + "k";
  }
  return String(Math.round(tokens));
}

function formatModelLabel(displayName, effortLevel) {
  const base = String(displayName || "").trim();
  const effort = String(effortLevel || "").trim();
  if (!base || !effort || /\([^)]+\)/.test(base)) return base;
  return `${base} (${effort})`;
}

// 归一三端加速档位：
//   Claude Code: payload.fast_mode === true (或 speed === "fast") → ⚡
//   Codex: model.service_tier === "priority" | "fast" (display "Fast") → ⚡；"ultrafast" → ⚡⚡
//   Antigravity: 预留同口径 fast_mode / service_tier 检测
function resolveSpeedBadge({ fastMode, speed, serviceTier, serviceTierName } = {}) {
  const combined = `${serviceTier || ""} ${serviceTierName || ""} ${speed || ""}`.toLowerCase();
  if (/ultra[-_\s]?fast/.test(combined)) return "⚡⚡";
  if (fastMode === true || /\b(fast|priority)\b/.test(combined)) return "⚡";
  return "";
}

function readLiveCall(stateDir, sid) {
  if (!stateDir || !sid) return null;
  try {
    const dir = path.join(stateDir, sid + ".calls");
    let best = null, bestMtime = -1;
    for (const f of fs.readdirSync(dir)) {
      if (f.endsWith(".done")) continue;
      const fp = path.join(dir, f);
      const mt = fs.statSync(fp).mtimeMs;
      const st = fs.readFileSync(fp, "utf8").trim();
      if (st && mt >= bestMtime) {
        best = st;
        bestMtime = mt;
      }
    }
    return best;
  } catch (e) {}
  return null;
}

function readHookRecord(stateDir, sid) {
  if (!stateDir || !sid) return null;
  try {
    const o = JSON.parse(fs.readFileSync(path.join(stateDir, sid + ".json"), "utf8"));
    if (!o || !o.state || !o.ts) return null;
    if (o.event === "PostToolUse" || o.event === "PostToolUseFailure") {
      const live = readLiveCall(stateDir, sid);
      if (live) o.state = live;
    }
    return o;
  } catch (e) {}
  return null;
}

module.exports = {
  IDLE_HEX,
  WAIT_HEX,
  POSES,
  padW,
  busyHexFor,
  hexToAnsi,
  renderSprite,
  bar,
  levelAnsi,
  levelHex,
  fmtT,
  fmtD,
  fmtCtxLimit,
  formatModelLabel,
  resolveSpeedBadge,
  readHookRecord,
};
