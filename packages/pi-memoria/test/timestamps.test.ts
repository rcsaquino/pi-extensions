import assert from "node:assert/strict";
import test from "node:test";
import { renderLongTermWrite } from "../src/results.ts";
import { formatTimestamp, localDateStart, resolveTimestampMode, TIMESTAMP_MODE_ENV } from "../src/timestamps.ts";

/** 2026-12-04 13:04:01.862 UTC. */
const INSTANT = "2026-12-04T13:04:01.862Z";

function withoutTimestampMode<T>(run: () => T): T {
  const previous = process.env[TIMESTAMP_MODE_ENV];
  delete process.env[TIMESTAMP_MODE_ENV];
  try {
    return run();
  } finally {
    if (previous !== undefined) process.env[TIMESTAMP_MODE_ENV] = previous;
  }
}

test("utc mode returns the stored value untouched", () => {
  assert.equal(formatTimestamp(INSTANT, { mode: "utc" }), INSTANT);
});

test("local mode renders the instant in the requested zone with its offset", () => {
  assert.equal(
    formatTimestamp(INSTANT, { mode: "local", timeZone: "Asia/Manila" }),
    "2026-12-04T21:04:01+08:00",
  );
});

test("local mode follows the zone's daylight rule for the instant", () => {
  assert.equal(
    formatTimestamp(INSTANT, { mode: "local", timeZone: "America/New_York" }),
    "2026-12-04T08:04:01-05:00",
  );
  assert.equal(
    formatTimestamp("2026-07-04T13:04:01.862Z", { mode: "local", timeZone: "America/New_York" }),
    "2026-07-04T09:04:01-04:00",
  );
});

test("local mode keeps fractional-hour offsets", () => {
  assert.equal(
    formatTimestamp(INSTANT, { mode: "local", timeZone: "Asia/Kolkata" }),
    "2026-12-04T18:34:01+05:30",
  );
});

test("unparseable values pass through unchanged", () => {
  assert.equal(formatTimestamp("not a timestamp", { mode: "local", timeZone: "Asia/Manila" }), "not a timestamp");
});

test("only an explicit utc setting selects utc mode", () => {
  assert.equal(resolveTimestampMode(undefined), "local");
  assert.equal(resolveTimestampMode(""), "local");
  assert.equal(resolveTimestampMode("utc"), "utc");
  assert.equal(resolveTimestampMode(" UTC "), "utc");
  assert.equal(resolveTimestampMode("local"), "local");
  assert.equal(resolveTimestampMode("garbage"), "local");
});

test("the environment switches the default mode to utc", () => {
  const previous = process.env[TIMESTAMP_MODE_ENV];
  process.env[TIMESTAMP_MODE_ENV] = "utc";
  try {
    assert.equal(formatTimestamp(INSTANT), INSTANT);
  } finally {
    if (previous === undefined) delete process.env[TIMESTAMP_MODE_ENV];
    else process.env[TIMESTAMP_MODE_ENV] = previous;
  }
});

test("tool output renders stored timestamps in local time by default", () => {
  const output = withoutTimestampMode(() =>
    renderLongTermWrite("memoria_add", {
      store: "long_term",
      created: true,
      memory: {
        id: "m_test",
        content: "claim",
        tags: ["tag"],
        source: "test",
        created_at: INSTANT,
        updated_at: INSTANT,
        revision: 1,
      },
    }),
  );

  assert.doesNotMatch(output, new RegExp(INSTANT, "u"));
  assert.match(
    output,
    /^timestamps: created=\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}; updated=\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/mu,
  );
});

test("a bare date resolves to local midnight in the requested zone", () => {
  assert.equal(localDateStart("2026-12-04", "Asia/Manila"), Date.UTC(2026, 11, 3, 16, 0, 0));
  assert.equal(localDateStart("2026-07-04", "America/New_York"), Date.UTC(2026, 6, 4, 4, 0, 0));
  assert.equal(localDateStart("2026-12-04", "America/New_York"), Date.UTC(2026, 11, 4, 5, 0, 0));
});

test("local day boundaries reject impossible dates and non-dates", () => {
  assert.equal(localDateStart("2026-02-31", "Asia/Manila"), undefined);
  assert.equal(localDateStart("2026-13-01", "Asia/Manila"), undefined);
  assert.equal(localDateStart("2026-12-04T00:00:00Z", "Asia/Manila"), undefined);
  assert.equal(localDateStart("yesterday", "Asia/Manila"), undefined);
});
