/* TokenView — View 1: Minimalist Usage Overview with Tactile Motion */

import {
  esc,
  fmtTokens,
  fmtTokensExact,
  fmtCost,
  fmtPct,
  fmtInt,
  fmtSpeed,
  fmtLatency,
  TYPE_META,
  colorForAgent,
  colorForModel,
  colorForSub,
} from "../format.js";
import { renderTimeSeries } from "../charts.js";
import { t, getLang } from "../i18n.js";
import { renderLimits, renderAgy } from "./limits.js";
import { refreshAgy } from "../api.js";
import { editColors } from "./colors.js";

let checkingAgy = false;

const hiddenSeriesByDim = new Map();
const TYPE_ORDER = ["input", "cache_write", "cache_read", "output"];

const RANGE_TITLE_KEYS = {
  "24h": "range.title.24h",
  today: "range.title.today",
  "7d": "range.title.7d",
  "30d": "range.title.30d",
  all: "range.title.all",
};

function getHiddenSet(dim) {
  let set = hiddenSeriesByDim.get(dim);
  if (!set) {
    set = new Set();
    hiddenSeriesByDim.set(dim, set);
  }
  return set;
}

function hexToSoftBg(hex, alpha = 0.14) {
  const m = String(hex || "").replace("#", "");
  if (m.length !== 6) return "var(--bg-subtle)";
  const r = parseInt(m.slice(0, 2), 16);
  const g = parseInt(m.slice(2, 4), 16);
  const b = parseInt(m.slice(4, 6), 16);
  if ([r, g, b].some(Number.isNaN)) return "var(--bg-subtle)";
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function avatarInitial(name) {
  const s = String(name || "?").trim();
  return s ? s.charAt(0).toUpperCase() : "?";
}

function buildSeriesMeta(data, dimension) {
  const meta = Object.create(null);
  if (dimension === "type") {
    for (const key of TYPE_ORDER) {
      const info = TYPE_META[key] || { label: key, color: "#94a3b8" };
      meta[key] = { label: info.label, color: info.color };
    }
    return meta;
  }
  if (dimension === "agent") {
    for (const a of data?.by_agent || []) {
      meta[a.id] = { label: a.label || a.id, color: colorForAgent(a.id) };
    }
    return meta;
  }
  if (dimension === "model") {
    for (const m of data?.by_model || []) {
      meta[m.id] = { label: m.label || m.id, color: colorForModel(m.id) };
    }
    return meta;
  }
  if (dimension === "subscription") {
    for (const s of data?.by_subscription || []) {
      meta[s.id] = { label: s.label || s.id, color: colorForSub(s.id) };
    }
    return meta;
  }
  return meta;
}

export function renderOverview(root, ctx) {
  if (!root) return;
  const data = ctx?.data || {};
  const state = ctx?.state || {};
  const ui = state.ui || {};
  const filters = state.filters || {};
  const actions = ctx?.actions || {};

  const totals = data.totals || {};
  const buckets = Array.isArray(data.buckets) ? data.buckets : [];
  const byAgent = Array.isArray(data.by_agent) ? data.by_agent : [];
  const byModel = Array.isArray(data.by_model) ? data.by_model : [];

  const totalTokens = Number(totals.tokens || 0);
  const totalCost = Number(totals.cost || 0);
  const chartDim = ["agent", "model", "type", "paired"].includes(ui.chartDim) ? ui.chartDim : "paired";
  const chartMetric = ui.chartMetric === "cost" ? "cost" : "tokens";
  let rangeLabel = RANGE_TITLE_KEYS[state.range] ? t(RANGE_TITLE_KEYS[state.range]) : t("range.title.current");
  if (state.range === "custom") {
    const f = data.from || state.customFrom;
    const to = data.to || state.customTo;
    if (f && to) rangeLabel = f === to ? f : `${f} – ${to}`;
    else if (f) rangeLabel = f;
  }
  const unitLabel = data.unit === "hour" ? t("ov.unitHour") : t("ov.unitDay");

  // 1. Unified 4-Cell Hairline KPI Strip
  const kpiHtml = `
    <section class="kpi-strip" aria-label="${esc(t("ov.kpiAria"))}">
      <div class="kpi-card is-hero">
        <div class="kpi-label">${esc(rangeLabel)}</div>
        <div class="kpi-value" title="${esc(fmtTokensExact(totalTokens))} tokens">
          ${esc(fmtTokens(totalTokens))}<span class="kpi-unit">${esc(t("ov.tokenUnit"))}</span>
        </div>
        <div class="kpi-meta">≈ ${esc(fmtCost(totalCost))}</div>
      </div>

      <div class="kpi-card">
        <div class="kpi-label">${esc(t("ov.hitRate"))}</div>
        <div class="kpi-value">${esc(fmtPct(totals.hit_rate || 0))}</div>
      </div>

      <div class="kpi-card">
        <div class="kpi-label">${esc(t("ov.output"))}</div>
        <div class="kpi-value" title="${esc(fmtTokensExact(totals.output || 0))} tokens">${esc(fmtTokens(totals.output || 0))}</div>
        ${
          (totals.decode_tps ?? totals.tps) != null
            ? `<div class="kpi-meta" title="${esc(t("ov.avgSpeedTitle", { calls: fmtInt(totals.speed_calls || 0) }))}">${esc(fmtSpeed(totals.decode_tps ?? totals.tps))}${totals.decode_tps == null ? ` · ${esc(t("models.speedE2eTag"))}` : ""}</div>`
            : ""
        }
      </div>

      <div class="kpi-card">
        <div class="kpi-label">${esc(t("ov.calls"))}</div>
        <div class="kpi-value">${esc(fmtInt(totals.calls || 0))}</div>
      </div>
    </section>
  `;

  // 2. Clean Trend Card (2 Calm Sliding Toggles Only)
  const trendHtml = `
    <section class="panel">
      <div class="panel-head">
        <div class="panel-title-row">
          <span class="panel-title">${esc(chartMetric === "cost" ? t("ov.trendCost") : t("ov.trendTokens"))}</span>
          <span class="panel-sub">${esc(unitLabel)}</span>
        </div>
        <div class="panel-actions">
          <button type="button" id="editSeriesColors" class="btn btn-sm"><span class="palette-icon" aria-hidden="true"></span>${getLang() === "zh" ? "配色" : "Colors"}</button>
          <div class="segmented sm" role="group" aria-label="${esc(t("ov.dimAria"))}">
            <button type="button" class="${chartDim === "paired" ? "active" : ""}" data-chart-dim="paired">Agent + ${esc(t("filter.kind.model"))}</button>
            <button type="button" class="${chartDim === "agent" ? "active" : ""}" data-chart-dim="agent">${esc(t("ov.dimAgent"))}</button>
            <button type="button" class="${chartDim === "model" ? "active" : ""}" data-chart-dim="model">${esc(t("ov.dimModel"))}</button>
            <button type="button" class="${chartDim === "type" ? "active" : ""}" data-chart-dim="type">${esc(t("ov.dimType"))}</button>
          </div>
          <div class="segmented sm" role="group" aria-label="${esc(t("ov.metricAria"))}">
            <button type="button" class="${chartMetric === "tokens" ? "active" : ""}" data-chart-metric="tokens">${esc(t("ov.metricTokens"))}</button>
            <button type="button" class="${chartMetric === "cost" ? "active" : ""}" data-chart-metric="cost">${esc(t("ov.metricCost"))}</button>
          </div>
        </div>
      </div>
      <div class="panel-body">
        ${chartDim === "paired" ? `<div class="split-note">${getLang() === "zh" ? "左侧为 Agent，右侧为对应模型。两侧共用同一总量，点击图例可隐藏系列。" : "Left: agents. Right: their models. Both halves show the same total. Toggle series below."}</div>` : ""}
        <div class="chart-stage" id="ovTrendStage" style="min-height:256px;"></div>
        <div class="chart-legend" id="ovTrendLegend"></div>
      </div>
    </section>
  `;

  // 3. 2-Column Split Card (Agent | Model)
  const renderRankList = (items, kind, emptyMsg) => {
    if (!items.length) return `<div class="empty-state">${esc(emptyMsg)}</div>`;
    const sumVal = items.reduce((s, x) => s + Number(chartMetric === "cost" ? x.cost || 0 : x.tokens || 0), 0) || 1;
    const maxVal = Math.max(1e-9, ...items.map((x) => Number(chartMetric === "cost" ? x.cost || 0 : x.tokens || 0)));
    const activeVal = filters[kind];

    return `
      <div class="rank-list">
        ${items
          .slice(0, 7)
          .map((item) => {
            const isActive = activeVal && activeVal === item.id;
            const color = kind === "agent" ? colorForAgent(item.id) : colorForModel(item.id);
            const val = Number(chartMetric === "cost" ? item.cost || 0 : item.tokens || 0);
            const sharePct = (val / sumVal) * 100;
            const barPct = Math.max(2, (val / maxVal) * 100);
            const label = item.label || item.id;
            const prov = (Array.isArray(item.providers) && item.providers[0]) || item.provider || "";
            const hitText = item.hit_rate != null ? t("ov.hitInline", { pct: fmtPct(item.hit_rate, 1) }) : "";
            const speedVal = item.decode_tps ?? item.tps;
            const speedText = speedVal != null ? `${fmtSpeed(speedVal)}${item.decode_tps == null ? ` (${t("models.speedE2eTag")})` : ""}` : "";
            const sub =
              kind === "agent"
                ? [t("common.callsUnit", { n: fmtInt(item.calls || 0) }), speedText].filter(Boolean).join(" · ")
                : [prov, hitText, speedText].filter(Boolean).join(" · ");
            const primaryText = chartMetric === "cost" ? fmtCost(val) : fmtTokens(val);
            const shareStr = sharePct >= 1 ? `${Math.round(sharePct)}%` : "<1%";

            return `
              <div class="rank-row${isActive ? " is-active" : ""}" data-filter-kind="${kind}" data-filter-val="${esc(item.id)}">
                <div class="rank-avatar" style="background:${hexToSoftBg(color, 0.14)};color:${color};">${esc(avatarInitial(label))}</div>
                <div class="rank-main">
                  <div class="rank-top">
                    <div class="rank-identity">
                      <span class="rank-name" title="${esc(label)}">${esc(label)}</span>
                      ${sub ? `<span class="rank-meta">${esc(sub)}</span>` : ""}
                    </div>
                    <div class="rank-nums">
                      <span class="rank-primary">${esc(primaryText)}</span>
                      <span class="rank-secondary">${esc(shareStr)}</span>
                    </div>
                  </div>
                  <div class="mini-bar">
                    <div class="mini-bar-fill" data-target-width="${barPct.toFixed(1)}" style="width:0%;background:${color};"></div>
                  </div>
                </div>
              </div>
            `;
          })
          .join("")}
      </div>
    `;
  };

  const rankingHtml = `
    <section class="split-panel">
      <div class="split-col">
        <div class="panel-head">
          <div class="panel-title-row">
            <span class="panel-title">${esc(t("ov.colAgent"))}</span>
            <span class="panel-count">${fmtInt(byAgent.length)}</span>
          </div>
        </div>
        <div class="panel-body">
          ${renderRankList(byAgent, "agent", t("ov.emptyAgent"))}
        </div>
      </div>

      <div class="split-col">
        <div class="panel-head">
          <div class="panel-title-row">
            <span class="panel-title">${esc(t("ov.colModel"))}</span>
            <span class="panel-count">${fmtInt(byModel.length)}</span>
          </div>
        </div>
        <div class="panel-body">
          ${renderRankList(byModel, "model", t("ov.emptyModel"))}
        </div>
      </div>
    </section>
  `;

  const oldStage = root.querySelector("#ovTrendStage");
  const scrollKey = chartDim + ":" + buckets[0]?.key + ":" + buckets.length;
  const savedScroll = oldStage?.dataset.rangeKey === scrollKey ? oldStage.scrollLeft : null;
  root.innerHTML = `<div class="view-stack">${kpiHtml}${renderLimits(data.codex_limits, state.timezone)}${renderAgy(data.agy_limits, state.timezone, checkingAgy)}${trendHtml}${rankingHtml}</div>`;
  root.querySelector("#refreshAgy")?.addEventListener("click", async (event) => {
    if (checkingAgy) return;
    checkingAgy = true;
    const button = event.currentTarget;
    button.disabled = true;
    button.textContent = getLang() === "zh" ? "查询中…" : "Checking…";
    try {
      await refreshAgy();
    } catch {
      actions.toast?.(getLang() === "zh" ? "AGY 查询失败，请检查 CLI 登录并在 30 秒后重试" : "Check AGY login and retry in 30 seconds", "warn");
    } finally {
      checkingAgy = false;
      await actions.refresh(false);
      const current = root.querySelector("#refreshAgy");
      if (current) {
        current.disabled = false;
        current.textContent = getLang() === "zh" ? "联网刷新 AGY" : "Refresh AGY online";
      }
    }
  });

  // Smooth spring grow for progress bars
  requestAnimationFrame(() => {
    root.querySelectorAll(".mini-bar-fill[data-target-width]").forEach((el, idx) => {
      el.style.transitionDelay = `${Math.min(180, idx * 24)}ms`;
      el.style.width = `${el.dataset.targetWidth}%`;
    });
  });

  // Render Trend Chart
  const trendStage = root.querySelector("#ovTrendStage");
  const trendLegend = root.querySelector("#ovTrendLegend");
  const seriesMeta = buildSeriesMeta(data, chartDim === "paired" ? "agent" : chartDim);
  const drawTrend = () => {
    if (!trendStage) return;
    const hiddenSet = getHiddenSet(chartDim);
    renderTimeSeries(trendStage, trendLegend, {
      buckets,
      unit: data.unit || "day",
      metric: chartMetric,
      dimension: chartDim,
      chartStyle: "bar",
      showHitOverlay: false,
      seriesMeta,
      modelMeta: chartDim === "paired" ? buildSeriesMeta(data, "model") : undefined,
      hiddenSeries: hiddenSet,
      onToggleSeries: (seriesKey) => {
        if (hiddenSet.has(seriesKey)) hiddenSet.delete(seriesKey);
        else hiddenSet.add(seriesKey);
        drawTrend();
      },
    });
  };
  drawTrend();
  trendStage.dataset.rangeKey = scrollKey;
  trendStage.scrollLeft = savedScroll ?? trendStage.scrollWidth;
  root.querySelector("#editSeriesColors").onclick = () => editColors(data, actions);

  // Bind controls
  root.querySelectorAll("[data-chart-dim]").forEach((btn) => {
    btn.addEventListener("click", () => {
      try { localStorage.setItem("tokenview.trendDim", btn.dataset.chartDim); } catch { /* private mode */ }
      actions.updateUI?.({ chartDim: btn.dataset.chartDim });
    });
  });
  root.querySelectorAll("[data-chart-metric]").forEach((btn) => {
    btn.addEventListener("click", () => {
      actions.updateUI?.({ chartMetric: btn.dataset.chartMetric });
    });
  });
  root.querySelectorAll("[data-filter-kind]").forEach((row) => {
    row.addEventListener("click", () => {
      const kind = row.dataset.filterKind;
      const val = row.dataset.filterVal;
      if (kind && val) actions.setFilter?.(kind, val);
    });
  });
}
