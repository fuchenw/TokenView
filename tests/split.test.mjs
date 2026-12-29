import test from "node:test";
import assert from "node:assert/strict";
import { splitData, splitRects } from "../web/js/split.js";
import { renderTimeSeries } from "../web/js/charts.js";
import { colorForModel, colorForAgent, colorForProvider, colorForSub, TYPE_META, saveColors } from "../web/js/format.js";

test("brand colors follow the theme, keep model families distinct and respect overrides", () => {
  globalThis.localStorage = { setItem() {} };
  try {
    for (const theme of ["light", "dark"]) {
      globalThis.document = { documentElement: { dataset: { theme } } };
      assert.equal(colorForAgent("OpenCode"), theme === "light" ? "#1f1f1f" : "#eeeeee");
      assert.equal(colorForAgent("Antigravity"), colorForProvider("google"));
      assert.equal(colorForAgent("Claude Code"), colorForProvider("anthropic"));
      assert.equal(colorForAgent("Codex"), colorForSub("chatgpt"));
      const ids = ["gemini-4-neon", "gemini-4-helium", "gemini-4-hydrogen", "gpt-6.3-astra", "gpt-6.2-sol", "codex-auto-review", "deepseek-v4.1-flash", "claude-sonnet-5-5"];
      assert.equal(new Set(ids.map(id => colorForModel(id))).size, ids.length);
      assert.equal(colorForModel("openai/gpt-6.3-astra"), colorForModel("gpt-6.3-astra"));
      saveColors({ "agent:codex": "#ae1234", "model:gpt-6.3-astra": "#ed2345" });
      assert.equal(colorForAgent("Codex"), "#ae1234");
      assert.equal(colorForModel("gpt-6.3-astra"), "#ed2345");
      saveColors({});
    }
  } finally {
    delete globalThis.localStorage;
    delete globalThis.document;
  }
});

const bucket = {
  key: "2026-12-01",
  by_agent: { A: 60, B: 40 },
  agent_models: {
    A: { shared: { tokens: 10, cost: 0.3 }, second: { tokens: 50, cost: 0.1 } },
    B: { shared: { tokens: 40, cost: 0.2 } },
  },
};

test("one shared model keeps separate per-agent contributions; total counted once", () => {
  const { rows: [row], models } = splitData([bucket], "tokens", new Set(), {});
  assert.equal(row.visibleTotal, 100);
  assert.equal(models.length, 2);
  assert.equal(row.parts.A.find(p => p.id === "shared").val, 10);
  assert.equal(row.parts.B[0].val, 40);
  assert.equal(splitData([bucket], "tokens", new Set(["model:shared"]), {}).rows[0].visibleTotal, 50);
  assert.equal(splitData([bucket], "cost", new Set(["B"]), {}).rows[0].visibleTotal, 0.4);
  const svg = splitRects({ key: "A", color: "#00ff00" }, row.parts.A, 0, 40, 10, 100);
  assert.equal((svg.match(/<rect /g) || []).length, 3);
  assert.ok(!svg.includes("NaN"));
});

test("paired chart has two halves and normal chart still has single bars", () => {
  const stage = { clientWidth: 680, querySelector: () => null };
  const legend = { querySelectorAll: () => [] };
  for (const dimension of ["paired", "agent"]) {
    renderTimeSeries(stage, legend, { buckets: [bucket], dimension });
    assert.equal((stage.innerHTML.match(/class="tv-bar-seg"/g) || []).length, dimension === "paired" ? 5 : 2);
    assert.equal(legend.innerHTML.includes("model:shared"), dimension === "paired");
  }
});

test("per-kind overrides are validated, persisted and reset", () => {
  let stored;
  globalThis.localStorage = { setItem: (_, value) => { stored = value; } };
  try {
    saveColors({ "agent:a": "#001122", "model:a": "#334455", "type:output": "#abcdef", bad: "url(x)" });
    assert.equal(colorForAgent("A"), "#001122");
    assert.equal(colorForModel("A"), "#334455");
    assert.equal(TYPE_META.output.color, "#abcdef");
    assert.equal(JSON.parse(stored).bad, undefined);
    saveColors({});
    assert.equal(TYPE_META.output.color, TYPE_META.output.fallback);
  } finally {
    delete globalThis.localStorage;
  }
});
