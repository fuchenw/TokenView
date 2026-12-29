/* TokenView — API Client (Zero Dependencies, Native ES Module) */

import { t } from "./i18n.js";

const DEFAULT_TIMEOUT_MS = 25000;

/**
 * Omit inactive filters. An explicit range=all overrides the server's 7d default.
 */
function buildUrl(path, params) {
  const base = typeof window !== "undefined" && window.location ? window.location.origin : "http://127.0.0.1:8787";
  const url = new URL(path, base);
  if (params && typeof params === "object") {
    for (const [key, value] of Object.entries(params)) {
      if (value === undefined || value === null || value === "" || (value === "all" && key !== "range")) continue;
      if (typeof value === "boolean") {
        if (value) url.searchParams.set(key, "1");
        continue;
      }
      url.searchParams.set(key, String(value));
    }
  }
  return url;
}

/**
 * Perform a JSON request with timeout + optional external AbortSignal support.
 */
async function requestJSON(path, { params, method = "GET", body, signal, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const url = buildUrl(path, params);
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const onExternalAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) {
      clearTimeout(timer);
      const err = new Error(t("api.aborted"));
      err.name = "AbortError";
      throw err;
    }
    signal.addEventListener("abort", onExternalAbort, { once: true });
  }

  const init = {
    method,
    cache: "no-store",
    signal: controller.signal,
    headers: { Accept: "application/json" },
  };

  if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }

  try {
    const response = await fetch(url.toString(), init);
    if (!response.ok) {
      let detail = "";
      const contentType = response.headers.get("content-type") || "";
      try {
        if (contentType.includes("application/json")) {
          const payload = await response.json();
          detail = payload?.error || payload?.message || payload?.detail || "";
        } else {
          detail = (await response.text()).trim().slice(0, 240);
        }
      } catch (_) {
        /* ignore body parse error */
      }
      const err = new Error(detail ? `HTTP ${response.status}: ${detail}` : `HTTP ${response.status} ${response.statusText || t("api.failed")}`.trim());
      err.status = response.status;
      throw err;
    }
    return await response.json();
  } catch (err) {
    if (err && err.name === "AbortError") {
      if (timedOut) {
        const timeoutErr = new Error(t("api.timeout", { sec: Math.round(timeoutMs / 1000), path }));
        timeoutErr.code = "ETIMEDOUT";
        throw timeoutErr;
      }
      throw err;
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (signal) {
      signal.removeEventListener("abort", onExternalAbort);
    }
  }
}

/**
 * Fetch aggregated overview telemetry.
 * @param {Record<string, unknown>} [params]
 * @param {{ force?: boolean, signal?: AbortSignal }} [options]
 */
export function fetchOverview(params = {}, { force = false, signal } = {}) {
  const query = { ...params };
  if (force || query.force === true || query.force === 1 || query.force === "1") {
    query.force = 1;
  } else {
    delete query.force;
  }
  return requestJSON("/api/overview", { params: query, signal });
}

/**
 * Fetch paginated raw call log rows.
 * @param {Record<string, unknown>} [params]
 * @param {{ signal?: AbortSignal }} [options]
 */
export function fetchCalls(params = {}, { signal } = {}) {
  return requestJSON("/api/calls", { params, signal });
}

/**
 * Fetch turn-by-turn detail for a single session.
 * @param {string} source
 * @param {string} id
 * @param {{ signal?: AbortSignal }} [options]
 */
export function fetchSession(source, id, { signal } = {}) {
  if (!id) {
    return Promise.reject(new Error("fetchSession requires a non-empty session id"));
  }
  const params = { id };
  if (source && source !== "all") params.source = source;
  return requestJSON("/api/session", { params, signal });
}

/**
 * Fetch server configuration (timezone list & active timezone).
 * @param {{ signal?: AbortSignal }} [options]
 */
export function fetchConfig({ signal } = {}) {
  return requestJSON("/api/config", { signal });
}

export function refreshAgy() {
  return requestJSON("/api/agy/refresh", { method: "POST", body: {}, timeoutMs: 42000 });
}

/**
 * Persist active timezone to server config.
 * @param {string} timezone
 */
export function saveTimezone(timezone) {
  return requestJSON("/api/config", {
    method: "POST",
    body: { timezone },
  });
}

/**
 * Save or update a model's pricing entry in prices.json.
 * @param {Record<string, unknown>} payload
 */
export function saveModelPrice(payload) {
  return requestJSON("/api/prices", {
    method: "POST",
    body: payload,
  });
}
