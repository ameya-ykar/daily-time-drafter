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

test("Strips routing/duration preamble: 'I worked on Task 1 for 1 hr. Fixed 4 bugs' -> 'Fixed 4 bugs', 1h", () => {
  const h = loadEodHelpers();
  const task1 = { id: "1", name: "Task 1", project: "Demo", rdStatus: "Unset on Ticket" };
  h.setTasks([task1]);

  const input = "I worked on Task 1 for 1 hr. Fixed 4 bugs";
  const parsed = h.parseNaturalCheckIn(input, "2026-12-30", "09:00", 2);
  assert.equal(parsed.duration, 1);

  const match = h.matchTask(input);
  assert.equal(match.status, "matched");
  assert.equal(match.task.id, "1");

  const note = h.cleanProgressNote(input, match.task);
  assert.equal(note, "Fixed 4 bugs");
});

test("Parses standalone durations and strips prefix with dash/colon separators", () => {
  const h = loadEodHelpers();
  const task = { id: "2", name: "OAuth Token Refresh Fix", project: "Auth", rdStatus: "R&D Qualified" };
  h.setTasks([task]);

  const p1 = h.parseNaturalCheckIn("Spent 30 mins on OAuth Token Refresh Fix: added mutex lock", "2026-12-30", "10:00", 1);
  assert.equal(p1.duration, 0.5);
  assert.equal(
    h.cleanProgressNote("Spent 30 mins on OAuth Token Refresh Fix: added mutex lock", task),
    "Added mutex lock"
  );

  // Never empties out a note if only routing text was provided
  assert.equal(h.cleanProgressNote("Worked on OAuth Token Refresh Fix", task), "Worked on OAuth Token Refresh Fix");
});
