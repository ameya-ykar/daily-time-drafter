(function () {
  const $ = (id) => document.getElementById(id);

  const appUrlInput = $("app-url");
  const hotkeySelect = $("hotkey");
  const reminderSelect = $("reminder-minutes");
  const showDockPill = $("show-dock-pill");
  const launchAtLogin = $("launch-at-login");
  const statusEl = $("status");

  async function load() {
    const s = await window.dtdDesktop.getSettings();
    appUrlInput.value = s.appUrl || "";
    hotkeySelect.value = s.hotkey || "CommandOrControl+Shift+Space";
    reminderSelect.value = String(s.reminderMinutes ?? 60);
    showDockPill.checked = Boolean(s.showDockPill);
    launchAtLogin.checked = Boolean(s.launchAtLogin);
  }

  document.querySelectorAll(".chip[data-url]").forEach((btn) => {
    btn.addEventListener("click", () => {
      appUrlInput.value = btn.getAttribute("data-url") || "";
    });
  });

  $("btn-test-nudge").addEventListener("click", async () => {
    await window.dtdDesktop.triggerReminderNow();
    statusEl.className = "status";
    statusEl.textContent = "Reminder triggered in bottom-right corner.";
  });

  $("settings-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const res = await window.dtdDesktop.saveSettings({
      appUrl: appUrlInput.value.trim(),
      hotkey: hotkeySelect.value,
      reminderMinutes: Number(reminderSelect.value),
      showDockPill: showDockPill.checked,
      launchAtLogin: launchAtLogin.checked,
    });

    if (res && res.ok) {
      statusEl.className = "status";
      statusEl.textContent = res.hotkeyRegistered
        ? "Settings saved ✓"
        : "Saved, but hotkey could not be registered (already used by another app).";
    } else {
      statusEl.className = "status err";
      statusEl.textContent = (res && res.error) || "Could not save settings.";
    }
  });

  load();
})();
