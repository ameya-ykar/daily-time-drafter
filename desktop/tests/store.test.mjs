import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { DesktopStore, DEFAULT_SETTINGS, getSuggestedHour, isAllowedAppUrl } = require("../src/store.js");

function makeTempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dtd-desktop-test-"));
  const filePath = path.join(dir, "store.json");
  return { dir, filePath, store: new DesktopStore(filePath) };
}

test("DesktopStore initializes defaults and persists updated settings", () => {
  const { dir, filePath, store } = makeTempStore();
  try {
    assert.deepEqual(store.getSettings(), DEFAULT_SETTINGS);

    const updated = store.updateSettings({
      appUrl: "http://127.0.0.1:8000/",
      hotkey: "Alt+Space",
      reminderMinutes: 45,
      showDockPill: false,
      launchAtLogin: true,
    });

    assert.equal(updated.appUrl, "http://127.0.0.1:8000");
    assert.equal(updated.hotkey, "Alt+Space");
    assert.equal(updated.reminderMinutes, 45);
    assert.equal(updated.showDockPill, false);
    assert.equal(updated.launchAtLogin, true);

    const reloaded = new DesktopStore(filePath);
    assert.deepEqual(reloaded.getSettings(), updated);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("DesktopStore queues check-ins and marks them synced", () => {
  const { dir, store } = makeTempStore();
  try {
    const first = store.addCheckIn({
      date: "2026-12-21",
      hour: "10:00",
      duration: 1,
      text: "OAuth Token Refresh Fix — debugged callback cookie",
    });
    const second = store.addCheckIn({
      date: "2026-12-21",
      hour: "11:00",
      duration: 1.5,
      text: "API Rate Limiter Benchmark — ran k6 suite",
    });

    assert.equal(store.getPendingCheckIns().length, 2);
    assert.equal(store.getTodayEntries("2026-12-21").length, 2);

    store.markSynced([first.id]);
    assert.equal(store.getPendingCheckIns().length, 1);
    assert.equal(store.getPendingCheckIns()[0].id, second.id);

    const history = store.getTodayEntries("2026-12-21");
    assert.equal(history[0].synced, true);
    assert.equal(history[1].synced, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("getSuggestedHour picks current workday hour if free, otherwise next open slot", () => {
  const at11 = new Date(2026, 11, 21, 11, 15, 0);
  assert.equal(getSuggestedHour([], at11), "11:00");
  assert.equal(getSuggestedHour([{ hour: "11:00" }], at11), "09:00");
  assert.equal(getSuggestedHour([{ hour: "09:00" }, { hour: "11:00" }], at11), "10:00");
});

test("isAllowedAppUrl blocks dangerous schemes and non-local HTTP URLs", () => {
  assert.equal(isAllowedAppUrl("https://daily-time-drafter-1.onrender.com"), true);
  assert.equal(isAllowedAppUrl("http://127.0.0.1:8000"), true);
  assert.equal(isAllowedAppUrl("http://localhost:8000"), true);

  assert.equal(isAllowedAppUrl("file:///C:/Windows/System32/calc.exe"), false);
  assert.equal(isAllowedAppUrl("javascript:alert(1)"), false);
  assert.equal(isAllowedAppUrl("smb://evil.local/share"), false);
  assert.equal(isAllowedAppUrl("http://evil.example.com"), false);
  assert.equal(isAllowedAppUrl(""), false);

  const { dir, store } = makeTempStore();
  try {
    assert.throws(() => store.updateSettings({ appUrl: "file:///etc/passwd" }));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("DesktopStore encrypts data at rest when cryptoProvider is supplied", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dtd-enc-test-"));
  const filePath = path.join(dir, "store.json");
  const mockCrypto = {
    encryptString: (str) => Buffer.from(str.split("").reverse().join(""), "utf8"),
    decryptString: (buf) => buf.toString("utf8").split("").reverse().join(""),
  };

  try {
    const store = new DesktopStore(filePath, mockCrypto);
    store.addCheckIn({ date: "2026-12-23", hour: "10:00", duration: 1, text: "Confidential R&D prototype" });

    const rawOnDisk = fs.readFileSync(filePath, "utf8");
    assert.equal(rawOnDisk.includes("Confidential R&D prototype"), false);
    assert.equal(JSON.parse(rawOnDisk).__encrypted, true);

    const reloaded = new DesktopStore(filePath, mockCrypto);
    assert.equal(reloaded.getTodayEntries("2026-12-23")[0].text, "Confidential R&D prototype");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
