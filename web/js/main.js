/* TokenView — Application Core, State Orchestrator, Drawers, Modals & Command Palette */

import {
  fetchOverview,
  fetchCalls,
  fetchSession,
  fetchConfig,
  saveTimezone,
  saveModelPrice,
} from "./api.js";
import {
  esc,
  fmtTokens,
  fmtCost,
  fmtPct,
  fmtInt,
  fmtClock,
  fmtClockFull,
  colorForAgent,
  colorForModel,
  colorForSub,
} from "./format.js";
import {
  getLang,
  setLang,
  toggleLang,
  t,
  tzLabel,
  projectDisplay,
  applyStaticI18n,
} from "./i18n.js";
import { hideTooltip } from "./charts.js";
import { renderOverview } from "./views/overview.js";
import { renderCache } from "./views/cache.js";
import { renderSessions, renderSessionDrawerContent } from "./views/sessions.js";
import { renderModels } from "./views/models.js";
import { renderCalls, renderCallDrawerContent } from "./views/calls.js";

const $ = (id) => document.getElementById(id);

const VIEWS = {
  overview: { titleKey: "view.overview.title", subKey: "view.overview.sub", render: renderOverview },
  cache: { titleKey: "view.cache.title", subKey: "view.cache.sub", render: renderCache },
  sessions: { titleKey: "view.sessions.title", subKey: "view.sessions.sub", render: renderSessions },
  models: { titleKey: "view.models.title", subKey: "view.models.sub", render: renderModels },
  calls: { titleKey: "view.calls.title", subKey: "view.calls.sub", render: renderCalls },
};

const VIEW_ORDER = ["overview", "cache", "sessions", "models", "calls"];

const RANGES = [
  { id: "24h", labelKey: "range.24h" },
  { id: "today", labelKey: "range.today" },
  { id: "7d", labelKey: "range.7d" },
  { id: "30d", labelKey: "range.30d" },
  { id: "all", labelKey: "range.all" },
];

const RANGE_IDS = new Set(RANGES.map((r) => r.id));

const FILTER_KINDS = ["agent", "model", "fingerprint", "subscription", "project", "session", "source"];

function filterLabel(kind) {
  return t(`filter.kind.${kind}`);
}

const LS_THEME = "tokenview.theme.v2";
const LS_SIDEBAR = "tokenview.sidebarCollapsed";
const AUTO_REFRESH_MS = 30_000;
const CALLS_PAGE_SIZE = 100;

/* -------------------------------------------------------------------- State */

function defaultFilters() {
  return {
    agent: null,
    model: null,
    fingerprint: null,
    subscription: null,
    project: null,
    session: null,
    session_source: null,
    source: null,
  };
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const state = {
  view: "overview",
  range: "7d",
  customFrom: "",
  customTo: "",
  lang: getLang(),
  timezone: "system",
  timezoneLabel: tzLabel("system"),
  theme: "light",
  sidebarCollapsed: false,
  filters: defaultFilters(),
  ui: {
    chartMetric: "tokens",
    chartDim: "paired",
    chartStyle: "bar",
    showHitOverlay: false,
    heatmapMetric: "tokens",
    cacheModelId: null,
    scatterXMode: "context",
    sessionTab: "sessions",
    sessionSearch: "",
    sessionSort: "tokens",
    sessionSortDir: "desc",
    modelSort: "cost",
    modelSortDir: "desc",
    modelSearch: "",
    fpSort: "calls",
    fpSortDir: "desc",
    fpSearch: "",
    fpMode: "all",
    callsQuery: "",
    callsSort: "time",
    callsDir: "desc",
    callsSource: "all",
    callsKind: "all",
    callsUnpriced: false,
    callsPage: 0,
    callsLimit: CALLS_PAGE_SIZE,
    callsDensity: "simple",
    callsView: "flat",
  },
};

let overviewData = null;
let callsData = null;
let callsLoading = false;
let availableZones = [];
let allIanaZones = [];
let tzOffsetCache = new Map();
let overviewAbort = null;
let callsAbort = null;
let sessionAbort = null;
let activeLoadingCount = 0;
let suppressHashSync = false;
let autoRefreshTimer = null;

// Drawer state for theme re-renders
let currentDrawer = null; // { kind: "session", detail } | { kind: "call", row } | null

// Price modal state
let activePriceModelId = "";

// Command palette state
let cmdItems = [];
let cmdSelectedIndex = 0;

// Chord shortcut ("g" + key)
let pendingGChord = false;
let gChordTimer = null;

/* ------------------------------------------------------- Hash & Persistence */

function readHashIntoState() {
  const raw = (location.hash || "").replace(/^#/, "");
  if (!raw) return;
  const params = new URLSearchParams(raw);
  const v = params.get("view");
  if (v && VIEWS[v]) state.view = v;
  const r = params.get("range");
  const cf = params.get("from") || "";
  const ct = params.get("to") || "";
  if (r === "custom" && ISO_DATE_RE.test(cf) && (!ct || ISO_DATE_RE.test(ct))) {
    state.range = "custom";
    state.customFrom = cf;
    state.customTo = ct || cf;
  } else if (r && RANGE_IDS.has(r)) {
    state.range = r;
  }
  const nextFilters = defaultFilters();
  for (const kind of FILTER_KINDS) {
    const val = params.get(kind);
    if (val) nextFilters[kind] = val;
  }
  if (nextFilters.session) {
    const ss = params.get("session_source");
    if (ss) nextFilters.session_source = ss;
  }
  state.filters = nextFilters;
}

function writeStateToHash(replace = false) {
  if (suppressHashSync) return;
  const params = new URLSearchParams();
  params.set("view", state.view);
  params.set("range", state.range);
  if (state.range === "custom" && state.customFrom) {
    params.set("from", state.customFrom);
    if (state.customTo) params.set("to", state.customTo);
  }
  for (const kind of FILTER_KINDS) {
    if (state.filters[kind]) params.set(kind, state.filters[kind]);
  }
  if (state.filters.session && state.filters.session_source) {
    params.set("session_source", state.filters.session_source);
  }
  const nextHash = "#" + params.toString();
  if (location.hash === nextHash) return;
  try {
    if (replace) {
      history.replaceState(null, "", nextHash);
    } else {
      history.pushState(null, "", nextHash);
    }
  } catch {
    location.hash = nextHash;
  }
}

function initThemeAndSidebar() {
  let savedTheme = null;
  try {
    savedTheme = localStorage.getItem(LS_THEME);
    state.ui.chartDim = localStorage.getItem("tokenview.trendDim") || "paired";
  } catch {
    savedTheme = null;
  }
  if (savedTheme === "light" || savedTheme === "dark") {
    state.theme = savedTheme;
  } else {
    state.theme = "light";
  }
  applyTheme(state.theme, false);

  let collapsed = false;
  try {
    collapsed = localStorage.getItem(LS_SIDEBAR) === "1";
  } catch {
    collapsed = false;
  }
  state.sidebarCollapsed = collapsed;
  const shell = $("appShell");
  if (shell) shell.classList.toggle("sidebar-collapsed", collapsed);
}

function applyTheme(theme, persist = true) {
  state.theme = theme === "light" ? "light" : "dark";
  document.documentElement.dataset.theme = state.theme;
  if (persist) {
    try {
      localStorage.setItem(LS_THEME, state.theme);
    } catch {
      /* ignore storage quota errors */
    }
  }
  const btn = $("themeBtn");
  if (btn) {
    btn.dataset.themeState = state.theme;
    btn.title = state.theme === "dark" ? t("topbar.themeToLight") : t("topbar.themeToDark");
    btn.setAttribute("aria-label", btn.title);
    const labelSpan = btn.querySelector("[data-theme-label]");
    if (labelSpan) {
      labelSpan.textContent = state.theme === "dark" ? t("topbar.themeDark") : t("topbar.themeLight");
    }
  }
}

function renderTimezoneOptions() {
  const select = $("tzSelect");
  if (!select || !availableZones.length) return;
  const lang = getLang();
  const hasCurrent = availableZones.some((z) => z.id === state.timezone);
  const customOpt =
    !hasCurrent && state.timezone
      ? `<option value="${esc(state.timezone)}" selected>${esc(tzLabel(state.timezone, state.timezone))}</option>`
      : "";
  const presetOpts = availableZones
    .map((z) => {
      const lbl = lang === "en" ? (z.label_en || tzLabel(z.id, z.label)) : tzLabel(z.id, z.label);
      return `<option value="${esc(z.id)}"${z.id === state.timezone ? " selected" : ""}>${esc(lbl)}</option>`;
    })
    .join("");
  select.innerHTML =
    customOpt +
    presetOpts +
    `<option disabled>────────</option>` +
    `<option value="__custom__">${esc(t("tzModal.selectCustom"))}</option>`;
  select.value = state.timezone;
  const curZone = availableZones.find((z) => z.id === state.timezone);
  if (curZone) {
    state.timezoneLabel = lang === "en" ? (curZone.label_en || tzLabel(curZone.id, curZone.label)) : tzLabel(curZone.id, curZone.label);
  } else {
    state.timezoneLabel = tzLabel(state.timezone, state.timezone);
  }
}

function getZoneOffsetText(tzId) {
  if (!tzId || tzId === "system") return "";
  if (tzId === "UTC") return "UTC+00:00";
  if (tzOffsetCache.has(tzId)) return tzOffsetCache.get(tzId);
  let text = "";
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: tzId,
      timeZoneName: "shortOffset",
    }).formatToParts(new Date());
    const raw = parts.find((p) => p.type === "timeZoneName")?.value || "";
    text = raw === "GMT" ? "UTC+00:00" : raw.replace(/^GMT/, "UTC");
  } catch {
    text = "";
  }
  tzOffsetCache.set(tzId, text);
  return text;
}

async function applyTimezone(nextTz, { silentErrorToast = false } = {}) {
  setLoadingDelta(1);
  try {
    const res = await saveTimezone(nextTz);
    state.timezone = res?.timezone || nextTz;
    const fallback = getLang() === "en" ? (res?.label_en || res?.label) : res?.label;
    state.timezoneLabel = tzLabel(state.timezone, fallback || state.timezone);
    renderTimezoneOptions();
    toast(t("toast.tzChanged", { label: state.timezoneLabel }), "good");
    await loadOverview({ force: false });
    if (state.view === "calls") await loadCalls();
    return true;
  } catch (err) {
    renderTimezoneOptions();
    if (!silentErrorToast) {
      toast(t("toast.tzFailed", { err: err?.message || t("common.unknownError") }), "warn");
    }
    throw err;
  } finally {
    setLoadingDelta(-1);
  }
}

function renderTimezoneModalList(filterText = "") {
  const listEl = $("tzList");
  if (!listEl) return;
  const q = (filterText || "").trim().toLowerCase();
  const lang = getLang();
  const presetMap = new Map(availableZones.map((z) => [z.id, z]));
  const pool = allIanaZones.length ? allIanaZones : availableZones.map((z) => z.id).filter((id) => id !== "system");
  const matches = [];
  for (const id of pool) {
    const preset = presetMap.get(id);
    const label = preset ? (lang === "en" ? preset.label_en : preset.label) : "";
    const hay = `${id} ${label}`.toLowerCase();
    if (!q || hay.includes(q)) {
      matches.push({ id, label });
      if (matches.length >= 120) break;
    }
  }
  if (!matches.length) {
    listEl.innerHTML = `<div class="tz-empty">${esc(t("tzModal.empty"))}</div>`;
    return;
  }
  listEl.innerHTML = matches
    .map(({ id, label }) => {
      const active = id === state.timezone;
      const offset = getZoneOffsetText(id);
      const display = label && label !== id ? `${id} · ${label}` : id;
      return `<button type="button" class="tz-option${active ? " is-active" : ""}" role="option" aria-selected="${active}" data-tz-id="${esc(id)}"><span class="mono">${esc(display)}</span><span class="tz-option-offset mono">${esc(offset)}</span></button>`;
    })
    .join("");
}

function openTimezoneModal() {
  const overlay = $("tzOverlay");
  const input = $("tzInput");
  const errEl = $("tzError");
  if (!overlay || !input) return;
  if (errEl) {
    errEl.hidden = true;
    errEl.textContent = "";
  }
  input.value = state.timezone && state.timezone !== "system" ? state.timezone : "";
  tzOffsetCache.clear();
  renderTimezoneModalList("");
  overlay.hidden = false;
  overlay.classList.add("open", "is-open");
  requestAnimationFrame(() => {
    input.focus();
    input.select();
  });
}

function closeTimezoneModal() {
  const overlay = $("tzOverlay");
  if (!overlay) return;
  overlay.classList.remove("open", "is-open");
  overlay.hidden = true;
}

function todayIsoInActiveZone() {
  const full = fmtClockFull(Date.now(), state.timezone);
  const candidate = full ? full.slice(0, 10) : "";
  if (ISO_DATE_RE.test(candidate)) return candidate;
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function shiftIsoDate(iso, deltaDays) {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const p = (n) => String(n).padStart(2, "0");
  return `${dt.getUTCFullYear()}-${p(dt.getUTCMonth() + 1)}-${p(dt.getUTCDate())}`;
}

function formatCustomRangeShort(from, to) {
  if (!from) return t("range.custom");
  const sameYear = from.slice(0, 4) === (to || from).slice(0, 4);
  const f = sameYear ? from.slice(5).replace("-", "/") : from;
  if (!to || to === from) return f;
  const tt = sameYear ? to.slice(5).replace("-", "/") : to;
  return `${f}–${tt}`;
}

/* ------------------------------------------------- Custom Range Calendar
   Draft-based picking: first tap anchors the start, second tap completes
   the span (auto-swapped if earlier). Hover previews the span; the native
   date fields stay in sync for exact typing. Nothing applies until Apply. */
const rangeDraft = { from: "", to: "", picking: "from", viewY: 0, viewM: 1 };

function parseIsoDate(iso) {
  if (!iso || !ISO_DATE_RE.test(iso)) return null;
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return { y, m, d };
}

function isoFromParts(y, m, d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${y}-${p(m)}-${p(d)}`;
}

function daysInclusive(a, b) {
  const pa = parseIsoDate(a);
  const pb = parseIsoDate(b);
  if (!pa || !pb) return 0;
  const diff = Math.round((Date.UTC(pb.y, pb.m - 1, pb.d) - Date.UTC(pa.y, pa.m - 1, pa.d)) / 86_400_000);
  return Math.abs(diff) + 1;
}

function daysInMonth(y, m) {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

function addMonthParts(y, m, delta) {
  const dt = new Date(Date.UTC(y, m - 1 + delta, 1));
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1 };
}

function calendarLocale() {
  return state.lang === "en" ? "en-US" : "zh-CN";
}

function prettyDate(iso, { weekday = false } = {}) {
  const p = parseIsoDate(iso);
  if (!p) return iso || "";
  const opts = { month: "short", day: "numeric", timeZone: "UTC" };
  if (weekday) opts.weekday = "short";
  return new Intl.DateTimeFormat(calendarLocale(), opts).format(new Date(Date.UTC(p.y, p.m - 1, p.d)));
}

function monthTitle(y, m) {
  return new Intl.DateTimeFormat(calendarLocale(), {
    year: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(y, m - 1, 1)));
}

function weekdayLabels() {
  const firstDay = state.lang === "en" ? 0 : 1; // Sun-first (en) / Mon-first (zh)
  const fmt = new Intl.DateTimeFormat(calendarLocale(), { weekday: "short", timeZone: "UTC" });
  // 2024-01-07 is a Sunday
  return Array.from({ length: 7 }, (_, i) => fmt.format(new Date(Date.UTC(2024, 0, 7 + firstDay + i))));
}

function presetRangeFor(kind, today) {
  const t = parseIsoDate(today);
  if (!t) return null;
  const p2 = (n) => String(n).padStart(2, "0");
  if (kind === "today") return [today, today];
  if (kind === "yesterday") { const d = shiftIsoDate(today, -1); return [d, d]; }
  if (kind === "7d") return [shiftIsoDate(today, -6), today];
  if (kind === "30d") return [shiftIsoDate(today, -29), today];
  if (kind === "90d") return [shiftIsoDate(today, -89), today];
  if (kind === "thisMonth") return [`${t.y}-${p2(t.m)}-01`, today];
  if (kind === "lastMonth") {
    const prevEnd = new Date(Date.UTC(t.y, t.m - 1, 0));
    const ey = prevEnd.getUTCFullYear();
    const em = prevEnd.getUTCMonth() + 1;
    return [`${ey}-${p2(em)}-01`, `${ey}-${p2(em)}-${p2(prevEnd.getUTCDate())}`];
  }
  return null;
}

function draftLoHi() {
  const { from, to } = rangeDraft;
  if (parseIsoDate(from) && parseIsoDate(to)) return from <= to ? [from, to] : [to, from];
  if (parseIsoDate(from)) return [from, from];
  return [null, null];
}

function isNarrowRange() {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(max-width: 640px)").matches
    : false;
}

/* Latest first-month to display: desktop pair ends at the current month,
   narrow single-month view may sit on the current month itself. */
function maxRangeView(todayP) {
  return isNarrowRange() ? todayP : addMonthParts(todayP.y, todayP.m, -1);
}

function canGoNextMonth() {
  const tp = parseIsoDate(todayIsoInActiveZone());
  if (!tp) return false;
  const mv = maxRangeView(tp);
  return rangeDraft.viewY < mv.y || (rangeDraft.viewY === mv.y && rangeDraft.viewM < mv.m);
}

function ensureDraftVisible() {
  if (isNarrowRange()) {
    // Only the first month is visible — keep the end of the draft in it
    const anchor = parseIsoDate(rangeDraft.to) || parseIsoDate(rangeDraft.from);
    if (anchor) {
      rangeDraft.viewY = anchor.y;
      rangeDraft.viewM = anchor.m;
    }
    return;
  }
  const anchor = parseIsoDate(rangeDraft.from) || parseIsoDate(rangeDraft.to);
  if (!anchor) return;
  const first = addMonthParts(rangeDraft.viewY, rangeDraft.viewM, 0);
  const second = addMonthParts(rangeDraft.viewY, rangeDraft.viewM, 1);
  const inView = (anchor.y === first.y && anchor.m === first.m) || (anchor.y === second.y && anchor.m === second.m);
  if (!inView) {
    rangeDraft.viewY = anchor.y;
    rangeDraft.viewM = anchor.m;
  }
}

function summaryDateLabel(iso) {
  if (state.lang !== "zh") return prettyDate(iso, { weekday: true });
  const plain = prettyDate(iso);
  const weekday = prettyDate(iso, { weekday: true }).replace(plain, "").trim();
  return weekday ? `${plain}（${weekday}）` : plain;
}

function updateRangeSummary(lo, hi) {
  const el = $("rangeSummary");
  if (!el) return;
  if (lo && hi) {
    const n = daysInclusive(lo, hi);
    const days = n === 1 ? t("range.oneDay") : t("range.daysN", { n });
    el.innerHTML = `${esc(summaryDateLabel(lo))} – ${esc(summaryDateLabel(hi))}<span class="range-summary-days"> · ${esc(days)}</span>`;
  } else if (rangeDraft.from) {
    el.textContent = summaryDateLabel(rangeDraft.from);
  } else {
    el.textContent = "";
  }
}

function syncDraftUI({ render = true } = {}) {
  const fromEl = $("customRangeFrom");
  const toEl = $("customRangeTo");
  const today = todayIsoInActiveZone();
  if (fromEl) { fromEl.value = rangeDraft.from; fromEl.max = today; }
  if (toEl) { toEl.value = rangeDraft.to; toEl.max = today; }
  $("rangeFromField")?.classList.toggle("is-picking", rangeDraft.picking === "from");
  $("rangeToField")?.classList.toggle("is-picking", rangeDraft.picking === "to");

  const valid = parseIsoDate(rangeDraft.from) && parseIsoDate(rangeDraft.to) && rangeDraft.from <= rangeDraft.to;
  const [lo, hi] = draftLoHi();
  updateRangeSummary(lo, hi);

  const hint = $("rangeHint");
  if (hint) {
    // While awaiting the end date the draft is a valid single day, but the
    // picking flow is not finished yet — say so (Apply still works for 1d).
    hint.textContent =
      rangeDraft.picking === "to" && rangeDraft.from
        ? t("range.pickEnd")
        : valid
          ? t("range.ready")
          : t("range.pickStart");
  }
  const applyBtn = $("customRangeApply");
  if (applyBtn) applyBtn.disabled = !valid;
  if (valid) {
    const errEl = $("customRangeError");
    if (errEl) { errEl.hidden = true; errEl.textContent = ""; }
  }

  document.querySelectorAll("[data-quick-range]").forEach((btn) => {
    const r = presetRangeFor(btn.dataset.quickRange, today);
    btn.classList.toggle("is-active", !!r && r[0] === rangeDraft.from && r[1] === rangeDraft.to);
  });

  const tp = parseIsoDate(today);
  const mv = maxRangeView(tp);
  const atMaxView = rangeDraft.viewY === mv.y && rangeDraft.viewM === mv.m;
  const prevBtn = $("rangePrevMonth");
  const nextBtn = $("rangeNextMonth");
  const todayBtn = $("rangeTodayBtn");
  if (nextBtn) nextBtn.disabled = !canGoNextMonth();
  if (todayBtn) todayBtn.disabled = atMaxView;
  if (prevBtn) prevBtn.disabled = false;

  if (render) renderRangeCalendar();
}

function dayClassState(iso, lo, hi, previewLo, previewHi) {
  const cls = { selected: false, inRange: false, rangeStart: false, rangeEnd: false, preview: false };
  if (iso === rangeDraft.from || iso === rangeDraft.to) {
    if (parseIsoDate(rangeDraft.from) && parseIsoDate(rangeDraft.to)) cls.selected = true;
    else if (iso === rangeDraft.from) cls.selected = true;
  }
  if (lo && hi && lo !== hi) {
    if (iso === lo) cls.rangeStart = true;
    else if (iso === hi) cls.rangeEnd = true;
    else if (iso > lo && iso < hi) cls.inRange = true;
  }
  if (previewLo && previewHi) {
    if (iso >= previewLo && iso <= previewHi) cls.preview = true;
  }
  return cls;
}

function renderRangeCalendar(anim = "") {
  const host = $("rangeCalendar");
  if (!host) return;
  const today = todayIsoInActiveZone();
  const [lo, hi] = draftLoHi();
  const firstDay = state.lang === "en" ? 0 : 1;
  const labels = weekdayLabels();
  let html = "";
  for (let offset = 0; offset < 2; offset++) {
    const { y, m } = addMonthParts(rangeDraft.viewY, rangeDraft.viewM, offset);
    // Second month entirely in the future -> show a single centered month
    if (offset === 1 && isoFromParts(y, m, 1) > today) continue;
    const dim = daysInMonth(y, m);
    const firstDow = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
    const blanks = (firstDow - firstDay + 7) % 7;
    const animCls = anim ? (offset === 0 ? ` is-anim-${anim}` : "") : "";
    html += `<section class="cal-month${offset === 1 ? " cal-month-second" : ""}${animCls}" aria-label="${esc(monthTitle(y, m))}">`;
    html += `<div class="cal-month-title">${esc(monthTitle(y, m))}</div>`;
    html += `<div class="cal-weekday-row" aria-hidden="true">${labels.map((l) => `<span>${esc(l)}</span>`).join("")}</div>`;
    html += `<div class="cal-grid">`;
    for (let b = 0; b < blanks; b++) html += `<span class="cal-day is-empty" aria-hidden="true"></span>`;
    for (let d = 1; d <= dim; d++) {
      const iso = isoFromParts(y, m, d);
      const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
      const future = iso > today;
      const st = dayClassState(iso, lo, hi, null, null);
      const cls = ["cal-day"];
      if (st.selected) cls.push("is-selected");
      if (st.inRange) cls.push("is-in-range");
      if (st.rangeStart) cls.push("is-range-start");
      if (st.rangeEnd) cls.push("is-range-end");
      if (iso === today) cls.push("is-today");
      if (dow === 0 || dow === 6) cls.push("is-weekend");
      html += `<button type="button" class="${cls.join(" ")}" data-iso="${iso}" aria-label="${esc(prettyDate(iso, { weekday: true }))}" aria-pressed="${st.selected}"${future ? " disabled" : ""}><span class="cal-day-num">${d}</span></button>`;
    }
    html += `</div></section>`;
  }
  const second = addMonthParts(rangeDraft.viewY, rangeDraft.viewM, 1);
  host.classList.toggle("is-single", isoFromParts(second.y, second.m, 1) > today);
  host.innerHTML = html;
}

/* Hover preview without re-rendering (keeps focus + pointer state intact). */
function updateDayPreview(previewTo) {
  const host = $("rangeCalendar");
  if (!host) return;
  const [lo, hi] = draftLoHi();
  let plo = null;
  let phi = null;
  if (previewTo && rangeDraft.picking === "to" && rangeDraft.from && previewTo <= todayIsoInActiveZone()) {
    plo = rangeDraft.from <= previewTo ? rangeDraft.from : previewTo;
    phi = rangeDraft.from <= previewTo ? previewTo : rangeDraft.from;
  }
  host.querySelectorAll(".cal-day[data-iso]").forEach((btn) => {
    const iso = btn.dataset.iso;
    const st = dayClassState(iso, lo, hi, plo && plo !== phi ? plo : null, plo && plo !== phi ? phi : null);
    btn.classList.toggle("is-preview", !!st.preview && !st.selected);
  });
  if (plo && phi) updateRangeSummary(plo, phi);
  else updateRangeSummary(lo, hi);
}

function setDraftRange(from, to, picking, { render = true } = {}) {
  rangeDraft.from = from || "";
  rangeDraft.to = to || "";
  rangeDraft.picking = picking || "from";
  ensureDraftVisible();
  syncDraftUI({ render });
}

function focusCalendarDay(iso) {
  const btn = document.querySelector(`#rangeCalendar .cal-day[data-iso="${iso}"]`);
  if (!btn) return false;
  btn.focus();
  return true;
}

function openCustomRangePopover() {
  const pop = $("customRangePopover");
  const btn = $("customRangeBtn");
  const fromEl = $("customRangeFrom");
  const toEl = $("customRangeTo");
  const errEl = $("customRangeError");
  if (!pop || !fromEl || !toEl) return;
  const today = todayIsoInActiveZone();
  let f = parseIsoDate(state.customFrom) ? state.customFrom : shiftIsoDate(today, -6);
  let tt = parseIsoDate(state.customTo) ? state.customTo : today;
  if (f > tt) [f, tt] = [tt, f];
  if (f > today) f = today;
  if (tt > today) tt = today;
  const fp = parseIsoDate(f);
  rangeDraft.from = f;
  rangeDraft.to = tt;
  rangeDraft.picking = "from";
  rangeDraft.viewY = fp.y;
  rangeDraft.viewM = fp.m;
  ensureDraftVisible();
  if (!isNarrowRange()) {
    // Pair would end in an all-future month — step back so it ends today
    const tp = parseIsoDate(today);
    if (rangeDraft.viewY === tp.y && rangeDraft.viewM === tp.m) {
      const mv = maxRangeView(tp);
      rangeDraft.viewY = mv.y;
      rangeDraft.viewM = mv.m;
    }
  }
  if (errEl) {
    errEl.hidden = true;
    errEl.textContent = "";
  }
  pop.hidden = false;
  btn?.setAttribute("aria-expanded", "true");
  syncDraftUI({ render: true });
  requestAnimationFrame(() => focusCalendarDay(rangeDraft.from) || fromEl.focus());
}

function closeCustomRangePopover() {
  const pop = $("customRangePopover");
  const btn = $("customRangeBtn");
  if (!pop) return;
  const hadFocusInside = pop.contains(document.activeElement);
  pop.hidden = true;
  btn?.setAttribute("aria-expanded", "false");
  if (hadFocusInside) btn?.focus();
}

function updateLangButton() {
  const btn = $("langBtn");
  if (!btn) return;
  btn.textContent = t("topbar.langBtn");
  btn.title = t("topbar.langTitle");
  btn.setAttribute("aria-label", btn.title);
}

function applyLanguage(lang, { persist = true, rerender = true } = {}) {
  state.lang = setLang(lang, { persist });
  applyStaticI18n(document);
  updateLangButton();
  applyTheme(state.theme, false);
  renderTimezoneOptions();
  updateHeaderAndNav();

  if (rerender) {
    renderActiveView();
    requestAnimationFrame(() => {
      syncNavIndicator(true);
      syncSegmentedThumbs(document, true);
    });
    const body = $("drawerBody");
    if (currentDrawer && body && !$("drawerOverlay")?.hidden) {
      if (currentDrawer.kind === "session") {
        const d = currentDrawer.detail;
        const subParts = [d.agent || d.source, d.project_path || (d.project && d.project !== "未记录" ? d.project : "")].filter(Boolean);
        showDrawer(d.label || d.id, subParts.join(" · "));
        renderSessionDrawerContent(body, d, buildContext());
      } else if (currentDrawer.kind === "call") {
        openCallDrawer(currentDrawer.row);
      }
    }
    if ($("sourcesOverlay") && !$("sourcesOverlay").hidden) {
      openSourcesModal();
    }
    if ($("cmdOverlay") && !$("cmdOverlay").hidden) {
      renderCmdList($("cmdInput")?.value || "");
    }
    if ($("customRangePopover") && !$("customRangePopover").hidden) {
      syncDraftUI({ render: true });
    }
  }
}

function switchLanguage() {
  const next = toggleLang();
  applyLanguage(next, { persist: true, rerender: true });
}

/* ----------------------------------------------------------- Loading & Toast */

function setLoadingDelta(delta) {
  activeLoadingCount = Math.max(0, activeLoadingCount + delta);
  const busy = activeLoadingCount > 0;
  const bar = $("loadingBar");
  if (bar) {
    bar.hidden = !busy;
    bar.classList.toggle("active", busy);
    bar.classList.toggle("is-loading", busy);
    bar.setAttribute("aria-busy", String(busy));
  }
  const refreshBtn = $("refreshBtn");
  if (refreshBtn) {
    refreshBtn.classList.toggle("is-loading", busy);
  }
}

function toast(message, type = "info") {
  const stack = $("toastStack");
  if (!stack || !message) return;
  const el = document.createElement("div");
  el.className = `toast toast-${type} is-${type}`;
  el.setAttribute("role", "status");
  el.textContent = message;
  el.onclick = () => el.remove();
  stack.appendChild(el);
  setTimeout(() => {
    el.classList.add("is-leaving");
    setTimeout(() => el.remove(), 220);
  }, 3200);
}

/* -------------------------------------------------------------- Context Obj */

function buildContext() {
  return {
    state,
    data: overviewData,
    callsData,
    callsLoading,
    todayIso: todayIsoInActiveZone(),
    actions,
  };
}

function activeFilterCount() {
  let n = 0;
  for (const k of FILTER_KINDS) {
    if (state.filters[k]) n += 1;
  }
  return n;
}

/* ------------------------------------------------------- Sliding Indicators */

function syncNavIndicator(immediate = false) {
  const nav = $("navMenu");
  const ind = $("navIndicator");
  if (!nav || !ind) return;
  const active = nav.querySelector(".nav-item.active");
  if (!active) {
    ind.style.opacity = "0";
    return;
  }
  const navRect = nav.getBoundingClientRect();
  const btnRect = active.getBoundingClientRect();
  const padX = 12;
  const w = Math.max(12, btnRect.width - padX * 2);
  const x = btnRect.left - navRect.left + padX;
  if (immediate) {
    ind.style.transition = "none";
    ind.style.width = `${w}px`;
    ind.style.transform = `translateX(${x}px)`;
    ind.style.opacity = "1";
    void ind.offsetWidth;
    ind.style.transition = "";
  } else {
    ind.style.width = `${w}px`;
    ind.style.transform = `translateX(${x}px)`;
    ind.style.opacity = "1";
  }
}

function syncSegmentedThumbs(scope = document, immediate = false) {
  scope.querySelectorAll(".segmented").forEach((seg) => {
    const active = seg.querySelector("button.active");
    if (!active) return;
    let thumb = seg.querySelector(":scope > .seg-thumb");
    const created = !thumb;
    if (!thumb) {
      thumb = document.createElement("span");
      thumb.className = "seg-thumb";
      thumb.setAttribute("aria-hidden", "true");
      seg.prepend(thumb);
      seg.classList.add("has-thumb");
    }
    const x = active.offsetLeft;
    const w = active.offsetWidth;
    if (w <= 0) return;
    if (created || immediate) {
      thumb.style.transition = "none";
      thumb.style.width = `${w}px`;
      thumb.style.transform = `translateX(${x}px)`;
      void thumb.offsetWidth;
      thumb.style.transition = "";
    } else {
      thumb.style.width = `${w}px`;
      thumb.style.transform = `translateX(${x}px)`;
    }
  });
}

/* ---------------------------------------------------------------- Rendering */

function updateHeaderAndNav() {
  const meta = VIEWS[state.view] || VIEWS.overview;
  const titleEl = $("viewTitle");
  if (titleEl) titleEl.textContent = t(meta.titleKey);

  const nav = $("navMenu");
  if (nav) {
    nav.querySelectorAll("[data-view]").forEach((btn) => {
      const active = btn.dataset.view === state.view;
      btn.classList.toggle("active", active);
      if (active) btn.setAttribute("aria-current", "page");
      else btn.removeAttribute("aria-current");
    });
  }

  const rangeTabs = $("rangeTabs");
  if (rangeTabs) {
    const customBtn = $("customRangeBtn");
    if (customBtn) {
      customBtn.textContent =
        state.range === "custom" && state.customFrom
          ? formatCustomRangeShort(state.customFrom, state.customTo)
          : t("range.custom");
      customBtn.title =
        state.range === "custom" && state.customFrom
          ? `${state.customFrom} – ${state.customTo || state.customFrom}`
          : t("range.customTitle");
    }
    rangeTabs.querySelectorAll("[data-range]").forEach((btn) => {
      const active = btn.dataset.range === state.range;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
    });
  }

  for (const v of VIEW_ORDER) {
    const pane = $(`view-${v}`);
    if (pane) pane.hidden = v !== state.view;
  }

  requestAnimationFrame(() => {
    syncNavIndicator();
    syncSegmentedThumbs(document);
  });
}

function updateSidebarMeta() {
  const data = overviewData;
  const badgeSessions = $("badgeSessions");
  const badgeModels = $("badgeModels");
  const badgeCalls = $("badgeCalls");

  if (data) {
    const sessCount = Number.isFinite(Number(data.sessions_total))
      ? Number(data.sessions_total)
      : (data.by_session || []).length;
    if (badgeSessions) badgeSessions.textContent = fmtInt(sessCount);
    if (badgeModels) badgeModels.textContent = fmtInt((data.by_model || []).length);
    if (badgeCalls) {
      const c = data.totals?.calls || 0;
      badgeCalls.textContent = c >= 10_000 ? fmtTokens(c) : fmtInt(c);
    }
  }

  // Minimalist Agent filter pills (dot + name only, zero clutter)
  const agentsHost = $("sidebarAgents");
  if (agentsHost) {
    const agents = data?.focus_options?.agents || [];
    if (!agents.length) {
      agentsHost.innerHTML = "";
    } else {
      const allActive = !state.filters.agent;
      const allBtn = `<button type="button" class="agent-pill${allActive ? " active" : ""}" data-agent-id="__all__">${esc(t("common.all"))}</button>`;
      const agentBtns = agents
        .map((a) => {
          const active = state.filters.agent === a.id;
          const color = colorForAgent(a.label || a.id);
          return `
            <button type="button" class="agent-pill${active ? " active" : ""}" data-agent-id="${esc(a.id)}" title="${esc(a.label)} · ${fmtTokens(a.tokens)} tokens · ${fmtCost(a.cost)}">
              <span class="dot" style="background:${color};"></span>
              <span>${esc(a.label || a.id)}</span>
            </button>
          `;
        })
        .join("");
      agentsHost.innerHTML = allBtn + agentBtns;
    }
  }

  // Sources status dot tooltip
  const sources = data?.sources || [];
  const okCount = sources.filter((s) => s.state === "ok").length;
  const totalCount = sources.length;
  const dot = $("sourcesSummaryDot");
  const sourcesBtn = $("sourcesBtn");
  if (dot) {
    dot.classList.remove("warn", "error");
    if (okCount === 0 && totalCount > 0) dot.classList.add("warn");
  }
  if (sourcesBtn) {
    sourcesBtn.title = totalCount
      ? t("topbar.sourcesOnline", { ok: okCount, total: totalCount })
      : t("topbar.sourcesTitle");
  }

  // Refresh button tooltip with last sync time
  const refreshBtn = $("refreshBtn");
  if (refreshBtn && data?.generated_at) {
    refreshBtn.title = t("topbar.refreshLast", { time: fmtClock(data.generated_at, state.timezone) });
  }

  // Updated timestamp
  const updated = $("updated");
  if (updated && data?.generated_at) {
    updated.textContent = fmtClock(data.generated_at, state.timezone);
  }
}

function updateFilterBar() {
  const bar = $("filterBar");
  const tagsHost = $("filterTags");
  const shareEl = $("filterShare");
  if (!bar || !tagsHost) return;

  // Hide bar when no extra filter beyond the Agent strip is active
  const extraKinds = FILTER_KINDS.filter((k) => k !== "agent" && state.filters[k]);
  if (extraKinds.length === 0) {
    bar.hidden = true;
    tagsHost.innerHTML = "";
    if (shareEl) shareEl.textContent = "";
    return;
  }
  bar.hidden = false;

  const serverFilters = Array.isArray(overviewData?.active_filters) ? overviewData.active_filters : [];
  const labelByKind = new Map();
  for (const f of serverFilters) {
    if (f && f.kind) labelByKind.set(f.kind, f.label || f.id);
  }

  const chips = [];
  for (const kind of FILTER_KINDS) {
    const val = state.filters[kind];
    if (!val) continue;
    const rawDisplay = labelByKind.get(kind) || val;
    const display = kind === "project" ? projectDisplay(rawDisplay, val) : rawDisplay;
    const kindLbl = filterLabel(kind);
    let dotHtml = "";
    if (kind === "agent") {
      dotHtml = `<span class="dot" style="background:${colorForAgent(display)};"></span>`;
    } else if (kind === "model") {
      dotHtml = `<span class="dot" style="background:${colorForModel(val)};"></span>`;
    } else if (kind === "fingerprint") {
      dotHtml = `<span class="dot" style="background:var(--accent, #6366f1);"></span>`;
    } else if (kind === "subscription") {
      dotHtml = `<span class="dot" style="background:${colorForSub(val)};"></span>`;
    }
    chips.push(`
      <span class="filter-chip">
        ${dotHtml}
        <span class="filter-chip-kind">${esc(kindLbl)}</span>
        <span class="filter-chip-val" title="${esc(display)}">${esc(display)}</span>
        <button type="button" class="filter-chip-x" data-remove-filter="${esc(kind)}" aria-label="${esc(t("filter.removeAria", { kind: kindLbl }))}" title="${esc(t("filter.removeTitle"))}">×</button>
      </span>
    `);
  }
  tagsHost.innerHTML = chips.join("");

  if (shareEl) {
    const rt = overviewData?.range_totals;
    const tData = overviewData?.totals;
    if (rt && tData) {
      const tokShare = rt.tokens > 0 ? tData.tokens / rt.tokens : 0;
      const costShare = rt.cost > 0 ? tData.cost / rt.cost : 0;
      shareEl.textContent = t("filter.share", {
        tokShare: fmtPct(tokShare),
        costShare: fmtPct(costShare),
        calls: fmtInt(tData.calls),
        totalCalls: fmtInt(rt.calls),
      });
    } else {
      shareEl.textContent = "";
    }
  }
}

function renderActiveView() {
  hideTooltip();
  updateHeaderAndNav();
  updateSidebarMeta();
  updateFilterBar();

  const pane = $(`view-${state.view}`);
  const def = VIEWS[state.view];
  if (pane && def && typeof def.render === "function") {
    def.render(pane, buildContext());
  }
  requestAnimationFrame(() => {
    syncNavIndicator();
    syncSegmentedThumbs(document);
  });
}

if (typeof window !== "undefined") {
  window.addEventListener("resize", () => {
    syncNavIndicator(true);
    syncSegmentedThumbs(document, true);
  });
}

/* ------------------------------------------------------------- Data Fetching */

function buildFilterParams() {
  const params = { range: state.range };
  if (state.range === "custom" && state.customFrom) {
    params.from = state.customFrom;
    if (state.customTo) params.to = state.customTo;
  }
  for (const kind of FILTER_KINDS) {
    if (state.filters[kind]) params[kind] = state.filters[kind];
  }
  if (state.filters.session && state.filters.session_source) {
    params.session_source = state.filters.session_source;
  }
  return params;
}

async function loadOverview({ force = false, silent = false } = {}) {
  if (overviewAbort) overviewAbort.abort();
  const controller = new AbortController();
  overviewAbort = controller;

  if (!silent) setLoadingDelta(1);
  try {
    const payload = await fetchOverview(buildFilterParams(), { force, signal: controller.signal });
    if (controller.signal.aborted) return;
    overviewData = payload;
    if (payload?.timezone) {
      state.timezone = payload.timezone.id || state.timezone;
      const fallback = getLang() === "en" ? (payload.timezone.label_en || payload.timezone.label) : payload.timezone.label;
      state.timezoneLabel = tzLabel(state.timezone, fallback || state.timezoneLabel);
    }
    renderActiveView();
    if (force) toast(t("toast.synced"), "good");
  } catch (err) {
    if (err?.name === "AbortError") return;
    console.error("Failed to fetch overview:", err);
    toast(t("toast.overviewFailed", { err: err?.message || t("common.networkError") }), "warn");
  } finally {
    if (!silent) setLoadingDelta(-1);
  }
}

async function loadCalls({ silent = false } = {}) {
  if (callsAbort) callsAbort.abort();
  const controller = new AbortController();
  callsAbort = controller;

  const ui = state.ui;
  const callsLimit = [50, 100, 200].includes(Number(ui.callsLimit)) ? Number(ui.callsLimit) : CALLS_PAGE_SIZE;
  const params = {
    ...buildFilterParams(),
    sort: ui.callsSort || "time",
    dir: ui.callsDir || "desc",
    limit: callsLimit,
    offset: Math.max(0, Number(ui.callsPage) || 0) * callsLimit,
  };
  if (ui.callsQuery && ui.callsQuery.trim()) {
    params.q = ui.callsQuery.trim();
  }
  if (ui.callsSource && ui.callsSource !== "all" && !params.source && !params.agent) {
    params.source = ui.callsSource;
  }
  if (ui.callsKind && ui.callsKind !== "all") {
    params.kind = ui.callsKind;
  }
  if (ui.callsUnpriced) {
    params.unpriced = 1;
  }

  if (!silent) {
    callsLoading = true;
    setLoadingDelta(1);
    if (state.view === "calls") {
      const host = $("view-calls")?.querySelector('[data-role="calls-table-host"]');
      if (host && callsData) host.classList.add("is-fetching");
    }
  }
  try {
    const payload = await fetchCalls(params, { signal: controller.signal });
    if (controller.signal.aborted) return;
    callsData = payload;
    callsLoading = false;
    if (state.view === "calls") {
      const pane = $("view-calls");
      renderCalls(pane, buildContext());
      requestAnimationFrame(() => {
        if (pane) syncSegmentedThumbs(pane);
      });
    }
  } catch (err) {
    if (err?.name === "AbortError") return;
    console.error("Failed to fetch calls:", err);
    toast(t("toast.callsFailed", { err: err?.message || t("common.networkError") }), "warn");
  } finally {
    if (callsAbort === controller) {
      callsLoading = false;
      const host = $("view-calls")?.querySelector('[data-role="calls-table-host"]');
      if (host) host.classList.remove("is-fetching");
    }
    if (!silent) setLoadingDelta(-1);
  }
}

async function loadTimezoneConfig() {
  try {
    const cfg = await fetchConfig();
    if (!cfg) return;
    state.timezone = cfg.timezone || "system";
    const fallback = getLang() === "en" ? (cfg.label_en || cfg.label) : cfg.label;
    state.timezoneLabel = tzLabel(state.timezone, fallback || state.timezone);
    if (Array.isArray(cfg.all_zones)) {
      allIanaZones = cfg.all_zones;
    }
    if (Array.isArray(cfg.zones)) {
      availableZones = cfg.zones;
      renderTimezoneOptions();
    }
    updateHeaderAndNav();
  } catch (err) {
    console.warn("Could not load config:", err);
  }
}

/* ----------------------------------------------------- Slide-Over Inspector */

function showDrawer(title, subtitle) {
  const overlay = $("drawerOverlay");
  const titleEl = $("drawerTitle");
  const subEl = $("drawerSubtitle");
  if (titleEl) titleEl.textContent = title || t("common.details");
  if (subEl) subEl.textContent = subtitle || "";
  if (overlay) {
    overlay.hidden = false;
    overlay.classList.add("open", "is-open");
  }
}

function closeDrawer() {
  if (sessionAbort) {
    sessionAbort.abort();
    sessionAbort = null;
  }
  currentDrawer = null;
  hideTooltip();
  const overlay = $("drawerOverlay");
  if (overlay) {
    overlay.classList.remove("open", "is-open");
    overlay.hidden = true;
  }
}

async function openSessionDrawer(source, sessionId) {
  if (!sessionId) return;
  if (sessionAbort) sessionAbort.abort();
  const controller = new AbortController();
  sessionAbort = controller;

  const known = overviewData?.by_session?.find(
    (s) => s.id === sessionId && (!source || s.source === source)
  );
  showDrawer(
    known?.label || sessionId,
    t("sessDrawer.loadingSub", { agent: known?.agent || source || t("filter.kind.session") })
  );

  const body = $("drawerBody");
  if (body) {
    body.innerHTML = `<div class="empty-state">${esc(t("sessDrawer.loadingBody"))}</div>`;
  }

  setLoadingDelta(1);
  try {
    const detail = await fetchSession(source || "", sessionId, { signal: controller.signal });
    if (controller.signal.aborted) return;
    currentDrawer = { kind: "session", detail };
    const projPart = detail.project_path || (detail.project && detail.project !== "未记录" ? detail.project : "");
    const subParts = [detail.agent || detail.source, projPart].filter(Boolean);
    showDrawer(detail.label || detail.id, subParts.join(" · "));
    if (body) {
      renderSessionDrawerContent(body, detail, buildContext());
    }
  } catch (err) {
    if (err?.name === "AbortError") return;
    console.error("Failed to fetch session detail:", err);
    if (body) {
      body.innerHTML = `<div class="empty-state">${esc(t("sessDrawer.loadFailed", { err: err?.message || t("common.unknownError") }))}</div>`;
    }
  } finally {
    setLoadingDelta(-1);
  }
}

function openCallDrawer(row) {
  if (!row) return;
  if (sessionAbort) {
    sessionAbort.abort();
    sessionAbort = null;
  }
  currentDrawer = { kind: "call", row };
  const mLabel = row.model_label || row.model || t("common.unknownModel");
  const subtitle = [
    row.agent || row.source,
    row.time ? fmtClock(row.time, state.timezone) : "",
    row.session || row.session_id,
  ]
    .filter(Boolean)
    .join(" · ");
  showDrawer(t("callDrawer.title", { model: mLabel }), subtitle);
  const body = $("drawerBody");
  if (body) {
    renderCallDrawerContent(body, row, buildContext());
  }
}

/* ----------------------------------------------------- Pricing Editor Modal */

function openPriceModal(modelObj) {
  const overlay = $("priceOverlay");
  if (!overlay || !modelObj) return;

  const modelId = typeof modelObj === "string" ? modelObj : modelObj.id || modelObj.model || "";
  if (!modelId) return;
  activePriceModelId = modelId;

  const pricingSnap = overviewData?.pricing?.models?.[modelId] || null;
  const rates = modelObj.rates || pricingSnap || null;
  const label = modelObj.label || pricingSnap?.label || modelId;

  const modelIdEl = $("priceModelId");
  if (modelIdEl) {
    if ("value" in modelIdEl) modelIdEl.value = modelId;
    else modelIdEl.textContent = modelId;
  }
  const labelEl = $("priceLabel");
  if (labelEl) labelEl.value = label;

  const inputEl = $("priceInput");
  const outputEl = $("priceOutput");
  const crEl = $("priceCacheRead");
  const cwEl = $("priceCacheWrite");
  const cw1hEl = $("priceCacheWrite1h");
  const assumedEl = $("priceAssumed");
  const errEl = $("priceError");

  if (inputEl) inputEl.value = rates?.input != null ? rates.input : 1.0;
  if (outputEl) outputEl.value = rates?.output != null ? rates.output : 5.0;
  if (crEl) crEl.value = rates?.cache_read != null ? rates.cache_read : 0.1;
  if (cwEl) cwEl.value = rates?.cache_write != null ? rates.cache_write : 0;
  if (cw1hEl) cw1hEl.value = rates?.cache_write_1h != null ? rates.cache_write_1h : 0;
  if (assumedEl) assumedEl.checked = Boolean(rates?.assumed);
  if (errEl) {
    errEl.textContent = "";
    errEl.hidden = true;
  }

  overlay.hidden = false;
  overlay.classList.add("open", "is-open");
  if (inputEl) setTimeout(() => inputEl.focus(), 20);
}

function closePriceModal() {
  const overlay = $("priceOverlay");
  if (overlay) {
    overlay.classList.remove("open", "is-open");
    overlay.hidden = true;
  }
}

async function handlePriceSubmit(e) {
  e.preventDefault();
  const errEl = $("priceError");
  const showErr = (msg) => {
    if (errEl) {
      errEl.textContent = msg;
      errEl.hidden = false;
    } else {
      toast(msg, "warn");
    }
  };

  const modelIdEl = $("priceModelId");
  const modelId = (
    modelIdEl && "value" in modelIdEl ? modelIdEl.value : activePriceModelId
  ).trim();
  const label = ($("priceLabel")?.value || "").trim() || modelId;

  const parseRate = (id, name) => {
    const raw = $(id)?.value;
    const val = raw === "" || raw == null ? 0 : Number(raw);
    if (!Number.isFinite(val) || val < 0) {
      throw new Error(t("priceModal.errNonNeg", { name }));
    }
    return val;
  };

  if (!modelId) {
    showErr(t("priceModal.errModelEmpty"));
    return;
  }

  let payload;
  try {
    payload = {
      model: modelId,
      label,
      input: parseRate("priceInput", t("priceModal.rateInput")),
      output: parseRate("priceOutput", t("priceModal.rateOutput")),
      cache_read: parseRate("priceCacheRead", t("priceModal.rateCacheRead")),
      cache_write: parseRate("priceCacheWrite", t("priceModal.rateCacheWrite")),
      cache_write_1h: parseRate("priceCacheWrite1h", t("priceModal.rateCacheWrite1h")),
      assumed: Boolean($("priceAssumed")?.checked),
    };
  } catch (valErr) {
    showErr(valErr.message);
    return;
  }

  if (errEl) {
    errEl.textContent = "";
    errEl.hidden = true;
  }

  setLoadingDelta(1);
  try {
    await saveModelPrice(payload);
    closePriceModal();
    toast(t("priceModal.saved", { label }), "good");
    await loadOverview({ force: false });
    if (state.view === "calls") {
      await loadCalls();
    }
  } catch (err) {
    showErr(err?.message || t("priceModal.saveFailed"));
  } finally {
    setLoadingDelta(-1);
  }
}

/* ------------------------------------------------- Sources Diagnostics Modal */

function openSourcesModal() {
  const overlay = $("sourcesOverlay");
  const listEl = $("sourcesList");
  if (!overlay || !listEl) return;

  const lang = getLang();
  const stateRank = { ok: 0, empty: 1, none: 2 };
  const sources = [...(overviewData?.sources || [])].sort(
    (a, b) => (stateRank[a.state] ?? 9) - (stateRank[b.state] ?? 9)
  );
  if (!sources.length) {
    listEl.innerHTML = `<div class="empty-state">${esc(t("sourcesModal.empty"))}</div>`;
  } else {
    const renderSourceCard = (s) => {
      const badgeClass =
        s.state === "ok"
          ? "badge-good"
          : s.state === "empty"
          ? "badge-warn"
          : "badge-muted";
      const badgeText =
        s.state === "ok"
          ? t("sourcesModal.stateOk")
          : s.state === "empty"
          ? t("sourcesModal.stateEmpty")
          : t("sourcesModal.stateNone");
      const dotColor =
        s.state === "ok"
          ? "var(--good, #10b981)"
          : s.state === "empty"
          ? "var(--warn, #f59e0b)"
          : "var(--muted, #94a3b8)";
      const detailText = lang === "en" ? (s.detail_en || s.detail || "") : (s.detail || "");
      return `
        <div class="source-item">
          <div class="source-item-main">
            <div class="source-item-head">
              <span class="dot" style="background:${dotColor};"></span>
              <span>${esc(s.label || s.id)}</span>
              <span class="badge ${badgeClass}">${esc(badgeText)}</span>
            </div>
            <div class="source-item-path">${esc(detailText)}</div>
          </div>
          ${
            s.state === "ok"
              ? `<div class="source-item-meta"><button type="button" class="btn btn-ghost btn-sm" data-filter-source="${esc(s.id)}">${esc(t("common.filter"))}</button></div>`
              : ""
          }
        </div>
      `;
    };
    const detected = sources.filter((s) => s.state !== "none");
    const undetected = sources.filter((s) => s.state === "none");
    const moreHtml = undetected.length
      ? `<details class="sources-more"${detected.length === 0 ? " open" : ""}>
           <summary class="sources-more-summary">${esc(t("sourcesModal.moreUndetected", { n: undetected.length }))}</summary>
           <div class="sources-more-list">${undetected.map(renderSourceCard).join("")}</div>
         </details>`
      : "";
    listEl.innerHTML =
      detected.map(renderSourceCard).join("") +
      moreHtml +
      `<div class="panel-sub" style="margin-top:10px;padding:10px 12px;border-radius:8px;background:rgba(148,163,184,0.08);line-height:1.6;">
        <div>${t("sourcesModal.note1")}</div>
        <div>${t("sourcesModal.note2")}</div>
        <div>${t("sourcesModal.note3")}</div>
      </div>`;
  }

  overlay.hidden = false;
  overlay.classList.add("open", "is-open");
}

function closeSourcesModal() {
  const overlay = $("sourcesOverlay");
  if (overlay) {
    overlay.classList.remove("open", "is-open");
    overlay.hidden = true;
  }
}

/* ----------------------------------------------------------- Command Palette */

function fuzzyScore(text, query) {
  if (!query) return 1;
  const hay = text.toLowerCase();
  const q = query.toLowerCase().trim();
  if (!q) return 1;
  const idx = hay.indexOf(q);
  if (idx === 0) return 100;
  if (idx > 0) return 80 - Math.min(idx, 40);
  // Subsequence fallback
  let qi = 0;
  let score = 0;
  for (let i = 0; i < hay.length && qi < q.length; i++) {
    if (hay[i] === q[qi]) {
      qi++;
      score += 2;
    }
  }
  return qi === q.length ? score : 0;
}

function buildCommandCatalog() {
  const items = [];

  // 1. Views
  VIEW_ORDER.forEach((v, idx) => {
    const def = VIEWS[v];
    const title = t(def.titleKey);
    const sub = t(def.subKey);
    items.push({
      group: t("cmd.group.views"),
      title,
      meta: `Alt+${idx + 1}`,
      search: `${title} ${v} ${sub}`,
      run: () => actions.setView(v),
    });
  });

  // 2. Time Ranges
  RANGES.forEach((r, idx) => {
    const lbl = t(r.labelKey);
    items.push({
      group: t("cmd.group.ranges"),
      title: t("cmd.switchRange", { label: lbl }),
      meta: t("cmd.shortcut", { key: idx + 1 }),
      search: `time range 时间 范围 ${lbl} ${r.id}`,
      run: () => actions.setRange(r.id),
    });
  });
  items.push({
    group: t("cmd.group.ranges"),
    title: t("cmd.customRange"),
    meta: t("cmd.shortcut", { key: 6 }),
    search: "time range custom date calendar 自定义 时间 范围 日期",
    run: () => openCustomRangePopover(),
  });

  // 3. Agents
  for (const a of overviewData?.focus_options?.agents || []) {
    items.push({
      group: t("cmd.group.agents"),
      title: a.label || a.id,
      dot: colorForAgent(a.label || a.id),
      meta: `${fmtCost(a.cost)} · ${fmtTokens(a.tokens)}`,
      search: `agent ${a.label} ${a.id} ${a.source}`,
      run: () => actions.setFilter("agent", a.id),
    });
  }

  // 4. Models
  for (const m of overviewData?.focus_options?.models || []) {
    items.push({
      group: t("cmd.group.models"),
      title: m.label || m.id,
      dot: colorForModel(m.id),
      meta: `${fmtCost(m.cost)} · ${t("common.callsUnit", { n: fmtInt(m.calls) })}`,
      search: `model 模型 ${m.label} ${m.id} ${m.provider}`,
      run: () => actions.setFilter("model", m.id),
    });
  }

  // 4b. Model Fingerprints (top 30 distinct, variants prioritized)
  const seenFp = new Set();
  const fpList = [...(overviewData?.by_fingerprint || [])].sort(
    (a, b) => Number(Boolean(b.is_variant)) - Number(Boolean(a.is_variant)) || Number(b.calls || 0) - Number(a.calls || 0)
  );
  for (const fp of fpList) {
    if (!fp.fingerprint || seenFp.has(fp.fingerprint)) continue;
    seenFp.add(fp.fingerprint);
    if (seenFp.size > 30) break;
    items.push({
      group: t("cmd.group.fingerprints"),
      title: fp.fingerprint,
      dot: fp.is_variant ? "#8b74f9" : colorForModel(fp.model),
      meta: `${fp.is_variant ? t("models.fpVariantBadge") + " · " : ""}${t("common.callsUnit", { n: fmtInt(fp.calls) })}`,
      search: `fingerprint 指纹 灰度 variant ${fp.fingerprint} ${fp.raw_model} ${fp.model} ${fp.model_label} ${fp.agent}`,
      run: () => actions.setFilter("fingerprint", fp.fingerprint),
    });
  }

  // 5. Subscriptions
  for (const sub of overviewData?.focus_options?.subscriptions || []) {
    items.push({
      group: t("cmd.group.subs"),
      title: sub.label || sub.id,
      dot: colorForSub(sub.id),
      meta: `${fmtCost(sub.cost)} · ${fmtTokens(sub.tokens)}`,
      search: `subscription plan 订阅 ${sub.label} ${sub.id} ${sub.vendor} ${sub.plan}`,
      run: () => actions.setFilter("subscription", sub.id),
    });
  }

  // 6. Projects (top 20)
  for (const p of (overviewData?.by_project || []).slice(0, 20)) {
    const pTitle = projectDisplay(p.label || p.id, p.id);
    items.push({
      group: t("cmd.group.projects"),
      title: pTitle,
      meta: `${t("common.sessionsShort", { n: fmtInt(p.sessions) })} · ${fmtCost(p.cost)}`,
      search: `project 项目 ${pTitle} ${p.project_path} ${p.id}`,
      run: () => actions.setFilter("project", p.id),
    });
  }

  // 7. Top Sessions (top 30 — opens drawer!)
  for (const s of (overviewData?.by_session || []).slice(0, 30)) {
    items.push({
      group: t("cmd.group.sessions"),
      title: s.label || s.id,
      dot: colorForAgent(s.agent || s.source || ""),
      meta: `${s.agent || s.source} · ${fmtCost(s.cost)}`,
      search: `session 会话 轨迹 ${s.label} ${s.project} ${s.agent} ${s.id} ${(s.models || []).join(" ")}`,
      run: () => actions.openSessionDrawer(s.source || "", s.id),
    });
  }

  // 8. Quick Actions
  items.push(
    {
      group: t("cmd.group.actions"),
      title: t("cmd.customTz"),
      meta: state.timezoneLabel || state.timezone,
      search: "timezone tz iana utc offset 时区 自定义",
      run: () => openTimezoneModal(),
    },
    {
      group: t("cmd.group.actions"),
      title: t("cmd.switchLang"),
      meta: getLang() === "zh" ? "EN" : "中",
      search: "language lang english chinese 英文 中文 语言 i18n",
      run: () => switchLanguage(),
    },
    {
      group: t("cmd.group.actions"),
      title: state.theme === "dark" ? t("topbar.themeToLight") : t("topbar.themeToDark"),
      meta: "Theme",
      search: "theme 主题 深色 浅色 dark light",
      run: () => toggleTheme(),
    },
    {
      group: t("cmd.group.actions"),
      title: t("cmd.syncNow"),
      meta: t("cmd.shortcut", { key: "R" }),
      search: "refresh sync 同步 刷新 日志",
      run: () => actions.refresh(true),
    },
    {
      group: t("cmd.group.actions"),
      title: t("cmd.resetFilters"),
      meta: "Esc",
      search: "clear reset 清空 重置 筛选 filter",
      run: () => actions.clearFilters(),
    },
    {
      group: t("cmd.group.actions"),
      title: t("cmd.viewSources"),
      meta: "Sources",
      search: "sources 数据源 诊断 状态 健康",
      run: () => actions.openSourcesModal(),
    }
  );

  return items;
}

function renderCmdList(query) {
  const listEl = $("cmdList");
  if (!listEl) return;

  const catalog = buildCommandCatalog();
  const q = (query || "").trim();
  const scored = [];
  for (const item of catalog) {
    const score = fuzzyScore(item.search, q);
    if (score > 0) scored.push({ item, score });
  }
  if (q) {
    scored.sort((a, b) => b.score - a.score);
  }
  cmdItems = scored.slice(0, 40).map((x) => x.item);
  cmdSelectedIndex = 0;

  if (!cmdItems.length) {
    listEl.innerHTML = `<div class="empty-state" style="padding:24px;">${esc(t("cmd.empty"))}</div>`;
    return;
  }

  let html = "";
  let lastGroup = null;
  cmdItems.forEach((item, idx) => {
    if (!q && item.group !== lastGroup) {
      lastGroup = item.group;
      html += `<div class="cmd-group">${esc(item.group)}</div>`;
    }
    html += `
      <button type="button" class="cmd-item${idx === 0 ? " active" : ""}" data-cmd-idx="${idx}" role="option" aria-selected="${idx === 0 ? "true" : "false"}">
        <span class="cmd-item-main">
          ${item.dot ? `<span class="dot" style="background:${item.dot};"></span>` : ""}
          <span class="cmd-item-title">${esc(item.title)}</span>
          ${q ? `<span class="badge badge-muted">${esc(item.group)}</span>` : ""}
        </span>
        <span class="cmd-item-meta">${esc(item.meta || "")}</span>
      </button>
    `;
  });
  listEl.innerHTML = html;
}

function updateCmdSelection(nextIdx) {
  if (!cmdItems.length) return;
  cmdSelectedIndex = (nextIdx + cmdItems.length) % cmdItems.length;
  const listEl = $("cmdList");
  if (!listEl) return;
  const buttons = listEl.querySelectorAll("[data-cmd-idx]");
  buttons.forEach((btn) => {
    const active = Number(btn.dataset.cmdIdx) === cmdSelectedIndex;
    btn.classList.toggle("active", active);
    btn.classList.toggle("is-selected", active);
    if (active) btn.scrollIntoView({ block: "nearest" });
  });
}

function openCmdPalette() {
  const overlay = $("cmdOverlay");
  const input = $("cmdInput");
  if (!overlay || !input) return;
  overlay.hidden = false;
  overlay.classList.add("open", "is-open");
  input.value = "";
  renderCmdList("");
  setTimeout(() => input.focus(), 10);
}

function closeCmdPalette() {
  const overlay = $("cmdOverlay");
  if (overlay) {
    overlay.classList.remove("open", "is-open");
    overlay.hidden = true;
  }
}

function executeCmdItem(idx) {
  const item = cmdItems[idx];
  if (!item) return;
  closeCmdPalette();
  item.run();
}

/* ------------------------------------------------------------------ Actions */

function toggleTheme() {
  applyTheme(state.theme === "dark" ? "light" : "dark", true);
  renderActiveView();
  // Re-render open drawer so SVG timeline adapts to new theme colors
  const body = $("drawerBody");
  if (currentDrawer && body && !$("drawerOverlay")?.hidden) {
    if (currentDrawer.kind === "session") {
      renderSessionDrawerContent(body, currentDrawer.detail, buildContext());
    } else if (currentDrawer.kind === "call") {
      renderCallDrawerContent(body, currentDrawer.row, buildContext());
    }
  }
}

function closeMobileSidebar() {
  const shell = $("appShell");
  const sidebar = $("sidebar");
  if (shell) shell.classList.remove("sidebar-open");
  if (sidebar) sidebar.classList.remove("open", "is-open");
}

const actions = {
  setView(viewName) {
    if (!VIEWS[viewName]) return;
    closeMobileSidebar();
    const changed = state.view !== viewName;
    state.view = viewName;
    writeStateToHash(false);
    renderActiveView();
    if (viewName === "calls" && (changed || !callsData)) {
      loadCalls();
    }
  },

  setRange(rangeId) {
    if (rangeId === "custom") {
      const pop = $("customRangePopover");
      if (pop && !pop.hidden) closeCustomRangePopover();
      else openCustomRangePopover();
      return;
    }
    if (!RANGE_IDS.has(rangeId)) return;
    closeCustomRangePopover();
    if (state.range === rangeId) return;
    state.range = rangeId;
    state.ui.callsPage = 0;
    if (state.view !== "calls") callsData = null;
    writeStateToHash(false);
    updateHeaderAndNav();
    if (state.view === "calls") {
      callsLoading = true;
      renderCalls($("view-calls"), buildContext());
    }
    loadOverview({ force: false });
    if (state.view === "calls") {
      loadCalls();
    }
  },

  setCustomRange(fromStr, toStr) {
    const f = (fromStr || "").trim();
    const tt = (toStr || f).trim();
    if (!ISO_DATE_RE.test(f) || !ISO_DATE_RE.test(tt) || f > tt) return false;
    state.range = "custom";
    state.customFrom = f;
    state.customTo = tt;
    state.ui.callsPage = 0;
    if (state.view !== "calls") callsData = null;
    closeCustomRangePopover();
    writeStateToHash(false);
    updateHeaderAndNav();
    if (state.view === "calls") {
      callsLoading = true;
      renderCalls($("view-calls"), buildContext());
    }
    loadOverview({ force: false });
    if (state.view === "calls") {
      loadCalls();
    }
    return true;
  },

  selectDay(isoDate) {
    const d = (isoDate || "").trim();
    if (!parseIsoDate(d)) return false;
    const today = todayIsoInActiveZone();
    const clamped = d > today ? today : d;
    if (clamped === today) {
      if (state.range === "today") return true;
      actions.setRange("today");
      return true;
    }
    if (state.range === "custom" && state.customFrom === clamped && state.customTo === clamped) {
      return true;
    }
    return actions.setCustomRange(clamped, clamped);
  },

  stepDay(delta) {
    const step = Number(delta);
    if (!step) return false;
    const today = todayIsoInActiveZone();
    let anchor = today;
    if (state.range === "custom" && parseIsoDate(state.customFrom)) {
      anchor = parseIsoDate(state.customTo) ? state.customTo : state.customFrom;
    } else if (state.range === "all" && callsData?.totals?.last) {
      const lastIso = fmtClockFull(callsData.totals.last, state.timezone).slice(0, 10);
      if (parseIsoDate(lastIso)) anchor = lastIso;
    }
    const target = shiftIsoDate(anchor, step);
    if (target > today) return false;
    return actions.selectDay(target);
  },

  setFilter(kind, value, extra = null) {
    if (!FILTER_KINDS.includes(kind)) return;
    const normalized = value === "" || value == null || value === "all" ? null : String(value);
    if (kind === "session") {
      const nextSource = normalized && extra?.source ? String(extra.source) : null;
      const isSame =
        state.filters.session === normalized &&
        (state.filters.session_source || null) === nextSource;
      if (!extra?.forceOn && isSame) {
        state.filters.session = null;
        state.filters.session_source = null;
      } else {
        state.filters.session = normalized;
        state.filters.session_source = normalized ? nextSource : null;
      }
    } else {
      state.filters[kind] = !extra?.forceOn && state.filters[kind] === normalized ? null : normalized;
    }
    state.ui.callsPage = 0;
    callsData = null;
    writeStateToHash(false);
    updateHeaderAndNav();
    updateFilterBar();
    updateSidebarMeta();
    loadOverview({ force: false });
    if (state.view === "calls") {
      loadCalls();
    }
  },

  clearFilters() {
    if (activeFilterCount() === 0) return;
    state.filters = defaultFilters();
    state.ui.callsPage = 0;
    callsData = null;
    writeStateToHash(false);
    updateHeaderAndNav();
    updateFilterBar();
    updateSidebarMeta();
    loadOverview({ force: false });
    if (state.view === "calls") {
      loadCalls();
    }
  },

  updateUI(patch, { rerender = true } = {}) {
    if (patch && typeof patch === "object") {
      Object.assign(state.ui, patch);
    }
    if (rerender) {
      renderActiveView();
    }
  },

  openSessionDrawer,
  openCallDrawer,
  openPriceModal,
  openSourcesModal,

  async refresh(force = false) {
    await loadOverview({ force });
    if (state.view === "calls") {
      await loadCalls();
    }
  },

  reloadCalls() {
    return loadCalls();
  },

  toast,
};

/* ----------------------------------------------------------- Event Bindings */

function isTypingTarget(el) {
  if (!el) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
}

function focusCurrentSearchInput() {
  const pane = $(`view-${state.view}`);
  const inp = pane?.querySelector('input[type="search"], input.search-input');
  if (inp) {
    inp.focus();
    inp.select();
    return true;
  }
  return false;
}

function bindGlobalEvents() {
  // Brand home
  $("brandHome")?.addEventListener("click", () => {
    state.filters = defaultFilters();
    state.ui.callsPage = 0;
    callsData = null;
    state.view = "overview";
    writeStateToHash(false);
    closeMobileSidebar();
    renderActiveView();
    loadOverview({ force: false });
  });

  // Sidebar collapse toggle
  $("sidebarToggle")?.addEventListener("click", () => {
    state.sidebarCollapsed = !state.sidebarCollapsed;
    $("appShell")?.classList.toggle("sidebar-collapsed", state.sidebarCollapsed);
    try {
      localStorage.setItem(LS_SIDEBAR, state.sidebarCollapsed ? "1" : "0");
    } catch {
      /* ignore */
    }
  });

  // Mobile menu button + backdrop click-outside close
  $("mobileMenuBtn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    const shell = $("appShell");
    const sidebar = $("sidebar");
    if (shell) shell.classList.toggle("sidebar-open");
    if (sidebar) sidebar.classList.toggle("open");
  });

  document.addEventListener("click", (e) => {
    const shell = $("appShell");
    if (!shell || !shell.classList.contains("sidebar-open")) return;
    const sidebar = $("sidebar");
    const menuBtn = $("mobileMenuBtn");
    if (sidebar && !sidebar.contains(e.target) && (!menuBtn || !menuBtn.contains(e.target))) {
      closeMobileSidebar();
    }
  });

  // Nav menu clicks
  $("navMenu")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-view]");
    if (btn && btn.dataset.view) {
      actions.setView(btn.dataset.view);
    }
  });

  // Quick agent filter pill clicks ("__all__" clears agent filter)
  $("sidebarAgents")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-agent-id]");
    if (btn && btn.dataset.agentId) {
      const id = btn.dataset.agentId;
      if (id === "__all__") {
        if (state.filters.agent) actions.setFilter("agent", null);
      } else {
        actions.setFilter("agent", id);
      }
      closeMobileSidebar();
    }
  });

  // Sources modal trigger
  $("sourcesBtn")?.addEventListener("click", () => openSourcesModal());

  // Range tabs
  $("rangeTabs")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-range]");
    if (btn && btn.dataset.range) {
      actions.setRange(btn.dataset.range);
    }
  });

  // Custom range popover — calendar-first picking, presets fill the draft,
  // Apply commits. Native date fields remain editable and stay in sync.
  $("customRangeCancel")?.addEventListener("click", () => closeCustomRangePopover());
  $("customRangeClose")?.addEventListener("click", () => closeCustomRangePopover());
  $("customRangePopover")?.addEventListener("click", (e) => {
    const quick = e.target.closest("[data-quick-range]");
    if (!quick) return;
    const r = presetRangeFor(quick.dataset.quickRange, todayIsoInActiveZone());
    if (r) setDraftRange(r[0], r[1], "from");
  });
  $("rangeCalendar")?.addEventListener("click", (e) => {
    const day = e.target.closest(".cal-day[data-iso]");
    if (!day || day.disabled) return;
    // Picking re-renders the calendar, detaching this node mid-dispatch —
    // keep the click from reaching outside-click handlers that would
    // wrongly conclude it landed outside the popover.
    e.stopPropagation();
    const iso = day.dataset.iso;
    if (rangeDraft.picking === "to" && parseIsoDate(rangeDraft.from)) {
      const lo = rangeDraft.from <= iso ? rangeDraft.from : iso;
      const hi = rangeDraft.from <= iso ? iso : rangeDraft.from;
      setDraftRange(lo, hi, "from");
    } else {
      setDraftRange(iso, iso, "to");
    }
    requestAnimationFrame(() => focusCalendarDay(iso));
  });
  $("rangeCalendar")?.addEventListener("pointerover", (e) => {
    const day = e.target.closest?.(".cal-day[data-iso]");
    if (day && !day.disabled) updateDayPreview(day.dataset.iso);
  });
  $("rangeCalendar")?.addEventListener("pointerleave", () => updateDayPreview(""));
  $("rangeCalendar")?.addEventListener("keydown", (e) => {
    const day = e.target.closest?.(".cal-day[data-iso]");
    if (!day) return;
    const iso = day.dataset.iso;
    const p = parseIsoDate(iso);
    if (!p) return;
    let delta = 0;
    if (e.key === "ArrowRight") delta = 1;
    else if (e.key === "ArrowLeft") delta = -1;
    else if (e.key === "ArrowDown") delta = 7;
    else if (e.key === "ArrowUp") delta = -7;
    else if (e.key === "PageDown" || e.key === "PageUp") {
      e.preventDefault();
      const dir = e.key === "PageDown" ? 1 : -1;
      if (dir > 0 && !canGoNextMonth()) return;
      const nm = addMonthParts(rangeDraft.viewY, rangeDraft.viewM, dir);
      rangeDraft.viewY = nm.y;
      rangeDraft.viewM = nm.m;
      renderRangeCalendar(dir > 0 ? "next" : "prev");
      syncDraftUI({ render: false });
      const targetDay = Math.min(p.d, daysInMonth(nm.y, nm.m));
      requestAnimationFrame(() => focusCalendarDay(isoFromParts(nm.y, nm.m, targetDay)));
      return;
    } else {
      return;
    }
    e.preventDefault();
    const today = todayIsoInActiveZone();
    let target = shiftIsoDate(iso, delta);
    if (target > today) target = today;
    const tp = parseIsoDate(target);
    const viewEnd = addMonthParts(rangeDraft.viewY, rangeDraft.viewM, 1);
    const inView =
      (tp.y === rangeDraft.viewY && tp.m === rangeDraft.viewM) ||
      (!isNarrowRange() && tp.y === viewEnd.y && tp.m === viewEnd.m);
    if (!inView) {
      rangeDraft.viewY = tp.y;
      rangeDraft.viewM = tp.m;
      renderRangeCalendar(delta > 0 ? "next" : "prev");
      syncDraftUI({ render: false });
    }
    requestAnimationFrame(() => focusCalendarDay(target));
  });
  $("rangePrevMonth")?.addEventListener("click", () => {
    const nm = addMonthParts(rangeDraft.viewY, rangeDraft.viewM, -1);
    rangeDraft.viewY = nm.y;
    rangeDraft.viewM = nm.m;
    renderRangeCalendar("prev");
    syncDraftUI({ render: false });
  });
  $("rangeNextMonth")?.addEventListener("click", () => {
    if (!canGoNextMonth()) return;
    const nm = addMonthParts(rangeDraft.viewY, rangeDraft.viewM, 1);
    rangeDraft.viewY = nm.y;
    rangeDraft.viewM = nm.m;
    renderRangeCalendar("next");
    syncDraftUI({ render: false });
  });
  $("rangeTodayBtn")?.addEventListener("click", () => {
    const tp = parseIsoDate(todayIsoInActiveZone());
    const mv = maxRangeView(tp);
    const goingPrev = mv.y < rangeDraft.viewY || (mv.y === rangeDraft.viewY && mv.m < rangeDraft.viewM);
    rangeDraft.viewY = mv.y;
    rangeDraft.viewM = mv.m;
    renderRangeCalendar(goingPrev ? "prev" : "next");
    syncDraftUI({ render: false });
    requestAnimationFrame(() => focusCalendarDay(todayIsoInActiveZone()));
  });
  for (const [fieldId, inputId, which] of [
    ["rangeFromField", "customRangeFrom", "from"],
    ["rangeToField", "customRangeTo", "to"],
  ]) {
    const field = $(fieldId);
    const input = $(inputId);
    field?.addEventListener("focusin", () => {
      rangeDraft.picking = which === "to" && !parseIsoDate(rangeDraft.from) ? "from" : which;
      $("rangeFromField")?.classList.toggle("is-picking", rangeDraft.picking === "from");
      $("rangeToField")?.classList.toggle("is-picking", rangeDraft.picking === "to");
      syncDraftUI({ render: false });
    });
    input?.addEventListener("input", () => {
      const v = (input.value || "").trim();
      if (which === "from") rangeDraft.from = v;
      else rangeDraft.to = v;
      if (parseIsoDate(rangeDraft.from) && parseIsoDate(rangeDraft.to) && rangeDraft.from > rangeDraft.to) {
        const lo = rangeDraft.to;
        const hi = rangeDraft.from;
        rangeDraft.from = lo;
        rangeDraft.to = hi;
        if (fromElSafe()) fromElSafe().value = lo;
        if (toElSafe()) toElSafe().value = hi;
      }
      ensureDraftVisible();
      syncDraftUI({ render: true });
    });
    input?.addEventListener("change", () => {
      const v = (input.value || "").trim();
      if (parseIsoDate(v) && v > todayIsoInActiveZone()) {
        input.value = todayIsoInActiveZone();
        if (which === "from") rangeDraft.from = input.value;
        else rangeDraft.to = input.value;
        ensureDraftVisible();
        syncDraftUI({ render: true });
      }
    });
  }
  function fromElSafe() { return $("customRangeFrom"); }
  function toElSafe() { return $("customRangeTo"); }
  // Liquid-glass specular highlight follows the pointer (motion-safe, hover-only)
  if (window.matchMedia?.("(hover: hover) and (pointer: fine)").matches) {
    document.addEventListener("pointermove", (e) => {
      const el = e.target?.closest?.(".liquid-glass");
      if (!el) return;
      if (el._specRaf) return;
      const clientX = e.clientX;
      const clientY = e.clientY;
      el._specRaf = requestAnimationFrame(() => {
        el._specRaf = 0;
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height) return;
        el.style.setProperty("--mx", `${(((clientX - r.left) / r.width) * 100).toFixed(1)}%`);
        el.style.setProperty("--my", `${(((clientY - r.top) / r.height) * 100).toFixed(1)}%`);
      });
    }, { passive: true });
  }
  $("customRangeForm")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const f = ($("customRangeFrom")?.value || "").trim();
    const tt = ($("customRangeTo")?.value || "").trim();
    const errEl = $("customRangeError");
    if (!parseIsoDate(f) || !parseIsoDate(tt)) {
      // Read the draft too — fields may be mid-typing in some browsers
      const df = rangeDraft.from;
      const dt = rangeDraft.to;
      if (parseIsoDate(df) && parseIsoDate(dt) && df <= dt) {
        actions.setCustomRange(df, dt);
        return;
      }
      if (errEl) {
        errEl.textContent = t("range.errRequired");
        errEl.hidden = false;
      }
      return;
    }
    if (f > tt) {
      if (errEl) {
        errEl.textContent = t("range.errOrder");
        errEl.hidden = false;
      }
      return;
    }
    actions.setCustomRange(f, tt);
  });
  document.addEventListener("click", (e) => {
    const pop = $("customRangePopover");
    if (!pop || pop.hidden) return;
    // composedPath survives handlers that re-render parts of the popover
    // mid-dispatch (which detach e.target from the tree).
    const path = typeof e.composedPath === "function" ? e.composedPath() : [];
    if (path.includes(pop) || pop.contains(e.target) || e.target.closest?.("#customRangeBtn")) return;
    closeCustomRangePopover();
  });

  // Timezone selector & custom timezone modal
  $("tzSelect")?.addEventListener("change", async (e) => {
    const nextTz = e.target.value;
    if (nextTz === "__custom__") {
      e.target.value = state.timezone;
      openTimezoneModal();
      return;
    }
    try {
      await applyTimezone(nextTz);
    } catch {
      /* toast handled inside applyTimezone */
    }
  });
  $("tzClose")?.addEventListener("click", () => closeTimezoneModal());
  $("tzCancel")?.addEventListener("click", () => closeTimezoneModal());
  $("tzOverlay")?.addEventListener("click", (e) => {
    if (e.target === $("tzOverlay")) closeTimezoneModal();
  });
  $("tzInput")?.addEventListener("input", (e) => {
    renderTimezoneModalList(e.target.value);
    const errEl = $("tzError");
    if (errEl) errEl.hidden = true;
  });
  $("tzList")?.addEventListener("click", async (e) => {
    const opt = e.target.closest("[data-tz-id]");
    if (!opt) return;
    const errEl = $("tzError");
    try {
      await applyTimezone(opt.dataset.tzId, { silentErrorToast: true });
      closeTimezoneModal();
    } catch (err) {
      if (errEl) {
        errEl.textContent = err?.message || t("common.unknownError");
        errEl.hidden = false;
      }
    }
  });
  $("tzUseBrowser")?.addEventListener("click", async () => {
    const errEl = $("tzError");
    let detected = "";
    try {
      detected = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
    } catch {
      detected = "";
    }
    if (!detected) {
      if (errEl) {
        errEl.textContent = t("tzModal.errBrowser");
        errEl.hidden = false;
      }
      return;
    }
    try {
      await applyTimezone(detected, { silentErrorToast: true });
      closeTimezoneModal();
    } catch (err) {
      if (errEl) {
        errEl.textContent = err?.message || t("common.unknownError");
        errEl.hidden = false;
      }
    }
  });
  $("tzUseSystem")?.addEventListener("click", async () => {
    try {
      await applyTimezone("system", { silentErrorToast: true });
      closeTimezoneModal();
    } catch (err) {
      const errEl = $("tzError");
      if (errEl) {
        errEl.textContent = err?.message || t("common.unknownError");
        errEl.hidden = false;
      }
    }
  });
  $("tzForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const raw = ($("tzInput")?.value || "").trim();
    const errEl = $("tzError");
    if (!raw) {
      if (errEl) {
        errEl.textContent = t("tzModal.errEmpty");
        errEl.hidden = false;
      }
      return;
    }
    try {
      await applyTimezone(raw, { silentErrorToast: true });
      closeTimezoneModal();
    } catch (err) {
      if (errEl) {
        errEl.textContent = err?.message || t("common.unknownError");
        errEl.hidden = false;
      }
    }
  });

  // Language toggle
  $("langBtn")?.addEventListener("click", () => switchLanguage());

  // Theme toggle
  $("themeBtn")?.addEventListener("click", () => toggleTheme());

  // Force refresh
  $("refreshBtn")?.addEventListener("click", () => actions.refresh(true));

  // Active filter ribbon chips & clear button
  $("filterTags")?.addEventListener("click", (e) => {
    const chip = e.target.closest("[data-remove-filter]");
    if (chip) {
      const kind = chip.dataset.removeFilter;
      actions.setFilter(kind, null);
    }
  });
  $("clearFiltersBtn")?.addEventListener("click", () => actions.clearFilters());

  // Drawer close
  $("drawerClose")?.addEventListener("click", () => closeDrawer());
  $("drawerOverlay")?.addEventListener("click", (e) => {
    if (e.target === $("drawerOverlay")) closeDrawer();
  });

  // Command palette
  $("cmdTrigger")?.addEventListener("click", () => openCmdPalette());
  $("cmdClose")?.addEventListener("click", () => closeCmdPalette());
  $("cmdOverlay")?.addEventListener("click", (e) => {
    if (e.target === $("cmdOverlay")) closeCmdPalette();
  });
  $("cmdInput")?.addEventListener("input", (e) => renderCmdList(e.target.value));
  $("cmdInput")?.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      updateCmdSelection(cmdSelectedIndex + 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      updateCmdSelection(cmdSelectedIndex - 1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      executeCmdItem(cmdSelectedIndex);
    } else if (e.key === "Escape") {
      e.preventDefault();
      closeCmdPalette();
    }
  });
  $("cmdList")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-cmd-idx]");
    if (btn) executeCmdItem(Number(btn.dataset.cmdIdx));
  });

  // Price modal
  $("priceForm")?.addEventListener("submit", handlePriceSubmit);
  $("priceClose")?.addEventListener("click", () => closePriceModal());
  $("priceCancel")?.addEventListener("click", () => closePriceModal());
  $("priceOverlay")?.addEventListener("click", (e) => {
    if (e.target === $("priceOverlay")) closePriceModal();
  });

  // Sources modal
  $("sourcesClose")?.addEventListener("click", () => closeSourcesModal());
  $("sourcesOverlay")?.addEventListener("click", (e) => {
    if (e.target === $("sourcesOverlay")) closeSourcesModal();
  });
  $("sourcesList")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-filter-source]");
    if (btn && btn.dataset.filterSource) {
      closeSourcesModal();
      actions.setFilter("source", btn.dataset.filterSource);
    }
  });

  // Browser back / forward hash sync
  window.addEventListener("hashchange", () => {
    suppressHashSync = true;
    readHashIntoState();
    suppressHashSync = false;
    state.ui.callsPage = 0;
    callsData = null;
    renderActiveView();
    loadOverview({ force: false });
    if (state.view === "calls") loadCalls();
  });

  // Global keyboard shortcuts
  window.addEventListener("keydown", (e) => {
    // ⌘K / Ctrl+K always toggles Command Palette
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      const overlay = $("cmdOverlay");
      if (overlay && !overlay.hidden) closeCmdPalette();
      else openCmdPalette();
      return;
    }

    // Escape closes top-most overlay or clears filters
    if (e.key === "Escape") {
      if ($("cmdOverlay") && !$("cmdOverlay").hidden) {
        e.preventDefault();
        closeCmdPalette();
        return;
      }
      if ($("tzOverlay") && !$("tzOverlay").hidden) {
        e.preventDefault();
        closeTimezoneModal();
        return;
      }
      if ($("customRangePopover") && !$("customRangePopover").hidden) {
        e.preventDefault();
        closeCustomRangePopover();
        return;
      }
      if ($("priceOverlay") && !$("priceOverlay").hidden) {
        e.preventDefault();
        closePriceModal();
        return;
      }
      if ($("sourcesOverlay") && !$("sourcesOverlay").hidden) {
        e.preventDefault();
        closeSourcesModal();
        return;
      }
      if ($("drawerOverlay") && !$("drawerOverlay").hidden) {
        e.preventDefault();
        closeDrawer();
        return;
      }
      if (!isTypingTarget(e.target) && activeFilterCount() > 0) {
        e.preventDefault();
        actions.clearFilters();
        toast(t("toast.filtersCleared"), "info");
      }
      return;
    }

    // Alt+1..5 switches views
    if (e.altKey && !e.metaKey && !e.ctrlKey && e.key >= "1" && e.key <= "5") {
      const idx = Number(e.key) - 1;
      if (VIEW_ORDER[idx]) {
        e.preventDefault();
        actions.setView(VIEW_ORDER[idx]);
      }
      return;
    }

    // Ignore remaining shortcuts while typing or when a modal is open
    if (isTypingTarget(e.target)) return;
    if (
      ($("cmdOverlay") && !$("cmdOverlay").hidden) ||
      ($("priceOverlay") && !$("priceOverlay").hidden) ||
      ($("sourcesOverlay") && !$("sourcesOverlay").hidden)
    ) {
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    const key = e.key.toLowerCase();

    // g + view chord (g o / g c / g s / g m / g l, or g 1..5)
    if (pendingGChord) {
      pendingGChord = false;
      clearTimeout(gChordTimer);
      const chordMap = {
        o: "overview",
        c: "cache",
        s: "sessions",
        m: "models",
        l: "calls",
        1: "overview",
        2: "cache",
        3: "sessions",
        4: "models",
        5: "calls",
      };
      if (chordMap[key]) {
        e.preventDefault();
        actions.setView(chordMap[key]);
        return;
      }
    }

    if (key === "g") {
      pendingGChord = true;
      clearTimeout(gChordTimer);
      gChordTimer = setTimeout(() => {
        pendingGChord = false;
      }, 800);
      return;
    }

    // 1..5 switches time range, 6 opens custom date range picker
    if (key >= "1" && key <= "5") {
      const r = RANGES[Number(key) - 1];
      if (r) {
        e.preventDefault();
        actions.setRange(r.id);
      }
      return;
    }
    if (key === "6") {
      e.preventDefault();
      actions.setRange("custom");
      return;
    }

    // "[" and "]" step previous / next day on Calls view
    if (state.view === "calls" && (e.key === "[" || e.key === "]")) {
      e.preventDefault();
      actions.stepDay(e.key === "[" ? -1 : 1);
      return;
    }

    // "/" focuses view search input or opens command palette
    if (e.key === "/") {
      e.preventDefault();
      if (!focusCurrentSearchInput()) {
        openCmdPalette();
      }
      return;
    }

    // "r" triggers force sync
    if (key === "r") {
      e.preventDefault();
      actions.refresh(true);
    }
  });
}

function startAutoRefresh() {
  if (autoRefreshTimer) clearInterval(autoRefreshTimer);
  autoRefreshTimer = setInterval(() => {
    if (document.hidden) return;
    if ($("priceOverlay") && !$("priceOverlay").hidden) return;
    loadOverview({ force: false, silent: true });
    if (state.view === "calls") {
      loadCalls({ silent: true });
    }
  }, AUTO_REFRESH_MS);
}

/* ---------------------------------------------------------------- Bootstrap */

async function init() {
  initThemeAndSidebar();
  applyLanguage(getLang(), { persist: false, rerender: false });
  readHashIntoState();
  writeStateToHash(true);
  bindGlobalEvents();
  updateHeaderAndNav();

  await Promise.all([loadTimezoneConfig(), loadOverview({ force: false })]);
  if (state.view === "calls") {
    await loadCalls();
  }
  startAutoRefresh();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}
