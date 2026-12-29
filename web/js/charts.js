/* TokenView — Pure SVG/DOM Interactive Visualization Engine (Zero Dependencies) */

import {
  esc,
  fmtTokens,
  fmtCost,
  fmtPct,
  fmtInt,
  fmtClock,
  fmtBucketLabel,
  TYPE_META,
  colorForAgent,
  colorForModel,
  colorForSub,
} from "./format.js";
import { t as tr } from "./i18n.js";
import { splitData, splitRects } from "./split.js";

function weekdayLabel(d) {
  return tr(`weekday.${d}`);
}
const TYPE_ORDER = ["cache_read", "cache_write", "input", "output"];
const OTHER_KEY = "__other__";

// Theme-aware CSS variable bindings aligned with web/css/tokens.css
const C_GRID = "var(--chart-grid, var(--border, rgba(148,163,184,0.16)))";
const C_AXIS = "var(--chart-axis, var(--text-muted, #64748b))";
const C_TEXT = "var(--text-primary, currentColor)";
const C_PANEL = "var(--bg-panel, var(--bg-card, #141821))";
const C_HOVER = "var(--bg-hover, rgba(148,163,184,0.10))";
const C_CROSS = "var(--chart-crosshair, rgba(148,163,184,0.38))";
const C_TRACK = "var(--chart-track, var(--border, rgba(148,163,184,0.18)))";
const C_EMPTY = "var(--chart-empty, var(--bg-subtle, rgba(148,163,184,0.10)))";

let _uidSeq = 0;
function uid(prefix = "tv") {
  _uidSeq += 1;
  return `${prefix}-${_uidSeq}`;
}

/* ---------------------------------------------------------------- tooltip */

function getTooltipEl() {
  if (typeof document === "undefined") return null;
  let el = document.getElementById("chartTooltip");
  if (!el) {
    el = document.createElement("div");
    el.id = "chartTooltip";
    el.hidden = true;
    document.body.appendChild(el);
  }
  return el;
}

/**
 * Display the global viewport-clamped floating tooltip near the pointer event.
 * @param {MouseEvent | PointerEvent} evt
 * @param {string} html
 */
export function showTooltip(evt, html) {
  const el = getTooltipEl();
  if (!el) return;
  const wasHidden = el.hidden;
  el.innerHTML = html;
  el.hidden = false;
  el.style.position = "fixed";
  el.style.pointerEvents = "none";
  el.style.zIndex = "1000";

  const margin = 12;
  const offsetX = 16;
  const offsetY = 14;
  const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
  const vh = window.innerHeight || document.documentElement.clientHeight || 800;

  const rect = el.getBoundingClientRect();
  const clientX = evt && typeof evt.clientX === "number" ? evt.clientX : vw / 2;
  const clientY = evt && typeof evt.clientY === "number" ? evt.clientY : vh / 2;

  // Prefer floating ABOVE-RIGHT of pointer so adjacent bars stay unobstructed
  let left = clientX + offsetX;
  let top = clientY - rect.height - offsetY;

  if (left + rect.width + margin > vw) left = clientX - rect.width - offsetX;
  if (left < margin) left = margin;
  if (left + rect.width + margin > vw) left = Math.max(margin, vw - rect.width - margin);
  if (top < margin) top = clientY + offsetY;
  if (top + rect.height + margin > vh) top = Math.max(margin, vh - rect.height - margin);

  if (wasHidden) {
    el.style.transition = "none";
    el.style.opacity = "0";
    el.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top + 4)}px, 0)`;
    void el.offsetWidth;
    el.style.transition = "";
  }
  el.style.opacity = "1";
  el.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
}

export function hideTooltip() {
  const el = getTooltipEl();
  if (!el) return;
  el.style.opacity = "0";
  el.hidden = true;
}

/* -------------------------------------------------------- tooltip helpers */

function ttWrap(title, subtitle, bodyHtml) {
  return (
    `<div style="min-width:148px;max-width:228px;font-size:11.5px;line-height:1.4;color:var(--tooltip-text);">` +
    `<div style="display:flex;align-items:baseline;justify-content:space-between;gap:10px;margin-bottom:4px;padding-bottom:4px;border-bottom:1px solid var(--tooltip-border);">` +
    `<strong style="font-weight:600;color:var(--tooltip-text);white-space:nowrap;">${title}</strong>` +
    (subtitle ? `<span style="font-size:11px;font-weight:600;color:var(--tooltip-text);font-variant-numeric:tabular-nums;white-space:nowrap;">${subtitle}</span>` : "") +
    `</div>` +
    bodyHtml +
    `</div>`
  );
}

function ttRow(label, value, { color = null, muted = false, strong = false, extra = "" } = {}) {
  const dot = color
    ? `<span style="display:inline-block;width:6px;height:6px;border-radius:99px;background:${color};flex-shrink:0;"></span>`
    : "";
  const labelColor = muted ? "var(--tooltip-muted)" : "var(--tooltip-text)";
  const valWeight = strong ? "600" : "500";
  return (
    `<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin:1.5px 0;">` +
    `<span style="display:inline-flex;align-items:center;gap:5px;color:${labelColor};min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${dot}<span style="overflow:hidden;text-overflow:ellipsis;">${label}</span></span>` +
    `<span style="font-weight:${valWeight};font-variant-numeric:tabular-nums;white-space:nowrap;color:var(--tooltip-text);">${value}${extra ? `<span style="margin-left:4px;font-size:10.5px;font-weight:400;color:var(--tooltip-muted);">${extra}</span>` : ""}</span>` +
    `</div>`
  );
}

function ttDivider() {
  return `<div style="height:1px;background:var(--tooltip-border);margin:4px 0;"></div>`;
}

/* ----------------------------------------------------------- math helpers */

function niceScale(maxVal, tickCount = 4) {
  if (!Number.isFinite(maxVal) || maxVal <= 0) {
    return { max: 1, ticks: [0, 0.5, 1] };
  }
  const roughStep = maxVal / Math.max(1, tickCount);
  const mag = Math.pow(10, Math.floor(Math.log10(roughStep)));
  const norm = roughStep / mag;
  let stepNorm;
  if (norm <= 1) stepNorm = 1;
  else if (norm <= 2) stepNorm = 2;
  else if (norm <= 2.5) stepNorm = 2.5;
  else if (norm <= 5) stepNorm = 5;
  else stepNorm = 10;

  const step = stepNorm * mag;
  const max = Math.ceil(maxVal / step) * step;
  const ticks = [];
  for (let v = 0; v <= max + step * 1e-6; v += step) {
    ticks.push(Math.abs(v) < 1e-12 ? 0 : Number(v.toPrecision(10)));
  }
  return { max, ticks };
}

/**
 * Fritsch–Carlson monotone cubic spline path through points [{x, y}].
 * Guarantees zero overshoot on non-negative telemetry series.
 */
function monotonePath(points) {
  const n = points.length;
  if (n === 0) return "";
  if (n === 1) return `M${points[0].x.toFixed(1)},${points[0].y.toFixed(1)}`;
  if (n === 2) {
    return `M${points[0].x.toFixed(1)},${points[0].y.toFixed(1)} L${points[1].x.toFixed(1)},${points[1].y.toFixed(1)}`;
  }

  const dx = new Array(n - 1);
  const dy = new Array(n - 1);
  const slope = new Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    dx[i] = points[i + 1].x - points[i].x || 1;
    dy[i] = points[i + 1].y - points[i].y;
    slope[i] = dy[i] / dx[i];
  }

  const m = new Array(n);
  m[0] = slope[0];
  m[n - 1] = slope[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (slope[i - 1] * slope[i] <= 0) {
      m[i] = 0;
    } else {
      const w1 = dx[i - 1] + 2 * dx[i];
      const w2 = 2 * dx[i - 1] + dx[i];
      m[i] = (w1 + w2) / (w1 / slope[i - 1] + w2 / slope[i]);
    }
  }

  let d = `M${points[0].x.toFixed(1)},${points[0].y.toFixed(1)}`;
  for (let i = 0; i < n - 1; i++) {
    const seg = dx[i] / 3;
    const cp1x = points[i].x + seg;
    const cp1y = points[i].y + m[i] * seg;
    const cp2x = points[i + 1].x - seg;
    const cp2y = points[i + 1].y - m[i + 1] * seg;
    d += ` C${cp1x.toFixed(1)},${cp1y.toFixed(1)} ${cp2x.toFixed(1)},${cp2y.toFixed(1)} ${points[i + 1].x.toFixed(1)},${points[i + 1].y.toFixed(1)}`;
  }
  return d;
}

/**
 * Closed SVG path for a stacked band between upperPoints (left->right) and lowerPoints (left->right).
 */
function stackedBandPath(upperPoints, lowerPoints) {
  if (!upperPoints.length) return "";
  const topD = monotonePath(upperPoints);
  const revLower = lowerPoints.slice().reverse();
  const botD = monotonePath(revLower);
  // Replace leading "M" of bottom curve with "L" to connect right edge cleanly
  return `${topD} L${botD.slice(1)} Z`;
}

/**
 * Rounded-top rectangle path (only top-left and top-right corners rounded).
 */
function topRoundedRectPath(x, y, w, h, r) {
  if (h <= 0 || w <= 0) return "";
  const rad = Math.max(0, Math.min(r, w / 2, h));
  const x2 = x + w;
  const y2 = y + h;
  if (rad < 0.5) {
    return `M${x.toFixed(1)},${y.toFixed(1)} H${x2.toFixed(1)} V${y2.toFixed(1)} H${x.toFixed(1)} Z`;
  }
  return (
    `M${x.toFixed(1)},${(y + rad).toFixed(1)}` +
    ` Q${x.toFixed(1)},${y.toFixed(1)} ${(x + rad).toFixed(1)},${y.toFixed(1)}` +
    ` H${(x2 - rad).toFixed(1)}` +
    ` Q${x2.toFixed(1)},${y.toFixed(1)} ${x2.toFixed(1)},${(y + rad).toFixed(1)}` +
    ` V${y2.toFixed(1)} H${x.toFixed(1)} Z`
  );
}

function measureWidth(container, fallback = 640, min = 260) {
  if (!container) return fallback;
  const w = Math.floor(container.clientWidth || container.getBoundingClientRect?.().width || 0);
  return Math.max(min, w || fallback);
}

function bucketHitRate(b) {
  const prompt = (b.input || 0) + (b.cache_read || 0) + (b.cache_write || 0);
  return prompt > 0 ? (b.cache_read || 0) / prompt : null;
}

function formatBucketRangeTitle(key, unit) {
  if (!key) return "";
  const str = String(key);
  if (unit !== "hour") return str;
  const datePart = str.slice(5, 10);
  const hr = Number(str.slice(11, 13));
  if (!Number.isFinite(hr)) return str;
  const nextHr = String((hr + 1) % 24).padStart(2, "0");
  return `${datePart} ${String(hr).padStart(2, "0")}:00–${nextHr}:00`;
}

function renderEmpty(container, message = tr("chart.empty")) {
  if (!container) return;
  container.innerHTML = `<div class="empty-state">${esc(message)}</div>`;
}

/* ------------------------------------------------------- 1. Sparkline */

/**
 * Render a crisp mini SVG area+line sparkline with an end-point dot.
 * @param {HTMLElement} container
 * @param {number[]} values
 * @param {{ color?: string, height?: number, fill?: boolean }} [opts]
 */
export function renderSparkline(container, values, { color = "#6366f1", height = 30, fill = true } = {}) {
  if (!container) return;
  const nums = (Array.isArray(values) ? values : []).map((v) => (Number.isFinite(Number(v)) ? Number(v) : 0));
  const width = Math.max(64, Math.floor(container.clientWidth || container.getBoundingClientRect?.().width || 110));
  const h = Math.max(16, Number(height) || 30);

  if (nums.length === 0) {
    container.innerHTML = `<svg viewBox="0 0 ${width} ${h}" width="100%" height="${h}" style="display:block;overflow:visible;"><line x1="2" x2="${width - 2}" y1="${h - 4}" y2="${h - 4}" stroke="var(--border,rgba(148,163,184,0.22))" stroke-dasharray="2 3"/></svg>`;
    return;
  }

  const pad = { l: 3, r: 5, t: 4, b: 4 };
  const iw = Math.max(10, width - pad.l - pad.r);
  const ih = Math.max(6, h - pad.t - pad.b);

  const minV = Math.min(...nums);
  const maxV = Math.max(...nums);
  const span = maxV - minV;

  const pts = nums.map((v, i) => {
    const x = nums.length === 1 ? pad.l + iw / 2 : pad.l + (iw * i) / (nums.length - 1);
    const ratio = span > 1e-12 ? (v - minV) / span : (maxV > 0 ? 0.55 : 0);
    const y = pad.t + ih - ratio * ih;
    return { x, y };
  });

  const gradId = uid("spark");
  const lineD = monotonePath(pts);
  const last = pts[pts.length - 1];
  const baseY = pad.t + ih;

  let areaHtml = "";
  if (fill && pts.length >= 2) {
    const areaD = `${lineD} L${last.x.toFixed(1)},${baseY.toFixed(1)} L${pts[0].x.toFixed(1)},${baseY.toFixed(1)} Z`;
    areaHtml = `<path d="${areaD}" fill="url(#${gradId})"/>`;
  }

  container.innerHTML =
    `<svg viewBox="0 0 ${width} ${h}" width="100%" height="${h}" style="display:block;overflow:visible;" aria-hidden="true">` +
    `<defs>` +
    `<linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">` +
    `<stop offset="0%" stop-color="${esc(color)}" stop-opacity="0.28"/>` +
    `<stop offset="100%" stop-color="${esc(color)}" stop-opacity="0.0"/>` +
    `</linearGradient>` +
    `</defs>` +
    areaHtml +
    (pts.length >= 2
      ? `<path d="${lineD}" fill="none" stroke="${esc(color)}" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/>`
      : "") +
    `<circle cx="${last.x.toFixed(1)}" cy="${last.y.toFixed(1)}" r="4.5" fill="${esc(color)}" opacity="0.22"/>` +
    `<circle cx="${last.x.toFixed(1)}" cy="${last.y.toFixed(1)}" r="2.4" fill="${esc(color)}"/>` +
    `</svg>`;
}

/* ----------------------------------------------------- 2. Time Series */

function resolveSeriesMeta(key, dimension, seriesMeta) {
  if (key === OTHER_KEY) {
    return { key, label: tr("common.other"), color: "#d4d4d8" };
  }
  const meta = seriesMeta && seriesMeta[key];
  const metaLabel = typeof meta === "string" ? meta : meta?.label;
  const metaColor = typeof meta === "object" && meta ? meta.color : null;

  if (dimension === "type") {
    const tm = TYPE_META[key] || { label: key, color: "#64748b" };
    return { key, label: metaLabel || tm.label, color: metaColor || tm.color };
  }
  if (dimension === "agent") {
    return { key, label: metaLabel || key, color: metaColor || colorForAgent(key) };
  }
  if (dimension === "subscription") {
    return { key, label: metaLabel || key, color: metaColor || colorForSub(key) };
  }
  return { key, label: metaLabel || key, color: metaColor || colorForModel(key) };
}

function extractBucketSeriesMap(bucket, metric, dimension) {
  const prefix = metric === "cost" ? "cost_by_" : metric === "fresh" ? "fresh_by_" : "by_";
  const field = `${prefix}${dimension}`;
  if (bucket[field] && typeof bucket[field] === "object") {
    return bucket[field];
  }
  if (dimension === "type") {
    if (metric === "cost") {
      return bucket.cost_by_type || {};
    }
    return {
      input: bucket.input || 0,
      cache_write: bucket.cache_write || 0,
      cache_read: metric === "fresh" ? 0 : (bucket.cache_read || 0),
      output: bucket.output || 0,
    };
  }
  return {};
}

/**
 * Interactive stacked bar / stacked area / hit-rate trend chart.
 */
export function renderTimeSeries(container, legendContainer, opts = {}) {
  if (!container) return;
  const {
    buckets = [],
    unit = "day",
    metric = "tokens",
    dimension = "agent",
    chartStyle = "bar",
    showHitOverlay = false,
    seriesMeta = {},
    hiddenSeries = new Set(),
    onToggleSeries,
    onBucketClick,
  } = opts;

  const hiddenSet = hiddenSeries instanceof Set ? hiddenSeries : new Set(hiddenSeries || []);

  if (!Array.isArray(buckets) || buckets.length === 0) {
    renderEmpty(container, tr("chart.noRecords"));
    if (legendContainer) legendContainer.innerHTML = "";
    return;
  }

  const paired = dimension === "paired";
  const width = Math.max(measureWidth(container, 720, 300), paired ? 64 + buckets.length * 20 : 0);
  const height = 276;

  /* ---- Mode 1: Hit-Rate Metric Chart ---- */
  if (metric === "hit") {
    const hasPrompt = buckets.some((b) => bucketHitRate(b) !== null);
    if (!hasPrompt) {
      renderEmpty(container, tr("chart.noHitData"));
      if (legendContainer) legendContainer.innerHTML = "";
      return;
    }

    const pad = { l: 44, r: 16, t: 18, b: 30 };
    const iw = width - pad.l - pad.r;
    const ih = height - pad.t - pad.b;
    const n = buckets.length;
    const slotW = iw / n;
    const xCenter = (i) => pad.l + slotW * (i + 0.5);
    const yHit = (r) => pad.t + ih - Math.max(0, Math.min(1, r)) * ih;

    const maxCalls = Math.max(1, ...buckets.map((b) => b.calls || 0));
    const microMaxH = ih * 0.24;
    const barW = Math.max(3, Math.min(26, slotW * 0.52));
    const gradId = uid("hit-area");

    // Split into contiguous valid segments
    const segments = [];
    let curSeg = [];
    buckets.forEach((b, i) => {
      const hr = bucketHitRate(b);
      if (hr !== null) {
        curSeg.push({ i, x: xCenter(i), y: yHit(hr), hr, b });
      } else if (curSeg.length) {
        segments.push(curSeg);
        curSeg = [];
      }
    });
    if (curSeg.length) segments.push(curSeg);

    const gridTicks = [0, 0.25, 0.5, 0.75, 1];
    let svg = `<svg viewBox="0 0 ${width} ${height}" width="100%" height="${height}" style="display:block;user-select:none;" role="img" aria-label="${esc(tr("chart.ariaHitTrend"))}">`;
    svg += `<defs><linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">` +
      `<stop offset="0%" stop-color="#10b981" stop-opacity="0.30"/>` +
      `<stop offset="100%" stop-color="#10b981" stop-opacity="0.02"/>` +
      `</linearGradient></defs>`;

    // Horizontal gridlines & Y ticks
    for (const tTick of gridTicks) {
      const y = yHit(tTick);
      svg += `<line x1="${pad.l}" x2="${pad.l + iw}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${C_GRID}" ${tTick === 0 ? "" : 'stroke-dasharray="3 4"'}/>`;
      svg += `<text x="${pad.l - 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" fill="${C_AXIS}" font-size="10.5" font-family="var(--font-mono,monospace)">${Math.round(tTick * 100)}%</text>`;
    }

    // 80% benchmark line
    const y80 = yHit(0.8);
    svg += `<line x1="${pad.l}" x2="${pad.l + iw}" y1="${y80.toFixed(1)}" y2="${y80.toFixed(1)}" stroke="#10b981" stroke-opacity="0.35" stroke-dasharray="4 4"/>`;
    svg += `<text x="${pad.l + iw - 4}" y="${(y80 - 4).toFixed(1)}" text-anchor="end" fill="#10b981" fill-opacity="0.75" font-size="9.5" font-family="var(--font-mono,monospace)">${esc(tr("chart.target80"))}</text>`;

    // Call volume micro-bars along bottom
    buckets.forEach((b, i) => {
      if (!(b.calls > 0)) return;
      const bh = Math.max(2, (b.calls / maxCalls) * microMaxH);
      const bx = xCenter(i) - barW / 2;
      const by = pad.t + ih - bh;
      svg += `<path d="${topRoundedRectPath(bx, by, barW, bh, 2)}" fill="var(--accent,#6366f1)" fill-opacity="0.22"/>`;
    });

    // Emerald hit-rate area + smooth line
    for (const seg of segments) {
      if (seg.length >= 2) {
        const lineD = monotonePath(seg);
        const areaD = `${lineD} L${seg[seg.length - 1].x.toFixed(1)},${(pad.t + ih).toFixed(1)} L${seg[0].x.toFixed(1)},${(pad.t + ih).toFixed(1)} Z`;
        svg += `<path d="${areaD}" fill="url(#${gradId})"/>`;
        svg += `<path d="${lineD}" fill="none" stroke="#10b981" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`;
      }
      if (n <= 48 || seg.length === 1) {
        for (const p of seg) {
          svg += `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.2" fill="#10b981" stroke="${C_PANEL}" stroke-width="1.6"/>`;
        }
      }
    }

    // X-axis ticks
    const maxTicks = Math.max(2, Math.floor(iw / 68));
    const step = Math.max(1, Math.ceil(n / maxTicks));
    for (let i = 0; i < n; i += step) {
      svg += `<text x="${xCenter(i).toFixed(1)}" y="${height - 8}" text-anchor="middle" fill="${C_AXIS}" font-size="10.5" font-family="var(--font-mono,monospace)">${esc(fmtBucketLabel(buckets[i].key, unit))}</text>`;
    }

    // Crosshair + hover highlight
    svg += `<line class="tv-crosshair" x1="0" x2="0" y1="${pad.t}" y2="${pad.t + ih}" stroke="${C_CROSS}" stroke-opacity="0.45" stroke-dasharray="3 3" style="display:none;pointer-events:none;"/>`;
    svg += `<circle class="tv-active-dot" cx="0" cy="0" r="5" fill="#10b981" stroke="${C_PANEL}" stroke-width="2" style="display:none;pointer-events:none;"/>`;

    // Hitboxes
    buckets.forEach((b, i) => {
      const hx = pad.l + i * slotW;
      svg += `<rect class="tv-hit" data-idx="${i}" x="${hx.toFixed(1)}" y="${pad.t}" width="${Math.max(2, slotW).toFixed(1)}" height="${ih}" fill="transparent" style="cursor:${onBucketClick ? "pointer" : "crosshair"};"/>`;
    });

    svg += `</svg>`;
    container.innerHTML = svg;

    const svgEl = container.querySelector("svg");
    const crosshair = svgEl?.querySelector(".tv-crosshair");
    const activeDot = svgEl?.querySelector(".tv-active-dot");

    svgEl?.querySelectorAll(".tv-hit").forEach((rect) => {
      const idx = Number(rect.dataset.idx);
      const b = buckets[idx];
      const hr = bucketHitRate(b);

      const handleMove = (evt) => {
        const cx = xCenter(idx);
        if (crosshair) {
          crosshair.setAttribute("x1", cx.toFixed(1));
          crosshair.setAttribute("x2", cx.toFixed(1));
          crosshair.style.display = "";
        }
        if (activeDot) {
          if (hr !== null) {
            activeDot.setAttribute("cx", cx.toFixed(1));
            activeDot.setAttribute("cy", yHit(hr).toFixed(1));
            activeDot.style.display = "";
          } else {
            activeDot.style.display = "none";
          }
        }
        const body =
          ttRow(esc(tr("chart.hitRateFull")), hr !== null ? fmtPct(hr) : "—", { color: "#10b981", strong: true }) +
          ttRow(esc(tr("chart.calls")), esc(tr("common.callsUnit", { n: fmtInt(b.calls) })), { color: "var(--accent,#6366f1)" }) +
          ttDivider() +
          ttRow(esc(TYPE_META.cache_read.label), fmtTokens(b.cache_read), { color: TYPE_META.cache_read.color, muted: true }) +
          ttRow(esc(TYPE_META.cache_write.label), fmtTokens(b.cache_write), { color: TYPE_META.cache_write.color, muted: true }) +
          ttRow(esc(TYPE_META.input.label), fmtTokens(b.input), { color: TYPE_META.input.color, muted: true }) +
          ttRow(esc(tr("chart.equivCost")), fmtCost(b.cost), { muted: true });
        showTooltip(evt, ttWrap(esc(formatBucketRangeTitle(b.key, unit)), `${fmtTokens(b.tokens)} tok`, body));
      };

      rect.addEventListener("mouseenter", handleMove);
      rect.addEventListener("mousemove", handleMove);
      if (onBucketClick) {
        rect.addEventListener("click", () => onBucketClick(b));
      }
    });

    svgEl?.addEventListener("mouseleave", () => {
      if (crosshair) crosshair.style.display = "none";
      if (activeDot) activeDot.style.display = "none";
      hideTooltip();
    });

    if (legendContainer) {
      legendContainer.innerHTML =
        `<span class="legend-item" style="cursor:default;"><span class="dot" style="background:#10b981"></span>${esc(tr("chart.hitRatePct"))}</span>` +
        `<span class="legend-item" style="cursor:default;"><span class="dot" style="background:var(--accent,#6366f1);opacity:0.45"></span>${esc(tr("chart.callVolBars"))}</span>`;
    }
    return;
  }

  /* ---- Mode 2: Stacked Bar / Area for tokens | fresh | cost ---- */
  const formatMetric = metric === "cost" ? fmtCost : fmtTokens;
  const split = paired ? splitData(buckets, metric, hiddenSet, opts.modelMeta || {}) : null;
  const primaryDim = paired ? "agent" : dimension;
  const totalsByKey = new Map();

  for (const b of buckets) {
    const map = extractBucketSeriesMap(b, metric, primaryDim);
    for (const [k, v] of Object.entries(map)) {
      const num = Number(v) || 0;
      if (num > 0) {
        totalsByKey.set(k, (totalsByKey.get(k) || 0) + num);
      }
    }
  }

  if (totalsByKey.size === 0) {
    renderEmpty(container, tr("chart.noNonZero"));
    if (legendContainer) legendContainer.innerHTML = "";
    return;
  }

  // Build ordered series list (top 7 + Other if > 8)
  let rawKeys;
  let otherKeys = new Set();
  if (dimension === "type") {
    rawKeys = TYPE_ORDER.filter((k) => totalsByKey.has(k));
  } else {
    const sorted = Array.from(totalsByKey.entries()).sort((a, b) => b[1] - a[1]);
    if (!paired && sorted.length > 8) {
      rawKeys = sorted.slice(0, 7).map(([k]) => k);
      otherKeys = new Set(sorted.slice(7).map(([k]) => k));
      let otherTotal = 0;
      for (const [, v] of sorted.slice(7)) otherTotal += v;
      totalsByKey.set(OTHER_KEY, otherTotal);
      rawKeys.push(OTHER_KEY);
    } else {
      rawKeys = sorted.map(([k]) => k);
    }
  }

  const seriesList = rawKeys.map((key) => ({
    ...resolveSeriesMeta(key, primaryDim, seriesMeta),
    total: totalsByKey.get(key) || 0,
  }));

  const visibleSeries = seriesList.filter((s) => !hiddenSet.has(s.key));

  // Compute bucket values per series
  const matrix = split?.rows ?? buckets.map((b) => {
    const map = extractBucketSeriesMap(b, metric, dimension);
    const values = {};
    let otherSum = 0;
    for (const [k, v] of Object.entries(map)) {
      const num = Number(v) || 0;
      if (num <= 0) continue;
      if (otherKeys.has(k)) {
        otherSum += num;
      } else {
        values[k] = num;
      }
    }
    if (otherSum > 0) values[OTHER_KEY] = otherSum;

    let visibleTotal = 0;
    for (const s of visibleSeries) {
      visibleTotal += values[s.key] || 0;
    }
    return { bucket: b, values, visibleTotal };
  });

  const maxStack = Math.max(0, ...matrix.map((row) => row.visibleTotal));
  const yScale = niceScale(maxStack, 2);

  const hasOverlay = Boolean(showHitOverlay) && buckets.some((b) => bucketHitRate(b) !== null);
  const pad = { l: metric === "cost" ? 54 : 61, r: hasOverlay ? 40 : 12, t: 16, b: 28 };
  const iw = width - pad.l - pad.r;
  const ih = height - pad.t - pad.b;
  const n = buckets.length;
  const slotW = iw / n;
  const xCenter = (i) => pad.l + slotW * (i + 0.5);
  const yVal = (v) => pad.t + ih - (Math.max(0, v) / yScale.max) * ih;
  const yHit = (r) => pad.t + ih - Math.max(0, Math.min(1, r)) * ih;

  let svg = `<svg viewBox="0 0 ${width} ${height}" width="100%" height="${height}" style="display:block;user-select:none;${paired ? `min-width:${64 + buckets.length * 20}px;` : ""}" role="img" aria-label="${esc(tr("chart.ariaUsageTrend"))}">`;

  // Gradients for area style
  const useArea = chartStyle === "area" && n >= 2;
  const areaGradIds = new Map();
  if (useArea) {
    svg += `<defs>`;
    for (const s of visibleSeries) {
      const gid = uid("ts-area");
      areaGradIds.set(s.key, gid);
      svg += `<linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1">` +
        `<stop offset="0%" stop-color="${esc(s.color)}" stop-opacity="0.48"/>` +
        `<stop offset="100%" stop-color="${esc(s.color)}" stop-opacity="0.10"/>` +
        `</linearGradient>`;
    }
    svg += `</defs>`;
  }

  // Horizontal gridlines & Left Y-axis ticks (clean 3-line restraint)
  for (const t of yScale.ticks) {
    const y = yVal(t);
    svg += `<line x1="${pad.l}" x2="${pad.l + iw}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${C_GRID}" ${t === 0 ? "" : 'stroke-dasharray="3 3"'}/>`;
    svg += `<text x="${pad.l - 10}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" fill="${C_AXIS}" font-size="11" font-family="var(--font-sans,sans-serif)" style="font-variant-numeric:tabular-nums;">${esc(t === 0 ? "0" : formatMetric(t))}</text>`;
  }

  // Secondary Right Y-axis for Hit Rate overlay
  if (hasOverlay) {
    for (const pct of [0, 0.5, 1]) {
      const y = yHit(pct);
      svg += `<text x="${pad.l + iw + 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="start" fill="#22c55e" fill-opacity="0.9" font-size="10.5" style="font-variant-numeric:tabular-nums;">${Math.round(pct * 100)}%</text>`;
    }
  }

  // Hover column highlight band (repositioned on hover)
  svg += `<rect class="tv-hover-band" x="0" y="${pad.t}" width="${Math.max(4, slotW).toFixed(1)}" height="${ih}" rx="6" fill="${C_HOVER}" style="display:none;pointer-events:none;"/>`;

  if (visibleSeries.length > 0 && maxStack > 0) {
    if (useArea) {
      const cumulative = new Array(n).fill(0);
      for (const s of visibleSeries) {
        const lowerPts = [];
        const upperPts = [];
        for (let i = 0; i < n; i++) {
          const x = xCenter(i);
          const v0 = cumulative[i];
          const v1 = v0 + (matrix[i].values[s.key] || 0);
          cumulative[i] = v1;
          lowerPts.push({ x, y: yVal(v0) });
          upperPts.push({ x, y: yVal(v1) });
        }
        const bandD = stackedBandPath(upperPts, lowerPts);
        const topLineD = monotonePath(upperPts);
        svg += `<path d="${bandD}" fill="url(#${areaGradIds.get(s.key)})"/>`;
        svg += `<path d="${topLineD}" fill="none" stroke="${esc(s.color)}" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"/>`;
      }
    } else {
      // Floating Rounded Capsule Stacked Bars with Staggered Spring Rise
      const barW = paired ? Math.min(64, slotW * 0.72) : Math.max(6, Math.min(26, slotW * 0.44));
      const baseLineY = pad.t + ih;
      const segGap = 2.4;

      matrix.forEach((row, i) => {
        const cx = xCenter(i);
        const activeSegs = visibleSeries.filter((s) => (row.values[s.key] || 0) > 0);
        if (!activeSegs.length) {
          svg += `<circle cx="${cx.toFixed(1)}" cy="${baseLineY.toFixed(1)}" r="2.2" fill="var(--chart-dot, #d4d4d8)"/>`;
          return;
        }
        let acc = 0;
        const bx = cx - barW / 2;
        const delayMs = Math.min(180, i * 14);
        svg += `<g class="tv-bar-col" data-col-idx="${i}" style="animation-delay:${delayMs}ms;">`;
        activeSegs.forEach((s, segIdx) => {
          const val = row.values[s.key] || 0;
          const yBottomRaw = yVal(acc);
          acc += val;
          const yTopRaw = yVal(acc);
          const rawH = yBottomRaw - yTopRaw;
          if (paired) {
            svg += splitRects(s, row.parts[s.key], bx, barW, yTopRaw, yBottomRaw);
            return;
          }
          if (rawH < 0.8) return;
          const insetBot = segIdx === 0 ? 0 : segGap / 2;
          const insetTop = segIdx === activeSegs.length - 1 ? 0 : segGap / 2;
          const yT = yTopRaw + insetTop;
          const yB = yBottomRaw - insetBot;
          const segH = Math.max(2, yB - yT);
          const rx = Math.min(4.5, barW / 2, segH / 2);
          svg += `<rect class="tv-bar-seg" data-series="${esc(s.key)}" x="${bx.toFixed(1)}" y="${(yB - segH).toFixed(1)}" width="${barW.toFixed(1)}" height="${segH.toFixed(1)}" rx="${rx.toFixed(1)}" fill="${esc(s.color)}"/>`;
        });
        svg += `</g>`;
      });
    }
  }

  // Hit-Rate Overlay Line
  if (hasOverlay) {
    const segs = [];
    let cur = [];
    buckets.forEach((b, i) => {
      const hr = bucketHitRate(b);
      if (hr !== null) {
        cur.push({ i, x: xCenter(i), y: yHit(hr), hr });
      } else if (cur.length) {
        segs.push(cur);
        cur = [];
      }
    });
    if (cur.length) segs.push(cur);

    for (const seg of segs) {
      if (seg.length >= 2) {
        const lineD = monotonePath(seg);
        svg += `<path d="${lineD}" fill="none" stroke="${C_PANEL}" stroke-width="3.4" stroke-linecap="round" stroke-opacity="0.85"/>`;
        svg += `<path d="${lineD}" fill="none" stroke="#22c55e" stroke-width="1.8" stroke-dasharray="4 3.5" stroke-linecap="round"/>`;
      }
      if (n <= 40 || seg.length === 1) {
        for (const p of seg) {
          svg += `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="2.6" fill="#22c55e" stroke="${C_PANEL}" stroke-width="1.5"/>`;
        }
      }
    }
  }

  // X-axis ticks (emphasize latest bucket)
  const maxTicks = Math.max(2, Math.floor(iw / 68));
  const step = Math.max(1, Math.ceil(n / maxTicks));
  for (let i = 0; i < n; i += step) {
    const isLast = i === n - 1;
    svg += `<text x="${xCenter(i).toFixed(1)}" y="${height - 6}" text-anchor="middle" fill="${isLast ? C_TEXT : C_AXIS}" font-weight="${isLast ? "600" : "400"}" font-size="11" font-family="var(--font-sans,sans-serif)" style="font-variant-numeric:tabular-nums;">${esc(fmtBucketLabel(buckets[i].key, unit))}</text>`;
  }
  if ((n - 1) % step !== 0 && n > 1 && iw / n * ((n - 1) % step) > 36) {
    svg += `<text x="${xCenter(n - 1).toFixed(1)}" y="${height - 6}" text-anchor="middle" fill="${C_TEXT}" font-weight="600" font-size="11" font-family="var(--font-sans,sans-serif)" style="font-variant-numeric:tabular-nums;">${esc(fmtBucketLabel(buckets[n - 1].key, unit))}</text>`;
  }

  // Crosshair guideline
  svg += `<line class="tv-crosshair" x1="0" x2="0" y1="${pad.t}" y2="${pad.t + ih}" stroke="${C_CROSS}" stroke-opacity="0.45" stroke-dasharray="3 3" style="display:none;pointer-events:none;"/>`;

  // Full-height column hitboxes
  buckets.forEach((b, i) => {
    const hx = pad.l + i * slotW;
    svg += `<rect class="tv-hit" data-idx="${i}" x="${hx.toFixed(1)}" y="${pad.t}" width="${Math.max(2, slotW).toFixed(1)}" height="${ih}" fill="transparent" style="cursor:${onBucketClick ? "pointer" : "crosshair"};"/>`;
  });

  svg += `</svg>`;
  container.innerHTML = svg;

  // Bind hover spotlight & click interactions
  const svgEl = container.querySelector("svg");
  const hoverBand = svgEl?.querySelector(".tv-hover-band");
  const crosshair = svgEl?.querySelector(".tv-crosshair");
  const barCols = Array.from(svgEl?.querySelectorAll(".tv-bar-col") || []);
  const barSegs = Array.from(svgEl?.querySelectorAll(".tv-bar-seg") || []);

  const spotlightCol = (activeIdx) => {
    for (const g of barCols) {
      g.style.opacity = activeIdx === null || Number(g.dataset.colIdx) === activeIdx ? "1" : "0.42";
    }
  };

  const spotlightSeries = (activeKey) => {
    for (const seg of barSegs) {
      seg.style.opacity = !activeKey || seg.dataset.series === activeKey || seg.dataset.agent === activeKey ? "1" : "0.18";
    }
  };

  svgEl?.querySelectorAll(".tv-hit").forEach((rect) => {
    const idx = Number(rect.dataset.idx);
    const row = matrix[idx];
    const b = row.bucket;

    const handleMove = (evt) => {
      const cx = xCenter(idx);
      spotlightCol(idx);
      if (hoverBand) {
        hoverBand.setAttribute("x", (pad.l + idx * slotW).toFixed(1));
        hoverBand.style.display = "";
      }
      if (crosshair) {
        crosshair.setAttribute("x1", cx.toFixed(1));
        crosshair.setAttribute("x2", cx.toFixed(1));
        crosshair.style.display = "";
      }

      const hr = bucketHitRate(b);
      const metaParts = [
        metric !== "cost" ? fmtCost(b.cost) : fmtTokens(b.tokens),
        hr !== null ? tr("ov.hitInline", { pct: fmtPct(hr, 0) }) : null,
        tr("common.callsUnit", { n: fmtInt(b.calls) }),
      ].filter(Boolean);
      let body = `<div style="font-size:11px;color:var(--tooltip-muted);font-variant-numeric:tabular-nums;margin-bottom:3px;">${esc(metaParts.join(" · "))}</div>`;

      const breakdown = visibleSeries
        .map((s) => ({ ...s, val: row.values[s.key] || 0 }))
        .filter((s) => s.val > 0)
        .sort((a, b2) => b2.val - a.val);

      if (paired) {
        if (hiddenSet.size) body = "";
        for (const agent of breakdown) {
          body += ttRow(esc(agent.label), formatMetric(agent.val), { color: agent.color, strong: true });
          body += '<div style="padding-left:12px">';
          for (const part of row.parts[agent.key]) {
            body += ttRow(esc(part.label), formatMetric(part.val), { color: part.color });
          }
          body += "</div>";
        }
      } else if (breakdown.length > 0) {
        const top = breakdown.slice(0, 4);
        for (const s of top) {
          const share = breakdown.length > 1 && row.visibleTotal > 0 ? fmtPct(s.val / row.visibleTotal, 0) : "";
          body += ttRow(esc(s.label), formatMetric(s.val), { color: s.color, extra: share });
        }
        if (breakdown.length > 4) {
          const rest = breakdown.slice(4).reduce((acc, s) => acc + s.val, 0);
          body += ttRow(esc(tr("chart.restItems", { n: breakdown.length - 4 })), formatMetric(rest), { muted: true });
        }
      }

      showTooltip(evt, ttWrap(esc(formatBucketRangeTitle(b.key, unit)), formatMetric(row.visibleTotal), body));
    };

    rect.addEventListener("mouseenter", handleMove);
    rect.addEventListener("mousemove", handleMove);
    if (onBucketClick) {
      rect.addEventListener("click", () => onBucketClick(b));
    }
  });

  svgEl?.addEventListener("mouseleave", () => {
    spotlightCol(null);
    if (hoverBand) hoverBand.style.display = "none";
    if (crosshair) crosshair.style.display = "none";
    hideTooltip();
  });

  // Render clean legend pills (dot + name, hover cross-highlights series in real time!)
  if (legendContainer) {
    const itemsHtml = (entries) => entries
      .map((s) => {
        const isHidden = hiddenSet.has(s.key);
        return (
          `<button type="button" class="legend-item${isHidden ? " is-hidden" : ""}" data-series-key="${esc(s.key)}" aria-pressed="${!isHidden}" title="${esc(s.label)} · ${esc(formatMetric(s.total))}">` +
          `<span class="dot" style="background:${esc(s.color)}"></span>` +
          `<span>${esc(s.label)}</span>` +
          `</button>`
        );
      })
      .join("");

    const overlayPill = hasOverlay
      ? `<span class="legend-item" style="cursor:default;"><span style="display:inline-block;width:12px;height:0;border-top:2px dashed #22c55e;"></span><span>${esc(tr("chart.hitRate"))}</span></span>`
      : "";

    legendContainer.innerHTML = paired
      ? `<div class="split-key"><b>Agent</b>${itemsHtml(seriesList)}</div>
         <div class="split-key"><b>${esc(tr("filter.kind.model"))}</b>${itemsHtml(split.models)}</div>`
      : itemsHtml(seriesList) + overlayPill;

    legendContainer.querySelectorAll("button[data-series-key]").forEach((btn) => {
      const key = btn.dataset.seriesKey;
      btn.addEventListener("mouseenter", () => {
        if (!hiddenSet.has(key)) spotlightSeries(key);
      });
      btn.addEventListener("mouseleave", () => spotlightSeries(null));
      if (onToggleSeries) {
        btn.addEventListener("click", () => onToggleSeries(key));
      }
    });
  }
}

/* ------------------------------------------------ 3. Activity Heatmap */

/**
 * 7×24 (Mon..Sun × 00..23h) perceptual activity matrix.
 * @param {HTMLElement} container
 * @param {Array<Array<{ calls: number, tokens: number, fresh: number, cost: number }>>} heatmap
 * @param {{ metric?: "tokens"|"fresh"|"cost"|"calls", onCellClick?: Function }} [opts]
 */
export function renderActivityHeatmap(container, heatmap, { metric = "tokens", onCellClick } = {}) {
  if (!container) return;
  if (!Array.isArray(heatmap) || heatmap.length === 0) {
    renderEmpty(container, tr("chart.noHeatmap"));
    return;
  }

  let maxVal = 0;
  let peak = null;
  for (let d = 0; d < 7; d++) {
    const row = Array.isArray(heatmap[d]) ? heatmap[d] : [];
    for (let h = 0; h < 24; h++) {
      const cell = row[h] || { calls: 0, tokens: 0, fresh: 0, cost: 0 };
      const val = Number(cell[metric]) || 0;
      if (val > maxVal) {
        maxVal = val;
        peak = { day: d, hour: h, val, cell };
      }
    }
  }

  // Clean Apple/GitHub light-calibrated intensity palette
  const isCost = metric === "cost";
  const baseRgb = isCost ? "22, 163, 74" : "139, 116, 249";
  const levelFill = (lvl) => {
    if (lvl <= 0) return C_EMPTY;
    if (lvl === 1) return `rgba(${baseRgb}, 0.22)`;
    if (lvl === 2) return `rgba(${baseRgb}, 0.45)`;
    if (lvl === 3) return `rgba(${baseRgb}, 0.72)`;
    return `rgba(${baseRgb}, 0.96)`;
  };

  const levelOf = (val) => {
    if (!(val > 0) || !(maxVal > 0)) return 0;
    // Gamma-adjusted perceptual ratio so mid-tier hours remain distinguishable
    const r = Math.sqrt(val / maxVal);
    if (r < 0.28) return 1;
    if (r < 0.54) return 2;
    if (r < 0.78) return 3;
    return 4;
  };

  const width = measureWidth(container, 560, 280);
  const pad = { l: 34, r: 8, t: 18, b: 28 };
  const gap = 3;
  const cols = 24;
  const rows = 7;
  const cellW = Math.max(8, (width - pad.l - pad.r - gap * (cols - 1)) / cols);
  const cellH = Math.max(12, Math.min(20, Math.round(cellW * 0.88)));
  const gridH = rows * cellH + (rows - 1) * gap;
  const height = pad.t + gridH + pad.b;

  const formatMetric = metric === "cost" ? fmtCost : metric === "calls" ? (v) => tr("common.callsUnit", { n: fmtInt(v) }) : fmtTokens;
  const metricName = metric === "cost" ? tr("chart.metricCost") : metric === "fresh" ? tr("chart.metricFresh") : metric === "calls" ? tr("chart.metricCalls") : tr("chart.metricTokens");

  let svg = `<svg viewBox="0 0 ${width} ${height}" width="100%" height="${height}" style="display:block;user-select:none;" role="img" aria-label="${esc(tr("chart.ariaHeatmap"))}">`;

  // Hour axis labels along top
  for (const hr of [0, 4, 8, 12, 16, 20, 23]) {
    const cx = pad.l + hr * (cellW + gap) + cellW / 2;
    svg += `<text x="${cx.toFixed(1)}" y="${pad.t - 5}" text-anchor="middle" fill="${C_AXIS}" font-size="9.5" font-family="var(--font-mono,monospace)">${String(hr).padStart(2, "0")}</text>`;
  }

  // Rows & cells
  for (let d = 0; d < rows; d++) {
    const cy = pad.t + d * (cellH + gap);
    svg += `<text x="${pad.l - 7}" y="${(cy + cellH / 2 + 3.5).toFixed(1)}" text-anchor="end" fill="${C_AXIS}" font-size="10">${esc(weekdayLabel(d))}</text>`;
    const row = Array.isArray(heatmap[d]) ? heatmap[d] : [];
    for (let h = 0; h < cols; h++) {
      const cell = row[h] || { calls: 0, tokens: 0, fresh: 0, cost: 0 };
      const val = Number(cell[metric]) || 0;
      const lvl = levelOf(val);
      const cx = pad.l + h * (cellW + gap);
      svg += `<rect class="tv-hm-cell" data-day="${d}" data-hour="${h}" x="${cx.toFixed(1)}" y="${cy.toFixed(1)}" width="${cellW.toFixed(1)}" height="${cellH.toFixed(1)}" rx="3" fill="${levelFill(lvl)}" stroke="transparent" stroke-width="1.2" style="cursor:${onCellClick ? "pointer" : "default"};transition:stroke 0.1s ease;"/>`;
    }
  }

  // Bottom bar: peak callout + intensity legend
  const footerY = pad.t + gridH + 18;
  if (peak) {
    const peakText = tr("chart.peak", {
      day: weekdayLabel(peak.day),
      hour: String(peak.hour).padStart(2, "0"),
      val: formatMetric(peak.val),
    });
    svg += `<text x="${pad.l}" y="${footerY}" fill="${C_AXIS}" font-size="10.5" font-family="var(--font-mono,monospace)">${esc(peakText)}</text>`;
  }

  const sw = 11;
  const sgap = 3;
  const legendStartX = width - pad.r - (5 * sw + 4 * sgap + 34);
  svg += `<text x="${(legendStartX - 6).toFixed(1)}" y="${footerY}" text-anchor="end" fill="${C_AXIS}" font-size="10">${esc(tr("chart.low"))}</text>`;
  for (let lvl = 0; lvl <= 4; lvl++) {
    const sx = legendStartX + lvl * (sw + sgap);
    svg += `<rect x="${sx.toFixed(1)}" y="${(footerY - 9).toFixed(1)}" width="${sw}" height="${sw}" rx="2.5" fill="${levelFill(lvl)}" stroke="var(--border,rgba(148,163,184,0.18))" stroke-width="0.6"/>`;
  }
  svg += `<text x="${(legendStartX + 5 * (sw + sgap) + 3).toFixed(1)}" y="${footerY}" fill="${C_AXIS}" font-size="10">${esc(tr("chart.high"))}</text>`;

  svg += `</svg>`;
  container.innerHTML = svg;

  const svgEl = container.querySelector("svg");
  svgEl?.querySelectorAll(".tv-hm-cell").forEach((rect) => {
    const d = Number(rect.dataset.day);
    const h = Number(rect.dataset.hour);
    const cell = (Array.isArray(heatmap[d]) && heatmap[d][h]) || { calls: 0, tokens: 0, fresh: 0, cost: 0 };
    const nextH = String((h + 1) % 24).padStart(2, "0");
    const slotTitle = `${weekdayLabel(d)} ${String(h).padStart(2, "0")}:00–${nextH}:00`;

    const handleMove = (evt) => {
      rect.setAttribute("stroke", C_TEXT);
      const body =
        ttRow(esc(metricName), formatMetric(cell[metric] || 0), { color: `rgba(${baseRgb},0.95)`, strong: true }) +
        ttDivider() +
        ttRow(esc(tr("chart.calls")), esc(tr("common.callsUnit", { n: fmtInt(cell.calls) })), { muted: true }) +
        ttRow(esc(tr("chart.metricTokens")), fmtTokens(cell.tokens), { muted: true }) +
        ttRow(esc(tr("chart.metricFresh")), fmtTokens(cell.fresh), { muted: true }) +
        ttRow(esc(tr("chart.equivCost")), fmtCost(cell.cost), { muted: true });
      showTooltip(evt, ttWrap(esc(slotTitle), "", body));
    };

    rect.addEventListener("mouseenter", handleMove);
    rect.addEventListener("mousemove", handleMove);
    rect.addEventListener("mouseleave", () => {
      rect.setAttribute("stroke", "transparent");
      hideTooltip();
    });
    if (onCellClick) {
      rect.addEventListener("click", () => onCellClick({ day: d, hour: h, weekday: weekdayLabel(d), cell }));
    }
  });
}

/* -------------------------------------------------------- 4. Hit Ring */

/**
 * Precision SVG circular ring gauge with animated dashoffset.
 * @param {HTMLElement} container
 * @param {number} hitRate - ratio 0..1
 * @param {{ size?: number, stroke?: number, label?: string }} [opts]
 */
export function renderHitRing(container, hitRate, { size = 112, stroke = 7, label = tr("chart.hitRate") } = {}) {
  if (!container) return;
  const rate = Math.max(0, Math.min(1, Number.isFinite(Number(hitRate)) ? Number(hitRate) : 0));
  const color = rate >= 0.85 ? "#34c787" : rate >= 0.60 ? "#4f8ff7" : "#fb923c";

  const s = Math.max(64, Number(size) || 112);
  const sw = Math.max(4, Number(stroke) || 7);
  const cx = s / 2;
  const r = (s - sw - 4) / 2;
  const circ = 2 * Math.PI * r;
  const targetOffset = circ * (1 - rate);
  const valFont = Math.max(15, Math.round(s * 0.2));
  const lblFont = Math.max(10, Math.round(s * 0.095));

  container.innerHTML =
    `<svg viewBox="0 0 ${s} ${s}" width="${s}" height="${s}" style="display:block;margin:0 auto;overflow:visible;" role="img" aria-label="${esc(label)} ${esc(fmtPct(rate))}">` +
    `<circle cx="${cx}" cy="${cx}" r="${r.toFixed(2)}" fill="none" stroke="${C_TRACK}" stroke-width="${sw}"/>` +
    `<circle class="tv-ring-arc" cx="${cx}" cy="${cx}" r="${r.toFixed(2)}" fill="none" stroke="${color}" stroke-width="${sw}" stroke-linecap="round" stroke-dasharray="${circ.toFixed(2)}" stroke-dashoffset="${circ.toFixed(2)}" transform="rotate(-90 ${cx} ${cx})" style="transition:stroke-dashoffset 0.65s cubic-bezier(0.22,1,0.36,1);"/>` +
    `<text x="${cx}" y="${(cx - lblFont * 0.25).toFixed(1)}" text-anchor="middle" dominant-baseline="central" fill="${C_TEXT}" font-size="${valFont}" font-weight="700" style="font-variant-numeric:tabular-nums;letter-spacing:-0.02em;">${esc(fmtPct(rate, 1))}</text>` +
    `<text x="${cx}" y="${(cx + valFont * 0.68).toFixed(1)}" text-anchor="middle" dominant-baseline="central" fill="${C_AXIS}" font-size="${lblFont}">${esc(label)}</text>` +
    `</svg>`;

  const arc = container.querySelector(".tv-ring-arc");
  if (arc) {
    const applyOffset = () => arc.setAttribute("stroke-dashoffset", targetOffset.toFixed(2));
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => requestAnimationFrame(applyOffset));
    } else {
      applyOffset();
    }
  }
}

/* ------------------------------------------------- 5. Proportional Bar */

/**
 * Interactive segmented horizontal proportional bar.
 * @param {HTMLElement} container
 * @param {Array<{ key?: string, label: string, value: number, color: string, extra?: string }>} segments
 * @param {{ formatVal?: (v: number) => string }} [opts]
 */
export function renderProportionalBar(container, segments, { formatVal = fmtTokens } = {}) {
  if (!container) return;
  const active = (Array.isArray(segments) ? segments : []).filter((s) => Number(s.value) > 0);
  const total = active.reduce((sum, s) => sum + Number(s.value), 0);

  if (!active.length || total <= 0) {
    container.innerHTML = `<div style="height:10px;border-radius:999px;background:${C_TRACK};width:100%;"></div>`;
    return;
  }

  const barHtml = active
    .map((seg, i) => {
      const share = (Number(seg.value) / total) * 100;
      const isFirst = i === 0;
      const isLast = i === active.length - 1;
      const radius = isFirst && isLast ? "999px" : isFirst ? "999px 2px 2px 999px" : isLast ? "2px 999px 999px 2px" : "2px";
      return (
        `<div class="tv-prop-seg" data-idx="${i}" ` +
        `style="flex:${Math.max(share, 0.5).toFixed(3)} 1 0;min-width:4px;height:100%;background:${esc(seg.color || "#6366f1")};border-radius:${radius};cursor:pointer;transition:opacity 0.14s ease,transform 0.14s ease;"></div>`
      );
    })
    .join("");

  container.innerHTML =
    `<div class="tv-prop-track" style="display:flex;align-items:center;gap:2px;height:11px;width:100%;">${barHtml}</div>`;

  const segEls = Array.from(container.querySelectorAll(".tv-prop-seg"));
  segEls.forEach((el) => {
    const idx = Number(el.dataset.idx);
    const seg = active[idx];
    const ratio = Number(seg.value) / total;

    const handleMove = (evt) => {
      segEls.forEach((other, j) => {
        other.style.opacity = j === idx ? "1" : "0.45";
      });
      let body =
        ttRow(esc(tr("chart.value")), esc(formatVal(seg.value)), { color: seg.color, strong: true }) +
        ttRow(esc(tr("chart.share")), fmtPct(ratio, 1), { muted: true });
      if (seg.extra) {
        body += ttDivider() + `<div style="font-size:11px;color:var(--text-muted,#94a3b8);">${esc(seg.extra)}</div>`;
      }
      showTooltip(evt, ttWrap(esc(seg.label), fmtPct(ratio, 1), body));
    };

    el.addEventListener("mouseenter", handleMove);
    el.addEventListener("mousemove", handleMove);
    el.addEventListener("mouseleave", () => {
      segEls.forEach((other) => {
        other.style.opacity = "1";
      });
      hideTooltip();
    });
  });
}

/* ----------------------------------------------- 6. Context Histogram */

/**
 * Interactive 6-bracket context size histogram (call bars + overlaid hit-rate curve).
 * @param {HTMLElement} container
 * @param {Array<{ id: string, label: string, calls: number, tokens: number, cost: number, hit_rate: number }>} buckets
 */
export function renderContextHistogram(container, buckets) {
  if (!container) return;
  const rows = Array.isArray(buckets) ? buckets : [];
  const totalCalls = rows.reduce((sum, b) => sum + (Number(b.calls) || 0), 0);
  if (!rows.length || totalCalls <= 0) {
    renderEmpty(container, tr("chart.noContext"));
    return;
  }

  const width = measureWidth(container, 540, 280);
  const height = 228;
  const pad = { l: 44, r: 40, t: 22, b: 30 };
  const iw = width - pad.l - pad.r;
  const ih = height - pad.t - pad.b;
  const n = rows.length;
  const slotW = iw / n;
  const barW = Math.max(16, Math.min(46, slotW * 0.56));

  const maxCalls = Math.max(1, ...rows.map((b) => Number(b.calls) || 0));
  const yScale = niceScale(maxCalls, 4);
  const xCenter = (i) => pad.l + slotW * (i + 0.5);
  const yCalls = (v) => pad.t + ih - (Math.max(0, v) / yScale.max) * ih;
  const yHit = (r) => pad.t + ih - Math.max(0, Math.min(1, r)) * ih;

  let svg = `<svg viewBox="0 0 ${width} ${height}" width="100%" height="${height}" style="display:block;user-select:none;" role="img" aria-label="${esc(tr("chart.ariaHistogram"))}">`;

  // Grid & Left Y-axis
  for (const t of yScale.ticks) {
    const y = yCalls(t);
    svg += `<line x1="${pad.l}" x2="${pad.l + iw}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${C_GRID}" ${t === 0 ? "" : 'stroke-dasharray="3 3"'}/>`;
    svg += `<text x="${pad.l - 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" fill="${C_AXIS}" font-size="10.5" style="font-variant-numeric:tabular-nums;">${esc(t === 0 ? "0" : fmtTokens(t))}</text>`;
  }

  // Right Y-axis (Hit Rate)
  for (const pct of [0, 0.5, 1]) {
    const y = yHit(pct);
    svg += `<text x="${pad.l + iw + 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="start" fill="#22c55e" font-size="10.5" style="font-variant-numeric:tabular-nums;">${Math.round(pct * 100)}%</text>`;
  }

  // Hover band
  svg += `<rect class="tv-hover-band" x="0" y="${pad.t}" width="${slotW.toFixed(1)}" height="${ih}" rx="8" fill="${C_HOVER}" style="display:none;pointer-events:none;"/>`;

  // Clean flat soft-iris rounded bars (Zero dark-purple gradient)
  const hitPts = [];
  const cleanBarW = Math.max(16, Math.min(34, slotW * 0.44));
  const compactX = slotW < 72;
  const xFontSize = compactX ? "10" : "11";
  const formatBucketX = (lbl) => {
    const s = String(lbl || "");
    return compactX ? s.replace(/(\d+)K([–-])(\d+K)/i, "$1$2$3") : s;
  };
  rows.forEach((b, i) => {
    const calls = Number(b.calls) || 0;
    const cx = xCenter(i);
    if (calls > 0) {
      const yTop = yCalls(calls);
      const bh = Math.max(4, pad.t + ih - yTop);
      svg += `<rect x="${(cx - cleanBarW / 2).toFixed(1)}" y="${yTop.toFixed(1)}" width="${cleanBarW.toFixed(1)}" height="${bh.toFixed(1)}" rx="6" fill="#8b74f9"/>`;
      let hasHit = false;
      let hitY = null;
      if (b.hit_rate !== null && b.hit_rate !== undefined && Number.isFinite(Number(b.hit_rate))) {
        hasHit = true;
        hitY = yHit(Number(b.hit_rate));
        hitPts.push({ x: cx, y: hitY, hr: Number(b.hit_rate), i });
      }
      const defaultLblY = Math.max(pad.t + 10, yTop - 6);
      // Avoid colliding with the overlaid hit-rate curve when bar top sits close to the green line
      const collidesCurve = hasHit && Math.abs(defaultLblY - hitY) < 16 && bh >= 28;
      const lblY = collidesCurve ? Math.min(pad.t + ih - 6, Math.max(yTop + 14, hitY + 16)) : defaultLblY;
      const lblFill = collidesCurve ? "#ffffff" : C_AXIS;
      const lblWeight = collidesCurve ? ' font-weight="600"' : "";
      svg += `<text x="${cx.toFixed(1)}" y="${lblY.toFixed(1)}" text-anchor="middle" fill="${lblFill}" font-size="10.5"${lblWeight} style="font-variant-numeric:tabular-nums;">${esc(fmtTokens(calls))}</text>`;
    }
    svg += `<text x="${cx.toFixed(1)}" y="${height - 8}" text-anchor="middle" fill="${C_AXIS}" font-size="${xFontSize}" style="font-variant-numeric:tabular-nums;">${esc(formatBucketX(b.label || b.id))}</text>`;
  });

  // Hit-rate overlay curve
  if (hitPts.length >= 2) {
    const lineD = monotonePath(hitPts);
    svg += `<path d="${lineD}" fill="none" stroke="${C_PANEL}" stroke-width="4" stroke-linecap="round" stroke-opacity="0.9"/>`;
    svg += `<path d="${lineD}" fill="none" stroke="#34c787" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`;
  }
  for (const p of hitPts) {
    svg += `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.5" fill="#34c787" stroke="${C_PANEL}" stroke-width="1.8"/>`;
  }

  // Hitboxes
  rows.forEach((b, i) => {
    svg += `<rect class="tv-hit" data-idx="${i}" x="${(pad.l + i * slotW).toFixed(1)}" y="${pad.t}" width="${slotW.toFixed(1)}" height="${ih}" fill="transparent" style="cursor:crosshair;"/>`;
  });

  svg += `</svg>`;
  container.innerHTML = svg;

  const svgEl = container.querySelector("svg");
  const hoverBand = svgEl?.querySelector(".tv-hover-band");

  svgEl?.querySelectorAll(".tv-hit").forEach((rect) => {
    const idx = Number(rect.dataset.idx);
    const b = rows[idx];

    const handleMove = (evt) => {
      if (hoverBand) {
        hoverBand.setAttribute("x", (pad.l + idx * slotW).toFixed(1));
        hoverBand.style.display = "";
      }
      const share = totalCalls > 0 ? fmtPct((b.calls || 0) / totalCalls, 1) : "0%";
      const body =
        ttRow(esc(tr("chart.calls")), esc(tr("common.callsUnit", { n: fmtInt(b.calls) })), { color: "#6366f1", strong: true, extra: share }) +
        ttRow(esc(tr("chart.avgHitRate")), b.calls > 0 ? fmtPct(b.hit_rate) : "—", { color: "#10b981", strong: true }) +
        ttDivider() +
        ttRow(esc(tr("chart.metricTokens")), fmtTokens(b.tokens), { muted: true }) +
        ttRow(esc(tr("chart.equivCost")), fmtCost(b.cost), { muted: true });
      showTooltip(evt, ttWrap(esc(tr("chart.contextTitle", { label: b.label || b.id })), share, body));
    };

    rect.addEventListener("mouseenter", handleMove);
    rect.addEventListener("mousemove", handleMove);
  });

  svgEl?.addEventListener("mouseleave", () => {
    if (hoverBand) hoverBand.style.display = "none";
    hideTooltip();
  });
}

/* ---------------------------------------------- 7. Efficiency Scatter */

function shortModelLabel(label) {
  const s = String(label || "").trim();
  if (s.length <= 18) return s;
  return s.slice(0, 16) + "…";
}

/**
 * Interactive bubble/scatter quadrant chart for model efficiency.
 * @param {HTMLElement} container
 * @param {Array<object>} models - items from overview.by_model
 * @param {{ xMode?: "context" | "rate", onSelectModel?: (model: object) => void }} [opts]
 */
export function renderEfficiencyScatter(container, models, { xMode = "context", onSelectModel } = {}) {
  if (!container) return;
  const items = (Array.isArray(models) ? models : []).filter((m) => (m.tokens || 0) > 0 || (m.calls || 0) > 0);
  if (!items.length) {
    renderEmpty(container, tr("chart.noScatter"));
    return;
  }

  const getX = (m) => {
    if (xMode === "rate") {
      if (Number.isFinite(Number(m.blended_rate))) return Math.max(0, Number(m.blended_rate));
      return m.tokens > 0 ? (m.cost || 0) / (m.tokens / 1e6) : 0;
    }
    return Math.max(0, Number(m.avg_context) || 0);
  };

  const formatX = xMode === "rate"
    ? (v) => (v === 0 ? "$0" : `$${v >= 10 ? v.toFixed(0) : v.toFixed(2)}`)
    : fmtTokens;

  const width = measureWidth(container, 600, 300);
  const height = 286;
  const pad = { l: 48, r: 28, t: 22, b: 40 };
  const iw = width - pad.l - pad.r;
  const ih = height - pad.t - pad.b;

  const xVals = items.map(getX);
  const rawMaxX = Math.max(...xVals, xMode === "rate" ? 1 : 32000);
  const xScale = niceScale(rawMaxX * 1.12, 4);

  const maxTokSqrt = Math.max(1, ...items.map((m) => Math.sqrt(Math.max(0, m.tokens || 0))));
  const minTokSqrt = Math.min(...items.map((m) => Math.sqrt(Math.max(0, m.tokens || 0))));
  const radiusOf = (m) => {
    const s = Math.sqrt(Math.max(0, m.tokens || 0));
    if (maxTokSqrt <= minTokSqrt + 1e-9) return 14;
    const norm = (s - minTokSqrt) / (maxTokSqrt - minTokSqrt);
    return 6 + norm * 20; // clamped 6px..26px
  };

  const xPos = (v) => pad.l + (Math.max(0, Math.min(xScale.max, v)) / xScale.max) * iw;
  const yPos = (r) => pad.t + ih - Math.max(0, Math.min(1, r)) * ih;

  // Sort large bubbles first so smaller bubbles remain clickable on top
  const plotted = items
    .map((m) => ({
      model: m,
      xv: getX(m),
      yv: Math.max(0, Math.min(1, Number(m.hit_rate) || 0)),
      cx: xPos(getX(m)),
      cy: yPos(Number(m.hit_rate) || 0),
      r: radiusOf(m),
      color: colorForModel(m.id || m.label),
    }))
    .sort((a, b) => b.r - a.r);

  // Median X for vertical quadrant reference
  const sortedX = xVals.slice().sort((a, b) => a - b);
  const midXVal = sortedX.length >= 2 ? sortedX[Math.floor(sortedX.length / 2)] : xScale.max * 0.5;
  const midX = xPos(midXVal > 0 ? midXVal : xScale.max * 0.5);
  const y80 = yPos(0.8);

  let svg = `<svg viewBox="0 0 ${width} ${height}" width="100%" height="${height}" style="display:block;user-select:none;" role="img" aria-label="${esc(tr("chart.ariaScatter"))}">`;

  // Subtle optimal quadrant tint
  if (xMode === "rate") {
    // Low rate + high hit rate = top-left
    svg += `<rect x="${pad.l}" y="${pad.t}" width="${Math.max(0, midX - pad.l).toFixed(1)}" height="${(y80 - pad.t).toFixed(1)}" fill="#10b981" fill-opacity="0.05"/>`;
  } else {
    // High context + high hit rate = top-right
    svg += `<rect x="${midX.toFixed(1)}" y="${pad.t}" width="${Math.max(0, pad.l + iw - midX).toFixed(1)}" height="${(y80 - pad.t).toFixed(1)}" fill="#10b981" fill-opacity="0.05"/>`;
  }

  // Horizontal grid & Y ticks
  for (const pct of [0, 0.25, 0.5, 0.75, 1]) {
    const y = yPos(pct);
    svg += `<line x1="${pad.l}" x2="${pad.l + iw}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${C_GRID}" ${pct === 0 ? "" : 'stroke-dasharray="3 4"'}/>`;
    svg += `<text x="${pad.l - 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" fill="${C_AXIS}" font-size="10" font-family="var(--font-mono,monospace)">${Math.round(pct * 100)}%</text>`;
  }

  // Vertical grid & X ticks
  for (const t of xScale.ticks) {
    const x = xPos(t);
    svg += `<line x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="${pad.t}" y2="${pad.t + ih}" stroke="var(--border,rgba(148,163,184,0.12))" stroke-dasharray="3 4"/>`;
    svg += `<text x="${x.toFixed(1)}" y="${pad.t + ih + 15}" text-anchor="middle" fill="${C_AXIS}" font-size="10" font-family="var(--font-mono,monospace)">${esc(formatX(t))}</text>`;
  }

  // Axis captions
  const xAxisTitle = xMode === "rate" ? tr("chart.xRate") : tr("chart.xContext");
  svg += `<text x="${(pad.l + iw / 2).toFixed(1)}" y="${height - 5}" text-anchor="middle" fill="${C_AXIS}" font-size="10.5">${esc(xAxisTitle)}</text>`;

  // Quadrant benchmark lines
  svg += `<line x1="${pad.l}" x2="${pad.l + iw}" y1="${y80.toFixed(1)}" y2="${y80.toFixed(1)}" stroke="#10b981" stroke-opacity="0.4" stroke-dasharray="4 4"/>`;
  svg += `<line x1="${midX.toFixed(1)}" x2="${midX.toFixed(1)}" y1="${pad.t}" y2="${pad.t + ih}" stroke="${C_CROSS}" stroke-opacity="0.28" stroke-dasharray="4 4"/>`;

  // Corner annotations
  const topLeftLabel = xMode === "rate" ? tr("chart.quadLowRateHighHit") : tr("chart.quadLightCtxHighHit");
  const topRightLabel = xMode === "rate" ? tr("chart.quadHighRateHighHit") : tr("chart.quadLargeCtxHighHit");
  svg += `<text x="${pad.l + 6}" y="${pad.t + 12}" fill="${C_AXIS}" fill-opacity="0.72" font-size="9.5">${esc(topLeftLabel)}</text>`;
  svg += `<text x="${pad.l + iw - 6}" y="${pad.t + 12}" text-anchor="end" fill="${C_AXIS}" fill-opacity="0.72" font-size="9.5">${esc(topRightLabel)}</text>`;

  // Bubbles
  plotted.forEach((p, idx) => {
    svg +=
      `<g class="tv-bubble" data-idx="${idx}" style="cursor:${onSelectModel ? "pointer" : "default"};transition:opacity 0.14s ease;">` +
      `<circle cx="${p.cx.toFixed(1)}" cy="${p.cy.toFixed(1)}" r="${p.r.toFixed(1)}" fill="${esc(p.color)}" fill-opacity="0.34" stroke="${esc(p.color)}" stroke-width="1.8"/>` +
      `<circle cx="${p.cx.toFixed(1)}" cy="${p.cy.toFixed(1)}" r="2.2" fill="${esc(p.color)}"/>` +
      `</g>`;
  });

  // Non-overlapping short labels for top 6 models by tokens
  const top6 = plotted
    .slice()
    .sort((a, b) => (b.model.tokens || 0) - (a.model.tokens || 0))
    .slice(0, 6);

  const placedBoxes = [];
  const overlaps = (box) =>
    placedBoxes.some(
      (b) => !(box.x2 + 4 < b.x1 || box.x1 - 4 > b.x2 || box.y2 + 2 < b.y1 || box.y1 - 2 > b.y2)
    );

  for (const p of top6) {
    const text = shortModelLabel(p.model.label || p.model.id);
    const estW = text.length * 6.2 + 6;
    const estH = 13;

    const candidates = [
      { x: p.cx, y: p.cy - p.r - 6, anchor: "middle", x1: p.cx - estW / 2, x2: p.cx + estW / 2, y1: p.cy - p.r - 6 - estH, y2: p.cy - p.r - 4 },
      { x: p.cx + p.r + 6, y: p.cy + 3.5, anchor: "start", x1: p.cx + p.r + 6, x2: p.cx + p.r + 6 + estW, y1: p.cy - 7, y2: p.cy + 6 },
      { x: p.cx - p.r - 6, y: p.cy + 3.5, anchor: "end", x1: p.cx - p.r - 6 - estW, x2: p.cx - p.r - 6, y1: p.cy - 7, y2: p.cy + 6 },
      { x: p.cx, y: p.cy + p.r + 13, anchor: "middle", x1: p.cx - estW / 2, x2: p.cx + estW / 2, y1: p.cy + p.r + 2, y2: p.cy + p.r + 15 },
    ];

    const chosen = candidates.find(
      (c) => c.x1 >= pad.l && c.x2 <= width - 6 && c.y1 >= pad.t - 4 && c.y2 <= pad.t + ih + 6 && !overlaps(c)
    );

    if (chosen) {
      placedBoxes.push(chosen);
      svg += `<text x="${chosen.x.toFixed(1)}" y="${chosen.y.toFixed(1)}" text-anchor="${chosen.anchor}" fill="${C_TEXT}" font-size="10.5" font-weight="500" style="pointer-events:none;paint-order:stroke;stroke:${C_PANEL};stroke-width:3px;stroke-linejoin:round;">${esc(text)}</text>`;
    }
  }

  svg += `</svg>`;
  container.innerHTML = svg;

  const svgEl = container.querySelector("svg");
  const bubbleEls = Array.from(svgEl?.querySelectorAll(".tv-bubble") || []);

  bubbleEls.forEach((g) => {
    const idx = Number(g.dataset.idx);
    const p = plotted[idx];
    const m = p.model;
    const blended = Number.isFinite(Number(m.blended_rate))
      ? Number(m.blended_rate)
      : (m.tokens > 0 ? (m.cost || 0) / (m.tokens / 1e6) : 0);

    const handleMove = (evt) => {
      bubbleEls.forEach((other, j) => {
        other.style.opacity = j === idx ? "1" : "0.35";
      });
      const body =
        ttRow(esc(tr("chart.hitRateFull")), fmtPct(m.hit_rate), { color: "#10b981", strong: true }) +
        ttRow(esc(tr("chart.avgContext")), fmtTokens(m.avg_context), { strong: true }) +
        ttRow(esc(tr("chart.blendedRate")), `${fmtCost(blended)}/1M`, { muted: true }) +
        ttDivider() +
        ttRow(esc(tr("chart.metricTokens")), fmtTokens(m.tokens), { color: p.color }) +
        ttRow(esc(tr("chart.actualCost")), fmtCost(m.cost)) +
        ttRow(esc(tr("chart.calls")), esc(tr("common.callsUnit", { n: fmtInt(m.calls) })), { muted: true });
      showTooltip(evt, ttWrap(esc(m.label || m.id), esc(m.provider || ""), body));
    };

    g.addEventListener("mouseenter", handleMove);
    g.addEventListener("mousemove", handleMove);
    g.addEventListener("mouseleave", () => {
      bubbleEls.forEach((other) => {
        other.style.opacity = "1";
      });
      hideTooltip();
    });
    if (onSelectModel) {
      g.addEventListener("click", () => onSelectModel(m));
    }
  });
}

/* ---------------------------------------------- 8. Session Timeline */

/**
 * Turn-by-turn stacked token timeline + hit-rate curve + model switch markers
 * for the Session Deep-Dive Drawer.
 * @param {HTMLElement} container
 * @param {Array<object>} turns
 * @param {Array<{ turn: number, time?: number, from: string, to: string }>} [modelSwitches]
 */
export function renderSessionTimeline(container, turns, modelSwitches = []) {
  if (!container) return;
  const rows = Array.isArray(turns) ? turns : [];
  if (!rows.length) {
    renderEmpty(container, tr("chart.noTurns"));
    return;
  }

  const switches = Array.isArray(modelSwitches) ? modelSwitches : [];
  const switchByIndex = new Map();
  for (const sw of switches) {
    const turnIdx = rows.findIndex((t, i) => (t.index ?? i + 1) === sw.turn);
    if (turnIdx >= 0) {
      switchByIndex.set(turnIdx, sw);
    }
  }

  const width = measureWidth(container, 560, 280);
  const height = 224;
  const pad = { l: 46, r: 40, t: 20, b: 28 };
  const iw = width - pad.l - pad.r;
  const ih = height - pad.t - pad.b;
  const n = rows.length;

  const turnTotals = rows.map(
    (t) => (t.cache_read || 0) + (t.cache_write || 0) + (t.input || 0) + (t.output || 0)
  );
  const maxTok = Math.max(1, ...turnTotals);
  const yScale = niceScale(maxTok, 4);

  const useArea = n > 60;
  const slotW = iw / Math.max(1, n);
  const xCenter = (i) => (n === 1 ? pad.l + iw / 2 : useArea ? pad.l + (iw * i) / (n - 1) : pad.l + slotW * (i + 0.5));
  const yTok = (v) => pad.t + ih - (Math.max(0, v) / yScale.max) * ih;
  const yHit = (r) => pad.t + ih - Math.max(0, Math.min(1, r)) * ih;

  let svg = `<svg viewBox="0 0 ${width} ${height}" width="100%" height="${height}" style="display:block;user-select:none;" role="img" aria-label="${esc(tr("chart.ariaSessionTimeline"))}">`;

  // Horizontal gridlines & Left Y ticks
  for (const t of yScale.ticks) {
    const y = yTok(t);
    svg += `<line x1="${pad.l}" x2="${pad.l + iw}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${C_GRID}" ${t === 0 ? "" : 'stroke-dasharray="3 4"'}/>`;
    svg += `<text x="${pad.l - 7}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" fill="${C_AXIS}" font-size="10" font-family="var(--font-mono,monospace)">${esc(fmtTokens(t))}</text>`;
  }

  // Right Y ticks (Hit Rate)
  for (const pct of [0, 0.5, 1]) {
    const y = yHit(pct);
    svg += `<text x="${pad.l + iw + 7}" y="${(y + 3.5).toFixed(1)}" text-anchor="start" fill="#06b6d4" fill-opacity="0.9" font-size="10" font-family="var(--font-mono,monospace)">${Math.round(pct * 100)}%</text>`;
  }

  // Stacked bars or stacked area
  if (useArea) {
    const cumulative = new Array(n).fill(0);
    for (const typeKey of TYPE_ORDER) {
      const lowerPts = [];
      const upperPts = [];
      for (let i = 0; i < n; i++) {
        const x = xCenter(i);
        const v0 = cumulative[i];
        const v1 = v0 + (rows[i][typeKey] || 0);
        cumulative[i] = v1;
        lowerPts.push({ x, y: yTok(v0) });
        upperPts.push({ x, y: yTok(v1) });
      }
      const d = stackedBandPath(upperPts, lowerPts);
      svg += `<path d="${d}" fill="${TYPE_META[typeKey].color}" fill-opacity="0.62"/>`;
    }
  } else {
    const barW = Math.max(4, Math.min(28, slotW * 0.72));
    const radius = Math.min(3, barW / 2);

    rows.forEach((t, i) => {
      const segs = TYPE_ORDER.filter((k) => (t[k] || 0) > 0);
      if (!segs.length) return;
      let acc = 0;
      const bx = xCenter(i) - barW / 2;
      segs.forEach((k, segIdx) => {
        const val = t[k] || 0;
        const yB = yTok(acc);
        acc += val;
        const yT = yTok(acc);
        const segH = Math.max(1, yB - yT);
        if (segIdx === segs.length - 1) {
          svg += `<path d="${topRoundedRectPath(bx, yT, barW, segH, radius)}" fill="${TYPE_META[k].color}" fill-opacity="0.88"/>`;
        } else {
          svg += `<rect x="${bx.toFixed(1)}" y="${yT.toFixed(1)}" width="${barW.toFixed(1)}" height="${segH.toFixed(1)}" fill="${TYPE_META[k].color}" fill-opacity="0.88"/>`;
        }
      });
    });
  }

  // Model switch vertical dashed markers
  for (const [turnIdx] of switchByIndex.entries()) {
    const sx = xCenter(turnIdx);
    svg += `<line x1="${sx.toFixed(1)}" x2="${sx.toFixed(1)}" y1="${pad.t - 4}" y2="${pad.t + ih}" stroke="#f59e0b" stroke-width="1.4" stroke-dasharray="3 3"/>`;
    svg += `<polygon points="${sx.toFixed(1)},${pad.t - 8} ${(sx + 4).toFixed(1)},${pad.t - 3} ${sx.toFixed(1)},${pad.t + 2} ${(sx - 4).toFixed(1)},${pad.t - 3}" fill="#f59e0b"/>`;
  }

  // Overlaid hit-rate curve (high-contrast cyan over emerald cache_read bars)
  const hitPts = rows
    .map((t, i) => {
      const prompt = (t.input || 0) + (t.cache_read || 0) + (t.cache_write || 0);
      const hr = Number.isFinite(Number(t.hit_rate)) ? Number(t.hit_rate) : (prompt > 0 ? (t.cache_read || 0) / prompt : null);
      return hr === null ? null : { x: xCenter(i), y: yHit(hr), hr, i };
    })
    .filter(Boolean);

  if (hitPts.length >= 2) {
    const lineD = monotonePath(hitPts);
    svg += `<path d="${lineD}" fill="none" stroke="${C_PANEL}" stroke-width="3.4" stroke-opacity="0.75" stroke-linecap="round"/>`;
    svg += `<path d="${lineD}" fill="none" stroke="#06b6d4" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>`;
  }
  if (n <= 40) {
    for (const p of hitPts) {
      svg += `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="2.6" fill="#06b6d4" stroke="${C_PANEL}" stroke-width="1.3"/>`;
    }
  }

  // X-axis turn labels
  const maxTicks = Math.max(2, Math.floor(iw / 58));
  const step = Math.max(1, Math.ceil(n / maxTicks));
  for (let i = 0; i < n; i += step) {
    const label = `#${rows[i].index ?? i + 1}`;
    svg += `<text x="${xCenter(i).toFixed(1)}" y="${height - 8}" text-anchor="middle" fill="${C_AXIS}" font-size="10" font-family="var(--font-mono,monospace)">${label}</text>`;
  }

  // Crosshair & active dot
  svg += `<line class="tv-crosshair" x1="0" x2="0" y1="${pad.t}" y2="${pad.t + ih}" stroke="${C_CROSS}" stroke-opacity="0.55" stroke-dasharray="3 3" style="display:none;pointer-events:none;"/>`;
  svg += `<circle class="tv-active-dot" cx="0" cy="0" r="4.2" fill="#06b6d4" stroke="${C_PANEL}" stroke-width="1.8" style="display:none;pointer-events:none;"/>`;

  // Unified pointer capture overlay (smooth & O(1) even for 1000 turns)
  svg += `<rect class="tv-overlay" x="${pad.l}" y="${pad.t}" width="${iw}" height="${ih}" fill="transparent" style="cursor:crosshair;"/>`;
  svg += `</svg>`;

  // Compact inline legend
  const legendItems = [
    ...TYPE_ORDER.map((k) => `<span style="display:inline-flex;align-items:center;gap:4px;"><span style="width:7px;height:7px;border-radius:2px;background:${TYPE_META[k].color};"></span>${esc(TYPE_META[k].label)}</span>`),
    `<span style="display:inline-flex;align-items:center;gap:4px;"><span style="width:10px;height:2px;background:#06b6d4;border-radius:1px;"></span>${esc(tr("chart.hitRate"))}</span>`,
    ...(switchByIndex.size > 0
      ? [`<span style="display:inline-flex;align-items:center;gap:4px;"><span style="width:7px;height:7px;transform:rotate(45deg);background:#f59e0b;display:inline-block;"></span>${esc(tr("chart.modelSwitch"))}</span>`]
      : []),
  ].join("");

  container.innerHTML =
    svg +
    `<div style="display:flex;flex-wrap:wrap;gap:10px 14px;margin-top:6px;font-size:11px;color:var(--text-muted,#64748b);">${legendItems}</div>`;

  const svgEl = container.querySelector("svg");
  const overlay = svgEl?.querySelector(".tv-overlay");
  const crosshair = svgEl?.querySelector(".tv-crosshair");
  const activeDot = svgEl?.querySelector(".tv-active-dot");

  if (overlay && svgEl) {
    const showTurnAtEvent = (evt) => {
      const rect = svgEl.getBoundingClientRect();
      if (!rect.width) return;
      const svgX = ((evt.clientX - rect.left) / rect.width) * width;
      const clamped = Math.max(pad.l, Math.min(pad.l + iw, svgX));
      let idx;
      if (n === 1) {
        idx = 0;
      } else if (useArea) {
        idx = Math.round(((clamped - pad.l) / iw) * (n - 1));
      } else {
        idx = Math.floor((clamped - pad.l) / slotW);
      }
      idx = Math.max(0, Math.min(n - 1, idx));

      const t = rows[idx];
      const cx = xCenter(idx);
      const prompt = (t.input || 0) + (t.cache_read || 0) + (t.cache_write || 0);
      const hr = Number.isFinite(Number(t.hit_rate)) ? Number(t.hit_rate) : (prompt > 0 ? (t.cache_read || 0) / prompt : null);

      if (crosshair) {
        crosshair.setAttribute("x1", cx.toFixed(1));
        crosshair.setAttribute("x2", cx.toFixed(1));
        crosshair.style.display = "";
      }
      if (activeDot) {
        if (hr !== null) {
          activeDot.setAttribute("cx", cx.toFixed(1));
          activeDot.setAttribute("cy", yHit(hr).toFixed(1));
          activeDot.style.display = "";
        } else {
          activeDot.style.display = "none";
        }
      }

      const sw = switchByIndex.get(idx);
      const contextVal = t.context ?? prompt;
      let body =
        ttRow(esc(tr("filter.kind.model")), esc(t.model_label || t.model || "—"), { strong: true }) +
        (sw ? ttRow(esc(tr("chart.modelSwitchRow")), `${esc(sw.from)} → ${esc(sw.to)}`, { color: "#f59e0b" }) : "") +
        ttRow(esc(tr("chart.contextSize")), fmtTokens(contextVal), { strong: true }) +
        ttRow(esc(tr("chart.hitRateFull")), hr !== null ? fmtPct(hr) : "—", { color: "#06b6d4", strong: true }) +
        ttDivider() +
        ttRow(esc(TYPE_META.cache_read.label), fmtTokens(t.cache_read), { color: TYPE_META.cache_read.color, muted: true }) +
        ttRow(esc(TYPE_META.cache_write.label), fmtTokens(t.cache_write), { color: TYPE_META.cache_write.color, muted: true }) +
        ttRow(esc(TYPE_META.input.label), fmtTokens(t.input), { color: TYPE_META.input.color, muted: true }) +
        ttRow(esc(TYPE_META.output.label), fmtTokens(t.output), { color: TYPE_META.output.color, muted: true }) +
        ttDivider() +
        ttRow(esc(tr("chart.turnCost")), fmtCost(t.cost)) +
        ttRow(esc(tr("chart.cumCost")), fmtCost(t.cum_cost), { muted: true });

      const title = esc(tr("chart.turnTitle", { n: t.index ?? idx + 1 }));
      const subtitle = t.time ? fmtClock(t.time) : "";
      showTooltip(evt, ttWrap(title, esc(subtitle), body));
    };

    overlay.addEventListener("mouseenter", showTurnAtEvent);
    overlay.addEventListener("mousemove", showTurnAtEvent);
    overlay.addEventListener("mouseleave", () => {
      if (crosshair) crosshair.style.display = "none";
      if (activeDot) activeDot.style.display = "none";
      hideTooltip();
    });
  }
}
