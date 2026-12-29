import { esc, fmtClockFull, fmtTokens, fmtTokensExact } from "../format.js";
import { getLang } from "../i18n.js";

export function renderAgy(data, zone, busy = false) {
  if (!data) return "";
  const zh = getLang() === "zh";
  const clock = (ms) => esc(fmtClockFull(ms, zone));
  const when = data.at ? clock(data.at) : (zh ? "暂无快照" : "No snapshot yet");
  const title = busy ? (zh ? "查询中…" : "Checking…") : (zh ? "联网刷新 AGY" : "Refresh AGY online");
  const rows = (data.groups || []).map(({ name, windows }) => {
    const cells = ["5h", "weekly"].map((key) => {
      const item = windows[key];
      const label = key === "5h" ? (zh ? "5 小时" : "5 hours") : (zh ? "每周" : "Weekly");
      const expired = item?.end && item.end <= data.now;
      const left = expired ? (zh ? "待刷新" : "Refresh needed") : !item ? "—"
        : zh ? `剩余 ${item.left}%` : `${item.left}% left`;
      const reset = item?.end ? clock(item.end) : (zh ? "未提供" : "Unavailable");
      const shade = item?.left <= 10 ? "danger" : item?.left <= 25 ? "warn" : "good";
      return `<div class="limit-meter">
        <div><span>${label}</span><strong>${left}</strong></div>
        <div class="limit-track" aria-hidden="true">${item && !expired ? `<i style="width:${item.left}%;background:var(--${shade})"></i>` : ""}</div>
        <small>${zh ? "重置" : "Reset"} · ${reset}</small></div>`;
    }).join("");
    return `<div class="limit-grid agy-group"><strong>${esc(name)}</strong>${cells}</div>`;
  }).join("");
  return `<section class="panel limit-panel" aria-label="Antigravity">
    <div class="limit-head"><strong>AGY · ${zh ? "额度快照" : "Limit snapshot"}</strong>
      <small>${zh ? "官方 CLI" : "Official CLI"} · ${when}</small>
      <button class="btn btn-sm" type="button" id="refreshAgy" ${busy ? "disabled" : ""}>${title}</button>
    </div>${rows}</section>`;
}

// Independent of the date and agent filters on the usage charts.
export function renderLimits(data, zone) {
  if (!data) return "";
  const { short, week, archives, at } = data;
  const zh = getLang() === "zh";
  const clock = (ms) => esc(fmtClockFull(ms, zone));
  const warning = archives?.failed
    ? `<p class="limit-warning">${zh ? "压缩日志读取失败" : "Unreadable archives"} · ${archives.failed} / ${archives.total}</p>` : "";
  if (!short && !week) return warning;
  const meter = (window, label) => {
    if (!window) return "";
    const left = Math.round((100 - window.used) * 100) / 100;
    const value = window.expired ? (zh ? "等待新记录" : "Awaiting update")
      : (zh ? `剩余 ${left}%` : `${left}% left`);
    const shade = left <= 10 ? "danger" : left <= 25 ? "warn" : "info";
    return `<div class="limit-meter">
      <div><span>${label}</span><strong>${value}</strong></div>
      <div class="limit-track" aria-hidden="true">${window.expired ? "" : `<i style="width:${left}%;background:var(--${shade})"></i>`}</div>
      <small>${zh ? "重置" : "Reset"} · ${clock(window.end)}</small>
    </div>`;
  };
  const total = week ? `<div class="limit-total">
    <span>${zh ? "本机周窗口用量" : "Local weekly window"}</span>
    <strong title="${fmtTokensExact(week.tokens)}">${fmtTokens(week.tokens)} Token</strong>
    <small>${zh ? "从" : "From"} ${clock(week.start)}</small>
  </div>` : "";
  return `<section class="panel limit-panel" aria-label="Codex">
    <div class="limit-head"><strong>Codex · ${zh ? "额度快照" : "Limit snapshot"}</strong>
      <small>${zh ? "日志时间" : "Recorded"} · ${clock(at)}</small></div>
    <div class="limit-grid">${meter(short, zh ? "5 小时" : "5 hours")}${meter(week, zh ? "每周" : "Weekly")}${total}</div>
    <small>${zh ? "独立于页面筛选。周起点按重置时间回推 7 天，仅统计本机 Codex，含缓存。" : "Independent of filters. Local Codex tokens, including cache, in the 7 days ending at reset."}
      ${week ? `${zh ? "缓存读取" : "Cache reads"} ${fmtTokens(week.cached)} · ${zh ? "输出" : "Output"} ${fmtTokens(week.output)}` : ""}
      ${archives?.total ? ` · ${zh ? "压缩日志" : "Archives"} ${archives.total - archives.failed - (archives.skipped || 0)}/${archives.total}` : ""}
      ${archives?.skipped ? ` · ${zh ? "已排除或待确认" : "Excluded or deferred"} ${archives.skipped}` : ""}
    </small>${warning}
  </section>`;
}
