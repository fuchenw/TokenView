"""SQL aggregation, DST-safe time bucketing, insights, and API payload builders."""

import datetime as dt
import os
import time

from .config import (
    HOME,
    cost_of,
    get_prices,
    infer_provider,
    is_variant_fingerprint,
    model_label,
    model_rates,
    price_for,
    subscription_by_id,
    subscription_of,
    zone,
    zone_clock_dt,
    zone_has_dst,
    zone_id,
    zone_label,
    zone_ms,
    zone_now,
    zone_offset,
)
from .ingest import SOURCE_INFO, source_states
from . import limits

TYPES = ("input", "cache_write", "cache_read", "output")

CONTEXT_BRACKETS = (
    {"id": "lt32k", "label": "<32K", "min": 0, "max": 32000},
    {"id": "32k_100k", "label": "32K–100K", "min": 32000, "max": 100000},
    {"id": "100k_200k", "label": "100K–200K", "min": 100000, "max": 200000},
    {"id": "200k_400k", "label": "200K–400K", "min": 200000, "max": 400000},
    {"id": "400k_600k", "label": "400K–600K", "min": 400000, "max": 600000},
    {"id": "gt600k", "label": "600K+", "min": 600000, "max": None},
)

BUCKET_SQL = {
    "day": "date(time/1000,'unixepoch','localtime')",
    "hour": "strftime('%Y-%m-%d %H', time/1000,'unixepoch','localtime')",
    "session": "session",
    None: "''",
}

GROUP_SQL = (
    "SELECT %(bucket)s AS bucket, source, agent, provider, model, "
    "CASE WHEN reported_cost IS NOT NULL THEN 1 ELSE 0 END AS has_rc, "
    "COUNT(*) AS n, SUM(input) AS i, SUM(cache_read) AS cr, SUM(cache_write) AS cw, "
    "SUM(cache_write_1h) AS cw1, SUM(output) AS o, "
    "SUM(COALESCE(reported_cost, 0.0)) AS rc, "
    "MIN(time) AS t0, MAX(time) AS t1, MAX(input+cache_read+cache_write) AS ctx, "
    "SUM(CASE WHEN duration_ms IS NOT NULL AND duration_ms > 0 AND output > 0 THEN 1 ELSE 0 END) AS dur_n, "
    "SUM(CASE WHEN duration_ms IS NOT NULL AND duration_ms > 0 AND output > 0 THEN duration_ms ELSE 0 END) AS dur_ms, "
    "SUM(CASE WHEN duration_ms IS NOT NULL AND duration_ms > 0 AND output > 0 THEN output ELSE 0 END) AS dur_out, "
    "SUM(CASE WHEN ttft_ms IS NOT NULL AND ttft_ms > 0 THEN 1 ELSE 0 END) AS ttft_n, "
    "SUM(CASE WHEN ttft_ms IS NOT NULL AND ttft_ms > 0 THEN ttft_ms ELSE 0 END) AS ttft_ms, "
    "SUM(CASE WHEN duration_ms IS NOT NULL AND ttft_ms IS NOT NULL AND output > 0 "
    "AND (duration_ms - ttft_ms) >= 50 AND ttft_ms * 20 < duration_ms * 19 "
    "THEN (duration_ms - ttft_ms) ELSE 0 END) AS dec_ms, "
    "SUM(CASE WHEN duration_ms IS NOT NULL AND ttft_ms IS NOT NULL AND output > 0 "
    "AND (duration_ms - ttft_ms) >= 50 AND ttft_ms * 20 < duration_ms * 19 "
    "THEN output ELSE 0 END) AS dec_out "
    "FROM events WHERE %(where)s GROUP BY bucket, source, agent, provider, model, has_rc"
)


def _call_speed(output, duration_ms, ttft_ms=None):
    """Return (tps, decode_tps) for one call; None when timing is unavailable."""
    out = int(output or 0)
    tps = None
    decode_tps = None
    if duration_ms and duration_ms > 0 and out > 0:
        tps = round(out * 1000.0 / duration_ms, 1)
        if ttft_ms and ttft_ms > 0 and (duration_ms - ttft_ms) >= 50 and ttft_ms * 20 < duration_ms * 19:
            decode_tps = round(out * 1000.0 / (duration_ms - ttft_ms), 1)
    return tps, decode_tps

SESSION_RETURN_LIMIT = 1000


def arg(query, name, default="all"):
    return (query.get(name) or [default])[0]


def _parse_iso_date(raw):
    text = (raw or "").strip()
    if not text:
        return None
    if len(text) != 10:
        raise ValueError("date must be YYYY-MM-DD: " + text)
    try:
        return dt.date.fromisoformat(text)
    except ValueError:
        raise ValueError("invalid date (expected YYYY-MM-DD): " + text)


def parse_range(query):
    """Return time window start/end (ms), bucket unit, and previous equal-duration comparison window."""
    value = (query.get("range") or ["7d"])[0]
    now = zone_now()
    midnight = dt.datetime(now.year, now.month, now.day)
    unit = "day"
    end_ms = None
    from_str = None
    to_str = None

    if value == "custom":
        raw_from = (query.get("from") or [""])[0].strip()
        raw_to = (query.get("to") or [""])[0].strip()
        start_d = _parse_iso_date(raw_from)
        end_d = _parse_iso_date(raw_to)
        if start_d is None and end_d is None:
            raise ValueError("custom range requires 'from' date (YYYY-MM-DD)")
        if start_d is None:
            start_d = end_d
        if end_d is None:
            end_d = now.date()
        if start_d > end_d:
            raise ValueError("'from' date must be on or before 'to' date")
        start = dt.datetime(start_d.year, start_d.month, start_d.day)
        end_dt = dt.datetime(end_d.year, end_d.month, end_d.day) + dt.timedelta(days=1)
        start_ms = zone_ms(start)
        end_ms = zone_ms(end_dt)
        span_days = (end_d - start_d).days + 1
        unit = "hour" if span_days <= 2 else "day"
        prev_start = start - dt.timedelta(days=span_days)
        previous = (zone_ms(prev_start), start_ms)
        from_str = start_d.isoformat()
        to_str = end_d.isoformat()
        return {
            "id": "custom",
            "start": start_ms,
            "end": end_ms,
            "from": from_str,
            "to": to_str,
            "unit": unit,
            "previous": previous,
        }

    if value == "24h":
        start = now.replace(minute=0, second=0, microsecond=0) - dt.timedelta(hours=23)
        unit = "hour"
    elif value == "today":
        start, unit = midnight, "hour"
    elif value == "30d":
        start = midnight - dt.timedelta(days=29)
    elif value == "all":
        start = None
    else:
        value, start = "7d", midnight - dt.timedelta(days=6)
    start_ms = zone_ms(start) if start else 0
    now_ms = zone_ms(now)
    previous = (start_ms - (now_ms - start_ms), start_ms) if start else None
    return {
        "id": value,
        "start": start_ms,
        "end": end_ms,
        "from": from_str,
        "to": to_str,
        "unit": unit,
        "previous": previous,
    }


def build_where(
    start,
    end=None,
    source="all",
    kind="all",
    agent="all",
    model="all",
    fingerprint="all",
    subscription="all",
    session="all",
    session_source="all",
    project="all",
    q="",
    unpriced_models=None,
):
    clauses, params = ["time>=?"], [start]
    if end is not None:
        clauses.append("time<?")
        params.append(end)
    if source != "all":
        clauses.append("source=?")
        params.append(source)
    if kind == "other":
        clauses.append("kind NOT IN ('turn','session')")
    elif kind != "all":
        clauses.append("kind=?")
        params.append(kind)
    if agent != "all":
        clauses.append("agent=?")
        params.append(agent)
    if model != "all":
        clauses.append("model=?")
        params.append(model)
    if fingerprint != "all":
        clauses.append("fingerprint=?")
        params.append(fingerprint)
    if unpriced_models is not None:
        # Events with an authoritative reported_cost are already priced.
        if not unpriced_models:
            clauses.append("1=0")
        else:
            clauses.append(
                "(reported_cost IS NULL AND model IN (%s))" % ",".join("?" * len(unpriced_models))
            )
            params.extend(unpriced_models)
    if subscription != "all":
        sources = subscription_by_id(subscription).get("sources") or [subscription]
        clauses.append("source IN (%s)" % ",".join("?" * len(sources)))
        params.extend(sources)
    if session != "all":
        clauses.append("session=?")
        params.append(session)
        if session_source and session_source != "all":
            clauses.append("source=?")
            params.append(session_source)
    if project != "all":
        if project == "-":
            clauses.append(
                "NOT EXISTS (SELECT 1 FROM sessions s WHERE s.source=events.source AND s.id=events.session AND s.project<>'')"
            )
        else:
            clauses.append(
                "EXISTS (SELECT 1 FROM sessions s WHERE s.source=events.source AND s.id=events.session AND s.project=?)"
            )
            params.append(project)
    if q and q != "all":
        text = q.strip()
        if text:
            like = "%" + text + "%"
            clauses.append(
                "(model LIKE ? OR raw_model LIKE ? OR fingerprint LIKE ? OR agent LIKE ? OR session LIKE ? OR EXISTS ("
                "SELECT 1 FROM sessions s WHERE s.source=events.source AND s.id=events.session "
                "AND (s.title LIKE ? OR s.project LIKE ?)))"
            )
            params.extend([like, like, like, like, like, like, like])
    return " AND ".join(clauses), params


def shifted_time_sql(start, end=None):
    """Return (timestamp_expr, sqlite_modifiers) accurate across DST boundaries.

    Uses the fast constant-offset path ONLY for fixed-offset zones (Asia/Shanghai, UTC, etc.).
    Any zone with Daylight Saving Time uses per-row `tvshift(time)` for exact day/hour bucketing.
    """
    if zone() is None:
        return "time/1000", "'unixepoch','localtime'"
    if zone_has_dst():
        return "tvshift(time)", "'unixepoch'"
    tail = end or zone_ms(zone_now())
    return "time/1000 + %d" % (zone_offset(tail) or 0), "'unixepoch'"


def bucket_sql(unit, start, end=None):
    """SQL expression for a bucket key in the configured timezone."""
    if unit not in ("day", "hour") or zone() is None:
        return BUCKET_SQL[unit]
    shifted, mods = shifted_time_sql(start, end)
    if unit == "day":
        return "date(%s,%s)" % (shifted, mods)
    return "strftime('%%Y-%%m-%%d %%H', %s,%s)" % (shifted, mods)


class Group:
    """One SQL group (bucket x source x agent x provider x model x has_rc) with cost computed."""

    __slots__ = (
        "bucket",
        "source",
        "agent",
        "provider",
        "model",
        "calls",
        "input",
        "cache_read",
        "cache_write",
        "cache_write_1h",
        "output",
        "parts",
        "assumed",
        "priced",
        "reported",
        "first",
        "last",
        "ctx_max",
        "speed_calls",
        "duration_ms_sum",
        "speed_output",
        "ttft_calls",
        "ttft_ms_sum",
        "decode_ms_sum",
        "decode_output",
    )

    def __init__(self, row):
        self.bucket = row["bucket"]
        self.source = row["source"]
        self.agent = row["agent"]
        self.model = row["model"]
        self.provider = infer_provider(self.model, fallback=row["provider"])
        self.calls = row["n"]
        self.input = row["i"]
        self.cache_read = row["cr"]
        self.cache_write = row["cw"]
        self.cache_write_1h = row["cw1"]
        self.output = row["o"]
        self.first = row["t0"]
        self.last = row["t1"]
        self.ctx_max = row["ctx"]
        self.speed_calls = int(row["dur_n"] or 0)
        self.duration_ms_sum = int(row["dur_ms"] or 0)
        self.speed_output = int(row["dur_out"] or 0)
        self.ttft_calls = int(row["ttft_n"] or 0)
        self.ttft_ms_sum = int(row["ttft_ms"] or 0)
        self.decode_ms_sum = int(row["dec_ms"] or 0)
        self.decode_output = int(row["dec_out"] or 0)
        price = price_for(self.model)
        self.reported = bool(row["has_rc"])
        self.priced = self.reported or (price is not None)
        self.assumed = (not self.reported) and bool(price and price.get("assumed"))
        self.parts = cost_of(
            price,
            self.input,
            self.cache_read,
            self.cache_write,
            self.cache_write_1h,
            self.output,
            reported_cost=row["rc"] if self.reported else None,
        )

    @property
    def tokens(self):
        return self.input + self.cache_read + self.cache_write + self.output

    @property
    def cost(self):
        return sum(self.parts)


class Acc:
    """Running totals over groups or raw rows."""

    __slots__ = (
        "calls",
        "input",
        "cache_read",
        "cache_write",
        "cache_write_1h",
        "output",
        "parts",
        "estimated_calls",
        "first",
        "last",
        "ctx_max",
        "speed_calls",
        "duration_ms_sum",
        "speed_output",
        "ttft_calls",
        "ttft_ms_sum",
        "decode_ms_sum",
        "decode_output",
    )

    def __init__(self):
        self.calls = self.input = self.cache_read = self.cache_write = self.cache_write_1h = self.output = 0
        self.estimated_calls = self.ctx_max = self.last = 0
        self.speed_calls = self.duration_ms_sum = self.speed_output = 0
        self.ttft_calls = self.ttft_ms_sum = self.decode_ms_sum = self.decode_output = 0
        self.first = None
        self.parts = [0.0, 0.0, 0.0, 0.0]

    def add(self, group):
        self._take(group, group.assumed)

    def add_raw(
        self,
        input_tokens,
        cache_read,
        cache_write,
        cache_write_1h,
        output,
        parts,
        assumed,
        ts,
        duration_ms=None,
        ttft_ms=None,
    ):
        self.calls += 1
        self.input += input_tokens
        self.cache_read += cache_read
        self.cache_write += cache_write
        self.cache_write_1h += cache_write_1h
        self.output += output
        for i in range(4):
            self.parts[i] += parts[i]
        if assumed:
            self.estimated_calls += 1
        if ts is not None and (self.first is None or ts < self.first):
            self.first = ts
        self.last = max(self.last, ts or 0)
        prompt = input_tokens + cache_read + cache_write
        if prompt > self.ctx_max:
            self.ctx_max = prompt
        if duration_ms and duration_ms > 0 and output > 0:
            self.speed_calls += 1
            self.duration_ms_sum += int(duration_ms)
            self.speed_output += int(output)
            if ttft_ms and ttft_ms > 0 and (duration_ms - ttft_ms) >= 50 and ttft_ms * 20 < duration_ms * 19:
                self.decode_ms_sum += int(duration_ms - ttft_ms)
                self.decode_output += int(output)
        if ttft_ms and ttft_ms > 0:
            self.ttft_calls += 1
            self.ttft_ms_sum += int(ttft_ms)

    def merge(self, other):
        self._take(other, False)
        self.estimated_calls += other.estimated_calls

    def _take(self, part, assumed):
        self.calls += part.calls
        self.input += part.input
        self.cache_read += part.cache_read
        self.cache_write += part.cache_write
        self.cache_write_1h += part.cache_write_1h
        self.output += part.output
        for i in range(4):
            self.parts[i] += part.parts[i]
        if assumed:
            self.estimated_calls += part.calls
        if part.first is not None and (self.first is None or part.first < self.first):
            self.first = part.first
        self.last = max(self.last, part.last or 0)
        self.ctx_max = max(self.ctx_max, part.ctx_max or 0)
        self.speed_calls += part.speed_calls
        self.duration_ms_sum += part.duration_ms_sum
        self.speed_output += part.speed_output
        self.ttft_calls += part.ttft_calls
        self.ttft_ms_sum += part.ttft_ms_sum
        self.decode_ms_sum += part.decode_ms_sum
        self.decode_output += part.decode_output

    @property
    def tokens(self):
        return self.input + self.cache_read + self.cache_write + self.output

    @property
    def cost(self):
        return sum(self.parts)

    @property
    def prompt(self):
        return self.input + self.cache_read + self.cache_write

    @property
    def hit_rate(self):
        return self.cache_read / self.prompt if self.prompt else 0.0

    @property
    def tps(self):
        if self.duration_ms_sum > 0 and self.speed_output > 0:
            return round(self.speed_output * 1000.0 / self.duration_ms_sum, 1)
        return None

    @property
    def decode_tps(self):
        if self.decode_ms_sum > 0 and self.decode_output > 0:
            return round(self.decode_output * 1000.0 / self.decode_ms_sum, 1)
        return None

    @property
    def avg_ttft_ms(self):
        if self.ttft_calls > 0:
            return int(round(self.ttft_ms_sum / self.ttft_calls))
        return None

    @property
    def avg_duration_ms(self):
        if self.speed_calls > 0:
            return int(round(self.duration_ms_sum / self.speed_calls))
        return None

    def row(self):
        return {
            "tokens": self.tokens,
            "input": self.input,
            "cache_read": self.cache_read,
            "cache_write": self.cache_write,
            "cache_write_1h": self.cache_write_1h,
            "output": self.output,
            "fresh": self.input + self.cache_write + self.output,
            "cost": round(self.cost, 6),
            "cost_parts": dict(zip(TYPES, (round(v, 6) for v in self.parts))),
            "calls": self.calls,
            "estimated_calls": self.estimated_calls,
            "hit_rate": self.hit_rate,
            "avg_context": self.prompt / self.calls if self.calls else 0,
            "max_context": self.ctx_max,
            "avg_output": self.output / self.calls if self.calls else 0,
            "write_read": self.cache_read / self.cache_write if self.cache_write else None,
            "tps": self.tps,
            "decode_tps": self.decode_tps,
            "avg_ttft_ms": self.avg_ttft_ms,
            "avg_duration_ms": self.avg_duration_ms,
            "speed_calls": self.speed_calls,
            "first": self.first or 0,
            "last": self.last,
        }

    def summary(self):
        return self.row()


def fetch_groups(conn, start, bucket=None, end=None, **filters):
    where, params = build_where(start, end=end, **filters)
    sql = GROUP_SQL % {"bucket": bucket_sql(bucket, start, end), "where": where}
    return [Group(row) for row in conn.execute(sql, params)]


def bump(table, key, value):
    table[key] = table.get(key, 0) + value


def blank_bucket(key):
    return {
        "key": key,
        "tokens": 0,
        "fresh": 0,
        "cost": 0.0,
        "calls": 0,
        "input": 0,
        "cache_read": 0,
        "cache_write": 0,
        "cache_write_1h": 0,
        "output": 0,
        "by_agent": {},
        "agent_models": {},
        "fresh_by_agent": {},
        "cost_by_agent": {},
        "by_subscription": {},
        "fresh_by_subscription": {},
        "cost_by_subscription": {},
        "by_model": {},
        "fresh_by_model": {},
        "cost_by_model": {},
        "by_type": {},
        "fresh_by_type": {},
        "cost_by_type": {},
    }


def _walk(first, last, step, fmt):
    keys, cursor = [], min(first, last)
    while cursor <= last:
        keys.append(cursor.strftime(fmt))
        cursor += step
    return keys


def bucket_keys(unit, start_ms, seen, end_ms=None):
    now = zone_now()
    anchor = zone_clock_dt(max(start_ms, end_ms - 1)) if end_ms is not None else now
    if unit == "hour":
        first = zone_clock_dt(start_ms).replace(minute=0, second=0, microsecond=0)
        last = anchor.replace(minute=0, second=0, microsecond=0)
        return _walk(first, last, dt.timedelta(hours=1), "%Y-%m-%d %H")
    last = dt.datetime(anchor.year, anchor.month, anchor.day)
    if start_ms:
        first = zone_clock_dt(start_ms)
    elif seen:
        first = dt.datetime.fromisoformat(min(seen))
    else:
        first = last
    first = max(dt.datetime(first.year, first.month, first.day), last - dt.timedelta(days=1500))
    return _walk(first, last, dt.timedelta(days=1), "%Y-%m-%d")


def build_buckets(groups, unit, start_ms, end_ms=None):
    by_key = {}
    for group in groups:
        slot = by_key.setdefault(group.bucket, blank_bucket(group.bucket))
        subscription_id = subscription_of(group.source)["id"]
        fresh = group.input + group.cache_write + group.output
        slot["tokens"] += group.tokens
        slot["fresh"] += fresh
        slot["cost"] += group.cost
        slot["calls"] += group.calls
        slot["input"] += group.input
        slot["cache_read"] += group.cache_read
        slot["cache_write"] += group.cache_write
        slot["cache_write_1h"] += group.cache_write_1h
        slot["output"] += group.output
        models = slot["agent_models"].setdefault(group.agent, {})
        pair = models.setdefault(group.model, {"tokens": 0, "cost": 0})
        pair["tokens"] += group.tokens
        pair["cost"] += group.cost
        for dimension, key in (
            ("agent", group.agent),
            ("subscription", subscription_id),
            ("model", group.model),
        ):
            bump(slot["by_" + dimension], key, group.tokens)
            bump(slot["fresh_by_" + dimension], key, fresh)
            bump(slot["cost_by_" + dimension], key, group.cost)
        for name, tokens, cost in zip(
            TYPES, (group.input, group.cache_write, group.cache_read, group.output), group.parts
        ):
            bump(slot["by_type"], name, tokens)
            if name != "cache_read":
                bump(slot["fresh_by_type"], name, tokens)
            bump(slot["cost_by_type"], name, cost)

    out = []
    for key in bucket_keys(unit, start_ms, set(by_key), end_ms=end_ms):
        slot = by_key.get(key) or blank_bucket(key)
        slot["cost"] = round(slot["cost"], 6)
        for name in ("cost_by_agent", "cost_by_subscription", "cost_by_model", "cost_by_type"):
            slot[name] = {k: round(v, 6) for k, v in slot[name].items()}
        out.append(slot)
    return out


def project_label(project):
    if not project:
        return "未记录"
    normalized = str(project).replace("\\", "/").rstrip("/")
    return normalized.rsplit("/", 1)[-1] or "/"


def project_path(project):
    if not project:
        return ""
    proj_s = str(project).replace("\\", "/")
    home_s = str(HOME).replace("\\", "/").rstrip("/")
    if proj_s == home_s or proj_s.startswith(home_s + "/"):
        return "~" + proj_s[len(home_s):]
    return project


def build_heatmap_and_hourly(conn, start, filters, end=None):
    where, params = build_where(start, end=end, **filters)
    ts_expr, mods = shifted_time_sql(start, end=end)
    sql = (
        "SELECT strftime('%w-%H', {ts}, {mods}) AS dh, model, "
        "CASE WHEN reported_cost IS NOT NULL THEN 1 ELSE 0 END AS has_rc, "
        "COUNT(*) AS n, SUM(input) AS i, SUM(cache_read) AS cr, SUM(cache_write) AS cw, "
        "SUM(cache_write_1h) AS cw1, SUM(output) AS o, "
        "SUM(COALESCE(reported_cost, 0.0)) AS rc "
        "FROM events WHERE {where} GROUP BY dh, model, has_rc"
    ).format(ts=ts_expr, mods=mods, where=where)

    heatmap = [
        [{"calls": 0, "tokens": 0, "fresh": 0, "cost": 0.0} for _ in range(24)]
        for _ in range(7)
    ]
    hourly = [
        {"calls": 0, "tokens": 0, "fresh": 0, "cost": 0.0, "cache_read": 0, "prompt": 0}
        for _ in range(24)
    ]
    for row in conn.execute(sql, params):
        dh = row["dh"]
        if not dh or "-" not in dh:
            continue
        w_str, h_str = dh.split("-", 1)
        try:
            dow = (int(w_str) - 1) % 7
            hr = int(h_str)
        except ValueError:
            continue
        if not (0 <= dow < 7 and 0 <= hr < 24):
            continue
        inp, cr, cw, cw1, out = row["i"], row["cr"], row["cw"], row["cw1"], row["o"]
        prompt = inp + cr + cw
        tok = prompt + out
        fresh = inp + cw + out
        parts = cost_of(
            price_for(row["model"]),
            inp,
            cr,
            cw,
            cw1,
            out,
            reported_cost=row["rc"] if row["has_rc"] else None,
        )
        cost_val = sum(parts)

        cell = heatmap[dow][hr]
        cell["calls"] += row["n"]
        cell["tokens"] += tok
        cell["fresh"] += fresh
        cell["cost"] += cost_val

        hslot = hourly[hr]
        hslot["calls"] += row["n"]
        hslot["tokens"] += tok
        hslot["fresh"] += fresh
        hslot["cost"] += cost_val
        hslot["cache_read"] += cr
        hslot["prompt"] += prompt

    for day_row in heatmap:
        for cell in day_row:
            cell["cost"] = round(cell["cost"], 6)

    hourly_profile = [
        {
            "hour": hr,
            "calls": slot["calls"],
            "tokens": slot["tokens"],
            "fresh": slot["fresh"],
            "cost": round(slot["cost"], 6),
            "hit_rate": slot["cache_read"] / slot["prompt"] if slot["prompt"] else 0.0,
        }
        for hr, slot in enumerate(hourly)
    ]
    return heatmap, hourly_profile


def build_context_histogram(conn, start, filters, end=None):
    where, params = build_where(start, end=end, **filters)
    sql = (
        "SELECT CASE "
        "WHEN input+cache_read+cache_write < 32000 THEN 'lt32k' "
        "WHEN input+cache_read+cache_write < 100000 THEN '32k_100k' "
        "WHEN input+cache_read+cache_write < 200000 THEN '100k_200k' "
        "WHEN input+cache_read+cache_write < 400000 THEN '200k_400k' "
        "WHEN input+cache_read+cache_write < 600000 THEN '400k_600k' "
        "ELSE 'gt600k' END AS bracket, model, "
        "CASE WHEN reported_cost IS NOT NULL THEN 1 ELSE 0 END AS has_rc, "
        "COUNT(*) AS n, SUM(input) AS i, SUM(cache_read) AS cr, SUM(cache_write) AS cw, "
        "SUM(cache_write_1h) AS cw1, SUM(output) AS o, "
        "SUM(COALESCE(reported_cost, 0.0)) AS rc "
        "FROM events WHERE %s GROUP BY bracket, model, has_rc"
    ) % where

    acc = {
        b["id"]: {"calls": 0, "tokens": 0, "cost": 0.0, "cache_read": 0, "prompt": 0}
        for b in CONTEXT_BRACKETS
    }
    for row in conn.execute(sql, params):
        slot = acc.get(row["bracket"])
        if not slot:
            continue
        inp, cr, cw, cw1, out = row["i"], row["cr"], row["cw"], row["cw1"], row["o"]
        prompt = inp + cr + cw
        parts = cost_of(
            price_for(row["model"]),
            inp,
            cr,
            cw,
            cw1,
            out,
            reported_cost=row["rc"] if row["has_rc"] else None,
        )
        slot["calls"] += row["n"]
        slot["tokens"] += prompt + out
        slot["cost"] += sum(parts)
        slot["cache_read"] += cr
        slot["prompt"] += prompt

    return [
        {
            "id": b["id"],
            "label": b["label"],
            "min": b["min"],
            "max": b["max"],
            "calls": acc[b["id"]]["calls"],
            "tokens": acc[b["id"]]["tokens"],
            "cost": round(acc[b["id"]]["cost"], 6),
            "hit_rate": acc[b["id"]]["cache_read"] / acc[b["id"]]["prompt"] if acc[b["id"]]["prompt"] else 0.0,
        }
        for b in CONTEXT_BRACKETS
    ]


def _fmt_tok(n):
    if n >= 1_000_000_000:
        return "%.2fB" % (n / 1_000_000_000.0)
    if n >= 1_000_000:
        return "%.1fM" % (n / 1_000_000.0)
    if n >= 1_000:
        return "%.1fK" % (n / 1_000.0)
    return str(int(n))


def build_insights(totals, previous, by_model, hourly_profile, context_histogram, lang="zh"):
    is_en = lang == "en"
    insights = []
    if totals.calls == 0:
        return [{
            "id": "empty",
            "level": "info",
            "title": "No calls match current filters" if is_en else "当前筛选条件下暂无调用记录",
            "detail": (
                "Try expanding the time range or clearing filters to view historical usage."
                if is_en
                else "尝试切换更长的时间范围或清除筛选条件以查看历史用量。"
            ),
        }]

    hit_pct = totals.hit_rate * 100.0
    cache_write_cost = totals.parts[1]
    cache_read_cost = totals.parts[2]
    cache_cost = cache_write_cost + cache_read_cost
    if totals.prompt > 0:
        if totals.hit_rate < 0.5:
            insights.append({
                "id": "cache_low",
                "level": "warn",
                "title": ("Low cache hit rate (%.1f%%)" if is_en else "缓存命中率偏低 (%.1f%%)") % hit_pct,
                "detail": (
                    "Only %s of %s prompt tokens hit cache reads; avoid frequent mid-session model switches or early context truncation."
                    % (_fmt_tok(totals.cache_read), _fmt_tok(totals.prompt))
                    if is_en
                    else "提示总量 %s 中仅 %s 命中缓存读，建议减少会话内频繁切模型或过早截断上下文。"
                    % (_fmt_tok(totals.prompt), _fmt_tok(totals.cache_read))
                ),
                "action": {"kind": "view", "value": "cache", "label": "Inspect cache" if is_en else "排查缓存"},
            })
        else:
            cache_share = (cache_cost / totals.cost * 100.0) if totals.cost > 0 else 0.0
            insights.append({
                "id": "cache_cost",
                "level": "info",
                "title": (
                    "Cache read/write cost $%.2f (%.1f%% of total)"
                    if is_en
                    else "缓存读/写费用 $%.2f（占总费用 %.1f%%）"
                ) % (cache_cost, cache_share),
                "detail": (
                    "%.1f%% cache hit rate across %s prompt tokens ($%.2f read, $%.2f write)."
                    % (hit_pct, _fmt_tok(totals.prompt), cache_read_cost, cache_write_cost)
                    if is_en
                    else "提示总量 %s 中缓存命中率 %.1f%%；缓存读费 $%.2f、缓存写费 $%.2f。"
                    % (_fmt_tok(totals.prompt), hit_pct, cache_read_cost, cache_write_cost)
                ),
                "action": {"kind": "view", "value": "cache", "label": "View cache breakdown" if is_en else "查看缓存明细"},
            })

    unpriced = [m for m in by_model if not m["priced"] and m["tokens"] > 0]
    if unpriced:
        u_tokens = sum(m["tokens"] for m in unpriced)
        u_share = (u_tokens / totals.tokens * 100.0) if totals.tokens else 0.0
        top_u = unpriced[0]
        insights.append({
            "id": "unpriced_models",
            "level": "warn",
            "title": (
                "%d unpriced %s" % (len(unpriced), "model" if len(unpriced) == 1 else "models")
                if is_en
                else "%d 个模型尚未配置单价" % len(unpriced)
            ),
            "detail": (
                "Covers %s tokens (%.1f%% of total), led by %s, currently excluded from cost."
                % (_fmt_tok(u_tokens), u_share, top_u["label"])
                if is_en
                else "涵盖 %s tokens（占总用量 %.1f%%），其中 %s 占比最高，暂未计入成本。"
                % (_fmt_tok(u_tokens), u_share, top_u["label"])
            ),
            "action": {
                "kind": "model",
                "value": top_u["id"],
                "label": ("Filter " if is_en else "筛选 ") + top_u["label"],
            },
        })

    if totals.cache_write > 0 and totals.cache_write_1h > 0:
        ratio_1h = totals.cache_write_1h / totals.cache_write
        if ratio_1h >= 0.15:
            insights.append({
                "id": "cache_write_1h",
                "level": "warn" if ratio_1h >= 0.5 else "info",
                "title": (
                    "1h cache writes make up %.0f%% of cache writes"
                    if is_en
                    else "1h 长缓存写入占缓存写入 %.0f%%"
                ) % (ratio_1h * 100.0),
                "detail": (
                    "%s written to 1h cache tier (out of %s total cache writes), priced higher than the 5m tier."
                    % (_fmt_tok(totals.cache_write_1h), _fmt_tok(totals.cache_write))
                    if is_en
                    else "共写入 %s 的 1h 档位缓存（总缓存写入 %s），该档位费率显著高于 5m 档位。"
                    % (_fmt_tok(totals.cache_write_1h), _fmt_tok(totals.cache_write))
                ),
                "action": {"kind": "view", "value": "cache", "label": "View cache tiers" if is_en else "查看缓存层级"},
            })

    if previous and previous["tokens"] > 0:
        pct = (totals.tokens - previous["tokens"]) / previous["tokens"] * 100.0
        if abs(pct) >= 15.0:
            word = ("up" if pct > 0 else "down") if is_en else ("上升" if pct > 0 else "下降")
            insights.append({
                "id": "period_delta",
                "level": "warn" if pct >= 40.0 else ("info" if pct > 0 else "good"),
                "title": (
                    "Usage %s %.0f%% vs previous period" % (word, abs(pct))
                    if is_en
                    else "本期用量较上期%s %.0f%%" % (word, abs(pct))
                ),
                "detail": (
                    "Current: %s tokens (%s calls) vs previous: %s tokens (%s calls)."
                    % (
                        _fmt_tok(totals.tokens), format(totals.calls, ","),
                        _fmt_tok(previous["tokens"]), format(previous["calls"], ","),
                    )
                    if is_en
                    else "本期 %s tokens（%s 次调用），上期同期 %s tokens（%s 次调用）。"
                    % (
                        _fmt_tok(totals.tokens), format(totals.calls, ","),
                        _fmt_tok(previous["tokens"]), format(previous["calls"], ","),
                    )
                ),
            })

    peak = max(hourly_profile, key=lambda h: h["tokens"], default=None)
    if peak and peak["tokens"] > 0:
        p_share = (peak["tokens"] / totals.tokens * 100.0) if totals.tokens else 0.0
        hr = peak["hour"]
        insights.append({
            "id": "peak_hour",
            "level": "info",
            "title": (
                "Peak activity during %02d:00–%02d:00"
                if is_en
                else "活跃高峰集中在 %02d:00–%02d:00"
            ) % (hr, (hr + 1) % 24),
            "detail": (
                "%s tokens (%.1f%% share), %s calls, %.1f%% cache hit rate."
                % (_fmt_tok(peak["tokens"]), p_share, format(peak["calls"], ","), peak["hit_rate"] * 100.0)
                if is_en
                else "该时段产生 %s tokens（占 %.1f%%）、%s 次调用，缓存命中率 %.1f%%。"
                % (_fmt_tok(peak["tokens"]), p_share, format(peak["calls"], ","), peak["hit_rate"] * 100.0)
            ),
        })

    if len(insights) < 4:
        heavy = [b for b in context_histogram if b["id"] in ("200k_400k", "400k_600k", "gt600k")]
        heavy_calls = sum(b["calls"] for b in heavy)
        if heavy_calls > 0:
            heavy_pct = heavy_calls / totals.calls * 100.0
            insights.append({
                "id": "long_context",
                "level": "warn" if heavy_pct >= 25.0 else "info",
                "title": (
                    "Long context (≥200K) accounts for %.1f%% of calls"
                    if is_en
                    else "超长上下文 (≥200K) 占 %.1f%% 调用"
                ) % heavy_pct,
                "detail": (
                    "%s calls exceeded 200K context, peaking at %s tokens."
                    % (format(heavy_calls, ","), _fmt_tok(totals.ctx_max))
                    if is_en
                    else "共 %s 次调用上下文超过 200K，单次峰值达 %s tokens。"
                    % (format(heavy_calls, ","), _fmt_tok(totals.ctx_max))
                ),
                "action": {"kind": "view", "value": "calls", "label": "Sort by context" if is_en else "按上下文排序"},
            })

    return insights[:5]


def build_fingerprints(conn, start, filters, end=None):
    """Aggregate raw requested models & server-returned backend fingerprints across all sources."""
    where, params = build_where(start, end=end, **filters)
    sql = (
        "SELECT source, agent, provider, model, raw_model, fingerprint, "
        "CASE WHEN reported_cost IS NOT NULL THEN 1 ELSE 0 END AS has_rc, "
        "COUNT(*) AS n, COUNT(DISTINCT session) AS sess_cnt, "
        "SUM(input) AS i, SUM(cache_read) AS cr, SUM(cache_write) AS cw, "
        "SUM(cache_write_1h) AS cw1, SUM(output) AS o, "
        "SUM(COALESCE(reported_cost, 0.0)) AS rc, "
        "MIN(time) AS t0, MAX(time) AS t1, "
        "SUM(CASE WHEN duration_ms IS NOT NULL AND duration_ms > 0 AND output > 0 THEN 1 ELSE 0 END) AS dur_n, "
        "SUM(CASE WHEN duration_ms IS NOT NULL AND duration_ms > 0 AND output > 0 THEN duration_ms ELSE 0 END) AS dur_ms, "
        "SUM(CASE WHEN duration_ms IS NOT NULL AND duration_ms > 0 AND output > 0 THEN output ELSE 0 END) AS dur_out, "
        "SUM(CASE WHEN ttft_ms IS NOT NULL AND ttft_ms > 0 THEN 1 ELSE 0 END) AS ttft_n, "
        "SUM(CASE WHEN ttft_ms IS NOT NULL AND ttft_ms > 0 THEN ttft_ms ELSE 0 END) AS ttft_ms, "
        "SUM(CASE WHEN duration_ms IS NOT NULL AND ttft_ms IS NOT NULL AND output > 0 "
        "AND (duration_ms - ttft_ms) >= 50 AND ttft_ms * 20 < duration_ms * 19 "
        "THEN (duration_ms - ttft_ms) ELSE 0 END) AS dec_ms, "
        "SUM(CASE WHEN duration_ms IS NOT NULL AND ttft_ms IS NOT NULL AND output > 0 "
        "AND (duration_ms - ttft_ms) >= 50 AND ttft_ms * 20 < duration_ms * 19 "
        "THEN output ELSE 0 END) AS dec_out "
        "FROM events WHERE %s "
        "GROUP BY source, agent, provider, model, raw_model, fingerprint, has_rc"
    ) % where

    grouped = {}
    model_fps = {}
    model_variants = {}
    for row in conn.execute(sql, params):
        m = row["model"]
        raw_m = (row["raw_model"] or m).strip()
        fp = (row["fingerprint"] or raw_m or m).strip()
        key = (row["source"], row["agent"], m, raw_m, fp)
        canon_prov = infer_provider(m, fallback=row["provider"])
        price = price_for(m)
        has_rc = bool(row["has_rc"])
        inp, cr, cw, cw1, out = row["i"], row["cr"], row["cw"], row["cw1"], row["o"]
        parts = cost_of(
            price,
            inp,
            cr,
            cw,
            cw1,
            out,
            reported_cost=row["rc"] if has_rc else None,
        )
        slot = grouped.get(key)
        if slot is None:
            slot = {
                "source": row["source"],
                "agent": row["agent"],
                "provider": canon_prov,
                "model": m,
                "model_label": model_label(m),
                "raw_model": raw_m,
                "fingerprint": fp,
                "is_variant": is_variant_fingerprint(m, fp),
                "calls": 0,
                "sessions": 0,
                "input": 0,
                "cache_read": 0,
                "cache_write": 0,
                "output": 0,
                "cost": 0.0,
                "speed_calls": 0,
                "dur_ms": 0,
                "dur_out": 0,
                "ttft_calls": 0,
                "ttft_ms": 0,
                "dec_ms": 0,
                "dec_out": 0,
                "first": None,
                "last": 0,
            }
            grouped[key] = slot
        slot["calls"] += row["n"]
        slot["sessions"] = max(slot["sessions"], row["sess_cnt"])
        slot["input"] += inp
        slot["cache_read"] += cr
        slot["cache_write"] += cw
        slot["output"] += out
        slot["cost"] += sum(parts)
        slot["speed_calls"] += int(row["dur_n"] or 0)
        slot["dur_ms"] += int(row["dur_ms"] or 0)
        slot["dur_out"] += int(row["dur_out"] or 0)
        slot["ttft_calls"] += int(row["ttft_n"] or 0)
        slot["ttft_ms"] += int(row["ttft_ms"] or 0)
        slot["dec_ms"] += int(row["dec_ms"] or 0)
        slot["dec_out"] += int(row["dec_out"] or 0)
        if row["t0"] is not None and (slot["first"] is None or row["t0"] < slot["first"]):
            slot["first"] = row["t0"]
        if row["t1"] is not None:
            slot["last"] = max(slot["last"], row["t1"])

        model_fps.setdefault(m, set()).add(fp)
        if slot["is_variant"]:
            model_variants.setdefault(m, set()).add(fp)

    by_fingerprint = []
    for slot in grouped.values():
        prompt = slot["input"] + slot["cache_read"] + slot["cache_write"]
        tps = round(slot["dur_out"] * 1000.0 / slot["dur_ms"], 1) if (slot["dur_ms"] > 0 and slot["dur_out"] > 0) else None
        dec_tps = round(slot["dec_out"] * 1000.0 / slot["dec_ms"], 1) if (slot["dec_ms"] > 0 and slot["dec_out"] > 0) else None
        avg_ttft = int(round(slot["ttft_ms"] / slot["ttft_calls"])) if slot["ttft_calls"] > 0 else None
        avg_dur = int(round(slot["dur_ms"] / slot["speed_calls"])) if slot["speed_calls"] > 0 else None
        by_fingerprint.append({
            "source": slot["source"],
            "agent": slot["agent"],
            "provider": slot["provider"],
            "model": slot["model"],
            "model_label": slot["model_label"],
            "raw_model": slot["raw_model"],
            "fingerprint": slot["fingerprint"],
            "is_variant": slot["is_variant"],
            "calls": slot["calls"],
            "sessions": slot["sessions"],
            "tokens": prompt + slot["output"],
            "fresh": slot["input"] + slot["cache_write"] + slot["output"],
            "output": slot["output"],
            "hit_rate": slot["cache_read"] / prompt if prompt else 0.0,
            "cost": round(slot["cost"], 6),
            "tps": tps,
            "decode_tps": dec_tps,
            "avg_ttft_ms": avg_ttft,
            "avg_duration_ms": avg_dur,
            "speed_calls": slot["speed_calls"],
            "first": slot["first"] or 0,
            "last": slot["last"],
        })
    by_fingerprint.sort(key=lambda x: (x["calls"], x["tokens"]), reverse=True)

    # Session-level variant fingerprints so Sessions view can badge sessions that hit a canary/variant
    sess_variants = {}
    v_sql = (
        "SELECT DISTINCT source, session, model, fingerprint "
        "FROM events WHERE %s AND fingerprint <> '' AND fingerprint <> model"
    ) % where
    for row in conn.execute(v_sql, params):
        fp = (row["fingerprint"] or "").strip()
        if is_variant_fingerprint(row["model"], fp):
            sess_variants.setdefault((row["source"], row["session"]), set()).add(fp)

    return by_fingerprint, model_fps, model_variants, sess_variants


def build_overview(conn, query):
    prices_snapshot = get_prices()
    provider_labels = prices_snapshot.get("providers", {})

    info = parse_range(query)
    start, end, unit = info["start"], info["end"], info["unit"]
    agent = arg(query, "agent")
    model = arg(query, "model")
    fingerprint = arg(query, "fingerprint")
    subscription = arg(query, "subscription")
    session = arg(query, "session")
    session_source = arg(query, "session_source")
    project = arg(query, "project")
    source_filter = arg(query, "source")
    filters = {
        "source": source_filter,
        "kind": arg(query, "kind"),
        "agent": agent,
        "model": model,
        "fingerprint": fingerprint,
        "subscription": subscription,
        "session": session,
        "session_source": session_source,
        "project": project,
    }
    groups = fetch_groups(conn, start, bucket=unit, end=end, **filters)

    totals = Acc()
    models, agents, subscriptions = {}, {}, {}
    for group in groups:
        totals.add(group)
        meta = subscription_of(group.source)
        m_label = model_label(group.model)
        canon_prov = infer_provider(group.model, fallback=group.provider)

        entry = models.setdefault(
            group.model,
            {
                "acc": Acc(),
                "providers": set(),
                "subs": set(),
                "agents": set(),
                "provider": canon_prov,
                "priced": False,
                "assumed": False,
                "reported": False,
            },
        )
        entry["acc"].add(group)
        entry["priced"] = entry["priced"] or group.priced
        entry["assumed"] = entry["assumed"] or group.assumed
        entry["reported"] = entry["reported"] or group.reported
        entry["providers"].add(provider_labels.get(canon_prov, canon_prov))
        entry["subs"].add(meta["label"])
        entry["agents"].add(group.agent)

        agent_entry = agents.setdefault((group.agent, group.source), {"acc": Acc(), "models": set()})
        agent_entry["acc"].add(group)
        agent_entry["models"].add(m_label)

        sub_entry = subscriptions.setdefault(
            meta["id"], {"acc": Acc(), "meta": meta, "agents": set(), "models": set()}
        )
        sub_entry["acc"].add(group)
        sub_entry["agents"].add(group.agent)
        sub_entry["models"].add(m_label)

    # Sessions and projects
    titles = {(r["source"], r["id"]): (r["title"], r["project"]) for r in conn.execute("SELECT * FROM sessions")}
    sessions = {}
    model_sessions = {}
    agent_sessions = {}
    sub_sessions = {}
    for group in fetch_groups(conn, start, bucket="session", end=end, **filters):
        sess_key = (group.source, group.bucket)
        item = sessions.setdefault(sess_key, {"acc": Acc(), "agent": group.agent, "models": set()})
        item["acc"].add(group)
        item["models"].add(group.model)
        model_sessions.setdefault(group.model, set()).add(sess_key)
        agent_sessions.setdefault((group.agent, group.source), set()).add(sess_key)
        sub_sessions.setdefault(subscription_of(group.source)["id"], set()).add(sess_key)

    by_fingerprint, model_fps, model_variants, sess_variants = build_fingerprints(conn, start, filters, end=end)

    by_model = [
        dict(
            item["acc"].row(),
            id=model_id,
            label=model_label(model_id),
            provider=item["provider"],
            providers=sorted(item["providers"]),
            subscriptions=sorted(item["subs"]),
            agents=sorted(item["agents"]),
            estimated=item["assumed"],
            priced=item["priced"],
            reported_cost=item["reported"],
            rates=model_rates(model_id),
            sessions=len(model_sessions.get(model_id, ())),
            fingerprints=sorted(model_fps.get(model_id, ())),
            variant_fingerprints=sorted(model_variants.get(model_id, ())),
            blended_rate=round(item["acc"].cost / (item["acc"].tokens / 1_000_000.0), 4)
            if item["acc"].tokens
            else 0.0,
        )
        for model_id, item in models.items()
    ]
    by_agent = [
        dict(
            item["acc"].row(),
            id=name,
            label=name,
            source=source,
            sessions=len(agent_sessions.get((name, source), ())),
            models=sorted(item["models"]),
        )
        for (name, source), item in agents.items()
    ]
    by_subscription = [
        dict(
            item["acc"].row(),
            id=sub_id,
            label=item["meta"].get("label") or sub_id,
            vendor=item["meta"].get("vendor") or "",
            plan=item["meta"].get("plan") or "",
            monthly=item["meta"].get("monthly"),
            sources=item["meta"].get("sources") or [],
            agents=sorted(item["agents"]),
            models=sorted(item["models"]),
            sessions=len(sub_sessions.get(sub_id, ())),
        )
        for sub_id, item in subscriptions.items()
    ]

    by_session, project_acc = [], {}
    for (source, sess_id), item in sessions.items():
        title, proj = titles.get((source, sess_id), ("", ""))
        first_ts = item["acc"].first or 0
        last_ts = item["acc"].last or 0
        duration_ms = max(0, last_ts - first_ts) if first_ts else 0
        by_session.append(
            dict(
                item["acc"].row(),
                id=sess_id,
                source=source,
                agent=item["agent"],
                label=title or sess_id[:8],
                project=project_label(proj),
                project_raw=proj or "-",
                project_path=project_path(proj) if proj else "",
                models=sorted(model_label(m) for m in item["models"]),
                model_count=len(item["models"]),
                variant_fingerprints=sorted(sess_variants.get((source, sess_id), ())),
                duration_ms=duration_ms,
            )
        )
        slot = project_acc.setdefault(proj, {"acc": Acc(), "sessions": 0, "agents": set()})
        slot["acc"].merge(item["acc"])
        slot["sessions"] += 1
        slot["agents"].add(item["agent"])

    by_project = [
        dict(
            item["acc"].row(),
            id=proj or "-",
            label=project_label(proj),
            project_path=project_path(proj) if proj else "",
            sessions=item["sessions"],
            agents=sorted(item["agents"]),
        )
        for proj, item in project_acc.items()
    ]
    for rows in (by_model, by_agent, by_subscription, by_session, by_project):
        rows.sort(key=lambda x: x["tokens"], reverse=True)

    sessions_total = len(by_session)
    sessions_truncated = sessions_total > SESSION_RETURN_LIMIT
    if sessions_truncated:
        by_session = by_session[:SESSION_RETURN_LIMIT]

    heatmap, hourly_profile = build_heatmap_and_hourly(conn, start, filters, end=end)
    context_histogram = build_context_histogram(conn, start, filters, end=end)

    previous = None
    if info["previous"]:
        before = Acc()
        for group in fetch_groups(conn, info["previous"][0], bucket=None, end=info["previous"][1], **filters):
            before.add(group)
        previous = {
            "tokens": before.tokens,
            "fresh": before.input + before.cache_write + before.output,
            "cost": round(before.cost, 6),
            "calls": before.calls,
            "hit_rate": before.hit_rate,
            "tps": before.tps,
        }

    lang = "en" if arg(query, "lang", "zh").lower().startswith("en") else "zh"
    insights = build_insights(totals, previous, by_model, hourly_profile, context_histogram, lang=lang)

    # Full-range options (ignoring focus) for sidebar & command palette
    overall_where = "time>=? AND time<?" if end is not None else "time>=?"
    overall_params = (start, end) if end is not None else (start,)
    overall = conn.execute(
        "SELECT agent, source, provider, model, "
        "CASE WHEN reported_cost IS NOT NULL THEN 1 ELSE 0 END AS has_rc, "
        "COUNT(*) n, SUM(input) i, SUM(cache_read) cr, SUM(cache_write) cw, "
        "SUM(cache_write_1h) cw1, SUM(output) o, SUM(COALESCE(reported_cost, 0.0)) rc "
        "FROM events WHERE %s GROUP BY agent, source, provider, model, has_rc" % overall_where,
        overall_params,
    ).fetchall()
    agent_tokens, agent_cost, agent_calls = {}, {}, {}
    sub_tokens, sub_cost = {}, {}
    model_tokens, model_cost, model_calls, model_provider, model_reported = {}, {}, {}, {}, {}
    all_calls = 0
    for row in overall:
        tok = row["i"] + row["cr"] + row["cw"] + row["o"]
        has_rc = bool(row["has_rc"])
        parts = cost_of(
            price_for(row["model"]),
            row["i"],
            row["cr"],
            row["cw"],
            row["cw1"],
            row["o"],
            reported_cost=row["rc"] if has_rc else None,
        )
        row_cost = sum(parts)
        key = (row["agent"], row["source"])
        sub_id = subscription_of(row["source"])["id"]
        bump(agent_tokens, key, tok)
        bump(agent_cost, key, row_cost)
        bump(agent_calls, key, row["n"])
        bump(sub_tokens, sub_id, tok)
        bump(sub_cost, sub_id, row_cost)
        bump(model_tokens, row["model"], tok)
        bump(model_cost, row["model"], row_cost)
        bump(model_calls, row["model"], row["n"])
        model_provider[row["model"]] = infer_provider(row["model"], fallback=row["provider"])
        model_reported[row["model"]] = model_reported.get(row["model"], False) or has_rc
        all_calls += row["n"]

    focus_agents = sorted(
        (
            {
                "id": name,
                "label": name,
                "source": source,
                "subscription": subscription_of(source).get("label", ""),
                "tokens": tokens,
                "cost": round(agent_cost[(name, source)], 6),
                "calls": agent_calls[(name, source)],
            }
            for (name, source), tokens in agent_tokens.items()
        ),
        key=lambda item: (item["cost"], item["tokens"]),
        reverse=True,
    )
    focus_subs = sorted(
        (
            {
                "id": sub_id,
                "label": subscription_by_id(sub_id).get("label") or sub_id,
                "vendor": subscription_by_id(sub_id).get("vendor") or "",
                "plan": subscription_by_id(sub_id).get("plan") or "",
                "tokens": tokens,
                "cost": round(sub_cost[sub_id], 6),
            }
            for sub_id, tokens in sub_tokens.items()
        ),
        key=lambda item: (item["cost"], item["tokens"]),
        reverse=True,
    )
    focus_models = sorted(
        (
            {
                "id": m_id,
                "label": model_label(m_id),
                "provider": model_provider[m_id],
                "tokens": tok,
                "cost": round(model_cost[m_id], 6),
                "calls": model_calls[m_id],
                "priced": (price_for(m_id) is not None) or model_reported.get(m_id, False),
                "reported_cost": model_reported.get(m_id, False),
                "rates": model_rates(m_id),
            }
            for m_id, tok in model_tokens.items()
        ),
        key=lambda item: (item["cost"], item["tokens"]),
        reverse=True,
    )

    all_tokens = sum(agent_tokens.values()) or 1
    all_cost = sum(agent_cost.values())

    active_filters = []
    if source_filter != "all":
        src_label = next((s["label"] for s in SOURCE_INFO if s["id"] == source_filter), source_filter)
        active_filters.append({"kind": "source", "id": source_filter, "label": src_label})
    if agent != "all":
        found = next((item for item in focus_agents if item["id"] == agent), None)
        meta = subscription_of(found["source"]) if found else {}
        active_filters.append({
            "kind": "agent",
            "id": agent,
            "label": agent,
            "source": found["source"] if found else "",
            "vendor": meta.get("vendor") or "",
            "subscription": meta.get("label") or "",
        })
    if subscription != "all":
        meta = subscription_by_id(subscription)
        active_filters.append({
            "kind": "subscription",
            "id": subscription,
            "label": meta.get("label") or subscription,
            "vendor": meta.get("vendor") or "",
            "plan": meta.get("plan") or "",
        })
    if model != "all":
        active_filters.append({
            "kind": "model",
            "id": model,
            "label": model_label(model),
            "provider": model_provider.get(model, infer_provider(model)),
            "priced": (price_for(model) is not None) or model_reported.get(model, False),
            "rates": model_rates(model),
        })
    if fingerprint != "all":
        active_filters.append({
            "kind": "fingerprint",
            "id": fingerprint,
            "label": fingerprint,
        })
    if project != "all":
        active_filters.append({
            "kind": "project",
            "id": project,
            "label": "未记录" if project == "-" else project_label(project),
            "project_path": "" if project == "-" else project_path(project),
        })
    if session != "all":
        sess_title = ""
        if session_source and session_source != "all":
            sess_title = titles.get((session_source, session), ("", ""))[0]
        if not sess_title:
            sess_title = next((t for (_, sid), (t, _) in titles.items() if sid == session and t), "")
        active_filters.append({"kind": "session", "id": session, "label": sess_title or session[:8]})

    focus = None
    if active_filters:
        first_filter = dict(active_filters[0])
        first_filter["share"] = totals.tokens / all_tokens
        first_filter["cost_share"] = (totals.cost / all_cost) if all_cost > 0 else 0.0
        focus = first_filter

    return {
        "generated_at": int(time.time() * 1000),
        "codex_limits": limits.overview(conn),
        "range": info["id"],
        "from": info["from"],
        "to": info["to"],
        "unit": unit,
        "start": start,
        "end": end,
        "totals": totals.summary(),
        "range_totals": {"tokens": sum(agent_tokens.values()), "cost": round(all_cost, 6), "calls": all_calls},
        "previous": previous,
        "buckets": build_buckets(groups, unit, start, end_ms=end),
        "by_model": by_model,
        "by_fingerprint": by_fingerprint,
        "by_agent": by_agent,
        "by_subscription": by_subscription,
        "by_session": by_session,
        "sessions_total": sessions_total,
        "sessions_truncated": sessions_truncated,
        "by_project": by_project,
        "heatmap": heatmap,
        "hourly_profile": hourly_profile,
        "context_histogram": context_histogram,
        "insights": insights,
        "pricing": {
            "providers": dict(prices_snapshot.get("providers", {})),
            "models": dict(prices_snapshot.get("models", {})),
        },
        "focus": focus,
        "active_filters": active_filters,
        "focus_options": {"agents": focus_agents, "subscriptions": focus_subs, "models": focus_models},
        "filters": {
            "agents": [
                {"value": item["id"], "source": item["source"], "label": item["label"]}
                for item in sorted(focus_agents, key=lambda i: i["calls"], reverse=True)
            ],
            "models": [
                {"value": m, "label": model_label(m), "provider": model_provider[m]}
                for m in sorted(model_calls, key=model_calls.get, reverse=True)
            ],
        },
        "sources": source_states(conn),
        "currency": "USD",
        "timezone": {"id": zone_id(), "label": zone_label("zh"), "label_en": zone_label("en")},
    }


def build_session(conn, query):
    sess_id = (query.get("id") or [""])[0].strip()
    source = (query.get("source") or [""])[0].strip()
    if not sess_id:
        raise ValueError("session id required")

    if not source:
        found = conn.execute(
            "SELECT source FROM events WHERE session=? GROUP BY source ORDER BY COUNT(*) DESC LIMIT 1",
            (sess_id,),
        ).fetchone()
        if found:
            source = found["source"]
        else:
            srow = conn.execute("SELECT source FROM sessions WHERE id=? LIMIT 1", (sess_id,)).fetchone()
            if srow:
                source = srow["source"]
            else:
                raise LookupError("session not found")

    rows = conn.execute(
        "SELECT * FROM events WHERE source=? AND session=? ORDER BY time ASC, id ASC",
        (source, sess_id),
    ).fetchall()
    smeta = conn.execute(
        "SELECT title, project FROM sessions WHERE source=? AND id=?",
        (source, sess_id),
    ).fetchone()
    if not rows and not smeta:
        raise LookupError("session not found")

    title = smeta["title"] if smeta else ""
    proj = smeta["project"] if smeta else ""
    agent_name = rows[0]["agent"] if rows else next(
        (s["label"] for s in SOURCE_INFO if s["id"] == source), source
    )

    totals = Acc()
    model_accs = {}
    model_reported = {}
    model_switches = []
    fp_accs = {}
    fp_switches = []
    all_turns = []
    cum_tokens = 0
    cum_cost = 0.0
    prev_model = None
    prev_fp = None

    for idx, row in enumerate(rows, start=1):
        m = row["model"]
        raw_m = (row["raw_model"] or m).strip()
        fp = (row["fingerprint"] or raw_m or m).strip()
        is_var = is_variant_fingerprint(m, fp)
        price = price_for(m)
        rc = row["reported_cost"]
        has_rc = rc is not None
        assumed = (not has_rc) and bool(price and price.get("assumed"))
        parts = cost_of(
            price,
            row["input"],
            row["cache_read"],
            row["cache_write"],
            row["cache_write_1h"],
            row["output"],
            reported_cost=rc,
        )
        cost_val = sum(parts)
        prompt = row["input"] + row["cache_read"] + row["cache_write"]
        tok = prompt + row["output"]
        cum_tokens += tok
        cum_cost += cost_val

        dur_ms = row["duration_ms"]
        ttft_ms = row["ttft_ms"]
        call_tps, call_dec_tps = _call_speed(row["output"], dur_ms, ttft_ms)

        totals.add_raw(
            row["input"],
            row["cache_read"],
            row["cache_write"],
            row["cache_write_1h"],
            row["output"],
            parts,
            assumed,
            row["time"],
            duration_ms=dur_ms,
            ttft_ms=ttft_ms,
        )
        m_acc = model_accs.setdefault(m, Acc())
        m_acc.add_raw(
            row["input"],
            row["cache_read"],
            row["cache_write"],
            row["cache_write_1h"],
            row["output"],
            parts,
            assumed,
            row["time"],
            duration_ms=dur_ms,
            ttft_ms=ttft_ms,
        )
        fp_key = (fp, raw_m, m)
        fp_acc = fp_accs.setdefault(fp_key, Acc())
        fp_acc.add_raw(
            row["input"],
            row["cache_read"],
            row["cache_write"],
            row["cache_write_1h"],
            row["output"],
            parts,
            assumed,
            row["time"],
            duration_ms=dur_ms,
            ttft_ms=ttft_ms,
        )
        model_reported[m] = model_reported.get(m, False) or has_rc
        if prev_model is not None and m != prev_model:
            model_switches.append({"turn": idx, "time": row["time"], "from": prev_model, "to": m})
        prev_model = m
        if prev_fp is not None and fp != prev_fp:
            fp_switches.append({"turn": idx, "time": row["time"], "from": prev_fp, "to": fp})
        prev_fp = fp

        all_turns.append({
            "index": idx,
            "id": row["id"],
            "time": row["time"],
            "model": m,
            "model_label": model_label(m),
            "raw_model": raw_m,
            "fingerprint": fp,
            "is_variant": is_var,
            "provider": infer_provider(m, fallback=row["provider"]),
            "kind": row["kind"],
            "input": row["input"],
            "cache_read": row["cache_read"],
            "cache_write": row["cache_write"],
            "cache_write_1h": row["cache_write_1h"],
            "output": row["output"],
            "context": prompt,
            "tokens": tok,
            "hit_rate": row["cache_read"] / prompt if prompt else 0.0,
            "cost": round(cost_val, 6),
            "cum_tokens": cum_tokens,
            "cum_cost": round(cum_cost, 6),
            "duration_ms": dur_ms,
            "ttft_ms": ttft_ms,
            "tps": call_tps,
            "decode_tps": call_dec_tps,
            "estimated": assumed,
            "priced": has_rc or (price is not None),
            "reported_cost": has_rc,
        })

    models_list = [
        dict(
            acc.row(),
            id=m_id,
            label=model_label(m_id),
            priced=(price_for(m_id) is not None) or model_reported.get(m_id, False),
            reported_cost=model_reported.get(m_id, False),
            rates=model_rates(m_id),
        )
        for m_id, acc in model_accs.items()
    ]
    models_list.sort(key=lambda x: x["tokens"], reverse=True)

    fingerprints_list = [
        dict(
            acc.row(),
            fingerprint=fp,
            raw_model=raw_m,
            model=m_id,
            model_label=model_label(m_id),
            is_variant=is_variant_fingerprint(m_id, fp),
        )
        for (fp, raw_m, m_id), acc in fp_accs.items()
    ]
    fingerprints_list.sort(key=lambda x: (x["is_variant"], x["calls"], x["tokens"]), reverse=True)

    total_turns = len(all_turns)
    truncated = total_turns > 1000
    turns = all_turns[-1000:] if truncated else all_turns

    return {
        "id": sess_id,
        "source": source,
        "agent": agent_name,
        "label": title or sess_id[:8],
        "project": project_label(proj),
        "project_raw": proj or "-",
        "project_path": project_path(proj) if proj else "",
        "totals": totals.row(),
        "models": models_list,
        "model_switches": model_switches,
        "fingerprints": fingerprints_list,
        "fingerprint_switches": fp_switches,
        "turns": turns,
        "truncated": truncated,
        "total_turns": total_turns,
    }


def cost_order_sql(conn):
    """SQL expression pricing every row in USD * 1e6, honoring authoritative reported_cost."""
    parts, params = [], []
    for (model,) in conn.execute("SELECT DISTINCT model FROM events"):
        price = price_for(model)
        if not price or not any(price.get(k) for k in ("input", "output", "cache_read", "cache_write")):
            continue
        parts.append(
            "WHEN ? THEN input*? + cache_read*? + (cache_write-cache_write_1h)*? + cache_write_1h*? + output*?"
        )
        params += [
            model,
            price["input"],
            price["cache_read"],
            price["cache_write"],
            price.get("cache_write_1h", price["cache_write"]),
            price["output"],
        ]
    token_case = ("CASE model " + " ".join(parts) + " ELSE 0 END") if parts else "0"
    expr = "CASE WHEN reported_cost IS NOT NULL THEN reported_cost * 1000000.0 ELSE (%s) END" % token_case
    return expr, params


def build_calls(conn, query):
    info = parse_range(query)
    start, end = info["start"], info["end"]
    sort = arg(query, "sort", "time")
    raw_dir = arg(query, "dir", "desc").lower()
    direction = "asc" if raw_dir == "asc" else "desc"
    dir_sql = "ASC" if direction == "asc" else "DESC"
    unpriced_flag = arg(query, "unpriced", "0").lower() in ("1", "true", "yes")
    try:
        limit = max(1, min(500, int(arg(query, "limit", "100"))))
        offset = max(0, int(arg(query, "offset", "0")))
    except ValueError:
        limit, offset = 100, 0
    filters = {
        name: arg(query, name)
        for name in ("source", "kind", "agent", "model", "fingerprint", "subscription", "session", "session_source", "project")
    }
    search_q = arg(query, "q", "")

    unpriced_models = None
    if unpriced_flag:
        unpriced_models = [
            r[0]
            for r in conn.execute("SELECT DISTINCT model FROM events WHERE reported_cost IS NULL")
            if price_for(r[0]) is None
        ]

    totals = Acc()
    for group in fetch_groups(conn, start, bucket=None, end=end, q=search_q, unpriced_models=unpriced_models, **filters):
        totals.add(group)

    where, params = build_where(start, end=end, q=search_q, unpriced_models=unpriced_models, **filters)
    if sort == "tokens":
        order, order_params = "(input+cache_read+cache_write+output) %s, time DESC" % dir_sql, []
    elif sort == "context":
        order, order_params = "(input+cache_read+cache_write) %s, time DESC" % dir_sql, []
    elif sort == "output":
        order, order_params = "output %s, time DESC" % dir_sql, []
    elif sort == "hit_rate":
        order = (
            "(CASE WHEN (input+cache_read+cache_write) > 0 "
            "THEN CAST(cache_read AS REAL) / (input+cache_read+cache_write) "
            "ELSE 0.0 END) %s, time DESC"
        ) % dir_sql
        order_params = []
    elif sort == "tps":
        order = (
            "(CASE WHEN duration_ms IS NOT NULL AND duration_ms > 0 AND output > 0 THEN 1 ELSE 0 END) DESC, "
            "(CASE WHEN duration_ms IS NOT NULL AND duration_ms > 0 AND output > 0 "
            "THEN CAST(output AS REAL) * 1000.0 / duration_ms ELSE 0.0 END) %s, time DESC"
        ) % dir_sql
        order_params = []
    elif sort == "decode_tps":
        order = (
            "(CASE WHEN duration_ms IS NOT NULL AND duration_ms > 0 AND output > 0 THEN 1 ELSE 0 END) DESC, "
            "(CASE WHEN duration_ms IS NOT NULL AND ttft_ms IS NOT NULL AND output > 0 "
            "AND (duration_ms - ttft_ms) >= 50 AND ttft_ms * 20 < duration_ms * 19 "
            "THEN CAST(output AS REAL) * 1000.0 / (duration_ms - ttft_ms) "
            "WHEN duration_ms IS NOT NULL AND duration_ms > 0 AND output > 0 "
            "THEN CAST(output AS REAL) * 1000.0 / duration_ms ELSE 0.0 END) %s, time DESC"
        ) % dir_sql
        order_params = []
    elif sort == "duration":
        order = (
            "(CASE WHEN duration_ms IS NOT NULL AND duration_ms > 0 THEN 1 ELSE 0 END) DESC, "
            "COALESCE(duration_ms, 0) %s, time DESC"
        ) % dir_sql
        order_params = []
    elif sort == "cost":
        expr, order_params = cost_order_sql(conn)
        order = "(%s) %s, time DESC" % (expr, dir_sql)
    else:
        sort, order, order_params = "time", "time %s, id %s" % (dir_sql, dir_sql), []

    rows = conn.execute(
        "SELECT * FROM events WHERE %s ORDER BY %s LIMIT ? OFFSET ?" % (where, order),
        params + order_params + [limit, offset],
    ).fetchall()
    sessions_meta = {
        (r["source"], r["id"]): (r["title"], r["project"])
        for r in conn.execute("SELECT source, id, title, project FROM sessions")
    }

    items = []
    for row in rows:
        price = price_for(row["model"])
        rc = row["reported_cost"]
        has_rc = rc is not None
        parts = cost_of(
            price,
            row["input"],
            row["cache_read"],
            row["cache_write"],
            row["cache_write_1h"],
            row["output"],
            reported_cost=rc,
        )
        prompt = row["input"] + row["cache_read"] + row["cache_write"]
        title, proj = sessions_meta.get((row["source"], row["session"]), ("", ""))
        cost_val = sum(parts)
        raw_m = (row["raw_model"] or row["model"]).strip()
        fp = (row["fingerprint"] or raw_m or row["model"]).strip()
        dur_ms = row["duration_ms"]
        ttft_ms = row["ttft_ms"]
        call_tps, call_dec_tps = _call_speed(row["output"], dur_ms, ttft_ms)
        items.append({
            "id": row["id"],
            "time": row["time"],
            "source": row["source"],
            "agent": row["agent"],
            "provider": infer_provider(row["model"], fallback=row["provider"]),
            "session_id": row["session"],
            "session": title or row["session"][:8],
            "project": project_label(proj) if proj else "",
            "project_raw": proj or "-",
            "model": row["model"],
            "model_label": model_label(row["model"]),
            "raw_model": raw_m,
            "fingerprint": fp,
            "is_variant": is_variant_fingerprint(row["model"], fp),
            "kind": row["kind"],
            "input": row["input"],
            "cache_read": row["cache_read"],
            "cache_write": row["cache_write"],
            "cache_write_1h": row["cache_write_1h"],
            "output": row["output"],
            "context": prompt,
            "tokens": prompt + row["output"],
            "hit_rate": row["cache_read"] / prompt if prompt else 0.0,
            "cost": round(cost_val, 6),
            "duration_ms": dur_ms,
            "ttft_ms": ttft_ms,
            "tps": call_tps,
            "decode_tps": call_dec_tps,
            "estimated": (not has_rc) and bool(price and price.get("assumed")),
            "priced": has_rc or (price is not None),
            "reported_cost": has_rc,
        })
    return {
        "generated_at": int(time.time() * 1000),
        "range": info["id"],
        "from": info["from"],
        "to": info["to"],
        "sort": sort,
        "dir": direction,
        "total": totals.calls,
        "offset": offset,
        "limit": limit,
        "totals": totals.summary(),
        "rows": items,
    }
