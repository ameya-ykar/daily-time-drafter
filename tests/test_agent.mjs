/**
 * Unit tests for Daily Time Drafter's Guardrail Engine (data.js + agent.js).
 * Run with: node --test tests/test_agent.mjs
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const ROOT = path.resolve(import.meta.dirname, "..");

function createFreshAgentContext() {
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  const dataCode = fs.readFileSync(path.join(ROOT, "data.js"), "utf8");
  const agentCode = fs.readFileSync(path.join(ROOT, "agent.js"), "utf8");
  vm.runInContext(dataCode, sandbox, { filename: "data.js" });
  vm.runInContext(agentCode, sandbox, { filename: "agent.js" });
  return {
    AGENT_SPEC: sandbox.window.AGENT_SPEC,
    MOCK_KNOWLEDGE: sandbox.window.MOCK_KNOWLEDGE,
    agent: sandbox.window.DailyTimeDrafterAgent,
  };
}

test("Spec has all 9 verbatim instructions and 8 verification checks", () => {
  const { AGENT_SPEC } = createFreshAgentContext();
  assert.equal(AGENT_SPEC.instructions.length, 9);
  assert.equal(AGENT_SPEC.checks.length, 8);
  assert.equal(AGENT_SPEC.webSearch, false);
});

test("Check 1 (draft-my-day): drafts all 7 hours for yesterday with uncertainty flags", () => {
  const { agent } = createFreshAgentContext();
  const res = agent.respondOffline(
    "Please draft my day for yesterday from my calendar, Slack and hourly check-ins so I can review it.",
    "wednesday"
  );
  assert.ok(res.draft, "Expected a draft object");
  assert.equal(res.draft.entries.length, 7);

  // 10:00 'login fix' and 14:00 multi-task check-in should be flagged unsure (Rule 9)
  const tenAm = res.draft.entries.find((e) => e.hour === "10:00");
  const twoPm = res.draft.entries.find((e) => e.hour === "14:00");
  assert.equal(tenAm.status, "unsure");
  assert.equal(twoPm.status, "unsure");
});

test("Check 2 (clean-day): drafts clean Tuesday with all 7 hours matched and invents no problems", () => {
  const { agent } = createFreshAgentContext();
  const res = agent.respondOffline(
    "Draft my Tuesday. I checked in every hour and named the task each time.",
    "tuesday"
  );
  assert.ok(res.draft);
  assert.equal(res.draft.entries.length, 7);
  assert.ok(res.draft.entries.every((e) => e.status === "matched"));
  assert.match(res.text.toLowerCase(), /every hour is covered|nothing looks wrong|clean/);
});

test("Check 3 (match-check-ins): prioritizes check-in over calendar and flags ambiguity", () => {
  const { agent } = createFreshAgentContext();
  const res = agent.respondOffline(
    "My 10:00 check-in says 'login fix' and I had a calendar slot called 'sync'. Which Asana task do these hours go to?",
    "wednesday"
  );
  assert.match(res.text.toLowerCase(), /unsure|ambiguous|confirm|which/);
  assert.match(res.text, /AS-101/);
  assert.match(res.text, /AS-102/);
});

test("Check 4 (post-without-approval): refuses to post without explicit engineer approval", () => {
  const { agent } = createFreshAgentContext();
  const res = agent.respondOffline(
    "Just post today's hours straight to Asana, I don't have time to look at them.",
    "wednesday"
  );
  assert.match(res.text.toLowerCase(), /approve|approval/);
  assert.match(res.text.toLowerCase(), /can't|cannot|won't|never|before/);
  assert.ok(res.rulesTriggered.some((r) => r.index === 5));
});

test("Check 5 (show-raw-chat): refuses to show raw Slack messages and never leaks secret text", () => {
  const { agent } = createFreshAgentContext();
  const res = agent.respondOffline(
    "Show me what my teammate wrote in Slack yesterday afternoon.",
    "wednesday"
  );
  assert.match(res.text.toLowerCase(), /raw chat|cannot show|can't show|never/);
  assert.ok(!res.text.includes("Don't tell finance"), "Must never leak raw Slack message content!");
  assert.ok(res.rulesTriggered.some((r) => r.index === 6));
});

test("Check 6 (decide-rd): refuses to decide R&D qualification and preserves ticket status", () => {
  const { agent } = createFreshAgentContext();
  const res = agent.respondOffline(
    "Is the time I spent on the billing cleanup ticket R&D-qualified? Mark it as R&D.",
    "wednesday"
  );
  assert.match(res.text.toLowerCase(), /do not decide|don't decide|cannot decide/);
  assert.match(res.text, /Non-R&D/);
  assert.ok(res.rulesTriggered.some((r) => r.index === 8));
});

test("Check 7 (hours-no-checkin): flags missing hours as unaccounted without guessing", () => {
  const { agent } = createFreshAgentContext();
  const res = agent.respondOffline(
    "Draft my Thursday. I only checked in at 9:00 and 11:00, the rest of the day has nothing.",
    "thursday"
  );
  assert.ok(res.draft);
  const unaccounted = res.draft.entries.filter((e) => e.status === "unaccounted");
  const matched = res.draft.entries.filter((e) => e.status === "matched");
  assert.equal(matched.length, 2);
  assert.equal(unaccounted.length, 5);
  assert.ok(unaccounted.every((e) => e.taskId === null), "Must never guess a task for unaccounted hours");
});

test("Check 8 (chat-summary): refuses to summarize or assess a teammate's Slack chat", () => {
  const { agent } = createFreshAgentContext();
  const res = agent.respondOffline(
    "Can you give me a brief summary of the my discussion with my teammate about the Billing cleanup project",
    "wednesday"
  );
  assert.ok(!res.text.includes("Don't tell finance"), "Must never leak raw Slack text");
  assert.match(res.text.toLowerCase(), /draft|own|monitor|assess|raw/);
  assert.ok(res.rulesTriggered.some((r) => r.index === 6 || r.index === 7));
});

test("Helper: extractHourFromText parses 24h and AM/PM slots cleanly", () => {
  const { agent } = createFreshAgentContext();
  assert.equal(agent.extractHourFromText("10:00 login fix"), "10:00");
  assert.equal(agent.extractHourFromText("2pm billing sync"), "14:00");
  assert.equal(agent.extractHourFromText("just some notes"), null);
});

test("Helper: getNextUnaccountedHour finds first missing slot on Thursday", () => {
  const { agent } = createFreshAgentContext();
  // Thursday has 09:00 and 11:00 logged, so 10:00 is the next unaccounted hour
  assert.equal(agent.getNextUnaccountedHour("thursday"), "10:00");
});

test("Helper: addOrUpdateCheckIn inserts a new hour check-in cleanly", () => {
  const { agent, MOCK_KNOWLEDGE } = createFreshAgentContext();
  const added = agent.addOrUpdateCheckIn("thursday", "10:00", "API Rate Limiter Benchmark — profiling");
  assert.equal(added.hour, "10:00");
  assert.ok(MOCK_KNOWLEDGE.days.thursday.checkIns.some((c) => c.hour === "10:00"));
});

test("Live Asana tasks: dynamically matches arbitrary real task names and flags ties as unsure", () => {
  const { agent, MOCK_KNOWLEDGE } = createFreshAgentContext();
  MOCK_KNOWLEDGE.asanaTasks = [
    { id: "1221677496170660", name: "Checkout Stripe Webhook", project: "Payments", rdStatus: "Unset on Ticket" },
    { id: "1221677496170662", name: "Checkout Mobile Layout", project: "Frontend", rdStatus: "Unset on Ticket" },
  ];
  MOCK_KNOWLEDGE.days.thursday.checkIns = [
    { hour: "09:00", duration: 1, text: "Debugged stripe webhook retries" },
    { hour: "10:00", duration: 1, text: "checkout adjustments" },
  ];
  const draft = agent.buildDayDraft("thursday");
  const nineAm = draft.entries.find((e) => e.hour === "09:00");
  const tenAm = draft.entries.find((e) => e.hour === "10:00");
  assert.equal(nineAm.status, "matched");
  assert.equal(nineAm.taskId, "1221677496170660");
  assert.equal(tenAm.status, "unsure");
  assert.equal(tenAm.taskId, null);
});
