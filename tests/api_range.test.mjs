import assert from "node:assert/strict";
import test from "node:test";
import { fetchCalls, fetchOverview } from "../web/js/api.js";

test("all-time requests keep range=all and omit inactive filters", async (t) => {
  t.mock.method(globalThis, "fetch", async (url) => Response.json(url));
  for (const request of [fetchOverview, fetchCalls]) {
    for (const range of ["7d", "30d", "all"]) {
      const url = new URL(await request({ range, agent: "all" }));
      assert.equal(url.searchParams.get("range"), range);
      assert.equal(url.searchParams.has("agent"), false);
    }
  }
});
