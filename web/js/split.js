import { colorForModel, esc } from "./format.js";

// Keep the full legend even when every model in an agent is hidden.
export function splitData(buckets, metric, hidden, modelMeta) {
  const totals = new Map();
  for (const bucket of buckets) {
    for (const models of Object.values(bucket.agent_models || {})) {
      for (const [id, pair] of Object.entries(models)) {
        if (pair[metric] > 0) totals.set(id, (totals.get(id) || 0) + pair[metric]);
      }
    }
  }
  const models = [...totals].sort((a, b) => b[1] - a[1]).map(([id, total]) => ({
    id, total, key: "model:" + id, label: modelMeta[id]?.label || id, color: colorForModel(id),
  }));
  const rows = buckets.map((bucket) => {
    const values = Object.create(null);
    const parts = Object.create(null);
    let visibleTotal = 0;
    for (const [agent, pairs] of Object.entries(bucket.agent_models || {})) {
      if (hidden.has(agent)) continue;
      const segments = [];
      let sum = 0;
      for (const model of models) {
        const val = pairs[model.id]?.[metric];
        if (!(val > 0) || hidden.has(model.key)) continue;
        segments.push({ ...model, val });
        sum += val;
      }
      values[agent] = sum;
      parts[agent] = segments;
      visibleTotal += sum;
    }
    return { bucket, values, parts, visibleTotal };
  });
  return { models, rows };
}

// Both halves use the same interval; derive the last edge from the parent
// so rounding and fractional costs can never introduce a seam.
export function splitRects(agent, parts, x, width, top, bottom) {
  const gap = Math.min(2, width * 0.08);
  const half = (width - gap) / 2;
  const height = bottom - top;
  const inset = Math.min(1, height * 0.04);
  const rect = (series, left, y, h) =>
    `<rect class="tv-bar-seg" data-series="${esc(series.key)}" data-agent="${esc(agent.key)}" x="${left}" y="${y}" width="${half}" height="${h}" rx="${Math.min(2, h / 5, half / 4)}" fill="${esc(series.color)}"/>`;
  let svg = rect(agent, x, top + inset, height - 2 * inset);
  const total = parts.reduce((sum, part) => sum + part.val, 0);
  let cursor = bottom - inset;
  for (const [i, part] of parts.entries()) {
    const y = i === parts.length - 1 ? top + inset : cursor - (height - 2 * inset) * part.val / total;
    const pad = Math.min(0.55, (cursor - y) * 0.06);
    const upper = y + (i === parts.length - 1 ? 0 : pad);
    svg += rect(part, x + half + gap, upper, Math.max(0, cursor - upper - (i ? pad : 0)));
    cursor = y;
  }
  return svg;
}
