const path = require("path");
const fs = require("fs");
const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  globalShortcut,
  ipcMain,
  screen,
  nativeImage,
  shell,
  safeStorage,
} = require("electron");
const { DesktopStore, isAllowedAppUrl } = require("./store");

const ALLOWED_CAPSULE_MODES = new Set(["pill", "nudge", "expanded", "hidden", "collapse"]);

function isSafeExternalUrl(rawUrl) {
  return isAllowedAppUrl(rawUrl);
}

function isAllowedEodNavigation(rawUrl, configuredAppUrl) {
  try {
    const target = new URL(rawUrl);
    const appOrigin = new URL(configuredAppUrl).origin;
    if (target.origin === appOrigin) return true;
    if (target.protocol === "https:" && target.hostname === "app.asana.com") return true;
    return false;
  } catch {
    return false;
  }
}

const IS_SMOKE_TEST = process.argv.includes("--smoke-test");

// Ensure single instance (skip lock in smoke-test so it can run alongside a live instance if needed)
if (!IS_SMOKE_TEST) {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
  }
}

let store = null;
let tray = null;
let capsuleWindow = null;
let eodWindow = null;
let settingsWindow = null;

let capsuleMode = "pill"; // "pill" | "nudge" | "expanded" | "hidden"
let reminderTimer = null;
let snoozeTimer = null;
let syncPollTimer = null;
let isQuitting = false;

const MODE_BOUNDS = {
  pill: { width: 375, height: 74 },
  nudge: { width: 420, height: 170 },
  expanded: { width: 590, height: 220 },
};

function getAppIcon() {
  const candidates = [
    path.resolve(__dirname, "..", "assets", "icon.png"),
    path.resolve(__dirname, "..", "..", "asana_listing_assets", "app_icon_128.png"),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      const img = nativeImage.createFromPath(p);
      if (!img.isEmpty()) return img;
    }
  }
  // Minimal 16x16 blue circle SVG fallback
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect rx="8" width="32" height="32" fill="#2563eb"/><text x="16" y="21" font-family="Arial" font-size="14" font-weight="bold" fill="#fff" text-anchor="middle">DT</text></svg>';
  return nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`);
}

function getCapsuleStatePayload() {
  const settings = store.getSettings();
  return {
    mode: capsuleMode,
    suggestedHour: store.getNextSuggestedHour(),
    hotkey: settings.hotkey,
    todayCount: store.getTodayEntries().length,
    pendingCount: store.getPendingCheckIns().length,
  };
}

function positionCapsuleWindow(mode) {
  if (!capsuleWindow || capsuleWindow.isDestroyed()) return;
  const dims = MODE_BOUNDS[mode] || MODE_BOUNDS.pill;
  const workArea = screen.getPrimaryDisplay().workArea;
  const x = Math.max(workArea.x, workArea.x + workArea.width - dims.width - 12);
  const y = Math.max(workArea.y, workArea.y + workArea.height - dims.height - 12);
  capsuleWindow.setBounds({ x, y, width: dims.width, height: dims.height }, false);
}

function broadcastCapsuleState() {
  if (!capsuleWindow || capsuleWindow.isDestroyed()) return;
  capsuleWindow.webContents.send("capsule:state-updated", getCapsuleStatePayload());
}

function setCapsuleMode(nextMode) {
  const settings = store.getSettings();
  let resolved = nextMode;
  if (nextMode === "collapse") {
    resolved = settings.showDockPill ? "pill" : "hidden";
  }

  capsuleMode = resolved;

  if (!capsuleWindow || capsuleWindow.isDestroyed()) return;

  if (resolved === "hidden") {
    capsuleWindow.hide();
    return;
  }

  positionCapsuleWindow(resolved);
  broadcastCapsuleState();

  if (resolved === "expanded") {
    capsuleWindow.show();
    capsuleWindow.focus();
  } else {
    // Pill and gentle nudge never steal focus from the engineer's IDE/terminal
    capsuleWindow.showInactive();
  }
}

function createCapsuleWindow() {
  capsuleWindow = new BrowserWindow({
    width: MODE_BOUNDS.pill.width,
    height: MODE_BOUNDS.pill.height,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    movable: false,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // Never allow the local capsule window to navigate away
  capsuleWindow.webContents.on("will-navigate", (event) => {
    event.preventDefault();
  });
  capsuleWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

  // Keep above regular windows (and macOS spaces)
  capsuleWindow.setAlwaysOnTop(true, "floating");
  capsuleWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

  capsuleWindow.loadFile(path.join(__dirname, "capsule.html"));
  capsuleWindow.once("ready-to-show", () => {
    const settings = store.getSettings();
    setCapsuleMode(settings.showDockPill ? "pill" : "hidden");
  });

  capsuleWindow.on("closed", () => {
    capsuleWindow = null;
  });
}

function ensureEodWindow({ show = true } = {}) {
  const settings = store.getSettings();
  if (eodWindow && !eodWindow.isDestroyed()) {
    if (show) {
      if (eodWindow.isMinimized()) eodWindow.restore();
      eodWindow.show();
      eodWindow.focus();
    }
    return eodWindow;
  }

  eodWindow = new BrowserWindow({
    width: 1120,
    height: 780,
    minWidth: 760,
    minHeight: 540,
    title: "Daily Time Drafter — End-of-Day Review",
    icon: getAppIcon(),
    show,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "eod-preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // Restrict in-window navigation strictly to configured app origin + Asana OAuth
  eodWindow.webContents.on("will-navigate", (event, navUrl) => {
    const currentAppUrl = store.getSettings().appUrl;
    if (!isAllowedEodNavigation(navUrl, currentAppUrl)) {
      event.preventDefault();
      if (isSafeExternalUrl(navUrl)) {
        shell.openExternal(navUrl);
      }
    }
  });

  // Open posted Asana task links in system browser (strictly https/localhost), keep OAuth in-app
  eodWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://app.asana.com/-/oauth_authorize")) {
      return { action: "allow" };
    }
    if (isSafeExternalUrl(url)) {
      shell.openExternal(url);
    }
    return { action: "deny" };
  });

  eodWindow.webContents.on("did-finish-load", () => {
    // Hide the web app's in-page floating dock so it doesn't duplicate the desktop capsule
    eodWindow.webContents
      .insertCSS("#floating-dock { display: none !important; }")
      .catch(() => {});

    // Add a clean "Shrink to Mini Check-In" button in the top bar when viewing the app
    eodWindow.webContents
      .executeJavaScript(
        `(() => {
          if (!window.dtdEodDesktop || document.getElementById("btn-desktop-shrink-mini")) return;
          const nav = document.querySelector(".topbar-right");
          if (!nav) return;
          const btn = document.createElement("button");
          btn.id = "btn-desktop-shrink-mini";
          btn.type = "button";
          btn.className = "btn btn-secondary";
          btn.textContent = "↙ Mini Check-In";
          btn.title = "Shrink this window back to the small floating check-in pill";
          btn.addEventListener("click", () => window.dtdEodDesktop.shrinkToMini());
          nav.insertBefore(btn, nav.firstChild);
        })()`,
        true
      )
      .catch(() => {});

    flushPendingCheckInsToEod();
    startSyncPollingIfNeeded();
  });

  eodWindow.on("minimize", () => {
    if (!isQuitting) {
      eodWindow.hide();
      setCapsuleMode("pill");
    }
  });

  eodWindow.on("close", (event) => {
    if (!isQuitting) {
      event.preventDefault();
      eodWindow.hide();
      setCapsuleMode("pill");
    }
  });

  eodWindow.on("closed", () => {
    eodWindow = null;
    stopSyncPolling();
  });

  eodWindow.loadURL(settings.appUrl).catch(() => {});
  return eodWindow;
}

async function flushPendingCheckInsToEod() {
  if (!eodWindow || eodWindow.isDestroyed()) return false;
  const pending = store.getPendingCheckIns();
  if (pending.length === 0) return true;

  // Verify the loaded page origin matches our trusted configured appUrl before injecting check-ins
  try {
    const loadedOrigin = new URL(eodWindow.webContents.getURL()).origin;
    const expectedOrigin = new URL(store.getSettings().appUrl).origin;
    if (loadedOrigin !== expectedOrigin) return false;
  } catch {
    return false;
  }

  try {
    const syncedIds = await eodWindow.webContents.executeJavaScript(
      `(() => {
        const ws = document.getElementById("eod-workspace");
        const form = document.getElementById("capsule-form");
        const hourEl = document.getElementById("checkin-hour");
        const durEl = document.getElementById("checkin-duration");
        const inputEl = document.getElementById("capsule-input");
        if (!ws || ws.classList.contains("hidden") || !form || !hourEl || !durEl || !inputEl) {
          return [];
        }
        const entries = ${JSON.stringify(pending)};
        const done = [];
        for (const item of entries) {
          hourEl.value = item.hour || "09:00";
          durEl.value = String(item.duration || 1);
          inputEl.value = item.text || "";
          form.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
          done.push(item.id);
        }
        return done;
      })()`,
      true
    );

    if (Array.isArray(syncedIds) && syncedIds.length > 0) {
      store.markSynced(syncedIds);
      broadcastCapsuleState();
      return true;
    }
  } catch {
    // EOD page may still be loading or on OAuth screen — retry later
  }
  return false;
}

function startSyncPollingIfNeeded() {
  stopSyncPolling();
  if (store.getPendingCheckIns().length === 0) return;
  syncPollTimer = setInterval(async () => {
    if (!eodWindow || eodWindow.isDestroyed() || store.getPendingCheckIns().length === 0) {
      stopSyncPolling();
      return;
    }
    await flushPendingCheckInsToEod();
  }, 2000);
}

function stopSyncPolling() {
  if (syncPollTimer) {
    clearInterval(syncPollTimer);
    syncPollTimer = null;
  }
}

function openSettingsWindow() {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.show();
    settingsWindow.focus();
    return;
  }

  settingsWindow = new BrowserWindow({
    width: 440,
    height: 490,
    resizable: false,
    title: "Daily Time Drafter — Settings",
    icon: getAppIcon(),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  settingsWindow.webContents.on("will-navigate", (event) => {
    event.preventDefault();
  });
  settingsWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

  settingsWindow.loadFile(path.join(__dirname, "settings.html"));
  settingsWindow.on("closed", () => {
    settingsWindow = null;
  });
}

function registerGlobalHotkey() {
  globalShortcut.unregisterAll();
  const { hotkey } = store.getSettings();
  if (!hotkey) return false;
  try {
    return globalShortcut.register(hotkey, () => {
      if (capsuleMode === "expanded") {
        setCapsuleMode("collapse");
      } else {
        setCapsuleMode("expanded");
      }
    });
  } catch {
    return false;
  }
}

function scheduleReminders() {
  if (reminderTimer) {
    clearInterval(reminderTimer);
    reminderTimer = null;
  }
  const { reminderMinutes } = store.getSettings();
  if (!reminderMinutes || reminderMinutes <= 0) return;

  reminderTimer = setInterval(() => {
    if (capsuleMode !== "expanded") {
      setCapsuleMode("nudge");
    }
  }, reminderMinutes * 60 * 1000);
}

function applyLaunchAtLogin() {
  const { launchAtLogin } = store.getSettings();
  try {
    app.setLoginItemSettings({ openAtLogin: Boolean(launchAtLogin) });
  } catch {
    // Ignore on unsupported environments
  }
}

function createTray() {
  const icon = getAppIcon().resize({ width: 16, height: 16 });
  tray = new Tray(icon);
  tray.setToolTip("Daily Time Drafter — Quick Check-In");

  const rebuildMenu = () => {
    const settings = store.getSettings();
    const menu = Menu.buildFromTemplate([
      {
        label: `Quick Check-In (${settings.hotkey.replace("CommandOrControl", "Ctrl")})`,
        click: () => setCapsuleMode("expanded"),
      },
      {
        label: "Open End-of-Day Review",
        click: () => ensureEodWindow({ show: true }),
      },
      { type: "separator" },
      {
        label: "Trigger Gentle Reminder Now",
        click: () => setCapsuleMode("nudge"),
      },
      {
        label: "Show Floating Pill",
        type: "checkbox",
        checked: Boolean(settings.showDockPill),
        click: (item) => {
          store.updateSettings({ showDockPill: item.checked });
          if (capsuleMode !== "expanded") {
            setCapsuleMode(item.checked ? "pill" : "hidden");
          }
          rebuildMenu();
        },
      },
      {
        label: "Settings…",
        click: () => openSettingsWindow(),
      },
      { type: "separator" },
      {
        label: "Quit Daily Time Drafter",
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ]);
    tray.setContextMenu(menu);
  };

  rebuildMenu();
  tray.on("click", () => {
    setCapsuleMode(capsuleMode === "expanded" ? "collapse" : "expanded");
  });

  return rebuildMenu;
}

function setupIpc(rebuildTrayMenu) {
  ipcMain.handle("capsule:get-state", () => getCapsuleStatePayload());

  ipcMain.handle("capsule:set-mode", (_event, mode) => {
    if (!ALLOWED_CAPSULE_MODES.has(mode)) {
      return { ok: false, error: "Invalid capsule mode." };
    }
    if (mode === "hidden") {
      store.updateSettings({ showDockPill: false });
      rebuildTrayMenu();
    } else if (mode === "pill") {
      if (!store.getSettings().showDockPill) {
        store.updateSettings({ showDockPill: true });
        rebuildTrayMenu();
      }
    }
    setCapsuleMode(mode);
    return { ok: true, mode: capsuleMode };
  });

  ipcMain.handle("capsule:submit-checkin", async (_event, payload) => {
    try {
      const entry = store.addCheckIn(payload);
      let synced = false;
      if (eodWindow && !eodWindow.isDestroyed()) {
        synced = await flushPendingCheckInsToEod();
        if (!synced) startSyncPollingIfNeeded();
      }
      broadcastCapsuleState();
      setTimeout(() => {
        if (capsuleMode === "expanded") {
          setCapsuleMode("collapse");
        }
      }, 650);
      return { ok: true, entry, synced };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle("capsule:snooze-reminder", (_event, minutes) => {
    setCapsuleMode("collapse");
    if (snoozeTimer) clearTimeout(snoozeTimer);
    const delayMs = Math.max(1, Number(minutes) || 15) * 60 * 1000;
    snoozeTimer = setTimeout(() => {
      if (capsuleMode !== "expanded") setCapsuleMode("nudge");
    }, delayMs);
    return { ok: true };
  });

  ipcMain.handle("capsule:dismiss-reminder", () => {
    setCapsuleMode("collapse");
    return { ok: true };
  });

  ipcMain.handle("app:open-eod", () => {
    setCapsuleMode("collapse");
    ensureEodWindow({ show: true });
    return { ok: true };
  });

  ipcMain.handle("app:shrink-to-mini", () => {
    if (eodWindow && !eodWindow.isDestroyed()) {
      eodWindow.hide();
    }
    if (!store.getSettings().showDockPill) {
      store.updateSettings({ showDockPill: true });
      rebuildTrayMenu();
    }
    setCapsuleMode("pill");
    return { ok: true };
  });

  ipcMain.handle("app:open-settings", () => {
    openSettingsWindow();
    return { ok: true };
  });

  ipcMain.handle("app:trigger-reminder", () => {
    setCapsuleMode("nudge");
    return { ok: true };
  });

  ipcMain.handle("settings:get", () => store.getSettings());

  ipcMain.handle("settings:save", (_event, patch) => {
    try {
      const prev = store.getSettings();
      const next = store.updateSettings(patch);
      const hotkeyRegistered = registerGlobalHotkey();
      scheduleReminders();
      applyLaunchAtLogin();
      if (capsuleMode !== "expanded") {
        setCapsuleMode(next.showDockPill ? "pill" : "hidden");
      } else {
        broadcastCapsuleState();
      }
      if (prev.appUrl !== next.appUrl && eodWindow && !eodWindow.isDestroyed()) {
        eodWindow.loadURL(next.appUrl).catch(() => {});
      }
      rebuildTrayMenu();
      return { ok: true, settings: next, hotkeyRegistered };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });
}

app.on("second-instance", () => {
  setCapsuleMode("expanded");
});

app.whenReady().then(() => {
  const storePath = path.join(app.getPath("userData"), "daily-time-drafter-desktop.json");
  const cryptoProvider =
    safeStorage && typeof safeStorage.isEncryptionAvailable === "function" && safeStorage.isEncryptionAvailable()
      ? {
          encryptString: (str) => safeStorage.encryptString(str),
          decryptString: (buf) => safeStorage.decryptString(buf),
        }
      : null;
  store = new DesktopStore(storePath, cryptoProvider);

  createCapsuleWindow();
  const rebuildTrayMenu = createTray();
  const hotkeyOk = registerGlobalHotkey();
  scheduleReminders();
  applyLaunchAtLogin();
  setupIpc(rebuildTrayMenu);

  screen.on("display-metrics-changed", () => {
    if (capsuleMode !== "hidden") {
      positionCapsuleWindow(capsuleMode);
    }
  });

  if (IS_SMOKE_TEST) {
    setTimeout(() => {
      const report = {
        smokeTest: "PASS",
        platform: process.platform,
        electron: process.versions.electron,
        capsuleCreated: Boolean(capsuleWindow && !capsuleWindow.isDestroyed()),
        trayCreated: Boolean(tray && !tray.isDestroyed()),
        hotkeyRegistered: hotkeyOk,
        settings: store.getSettings(),
      };
      console.log(JSON.stringify(report, null, 2));
      isQuitting = true;
      app.quit();
    }, 1500);
  }
});

app.on("will-quit", () => {
  globalShortcut.unregisterAll();
  if (reminderTimer) clearInterval(reminderTimer);
  if (snoozeTimer) clearTimeout(snoozeTimer);
  stopSyncPolling();
});

app.on("window-all-closed", () => {
  // Keep running in the system tray on Windows/macOS unless explicitly quitting
  if (isQuitting) {
    app.quit();
  }
});
