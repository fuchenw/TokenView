// Chart adaptations, not official model identifiers. OpenCode's neutral
// pair follows https://opencode.ai/brand. Keys stay stable across filters.
const families = {
  openai: ["#09866c", "#32c59b"],
  google: ["#3274dc", "#72a6ff"],
  anthropic: ["#c65c39", "#ed9270"],
  opencode: ["#1f1f1f", "#eeeeee"],
  deepseek: ["#425cf3", "#8295ff"],
  minimax: ["#d53862", "#ff7491"],
};

const aliases = {
  codex: "openai", chatgpt: "openai", antigravity: "google", "google-ai": "google",
  "gemini cli": "google", "gemini-cli": "google", gemini_cli: "google",
  claude: "anthropic", "claude code": "anthropic", "claude-code": "anthropic",
  "open code": "opencode",
};

// Each entry is [light, dark]. Prefer a specific version over its family.
const models = {
  "gemini-4-neon": ["#6154ce", "#9a8bff"],
  "gemini-4-helium": ["#1499c6", "#4ec7ee"],
  "gemini-4-hydrogen": ["#ad54bd", "#db8fea"],
  "gemini-pro-orchestrator-neon": ["#9356bc", "#c985ec"],
  "gpt-6.3-astra": ["#13a578", "#55dbac"],
  "gpt-6.2-astra": ["#009588", "#30c6b7"],
  "gpt-6-astra": ["#087764", "#25b188"],
  "gpt-6.2-sol": ["#09636b", "#53aebb"],
  "gpt-6.1-sol": ["#1a8179", "#28afbd"],
  "gpt-5.6-sol": ["#248f96", "#6ec8d2"],
  "gpt-6.1-terra": ["#197449", "#45bc77"],
  "gpt-5.6-terra": ["#417f59", "#7cc49b"],
  "gpt-6-luna": ["#50a45f", "#87d78d"],
  "codex-auto-review": ["#639630", "#a1ce59"],
  "gpt-5-codex-mini": ["#519b80", "#8edab9"],
  "gpt-5.1-codex-max": ["#185445", "#6daa99"],
  "gpt-5.2-codex": ["#007f85", "#42bdc6"],
  "gpt-5.1-codex": ["#36a16d", "#66d997"],
  "gpt-5-codex": ["#137956", "#77cd9d"],
  "gpt-5.2": ["#268567", "#64be95"],
  "claude-opus-4-6": ["#a55442", "#d5846e"],
  "claude-opus-4-7": ["#ba4931", "#f78265"],
  "claude-opus-4-8": ["#d36a42", "#fa9e70"],
  "claude-sonnet-4-6": ["#c77a18", "#eeb552"],
};

const variants = [
  [/gemini.*helium/, ["#1499c6", "#4ec7ee"]],
  [/gemini.*neon/, ["#6154ce", "#9a8bff"]],
  [/gemini.*hydrogen/, ["#ad54bd", "#db8fea"]],
  [/gemini.*flash/, ["#2486bb", "#75cff8"]],
  [/gemini/, families.google],
  [/claude.*sonnet/, ["#dd7b20", "#ffad4f"]],
  [/claude.*haiku/, ["#bc824e", "#f3c194"]],
  [/claude/, families.anthropic],
  [/deepseek.*pro/, ["#2541c0", "#657fff"]],
  [/deepseek/, families.deepseek],
  [/minimax/, families.minimax],
  [/gpt|codex|^o[134]\b/, families.openai],
];

function tone(pair) {
  return pair[typeof document !== "undefined" && document.documentElement?.dataset?.theme === "dark" ? 1 : 0];
}

export function brandColor(key) {
  const id = Object.hasOwn(aliases, key) ? aliases[key] : key;
  return Object.hasOwn(families, id) ? tone(families[id]) : null;
}

export function modelColor(key) {
  const id = key.split("/").pop();
  if (Object.hasOwn(models, id)) return tone(models[id]);
  const match = variants.find(([pattern]) => pattern.test(id));
  return match ? tone(match[1]) : null;
}
