import {
  esc,
  fmtTokens,
  fmtTokensExact,
  fmtCost,
  fmtRate,
  fmtPct,
  fmtInt,
  fmtSpeed,
  fmtLatency,
  fmtClock,
  fmtClockFull,
  colorForAgent,
  colorForModel,
  colorForSub,
} from "../format.js";
import { t } from "../i18n.js";

let pricingFilter = "all"; // "all" | "priced" | "unpriced"

function blendedRateOf(m) {
  if (m.blended_rate != null && Number.isFinite(Number(m.blended_rate))) {
    return Number(m.blended_rate);
  }
  const tok = Number(m.tokens || 0);
  if (tok <= 0) return 0;
  return Number(m.cost || 0) / (tok / 1_000_000);
}

function isFreeModel(m) {
  if (!m.priced || !m.rates) return false;
  const r = m.rates;
  return (
    Number(r.input || 0) === 0 &&
    Number(r.output || 0) === 0 &&
    Number(r.cache_read || 0) === 0 &&
    Number(r.cache_write || 0) === 0
  );
}

function renderPricingStatus(m) {
  if (!m.priced) return `<span class="badge badge-warn">${esc(t("models.statusUnpriced"))}</span>`;
  if (m.reported_cost && !m.rates) return `<span class="badge badge-good" title="${esc(t("models.statusReportedTitle"))}">${esc(t("models.statusReported"))}</span>`;
  if (isFreeModel(m)) return `<span class="badge badge-good">${esc(t("models.statusFree"))}</span>`;
  if (m.estimated || m.rates?.assumed) return `<span class="badge badge-accent">${esc(t("models.statusEstimated"))}</span>`;
  return `<span class="badge badge-good">${esc(t("models.statusOfficial"))}</span>`;
}

function fmtShortPrice(v) {
  const num = Number(v || 0);
  if (num === 0) return "$0";
  if (num < 0.1) return `$${num.toFixed(3).replace(/0+$/, "").replace(/\.$/, "")}`;
  if (num < 10) return `$${num.toFixed(2).replace(/0+$/, "").replace(/\.$/, "")}`;
  return `$${num.toFixed(2).replace(/\.00$/, "")}`;
}

function renderRateCard(m) {
  if (m.reported_cost && !m.rates) {
    return `<span style="opacity:0.78;">${esc(t("models.rateReported"))}</span>`;
  }
  if (!m.priced || !m.rates) {
    return `<span style="opacity:0.5;">${esc(t("models.rateUnset"))}</span>`;
  }
  const r = m.rates;
  const has1h = r.cache_write_1h != null && Number(r.cache_write_1h) !== Number(r.cache_write);
  const w1hText = has1h ? ` / 1h ${fmtShortPrice(r.cache_write_1h)}` : "";
  return `
    <div class="mono" style="font-size:12px;line-height:1.45;white-space:nowrap;">
      <div>
        <span style="opacity:0.65;">I</span> ${esc(fmtShortPrice(r.input))}
        <span style="opacity:0.45;">·</span>
        <span style="opacity:0.65;">O</span> ${esc(fmtShortPrice(r.output))}
      </div>
      <div style="font-size:11px;opacity:0.78;">
        <span style="opacity:0.7;">R</span> ${esc(fmtShortPrice(r.cache_read))}
        <span style="opacity:0.45;">·</span>
        <span style="opacity:0.7;">W</span> ${esc(fmtShortPrice(r.cache_write))}${esc(w1hText)}
      </div>
    </div>
  `;
}

function primarySpeedOf(item) {
  if (item.decode_tps != null) return Number(item.decode_tps);
  if (item.tps != null) return Number(item.tps);
  return null;
}

function renderSpeedTooltip(item) {
  if (item.decode_tps == null && item.tps == null) return "";
  const lines = [];
  if (item.decode_tps != null) {
    lines.push(t("models.speedTooltipDecode", { tps: fmtSpeed(item.decode_tps) }));
  }
  if (item.tps != null) {
    lines.push(t("models.speedTooltipE2e", { tps: fmtSpeed(item.tps) }));
  }
  if (item.avg_duration_ms != null) {
    lines.push(t("models.speedTooltipDur", { dur: fmtLatency(item.avg_duration_ms) }));
  }
  if (item.speed_calls != null && item.calls != null) {
    lines.push(t("models.speedSamples", { n: fmtInt(item.speed_calls), total: fmtInt(item.calls) }));
  }
  return lines.join(" · ");
}

function renderSpeedCell(item) {
  const val = primarySpeedOf(item);
  if (val == null) {
    return `<td class="num mono" style="color:var(--text-muted);">—</td>`;
  }
  const isFallbackE2e = item.decode_tps == null;
  const sub = isFallbackE2e ? t("models.speedE2eTag") : "";
  return `
    <td class="num mono" style="white-space:nowrap;" title="${esc(renderSpeedTooltip(item))}">
      <div>${esc(fmtSpeed(val))}</div>
      ${sub ? `<div class="row-sub">${esc(sub)}</div>` : ""}
    </td>`;
}

function sortModelsList(list, sortKey, dir) {
  const mult = dir === "asc" ? 1 : -1;
  return [...list].sort((a, b) => {
    if (sortKey === "label") {
      return mult * String(a.label || a.id).localeCompare(String(b.label || b.id));
    }
    if (sortKey === "tps") {
      const aVal = primarySpeedOf(a);
      const bVal = primarySpeedOf(b);
      const aHas = aVal != null && aVal > 0;
      const bHas = bVal != null && bVal > 0;
      if (aHas !== bHas) return aHas ? -1 : 1;
      if (aHas && bHas && aVal !== bVal) {
        return mult * (aVal - bVal);
      }
      return Number(b.tokens || 0) - Number(a.tokens || 0);
    }
    const getVal = (m) => {
      if (sortKey === "blended_rate") return m.priced ? blendedRateOf(m) : -1;
      return Number(m[sortKey] || 0);
    };
    const av = getVal(a);
    const bv = getVal(b);
    if (av !== bv) return mult * (av - bv);
    return Number(b.tokens || 0) - Number(a.tokens || 0);
  });
}

function sortFingerprintsList(list, sortKey, dir) {
  const mult = dir === "asc" ? 1 : -1;
  return [...list].sort((a, b) => {
    if (sortKey === "fingerprint") {
      return mult * String(a.fingerprint || "").localeCompare(String(b.fingerprint || ""));
    }
    if (sortKey === "tps") {
      const aVal = primarySpeedOf(a);
      const bVal = primarySpeedOf(b);
      const aHas = aVal != null && aVal > 0;
      const bHas = bVal != null && bVal > 0;
      if (aHas !== bHas) return aHas ? -1 : 1;
      if (aHas && bHas && aVal !== bVal) {
        return mult * (aVal - bVal);
      }
      return Number(b.calls || 0) - Number(a.calls || 0);
    }
    const av = Number(a[sortKey] || 0);
    const bv = Number(b[sortKey] || 0);
    if (av !== bv) return mult * (av - bv);
    return Number(b.calls || 0) - Number(a.calls || 0);
  });
}

export function renderModels(root, ctx) {
  if (!root) return;
  const data = ctx?.data || {};
  const state = ctx?.state || {};
  const ui = state.ui || {};
  const filters = state.filters || {};
  const actions = ctx?.actions || {};
  const tz = state.timezone;

  const byModel = Array.isArray(data.by_model) ? data.by_model : [];
  const bySub = Array.isArray(data.by_subscription) ? data.by_subscription : [];
  const byFp = Array.isArray(data.by_fingerprint) ? data.by_fingerprint : [];

  let modelSort = ui.modelSort || "cost";
  let modelSortDir = ui.modelSortDir || "desc";
  let modelSearch = ui.modelSearch || "";
  let fpSort = ui.fpSort || "calls";
  let fpSortDir = ui.fpSortDir || "desc";
  let fpSearch = ui.fpSearch || "";
  let fpMode = ui.fpMode || "all";
  const agyDifference = (f) => f.source === "antigravity" && f.raw_model && f.fingerprint && f.raw_model !== f.fingerprint;

  // Unpriced Models Callout Banner
  const unpricedModels = byModel.filter((m) => !m.priced);
  const unpricedTokens = unpricedModels.reduce((acc, m) => acc + Number(m.tokens || 0), 0);
  const unpricedCalls = unpricedModels.reduce((acc, m) => acc + Number(m.calls || 0), 0);

  const unpricedBannerHtml = unpricedModels.length
    ? `
      <section class="panel" style="border-color:rgba(245,158,11,0.45);background:linear-gradient(135deg, rgba(245,158,11,0.10), rgba(245,158,11,0.03));">
        <div class="panel-body" style="display:flex;flex-direction:column;gap:10px;padding:14px 16px;">
          <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <span class="badge badge-warn">${esc(t("models.unpricedBadge"))}</span>
              <strong style="font-size:14px;">${esc(t("models.unpricedTitle", { n: fmtInt(unpricedModels.length) }))}</strong>
              <span style="font-size:12px;opacity:0.82;">${t("models.unpricedDesc", { tokens: esc(fmtTokens(unpricedTokens)), calls: esc(fmtInt(unpricedCalls)) })}</span>
            </div>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:8px;">
            ${unpricedModels
              .map(
                (m) => `
                <button type="button" class="btn btn-sm" data-quick-price="${esc(m.id)}" style="border-color:rgba(245,158,11,0.45);">
                  ${esc(t("models.configPriceBtn", { label: m.label || m.id }))}
                </button>
              `
              )
              .join("")}
          </div>
        </div>
      </section>
    `
    : "";

  // Section 1: Subscriptions Portfolio (.grid-3)
  const subsHtml = bySub.length
    ? `
      <div style="display:flex;flex-direction:column;gap:10px;">
        <div style="display:flex;align-items:baseline;justify-content:space-between;gap:8px;">
          <div>
            <div class="panel-title">${esc(t("models.subsTitle"))}</div>
            <div class="panel-sub">${esc(t("models.subsSub", { n: fmtInt(bySub.length) }))}</div>
          </div>
        </div>
        <div class="grid-3">
          ${bySub
            .map((sub) => {
              const isActive = filters.subscription === sub.id;
              const subColor = colorForSub(sub.id);
              const hitPct = Math.max(0, Math.min(100, Number(sub.hit_rate || 0) * 100));
              const monthly = Number(sub.monthly || 0);
              const roiBadge =
                monthly > 0 && Number(sub.cost || 0) > 0
                  ? `<span class="badge badge-good" title="${esc(t("models.subRoiTitle", { monthly }))}">${esc(t("models.subRoiBadge", { ratio: (Number(sub.cost) / monthly).toFixed(1) }))}</span>`
                  : "";
              const modelsList = Array.isArray(sub.models) ? sub.models : [];

              return `
                <article class="sub-card${isActive ? " is-active" : ""}" data-sub-card="${esc(sub.id)}">
                  <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;">
                    <div style="display:flex;align-items:center;gap:8px;min-width:0;">
                      <span class="dot" style="background:${subColor};"></span>
                      <div style="min-width:0;">
                        <div class="row-title" style="font-size:14px;">${esc(sub.label || sub.id)}</div>
                        <div class="row-sub">${esc(sub.vendor || (sub.agents || []).join(" · ") || t("models.subStandalone"))}</div>
                      </div>
                    </div>
                    <div style="display:flex;align-items:center;gap:4px;flex-wrap:wrap;justify-content:flex-end;">
                      ${sub.plan ? `<span class="badge badge-muted">${esc(sub.plan)}</span>` : ""}
                      ${roiBadge}
                    </div>
                  </div>

                  <div style="display:grid;grid-template-columns:repeat(3, 1fr);gap:8px;">
                    <div>
                      <div style="font-size:11.5px;color:var(--text-muted);">${esc(t("models.subCost"))}</div>
                      <div class="mono" style="font-size:16px;font-weight:700;margin-top:2px;">${esc(fmtCost(sub.cost || 0))}</div>
                    </div>
                    <div>
                      <div style="font-size:11.5px;color:var(--text-muted);">${esc(t("models.subFresh"))}</div>
                      <div class="mono" style="font-size:15px;font-weight:600;margin-top:2px;" title="${esc(fmtTokensExact(sub.fresh || 0))}">${esc(fmtTokens(sub.fresh || 0))}</div>
                    </div>
                    <div>
                      <div style="font-size:11.5px;color:var(--text-muted);">${esc(t("models.subTotal"))}</div>
                      <div class="mono" style="font-size:15px;font-weight:600;margin-top:2px;" title="${esc(fmtTokensExact(sub.tokens || 0))}">${esc(fmtTokens(sub.tokens || 0))}</div>
                    </div>
                  </div>

                  <div>
                    <div style="display:flex;justify-content:space-between;font-size:11.5px;margin-bottom:5px;">
                      <span style="color:var(--text-muted);">${esc(t("models.subHit"))}</span>
                      <span class="mono" style="font-weight:600;">${esc(fmtPct(sub.hit_rate || 0))}</span>
                    </div>
                    <div class="mini-bar">
                      <div class="mini-bar-fill" style="width:${hitPct.toFixed(1)}%;background:${subColor};"></div>
                    </div>
                  </div>

                  <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;color:var(--text-muted);">
                    <span>${sub.sessions != null ? `${esc(t("common.sessionsShort", { n: fmtInt(sub.sessions) }))} · ` : ""}${esc(t("common.callsUnit", { n: fmtInt(sub.calls || 0) }))}${modelsList.length ? ` · ${esc(t("common.modelsShort", { n: modelsList.length }))}` : ""}</span>
                    ${monthly > 0 ? `<span class="mono">${esc(t("models.subPerMonth", { monthly }))}</span>` : ""}
                  </div>
                </article>
              `;
            })
            .join("")}
        </div>
      </div>
    `
    : "";

  // Section 2: Models Portfolio & Pricing Matrix
  const sortOptions = [
    ["cost", t("models.sort.cost")],
    ["tokens", t("models.sort.tokens")],
    ["tps", t("models.sort.tps")],
    ["hit_rate", t("models.sort.hit_rate")],
    ["blended_rate", t("models.sort.blended_rate")],
    ["calls", t("models.sort.calls")],
  ];

  const matrixHtml = `
    <section class="panel">
      <div class="panel-head" style="flex-wrap:wrap;gap:10px;">
        <div>
          <div class="panel-title">${esc(t("models.matrixTitle"))}</div>
          <div class="panel-sub" id="modelsCountSub">${esc(t("models.matrixSub", { total: fmtInt(byModel.length) }))}</div>
        </div>
        <div class="panel-actions" style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;">
          <input
            type="search"
            id="modelsSearchInput"
            class="search-input"
            placeholder="${esc(t("models.searchPlaceholder"))}"
            value="${esc(modelSearch)}"
            style="min-width:190px;"
          />
          <div class="segmented sm" role="group" aria-label="${esc(t("models.filterAria"))}" id="modelsPricingFilter">
            <button type="button" class="${pricingFilter === "all" ? "active" : ""}" data-price-filter="all">${esc(t("models.filterAll", { n: byModel.length }))}</button>
            <button type="button" class="${pricingFilter === "priced" ? "active" : ""}" data-price-filter="priced">${esc(t("models.filterPriced", { n: byModel.length - unpricedModels.length }))}</button>
            <button type="button" class="${pricingFilter === "unpriced" ? "active" : ""}" data-price-filter="unpriced">${esc(t("models.filterUnpriced", { n: unpricedModels.length }))}</button>
          </div>
          <select id="modelsSortSelect" class="select-input" aria-label="${esc(t("common.sortField"))}">
            ${sortOptions
              .map(([k, label]) => `<option value="${k}" ${modelSort === k ? "selected" : ""}>${esc(label)}</option>`)
              .join("")}
          </select>
          <button type="button" id="modelsSortDirBtn" class="btn btn-ghost btn-sm mono" title="${esc(t("common.toggleSortDir"))}">
            ${esc(modelSortDir === "asc" ? t("common.ascPrefix") : t("common.descPrefix"))}
          </button>
        </div>
      </div>
      <div class="panel-body" style="padding:0;">
        <div class="table-wrap">
          <table class="data-table compact-table">
            <thead>
              <tr id="modelsTableHead">
                <th class="sortable" data-m-sort="label">${esc(t("models.thModel"))}</th>
                <th>${esc(t("models.thAgent"))}</th>
                <th>${esc(t("models.thRates"))}</th>
                <th class="sortable num" data-m-sort="blended_rate">${esc(t("models.thBlended"))}</th>
                <th class="sortable num" data-m-sort="calls">${esc(t("models.thCalls"))}</th>
                <th class="sortable num" data-m-sort="tokens">${esc(t("models.thTokens"))}</th>
                <th class="sortable num" data-m-sort="tps">${esc(t("models.thSpeed"))}</th>
                <th class="sortable num" data-m-sort="hit_rate">${esc(t("models.thHit"))}</th>
                <th class="sortable num" data-m-sort="cost">${esc(t("models.thCost"))}</th>
                <th class="num">${esc(t("models.thActions"))}</th>
              </tr>
            </thead>
            <tbody id="modelsTableBody"></tbody>
          </table>
        </div>
      </div>
    </section>
  `;

  // Section 3: Model Fingerprints & Backend Routing
  const variantCount = byFp.filter((f) => f.is_variant).length;
  const fpSortOptions = [
    ["calls", t("models.fpSort.calls")],
    ["tps", t("models.fpSort.tps")],
    ["last", t("models.fpSort.last")],
    ["tokens", t("models.fpSort.tokens")],
    ["hit_rate", t("models.fpSort.hit_rate")],
    ["fingerprint", t("models.fpSort.fingerprint")],
  ];

  const fingerprintsHtml = `
    <section class="panel" id="fingerprintsPanel">
      <div class="panel-head" style="flex-wrap:wrap;gap:10px;">
        <div>
          <div class="panel-title" style="display:flex;align-items:center;gap:8px;">
            <span>${esc(t("models.fpTitle"))}</span>
            ${variantCount > 0 ? `<span class="badge badge-accent">${esc(t("models.fpFilterVariants", { n: fmtInt(variantCount) }))}</span>` : ""}
          </div>
          <p class="panel-sub">${esc(t("models.fpNote"))}</p>
          <div class="panel-sub" id="fpCountSub">${esc(t("models.fpSub", { total: fmtInt(byFp.length), variants: fmtInt(variantCount) }))}</div>
        </div>
        <div class="panel-actions" style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;">
          <input
            type="search"
            id="fpSearchInput"
            class="search-input"
            placeholder="${esc(t("models.fpSearchPlaceholder"))}"
            value="${esc(fpSearch)}"
            style="min-width:210px;"
          />
          <div class="segmented sm" role="group" aria-label="${esc(t("models.fpFilterAria"))}" id="fpVariantFilter">
            <button type="button" class="${fpMode === "all" ? "active" : ""}" data-fp-filter="all">${esc(t("models.fpFilterAll", { n: byFp.length }))}</button>
            <button type="button" class="${fpMode === "agy" ? "active" : ""}" data-fp-filter="agy">${esc(t("models.fpEvidence"))} (${byFp.filter(agyDifference).length})</button>
            <button type="button" class="${fpMode === "variants" ? "active" : ""}" data-fp-filter="variants">${esc(t("models.fpFilterVariants", { n: variantCount }))}</button>
          </div>
          <select id="fpSortSelect" class="select-input" aria-label="${esc(t("common.sortField"))}">
            ${fpSortOptions
              .map(([k, label]) => `<option value="${k}" ${fpSort === k ? "selected" : ""}>${esc(label)}</option>`)
              .join("")}
          </select>
          <button type="button" id="fpSortDirBtn" class="btn btn-ghost btn-sm mono" title="${esc(t("common.toggleSortDir"))}">
            ${esc(fpSortDir === "asc" ? t("common.ascPrefix") : t("common.descPrefix"))}
          </button>
        </div>
      </div>
      <div class="panel-body" style="padding:0;">
        <div class="table-wrap">
          <table class="data-table compact-table">
            <thead>
              <tr id="fpTableHead">
                <th class="sortable" data-fp-sort="fingerprint">${esc(t("models.fpThFingerprint"))}</th>
                <th>${esc(t("models.fpThRaw"))}</th>
                <th>${esc(t("models.fpThModel"))}</th>
                <th>${esc(t("models.fpThAgent"))}</th>
                <th class="sortable num" data-fp-sort="calls">${esc(t("models.fpThCalls"))}</th>
                <th class="sortable num" data-fp-sort="tokens">${esc(t("models.fpThTokens"))}</th>
                <th class="sortable num" data-fp-sort="tps">${esc(t("models.fpThSpeed"))}</th>
                <th class="sortable num" data-fp-sort="hit_rate">${esc(t("models.fpThHit"))}</th>
                <th class="sortable num" data-fp-sort="last">${esc(t("models.fpThLast"))}</th>
                <th class="num">${esc(t("models.fpThActions"))}</th>
              </tr>
            </thead>
            <tbody id="fpTableBody"></tbody>
          </table>
        </div>
      </div>
    </section>
  `;

  root.innerHTML = `<div class="view-stack">${unpricedBannerHtml}${subsHtml}${matrixHtml}${fingerprintsHtml}</div>`;

  const tbody = root.querySelector("#modelsTableBody");
  const countSub = root.querySelector("#modelsCountSub");
  const headRow = root.querySelector("#modelsTableHead");
  const sortSelect = root.querySelector("#modelsSortSelect");
  const sortDirBtn = root.querySelector("#modelsSortDirBtn");

  const renderTable = () => {
    if (!tbody) return;
    const q = modelSearch.trim().toLowerCase();
    const filtered = byModel.filter((m) => {
      if (pricingFilter === "priced" && !m.priced) return false;
      if (pricingFilter === "unpriced" && m.priced) return false;
      if (!q) return true;
      const haystack = [
        m.id,
        m.label,
        m.provider,
        ...(m.providers || []),
        ...(m.agents || []),
        ...(m.subscriptions || []),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });

    const sorted = sortModelsList(filtered, modelSort, modelSortDir);

    if (countSub) {
      countSub.textContent = t("models.matrixSubFiltered", {
        shown: fmtInt(sorted.length),
        total: fmtInt(byModel.length),
      });
    }

    if (headRow) {
      headRow.querySelectorAll("[data-m-sort]").forEach((th) => {
        const key = th.dataset.mSort;
        th.classList.toggle("is-sorted", modelSort === key);
      });
    }
    if (sortSelect) sortSelect.value = modelSort;
    if (sortDirBtn) sortDirBtn.textContent = modelSortDir === "asc" ? t("common.ascPrefix") : t("common.descPrefix");

    if (!sorted.length) {
      tbody.innerHTML = `<tr><td colspan="10"><div class="empty-state">${esc(t("models.emptyFiltered"))}</div></td></tr>`;
      return;
    }

    tbody.innerHTML = sorted
      .map((m) => {
        const isFiltered = filters.model === m.id;
        const mColor = colorForModel(m.id);
        const provText = (m.providers && m.providers.length ? m.providers[0] : m.provider) || "";
        const agents = Array.isArray(m.agents) ? m.agents : [];
        const hitPct = Math.max(0, Math.min(100, Number(m.hit_rate || 0) * 100));
        const blended = blendedRateOf(m);
        const variants = Array.isArray(m.variant_fingerprints) ? m.variant_fingerprints : [];
        const fps = Array.isArray(m.fingerprints) ? m.fingerprints : [];
        const fpSubHtml = variants.length
          ? ` <span class="badge badge-accent mono" style="font-size:10.5px;padding:1px 5px;" title="${esc(variants.join(", "))}">${esc(variants[0])}${variants.length > 1 ? ` +${variants.length - 1}` : ""}</span>`
          : fps.length > 1
          ? ` <span class="badge badge-muted" style="font-size:10.5px;padding:1px 5px;" title="${esc(fps.join(", "))}">${esc(t("models.fpCount", { n: fps.length }))}</span>`
          : "";

        return `
          <tr class="clickable-row ${isFiltered ? "is-sorted" : ""}" data-model-id="${esc(m.id)}">
            <td style="max-width:215px;">
              <div style="display:flex;align-items:center;gap:8px;">
                <span class="dot" style="background:${mColor};"></span>
                <div style="min-width:0;">
                  <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                    <span class="row-title">${esc(m.label || m.id)}</span>
                    ${renderPricingStatus(m)}
                  </div>
                  <div class="row-sub" style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;"><span>${esc(provText || m.id)}</span>${fpSubHtml}</div>
                </div>
              </div>
            </td>
            <td>
              <div style="display:flex;flex-direction:column;gap:2px;">
                ${
                  agents.length
                    ? agents
                        .slice(0, 2)
                        .map(
                          (a) =>
                            `<span class="inline-tag"><span class="dot" style="background:${colorForAgent(a)};width:6px;height:6px;"></span>${esc(a)}</span>`
                        )
                        .join("")
                    : `<span style="color:var(--text-muted);">—</span>`
                }
              </div>
            </td>
            <td>${renderRateCard(m)}</td>
            <td class="num mono">${m.priced ? esc(fmtRate(blended)) : "—"}</td>
            <td class="num mono">
              <div>${esc(fmtInt(m.calls || 0))}</div>
              ${m.sessions != null ? `<div class="row-sub">${esc(t("common.sessionsShort", { n: fmtInt(m.sessions) }))}</div>` : ""}
            </td>
            <td class="num mono" title="${esc(fmtTokensExact(m.tokens || 0))}">
              <div>${esc(fmtTokens(m.tokens || 0))}</div>
              <div class="row-sub">${esc(t("sess.newPrefix", { val: fmtTokens(m.fresh || 0) }))}</div>
            </td>
            ${renderSpeedCell(m)}
            <td class="num">
              <div class="mono" style="font-weight:550;">${esc(fmtPct(m.hit_rate || 0))}</div>
              <div class="mini-bar" style="width:56px;margin-left:auto;margin-top:4px;">
                <div class="mini-bar-fill" style="width:${hitPct.toFixed(1)}%;background:#34c787;"></div>
              </div>
            </td>
            <td class="num mono" style="font-weight:600;">${m.priced ? esc(fmtCost(m.cost || 0)) : "—"}</td>
            <td class="num">
              <button type="button" class="btn btn-ghost btn-sm" data-open-price="${esc(m.id)}">${esc(t("models.editPriceBtn"))}</button>
            </td>
          </tr>
        `;
      })
      .join("");

    tbody.querySelectorAll("[data-model-id]").forEach((tr) => {
      tr.addEventListener("click", () => {
        const id = tr.dataset.modelId;
        if (id) actions.setFilter?.("model", id);
      });
    });
    tbody.querySelectorAll("[data-open-price]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const id = btn.dataset.openPrice;
        const found = byModel.find((m) => m.id === id) || { id, label: id };
        actions.openPriceModal?.(found);
      });
    });
  };
  renderTable();

  // Bind Unpriced Quick Config Buttons
  root.querySelectorAll("[data-quick-price]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.quickPrice;
      const found = byModel.find((m) => m.id === id) || { id, label: id };
      actions.openPriceModal?.(found);
    });
  });

  // Bind Subscription Cards
  root.querySelectorAll("[data-sub-card]").forEach((card) => {
    card.addEventListener("click", () => {
      const id = card.dataset.subCard;
      if (id) actions.setFilter?.("subscription", id);
    });
  });

  // Bind Search Input (update table in place to preserve focus)
  const searchInput = root.querySelector("#modelsSearchInput");
  if (searchInput) {
    searchInput.addEventListener("input", () => {
      modelSearch = searchInput.value;
      actions.updateUI?.({ modelSearch }, { rerender: false });
      renderTable();
    });
  }

  // Bind Pricing Filter Segmented Toggle
  const filterWrap = root.querySelector("#modelsPricingFilter");
  if (filterWrap) {
    filterWrap.querySelectorAll("[data-price-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        pricingFilter = btn.dataset.priceFilter || "all";
        filterWrap.querySelectorAll("[data-price-filter]").forEach((b) => {
          b.classList.toggle("active", b.dataset.priceFilter === pricingFilter);
        });
        renderTable();
      });
    });
  }

  // Bind Sort Select & Direction Toggle
  if (sortSelect) {
    sortSelect.addEventListener("change", () => {
      modelSort = sortSelect.value;
      actions.updateUI?.({ modelSort }, { rerender: false });
      renderTable();
    });
  }
  if (sortDirBtn) {
    sortDirBtn.addEventListener("click", () => {
      modelSortDir = modelSortDir === "desc" ? "asc" : "desc";
      actions.updateUI?.({ modelSortDir }, { rerender: false });
      renderTable();
    });
  }

  // Bind Header Column Sorting
  if (headRow) {
    headRow.querySelectorAll("[data-m-sort]").forEach((th) => {
      th.addEventListener("click", () => {
        const key = th.dataset.mSort;
        if (modelSort === key) {
          modelSortDir = modelSortDir === "desc" ? "asc" : "desc";
        } else {
          modelSort = key;
          modelSortDir = key === "label" ? "asc" : "desc";
        }
        actions.updateUI?.({ modelSort, modelSortDir }, { rerender: false });
        renderTable();
      });
    });
  }

  // Render & Bind Fingerprints Table
  const fpTbody = root.querySelector("#fpTableBody");
  const fpCountSub = root.querySelector("#fpCountSub");
  const fpHeadRow = root.querySelector("#fpTableHead");
  const fpSortSelect = root.querySelector("#fpSortSelect");
  const fpSortDirBtn = root.querySelector("#fpSortDirBtn");

  const renderFingerprintsTable = () => {
    if (!fpTbody) return;
    const q = fpSearch.trim().toLowerCase();
    const filtered = byFp.filter((f) => {
      if (fpMode === "agy" && !agyDifference(f)) return false;
      if (fpMode === "variants" && !f.is_variant) return false;
      if (!q) return true;
      const hay = [f.fingerprint, f.raw_model, f.model, f.model_label, f.agent, f.source, f.provider]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
    const sorted = sortFingerprintsList(filtered, fpSort, fpSortDir);

    if (fpCountSub) {
      fpCountSub.textContent =
        q || fpMode !== "all"
          ? t("models.fpSubFiltered", { shown: fmtInt(sorted.length), total: fmtInt(byFp.length) })
          : t("models.fpSub", { total: fmtInt(byFp.length), variants: fmtInt(variantCount) });
    }
    if (fpHeadRow) {
      fpHeadRow.querySelectorAll("[data-fp-sort]").forEach((th) => {
        th.classList.toggle("is-sorted", fpSort === th.dataset.fpSort);
      });
    }
    if (fpSortSelect) fpSortSelect.value = fpSort;
    if (fpSortDirBtn) fpSortDirBtn.textContent = fpSortDir === "asc" ? t("common.ascPrefix") : t("common.descPrefix");

    if (!sorted.length) {
      fpTbody.innerHTML = `<tr><td colspan="10"><div class="empty-state">${esc(t("models.fpEmpty"))}</div></td></tr>`;
      return;
    }

    fpTbody.innerHTML = sorted
      .map((f) => {
        const isFiltered = filters.fingerprint === f.fingerprint;
        const mColor = colorForModel(f.model);
        const aColor = colorForAgent(f.agent || f.source || "");
        const hitPct = Math.max(0, Math.min(100, Number(f.hit_rate || 0) * 100));
        const rawDiffers = f.raw_model && f.raw_model !== f.fingerprint;
        return `
          <tr class="clickable-row ${isFiltered ? "is-sorted" : ""}" data-fp-val="${esc(f.fingerprint)}">
            <td style="max-width:240px;">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <span class="mono" style="font-size:12.5px;font-weight:${f.is_variant ? "650" : "500"};color:${f.is_variant ? "var(--accent, #8b74f9)" : "var(--text-primary)"};word-break:break-all;">${esc(f.fingerprint)}</span>
                ${agyDifference(f) ? `<span class="badge badge-accent">${esc(t("models.fpEvidence"))}</span>` : ["codex", "opencode"].includes(f.source) ? `<span class="row-sub">${esc(t("models.fpLocal"))}</span>` : ""}
                ${f.is_variant ? `<span class="badge badge-accent">${esc(t("models.fpVariantBadge"))}</span>` : ""}
              </div>
            </td>
            <td style="max-width:210px;">
              <span class="mono" style="font-size:12px;color:${rawDiffers ? "var(--text-primary)" : "var(--text-muted)"};word-break:break-all;">${esc(f.raw_model || "—")}</span>
            </td>
            <td style="white-space:nowrap;">
              <span class="inline-tag" title="${esc(f.model)}">
                <span class="dot" style="background:${mColor};width:6px;height:6px;"></span>
                <span>${esc(f.model_label || f.model)}</span>
              </span>
            </td>
            <td style="white-space:nowrap;">
              <span class="inline-tag">
                <span class="dot" style="background:${aColor};width:6px;height:6px;"></span>
                <span>${esc(f.agent || f.source)}</span>
              </span>
            </td>
            <td class="num mono">
              <div>${esc(fmtInt(f.calls || 0))}</div>
              <div class="row-sub">${esc(t("common.sessionsShort", { n: fmtInt(f.sessions || 0) }))}</div>
            </td>
            <td class="num mono" title="${esc(fmtTokensExact(f.tokens || 0))}">
              <div>${esc(fmtTokens(f.tokens || 0))}</div>
              <div class="row-sub">${esc(t("sess.newPrefix", { val: fmtTokens(f.fresh || 0) }))}</div>
            </td>
            ${renderSpeedCell(f)}
            <td class="num">
              <div class="mono" style="font-weight:550;">${esc(fmtPct(f.hit_rate || 0))}</div>
              <div class="mini-bar" style="width:52px;margin-left:auto;margin-top:4px;">
                <div class="mini-bar-fill" style="width:${hitPct.toFixed(1)}%;background:#34c787;"></div>
              </div>
            </td>
            <td class="num mono" style="white-space:nowrap;color:var(--text-muted);font-size:12px;" title="${f.last ? esc(fmtClockFull(f.last, tz)) : ""}">
              ${f.last ? esc(fmtClock(f.last, tz)) : "—"}
            </td>
            <td class="num">
              <button type="button" class="btn btn-ghost btn-sm" data-inspect-fp="${esc(f.fingerprint)}">${esc(t("models.fpInspectBtn"))}</button>
            </td>
          </tr>
        `;
      })
      .join("");

    fpTbody.querySelectorAll("[data-fp-val]").forEach((tr) => {
      tr.addEventListener("click", () => {
        const val = tr.dataset.fpVal;
        if (val) actions.setFilter?.("fingerprint", val);
      });
    });
    fpTbody.querySelectorAll("[data-inspect-fp]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const val = btn.dataset.inspectFp;
        if (val) {
          actions.setFilter?.("fingerprint", val, { forceOn: true });
          actions.setView?.("calls");
        }
      });
    });
  };
  renderFingerprintsTable();

  const fpSearchInput = root.querySelector("#fpSearchInput");
  if (fpSearchInput) {
    fpSearchInput.addEventListener("input", () => {
      fpSearch = fpSearchInput.value;
      actions.updateUI?.({ fpSearch }, { rerender: false });
      renderFingerprintsTable();
    });
  }

  const fpFilterWrap = root.querySelector("#fpVariantFilter");
  if (fpFilterWrap) {
    fpFilterWrap.querySelectorAll("[data-fp-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        fpMode = btn.dataset.fpFilter;
        actions.updateUI?.({ fpMode }, { rerender: false });
        fpFilterWrap.querySelectorAll("[data-fp-filter]").forEach((b) => {
          b.classList.toggle("active", b.dataset.fpFilter === fpMode);
        });
        const thumb = fpFilterWrap.querySelector(":scope > .seg-thumb");
        if (thumb && btn.offsetWidth > 0) {
          thumb.style.width = `${btn.offsetWidth}px`;
          thumb.style.transform = `translateX(${btn.offsetLeft}px)`;
        }
        renderFingerprintsTable();
      });
    });
  }

  if (fpSortSelect) {
    fpSortSelect.addEventListener("change", () => {
      fpSort = fpSortSelect.value;
      actions.updateUI?.({ fpSort }, { rerender: false });
      renderFingerprintsTable();
    });
  }
  if (fpSortDirBtn) {
    fpSortDirBtn.addEventListener("click", () => {
      fpSortDir = fpSortDir === "desc" ? "asc" : "desc";
      actions.updateUI?.({ fpSortDir }, { rerender: false });
      renderFingerprintsTable();
    });
  }
  if (fpHeadRow) {
    fpHeadRow.querySelectorAll("[data-fp-sort]").forEach((th) => {
      th.addEventListener("click", () => {
        const key = th.dataset.fpSort;
        if (fpSort === key) {
          fpSortDir = fpSortDir === "desc" ? "asc" : "desc";
        } else {
          fpSort = key;
          fpSortDir = key === "fingerprint" ? "asc" : "desc";
        }
        actions.updateUI?.({ fpSort, fpSortDir }, { rerender: false });
        renderFingerprintsTable();
      });
    });
  }
}
