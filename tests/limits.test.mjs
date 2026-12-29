import assert from "node:assert/strict";
import test from "node:test";
import { renderLimits } from "../web/js/views/limits.js";
import { setLang } from "../web/js/i18n.js";
import { fmtTokens } from "../web/js/format.js";

test("localized units and expired quota snapshots", () => {
  setLang("zh");
  assert.equal(fmtTokens(13156286277), "131.56亿");
  assert.equal(fmtTokens(123456), "12.35万");
  assert.equal(renderLimits(null), "");
  const week = { start: 1798517953000, end: 1799122753000, used: 1, tokens: 123456 };
  const data = { week, at: week.start, archives: { total: 506, failed: 0 } };
  assert.match(renderLimits(data), /剩余 99%/);
  assert.match(renderLimits(data), /506\/506/);
  week.expired = true;
  assert.doesNotMatch(renderLimits(data), /99%/);
  setLang("en");
  assert.match(renderLimits(data), /Awaiting update/);
  assert.equal(fmtTokens(1960000000), "1.96B");
});
