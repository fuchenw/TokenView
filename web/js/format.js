/* TokenView — Formatting & Color Palette Utilities (Zero Dependencies) */

import { t, getLang } from "./i18n.js";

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
  antigravity: "#8b74f9",
  "claude code": "#fb923c",
  "claude-code": "#fb923c",
  claude: "#fb923c",
  devin: "#2dd4bf",
  codex: "#0b9d86",
  pi: "#fbbf24",
  opencode: "#3689dc",
  "open code": "#3689dc",
  cursor: "#4f8ff7",
  grokbot: "#f45d78",
  "grok bot": "#f45d78",
  "gemini cli": "#818cf8",
  gemini_cli: "#818cf8",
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
  google: "#8b74f9",
  anthropic: "#fb923c",
  devin: "#2dd4bf",
  cognition: "#2dd4bf",
  openai: "#34c787",
  opencode: "#3689dc",
  xai: "#f45d78",
  cursor: "#4f8ff7",
  deepseek: "#60a5fa",
  moonshot: "#fbbf24",
  zhipu: "#818cf8",
  minimax: "#fb7185",
  qwen: "#38bdf8",
  stepfun: "#a78bfa",
  mistral: "#f97316",
  meta: "#2dd4bf",
};

const SUB_COLOR_MAP = {
  dsbot: "#60a5fa",
  "google-ai": "#8b74f9",
  antigravity: "#8b74f9",
  claude: "#fb923c",
  devin: "#2dd4bf",
  chatgpt: "#34c787",
  codex: "#0b9d86",
  pi: "#fbbf24",
  opencode: "#3689dc",
  cursor: "#4f8ff7",
  grokbot: "#f45d78",
  "gemini-cli": "#818cf8",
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

export const TYPE_META = {
  input: { get label() { return t("type.input"); }, color: "#4f8ff7" },
  cache_write: { get label() { return t("type.cache_write"); }, color: "#fb923c" },
  cache_read: { get label() { return t("type.cache_read"); }, color: "#8b74f9" },
  output: { get label() { return t("type.output"); }, color: "#34c787" },
};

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
export function colorForAgent(name) {
  const key = String(name || "").trim().toLowerCase();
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
export function colorForModel(modelId) {
  const key = String(modelId || "").trim().toLowerCase();
  if (!key) return TELEMETRY_PALETTE[0];
  if (key.includes("gemini")) {
    if (key.includes("carbon")) return "#60a5fa";
    if (key.includes("hydrogen")) return "#c084fc";
    if (key.includes("argon")) return "#818cf8";
    if (key.includes("flash")) return "#2dd4bf";
    return "#8b74f9";
  }
  if (key.includes("claude")) {
    if (key.includes("sonnet")) return "#fbbf24";
    if (key.includes("haiku")) return "#fdba74";
    return "#fb923c";
  }
  if (key.includes("grok")) {
    if (key.includes("automation")) return "#fb7185";
    if (key.includes("4.7")) return "#e879f9";
    return "#f45d78";
  }
  if (key.includes("gpt") || key.includes("codex") || key.includes("o1") || key.includes("o3")) {
    return "#34c787";
  }
  if (key.includes("swe")) return "#2dd4bf";
  if (key.includes("deepseek")) return "#4f8ff7";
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
