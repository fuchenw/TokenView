import { colorForAgent, colorForModel, colorOverrides, esc, saveColors, TYPE_META } from "../format.js";
import { getLang, t } from "../i18n.js";

export function editColors(data, actions) {
  const zh = getLang() === "zh";
  const dialog = document.createElement("dialog");
  dialog.className = "color-editor";
  dialog.setAttribute("aria-labelledby", "color-editor-title");
  let draft = colorOverrides();
  const section = (kind, title, items, fallback) => {
    if (!items?.length) return "";
    const rows = items.map(({ id, label }) => {
      const key = kind + ":" + id.trim().toLowerCase();
      const base = fallback(id, true);
      const value = draft[key] || base;
      return `<label title="${esc(id)}">
        <input type="color" data-key="${esc(key)}" data-base="${base}" value="${value}" aria-label="${esc(label || id)}">
        <span>${esc(label || id)}</span><code>${value}</code></label>`;
    });
    return `<h3>${esc(title)}</h3><div class="color-grid">${rows.join("")}</div>`;
  };
  const types = Object.entries(TYPE_META).map(([id, info]) => ({ id, label: info.label }));
  dialog.innerHTML = `<form method="dialog">
    <header><strong id="color-editor-title">${zh ? "自定义颜色" : "Customize colors"}</strong>
      <p>${zh ? "点击色块修改，设置保存在当前浏览器。" : "Choose a swatch. Changes stay in this browser."}</p></header>
    <div class="color-list">
      ${section("agent", "Agent", data.focus_options?.agents || data.by_agent, colorForAgent)}
      ${section("model", t("filter.kind.model"), data.focus_options?.models || data.by_model, colorForModel)}
      ${section("type", zh ? "Token 类型" : "Token types", types, (key) => TYPE_META[key].fallback)}
    </div>
    <footer><button class="btn btn-ghost" type="button" data-reset>${zh ? "恢复全部默认" : "Reset all"}</button>
      <button class="btn" value="cancel">${zh ? "取消" : "Cancel"}</button>
      <button class="btn btn-primary" value="save">${zh ? "保存" : "Save"}</button></footer>
    </form>`;
  dialog.addEventListener("keydown", (event) => event.stopPropagation());
  dialog.addEventListener("input", ({ target }) => {
    draft[target.dataset.key] = target.value;
    target.parentNode.querySelector("code").textContent = target.value;
  });
  dialog.querySelector("[data-reset]").onclick = () => {
    draft = {};
    for (const input of dialog.querySelectorAll("input")) {
      input.value = input.dataset.base;
      input.parentNode.querySelector("code").textContent = input.value;
    }
  };
  dialog.onclose = () => {
    dialog.remove();
    if (dialog.returnValue !== "save") return;
    try { saveColors(draft); }
    catch { actions.toast(zh ? "浏览器无法保存配色" : "Browser storage unavailable", "warn"); return; }
    actions.updateUI({});
  };
  document.body.appendChild(dialog);
  dialog.showModal();
}
