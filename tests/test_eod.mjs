/**
 * Unit tests for EOD natural-language check-in parser & task matcher (eod.js).
 * Run with: node --test tests/test_eod.mjs
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const ROOT = path.resolve(import.meta.dirname, "..");

function loadEodHelpers() {
  const sandbox = {
    window: {},
    document: { getElementById: () => null },
    localStorage: { getItem: () => null, setItem: () => {} },
  };
  vm.createContext(sandbox);
  const code = fs.readFileSync(path.join(ROOT, "eod.js"), "utf8");
  vm.runInContext(code, sandbox, { filename: "eod.js" });
  return sandbox.window.__EOD_HELPERS__;
}

test("Parses 'worked on task 1 or task 2 from 2 to 3 PM' -> 14:00, 1h, flags ambiguity", () => {
  const h = loadEodHelpers();
  h.setTasks([
    { id: "1", name: "Task 1", project: "Demo", rdStatus: "Unset on Ticket" },
    { id: "2", name: "Task 2", project: "Demo", rdStatus: "Unset on Ticket" },
  ]);

  const parsed = h.parseNaturalCheckIn(
    "worked on task 1 or task 2 from 2 to 3 PM",
    "2026-12-20",
    "09:00",
    1
  );
  assert.equal(parsed.hour, "14:00");
  assert.equal(parsed.duration, 1);
  assert.equal(parsed.date, "2026-12-20");

  const match = h.matchTask("worked on task 1 or task 2 from 2 to 3 PM");
  assert.equal(match.status, "unsure");
  assert.equal(match.task, null);
  assert.match(match.uncertaintyNote, /Task 1/);
  assert.match(match.uncertaintyNote, /Task 2/);
});

test("Parses 'Worked on task 1 from 1 to 2 PM yesterday' -> yesterday's date, 13:00, 1h, matches Task 1", () => {
  const h = loadEodHelpers();
  h.setTasks([
    { id: "1", name: "Task 1", project: "Demo", rdStatus: "Unset on Ticket" },
    { id: "2", name: "Task 2", project: "Demo", rdStatus: "Unset on Ticket" },
  ]);

  const parsed = h.parseNaturalCheckIn(
    "Worked on task 1 from 1 to 2 PM yesterday",
    "2026-12-20",
    "09:00",
    1
  );
  assert.equal(parsed.hour, "13:00");
  assert.equal(parsed.duration, 1);
  assert.equal(parsed.relativeDateUsed, "yesterday");
  assert.notEqual(parsed.date, "2026-12-20");

  const match = h.matchTask("Worked on task 1 from 1 to 2 PM yesterday");
  assert.equal(match.status, "matched");
  assert.equal(match.task.id, "1");
});

test("Parses cross-noon range 'from 11 to 1 PM' -> 11:00, 2h", () => {
  const h = loadEodHelpers();
  const parsed = h.parseNaturalCheckIn(
    "Redis benchmark from 11 to 1 PM",
    "2026-12-20",
    "09:00",
    1
  );
  assert.equal(parsed.hour, "11:00");
  assert.equal(parsed.duration, 2);
});

test("Stopwords prevent 'worked on login bug' from matching unrelated 'on' tasks", () => {
  const h = loadEodHelpers();
  h.setTasks([
    { id: "1", name: "OAuth Login Session Refresh Race Condition", project: "Auth", rdStatus: "Unset on Ticket" },
    { id: "2", name: "Mobile Login Screen Error Banner", project: "Mobile", rdStatus: "Unset on Ticket" },
    { id: "3", name: "Responsive Sidebar Collapse on Tablet", project: "Mobile", rdStatus: "Unset on Ticket" },
    { id: "4", name: "PagerDuty On-Call Rotation Handoff Docs", project: "Ops", rdStatus: "Unset on Ticket" },
  ]);

  const match = h.matchTask("worked on login bug");
  assert.equal(match.status, "unsure");
  assert.match(match.uncertaintyNote, /OAuth Login/);
  assert.match(match.uncertaintyNote, /Mobile Login/);
  assert.doesNotMatch(match.uncertaintyNote, /Sidebar/);
  assert.doesNotMatch(match.uncertaintyNote, /PagerDuty/);
});
