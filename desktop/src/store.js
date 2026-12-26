const fs = require("fs");
const path = require("path");

const WORKDAY_HOURS = [
  "09:00",
  "10:00",
  "11:00",
  "12:00",
  "13:00",
  "14:00",
  "15:00",
  "16:00",
  "17:00",
];

const DEFAULT_SETTINGS = {
  appUrl: "https://daily-time-drafter-1.onrender.com",
  hotkey: "CommandOrControl+Shift+Space",
  reminderMinutes: 60,
  showDockPill: true,
  launchAtLogin: false,
};

function todayIso(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function getSuggestedHour(loggedEntries = [], now = new Date()) {
  const used = new Set(loggedEntries.map((e) => e.hour));
  const currentH = now.getHours();
  // Prefer current workday hour if not yet logged, otherwise first unlogged slot
  const currentSlot = `${String(Math.min(17, Math.max(9, currentH))).padStart(2, "0")}:00`;
  if (WORKDAY_HOURS.includes(currentSlot) && !used.has(currentSlot)) {
    return currentSlot;
  }
  const firstUnused = WORKDAY_HOURS.find((h) => !used.has(h));
  return firstUnused || currentSlot;
}

function isAllowedAppUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === "https:") {
      return Boolean(parsed.hostname);
    }
    if (parsed.protocol === "http:") {
      return parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost";
    }
    return false;
  } catch {
    return false;
  }
}

class DesktopStore {
  constructor(filePath, cryptoProvider = null) {
    this.filePath = filePath;
    this.cryptoProvider = cryptoProvider;
    this.data = this._load();
  }

  _defaultState() {
    return {
      settings: { ...DEFAULT_SETTINGS },
      pendingCheckIns: [], // { id, date, hour, duration, text, createdAt }
      recentByDate: {}, // { "YYYY-MM-DD": [{ id, hour, duration, text, synced, createdAt }] }
    };
  }

  _load() {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, "utf8");
        let parsed = JSON.parse(raw);
        if (parsed && parsed.__encrypted === true && typeof parsed.ciphertext === "string") {
          if (this.cryptoProvider && typeof this.cryptoProvider.decryptString === "function") {
            const buf = Buffer.from(parsed.ciphertext, "base64");
            parsed = JSON.parse(this.cryptoProvider.decryptString(buf));
          } else {
            return this._defaultState();
          }
        }
        const loadedSettings = { ...DEFAULT_SETTINGS, ...(parsed.settings || {}) };
        if (!isAllowedAppUrl(loadedSettings.appUrl)) {
          loadedSettings.appUrl = DEFAULT_SETTINGS.appUrl;
        }
        return {
          settings: loadedSettings,
          pendingCheckIns: Array.isArray(parsed.pendingCheckIns) ? parsed.pendingCheckIns : [],
          recentByDate: parsed.recentByDate && typeof parsed.recentByDate === "object" ? parsed.recentByDate : {},
        };
      }
    } catch {
      // Fallback to clean defaults on corrupt JSON or undecryptable file
    }
    return this._defaultState();
  }

  _save() {
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    let payloadStr = JSON.stringify(this.data, null, 2);
    if (this.cryptoProvider && typeof this.cryptoProvider.encryptString === "function") {
      const encryptedBuf = this.cryptoProvider.encryptString(payloadStr);
      payloadStr = JSON.stringify(
        {
          __encrypted: true,
          version: 1,
          ciphertext: Buffer.from(encryptedBuf).toString("base64"),
        },
        null,
        2
      );
    }
    fs.writeFileSync(this.filePath, payloadStr, { encoding: "utf8", mode: 0o600 });
  }

  getSettings() {
    return { ...this.data.settings };
  }

  updateSettings(patch) {
    const next = { ...this.data.settings };
    if (patch.appUrl !== undefined) {
      const candidate = String(patch.appUrl || "").trim().replace(/\/+$/, "");
      if (!isAllowedAppUrl(candidate)) {
        throw new Error("App URL must use https:// (or http://localhost / http://127.0.0.1 for local dev).");
      }
      next.appUrl = candidate;
    }
    if (typeof patch.hotkey === "string" && patch.hotkey.trim()) {
      next.hotkey = patch.hotkey.trim();
    }
    if (patch.reminderMinutes !== undefined) {
      const mins = Number(patch.reminderMinutes);
      if (!Number.isNaN(mins) && mins >= 0 && mins <= 240) {
        next.reminderMinutes = mins;
      }
    }
    if (typeof patch.showDockPill === "boolean") {
      next.showDockPill = patch.showDockPill;
    }
    if (typeof patch.launchAtLogin === "boolean") {
      next.launchAtLogin = patch.launchAtLogin;
    }
    this.data.settings = next;
    this._save();
    return this.getSettings();
  }

  addCheckIn({ hour, duration, text, date } = {}) {
    const clean = String(text || "").trim().slice(0, 1000);
    if (!clean) {
      throw new Error("Check-in text cannot be empty.");
    }
    const targetDate = date || todayIso();
    const numDur = Number(duration);
    const safeDuration = Number.isFinite(numDur) ? Math.min(12, Math.max(0.25, numDur)) : 1;
    const entry = {
      id: `dtd-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      date: targetDate,
      hour: hour || getSuggestedHour(this.getTodayEntries(targetDate)),
      duration: safeDuration,
      text: clean,
      synced: false,
      createdAt: new Date().toISOString(),
    };

    this.data.pendingCheckIns.push(entry);
    if (!Array.isArray(this.data.recentByDate[targetDate])) {
      this.data.recentByDate[targetDate] = [];
    }
    this.data.recentByDate[targetDate].push({ ...entry });

    // Keep only the last 14 dates of local history
    const dates = Object.keys(this.data.recentByDate).sort();
    while (dates.length > 14) {
      const oldest = dates.shift();
      delete this.data.recentByDate[oldest];
    }

    this._save();
    return entry;
  }

  getPendingCheckIns() {
    return this.data.pendingCheckIns.slice();
  }

  markSynced(ids = []) {
    const idSet = new Set(ids);
    if (idSet.size === 0) return;
    this.data.pendingCheckIns = this.data.pendingCheckIns.filter((item) => !idSet.has(item.id));
    for (const dateKey of Object.keys(this.data.recentByDate)) {
      this.data.recentByDate[dateKey] = this.data.recentByDate[dateKey].map((item) =>
        idSet.has(item.id) ? { ...item, synced: true } : item
      );
    }
    this._save();
  }

  getTodayEntries(date = todayIso()) {
    return (this.data.recentByDate[date] || []).slice();
  }

  getNextSuggestedHour(now = new Date()) {
    return getSuggestedHour(this.getTodayEntries(todayIso(now)), now);
  }
}

module.exports = {
  DesktopStore,
  DEFAULT_SETTINGS,
  WORKDAY_HOURS,
  todayIso,
  getSuggestedHour,
  isAllowedAppUrl,
};
