/* TokenView — Formatting & Color Palette Utilities (Zero Dependencies) */

import { t, getLang } from "./i18n.js";
import { brandColor, modelColor } from "./brand.js";

const INT_FMT = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const TZ_FORMATTERS = new Map();

/**
 * Curated editorial luminous pastel-vibrant palette.
 * Balanced saturation on pure white (#ffffff) and neutral dark (#18181b).
 */
const TELEMETRY_PALETTE = [
  "#8b74f9", // Soft Iris
  "#fb923c", // Warm Tangerine
  "#34c787", // Fresh Mint
  "#4f8ff7", // Crisp Sky
  "#f45d78", // Soft Rose
  "#2dd4bf", // Clean Teal
  "#c084fc", // Soft Lavender
  "#fbbf24", // Warm Amber
  "#60a5fa", // Light Cobalt
  "#fb7185", // Coral Blush
  "#a3a3a3", // Neutral Silver
  "#818cf8", // Periwinkle
];

const AGENT_COLOR_MAP = {
  "ds bot": "#60a5fa",
  dsbot: "#60a5fa",
  get antigravity() { return brandColor("antigravity"); },
  get "claude code"() { return brandColor("claude code"); },
  get "claude-code"() { return brandColor("claude-code"); },
  get claude() { return brandColor("claude"); },
  devin: "#2dd4bf",
  get codex() { return brandColor("codex"); },
  pi: "#fbbf24",
  get opencode() { return brandColor("opencode"); },
  get "open code"() { return brandColor("open code"); },
  cursor: "#4f8ff7",
  grokbot: "#f45d78",
  "grok bot": "#f45d78",
  get "gemini cli"() { return brandColor("gemini cli"); },
  get gemini_cli() { return brandColor("gemini_cli"); },
  "qwen code": "#38bdf8",
  qwen_code: "#38bdf8",
  cline: "#10b981",
  "roo code": "#f59e0b",
  roo_code: "#f59e0b",
  "kilo code": "#ec4899",
  kilo_code: "#ec4899",
  omp: "#f59e0b",
  "oh my pi": "#f59e0b",
  kimi: "#06b6d4",
  "kimi code": "#06b6d4",
  amp: "#f97316",
  droid: "#84cc16",
  "factory droid": "#84cc16",
  openclaw: "#ef4444",
  copilot: "#6366f1",
  "copilot cli": "#6366f1",
  vibe: "#fb923c",
  "mistral vibe": "#fb923c",
  goose: "#14b8a6",
  hermes: "#a855f7",
};

const PROVIDER_COLOR_MAP = {
  get google() { return brandColor("google"); },
  get anthropic() { return brandColor("anthropic"); },
  devin: "#2dd4bf",
  cognition: "#2dd4bf",
  get openai() { return brandColor("openai"); },
  get opencode() { return brandColor("opencode"); },
  xai: "#f45d78",
  cursor: "#4f8ff7",
  get deepseek() { return brandColor("deepseek"); },
  moonshot: "#fbbf24",
  zhipu: "#818cf8",
  get minimax() { return brandColor("minimax"); },
  qwen: "#38bdf8",
  stepfun: "#a78bfa",
  mistral: "#f97316",
  meta: "#2dd4bf",
};

const SUB_COLOR_MAP = {
  dsbot: "#60a5fa",
  get "google-ai"() { return brandColor("google-ai"); },
  get antigravity() { return brandColor("antigravity"); },
  get claude() { return brandColor("claude"); },
  devin: "#2dd4bf",
  get chatgpt() { return brandColor("chatgpt"); },
  get codex() { return brandColor("codex"); },
  pi: "#fbbf24",
  get opencode() { return brandColor("opencode"); },
  cursor: "#4f8ff7",
  grokbot: "#f45d78",
  get "gemini-cli"() { return brandColor("gemini-cli"); },
  "qwen-code": "#38bdf8",
  cline: "#10b981",
  "roo-code": "#f59e0b",
  "kilo-code": "#ec4899",
  omp: "#f59e0b",
  kimi: "#06b6d4",
  amp: "#f97316",
  droid: "#84cc16",
  openclaw: "#ef4444",
  copilot: "#6366f1",
  vibe: "#fb923c",
  goose: "#14b8a6",
  hermes: "#a855f7",
};

const COLOR_KEY = "tokenview.seriesColors.v1";
const validHex = (v) => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v);
let colors = {};
try { colors = JSON.parse(localStorage.getItem(COLOR_KEY)) || {}; } catch { /* private mode */ }
export function colorOverrides() {
  return Object.fromEntries(Object.entries(colors).filter(([, v]) => validHex(v)));
}
export function saveColors(values) {
  const clean = Object.fromEntries(Object.entries(values).filter(([, v]) => validHex(v)));
  localStorage.setItem(COLOR_KEY, JSON.stringify(clean));
  colors = clean;
}
function custom(key) {
  return validHex(colors[key]) ? colors[key] : null;
}
const typeColors = { input: "#4f8ff7", cache_write: "#fb923c", cache_read: "#8b74f9", output: "#34c787" };
export const TYPE_META = Object.fromEntries(Object.entries(typeColors).map(([id, fallback]) => [id, {
  get label() { return t("type." + id); },
  get color() { return custom("type:" + id) || fallback; },
  fallback,
}]));

/**
 * HTML-escape arbitrary values for safe template interpolation.
 */
export function esc(str) {
  if (str === null || str === undefined) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function trimFixed(val, maxDigits) {
  const s = val.toFixed(maxDigits);
  return s.includes(".") ? s.replace(/\.?0+$/, "") : s;
}

function hashString(str) {
  let h = 2166136261;
  const s = String(str || "");
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function paletteHash(str) {
  if (!str) return TELEMETRY_PALETTE[0];
  return TELEMETRY_PALETTE[hashString(str) % TELEMETRY_PALETTE.length];
}

/**
 * Compact token formatter (e.g., 5.11B, 399.5M, 24.7K, 840, 0).
 */
export function fmtTokens(n) {
  const num = Number(n);
  if (!Number.isFinite(num) || num === 0) return "0";
  const sign = num < 0 ? "-" : "";
  const abs = Math.abs(num);
  if (getLang() === "zh" && abs >= 1e4) {
    const useYi = abs >= 1e8;
    const scaled = abs / (useYi ? 1e8 : 1e4);
    return sign + trimFixed(scaled, scaled >= 1000 ? 1 : 2) + (useYi ? "亿" : "万");
  }
  if (abs >= 1e9) {
    const scaled = abs / 1e9;
    return sign + trimFixed(scaled, scaled < 10 ? 2 : 1) + "B";
  }
  if (abs >= 1e6) {
    const scaled = abs / 1e6;
    return sign + trimFixed(scaled, scaled < 10 ? 2 : 1) + "M";
  }
  if (abs >= 1e3) {
    const scaled = abs / 1e3;
    return sign + trimFixed(scaled, scaled < 100 ? 1 : 0) + "K";
  }
  return sign + INT_FMT.format(Math.round(abs));
}

/**
 * Comma-separated exact integer token count.
 */
export function fmtTokensExact(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return "0";
  return INT_FMT.format(Math.round(num));
}

/**
 * Integer formatter with thousand separators.
 */
export function fmtInt(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return "0";
  return INT_FMT.format(Math.round(num));
}

/**
 * USD cost formatter ($0.00, $0.0034, $12.45, $1,240).
 */
export function fmtCost(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return "$0.00";
  const sign = num < 0 ? "-" : "";
  const abs = Math.abs(num);
  if (abs === 0 || abs < 0.00005) return "$0.00";
  if (abs >= 1000) return `${sign}$${INT_FMT.format(Math.round(abs))}`;
  if (abs >= 0.01) return `${sign}$${abs.toFixed(2)}`;
  if (abs >= 0.0001) return `${sign}$${abs.toFixed(4)}`;
  return `${sign}<$0.0001`;
}

/**
 * Unit price per 1M tokens ($2.00/1M, $0.05/1M, $0.075/1M, Free for 0).
 */
export function fmtRate(n) {
  if (n === null || n === undefined || n === "") return "—";
  const num = Number(n);
  if (!Number.isFinite(num)) return "—";
  if (num === 0) return t("common.free");
  const abs = Math.abs(num);
  const sign = num < 0 ? "-" : "";
  if (abs >= 1) {
    const rem = Math.abs(abs * 100 - Math.round(abs * 100));
    return `${sign}$${rem > 1e-4 ? trimFixed(abs, 3) : abs.toFixed(2)}/1M`;
  }
  if (abs >= 0.01) {
    const rem = Math.abs(abs * 100 - Math.round(abs * 100));
    return `${sign}$${rem > 1e-4 ? trimFixed(abs, 3) : abs.toFixed(2)}/1M`;
  }
  return `${sign}$${trimFixed(abs, 4)}/1M`;
}

/**
 * Ratio (0..1) formatted as percentage.
 */
export function fmtPct(ratio, digits = 1) {
  const num = Number(ratio);
  if (!Number.isFinite(num)) return (0).toFixed(digits) + "%";
  return (num * 100).toFixed(digits) + "%";
}

/**
 * Cache write-to-read reuse multiplier (null/NaN -> "—", >=100 -> "326×", else "14.2×").
 */
export function fmtReuse(n) {
  if (n === null || n === undefined || n === "") return "—";
  const num = Number(n);
  if (!Number.isFinite(num) || num <= 0) return "—";
  if (num >= 100) return `${INT_FMT.format(Math.round(num))}×`;
  return `${num.toFixed(1)}×`;
}

/**
 * Period-over-period delta descriptor.
 * @returns {{ text: string, dir: "up" | "down" | "flat", pct: number | null }}
 */
export function fmtDelta(cur, prev) {
  const c = Number(cur);
  const p = Number(prev);
  if (prev === null || prev === undefined || !Number.isFinite(c) || !Number.isFinite(p)) {
    return { text: "—", dir: "flat", pct: null };
  }
  if (p === 0) {
    if (c === 0) return { text: "0.0%", dir: "flat", pct: 0 };
    return { text: c > 0 ? "+∞" : "-∞", dir: c > 0 ? "up" : "down", pct: null };
  }
  const pct = ((c - p) / Math.abs(p)) * 100;
  if (Math.abs(pct) < 0.05) {
    return { text: "0.0%", dir: "flat", pct: 0 };
  }
  const dir = pct > 0 ? "up" : "down";
  const mag = Math.abs(pct) >= 100 ? Math.round(pct) : pct.toFixed(1);
  return {
    text: `${pct > 0 ? "+" : ""}${mag}%`,
    dir,
    pct,
  };
}

/**
 * Human-readable duration (<1m, 14m, 2h 18m, 3d 4h).
 */
export function fmtDuration(ms) {
  if (ms === null || ms === undefined) return "—";
  const num = Number(ms);
  if (!Number.isFinite(num) || num < 0) return "—";
  if (num < 60_000) return "<1m";
  const totalMin = Math.floor(num / 60_000);
  if (totalMin < 60) return `${totalMin}m`;
  const totalHours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (totalHours < 24) {
    return mins > 0 ? `${totalHours}h ${mins}m` : `${totalHours}h`;
  }
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
}

/**
 * Output generation speed formatter (e.g., 52.4 tok/s, 148 tok/s, —).
 */
export function fmtSpeed(tps) {
  if (tps === null || tps === undefined || tps === "") return "—";
  const num = Number(tps);
  if (!Number.isFinite(num) || num <= 0) return "—";
  if (num >= 100) return `${INT_FMT.format(Math.round(num))} tok/s`;
  return `${num.toFixed(1)} tok/s`;
}

/**
 * Per-call latency / TTFT formatter (e.g., 420ms, 4.8s, 1m 12s).
 */
export function fmtLatency(ms) {
  if (ms === null || ms === undefined || ms === "") return "—";
  const num = Number(ms);
  if (!Number.isFinite(num) || num <= 0) return "—";
  if (num < 1000) return `${Math.round(num)}ms`;
  const sec = num / 1000;
  if (sec < 60) return `${sec < 10 ? sec.toFixed(1) : Math.round(sec)}s`;
  const mins = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

const FIXED_TZ_RE = /^(?:utc|gmt)?\s*([+-])\s*(\d{1,2})(?::?(\d{2}))?$/i;

export function parseFixedTzOffsetMin(tzId) {
  if (!tzId || typeof tzId !== "string") return null;
  const raw = tzId.trim();
  if (/^(utc|gmt|z)$/i.test(raw)) return 0;
  const m = FIXED_TZ_RE.exec(raw);
  if (!m) return null;
  const h = Number(m[2]);
  const mi = m[3] ? Number(m[3]) : 0;
  if (h > 14 || mi >= 60 || (h === 14 && mi > 0)) return null;
  return (h * 60 + mi) * (m[1] === "+" ? 1 : -1);
}

function getClockParts(ms, tzId) {
  const ts = Number(ms);
  if (!Number.isFinite(ts) || ts <= 0) return null;
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return null;

  if (tzId && tzId !== "system") {
    const fixedMin = parseFixedTzOffsetMin(tzId);
    if (fixedMin !== null) {
      const shifted = new Date(ts + fixedMin * 60_000);
      return {
        y: String(shifted.getUTCFullYear()),
        mo: pad2(shifted.getUTCMonth() + 1),
        d: pad2(shifted.getUTCDate()),
        h: pad2(shifted.getUTCHours()),
        mi: pad2(shifted.getUTCMinutes()),
        s: pad2(shifted.getUTCSeconds()),
      };
    }
    try {
      let fmt = TZ_FORMATTERS.get(tzId);
      if (!fmt) {
        fmt = new Intl.DateTimeFormat("en-CA", {
          timeZone: tzId,
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hour12: false,
        });
        TZ_FORMATTERS.set(tzId, fmt);
      }
      const map = {};
      for (const part of fmt.formatToParts(date)) {
        map[part.type] = part.value;
      }
      const hour = Number(map.hour) % 24;
      return {
        y: map.year,
        mo: map.month,
        d: map.day,
        h: pad2(hour),
        mi: map.minute,
        s: map.second,
      };
    } catch (_) {
      /* invalid IANA timezone -> safely fall back to local system clock */
    }
  }

  return {
    y: String(date.getFullYear()),
    mo: pad2(date.getMonth() + 1),
    d: pad2(date.getDate()),
    h: pad2(date.getHours()),
    mi: pad2(date.getMinutes()),
    s: pad2(date.getSeconds()),
  };
}

/**
 * Short timestamp formatted in the active timezone (MM-DD HH:mm).
 */
export function fmtClock(ms, tzId = "system") {
  const p = getClockParts(ms, tzId);
  if (!p) return "—";
  return `${p.mo}-${p.d} ${p.h}:${p.mi}`;
}

/**
 * Full timestamp formatted in the active timezone (YYYY-MM-DD HH:mm:ss).
 */
export function fmtClockFull(ms, tzId = "system") {
  const p = getClockParts(ms, tzId);
  if (!p) return "—";
  return `${p.y}-${p.mo}-${p.d} ${p.h}:${p.mi}:${p.s}`;
}

/**
 * Format a bucket key ("YYYY-MM-DD" or "YYYY-MM-DD HH") for chart X-axis ticks.
 */
export function fmtBucketLabel(key, unit = "day") {
  if (!key) return "";
  const str = String(key);
  if (unit === "hour") {
    const datePart = str.slice(5, 10);
    const hourPart = str.slice(11, 13);
    if (!hourPart) return datePart || str;
    return hourPart === "00" ? `${datePart} 00h` : `${hourPart}:00`;
  }
  return str.length >= 10 ? str.slice(5, 10) : str;
}

/**
 * Deterministic high-contrast color for an Agent name or source id.
 */
export function colorForAgent(name, defaults = false) {
  const key = String(name || "").trim().toLowerCase();
  if (!defaults && custom("agent:" + key)) return custom("agent:" + key);
  if (!key) return TELEMETRY_PALETTE[0];
  if (AGENT_COLOR_MAP[key]) return AGENT_COLOR_MAP[key];
  for (const [k, color] of Object.entries(AGENT_COLOR_MAP)) {
    if (k.length >= 3 && key.includes(k)) return color;
  }
  return paletteHash(key);
}

/**
 * Deterministic high-contrast color for a model provider.
 */
export function colorForProvider(provider) {
  const key = String(provider || "").trim().toLowerCase();
  if (!key) return TELEMETRY_PALETTE[0];
  if (PROVIDER_COLOR_MAP[key]) return PROVIDER_COLOR_MAP[key];
  for (const [k, color] of Object.entries(PROVIDER_COLOR_MAP)) {
    if (key.includes(k)) return color;
  }
  return paletteHash(key);
}

/**
 * Family-aware harmonious color for a model id from the editorial palette.
 */
export function colorForModel(modelId, defaults = false) {
  const key = String(modelId || "").trim().toLowerCase();
  if (!defaults && custom("model:" + key)) return custom("model:" + key);
  if (!key) return TELEMETRY_PALETTE[0];
  const matched = modelColor(key);
  if (matched) return matched;
  if (key.includes("grok")) {
    if (key.includes("automation")) return "#fb7185";
    if (key.includes("4.7")) return "#e879f9";
    return "#f45d78";
  }
  if (key.includes("swe")) return "#2dd4bf";
  return paletteHash(key);
}

/**
 * Deterministic high-contrast color for a subscription id.
 */
export function colorForSub(subId) {
  const key = String(subId || "").trim().toLowerCase();
  if (!key) return TELEMETRY_PALETTE[0];
  if (SUB_COLOR_MAP[key]) return SUB_COLOR_MAP[key];
  for (const [k, color] of Object.entries(SUB_COLOR_MAP)) {
    if (k.length >= 3 && key.includes(k)) return color;
  }
  return paletteHash(key);
}
