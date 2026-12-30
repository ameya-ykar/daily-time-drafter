(function () {
  const $ = (id) => document.getElementById(id);

  const pillBtn = $("pill-btn");
  const pillLabel = $("pill-label");
  const pillCount = $("pill-count");
  const pillHotkey = $("pill-hotkey");

  const nudgeCard = $("nudge-card");
  const nudgeHeading = $("nudge-heading");

  const expandedBar = $("expanded-bar");
  const barTitle = $("bar-title");
  const hourSelect = $("hour-select");
  const durationSelect = $("duration-select");
  const checkinForm = $("checkin-form");
  const checkinInput = $("checkin-input");
  const footerStatus = $("footer-status");
  const toastEl = $("toast");

  let toastTimer = null;

  function formatHotkeyLabel(accel) {
    return String(accel || "Ctrl+Shift+Space")
      .replace("CommandOrControl", navigator.platform.includes("Mac") ? "⌘" : "Ctrl")
      .replace("Control", "Ctrl");
  }

  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.remove("hidden");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.classList.add("hidden");
    }, 2200);
  }

  function applyState(st) {
    if (!st) return;

    const slot = st.suggestedHour || "09:00";
    if (hourSelect.value !== slot && st.mode !== "expanded") {
      hourSelect.value = slot;
    }

    pillLabel.textContent = `Check-In (${slot})`;
    barTitle.textContent = `Quick Check-In — ${hourSelect.value} slot`;
    nudgeHeading.textContent = `Quick check-in for ${slot}?`;
    pillHotkey.textContent = formatHotkeyLabel(st.hotkey);

    const loggedCount = Number(st.todayCount || 0);
    if (loggedCount > 0) {
      pillCount.textContent = String(loggedCount);
      pillCount.classList.remove("hidden");
    } else {
      pillCount.classList.add("hidden");
    }

    footerStatus.textContent =
      loggedCount > 0
        ? `${loggedCount} logged today · posts only when you approve.`
        : "Local draft only · posts only when you approve.";

    pillBtn.classList.toggle("hidden", st.mode !== "pill");
    nudgeCard.classList.toggle("hidden", st.mode !== "nudge");
    expandedBar.classList.toggle("hidden", st.mode !== "expanded");

    if (st.mode === "expanded") {
      hourSelect.value = slot;
      barTitle.textContent = `Quick Check-In — ${slot} slot`;
      setTimeout(() => checkinInput.focus(), 30);
    }
  }

  hourSelect.addEventListener("change", () => {
    barTitle.textContent = `Quick Check-In — ${hourSelect.value} slot`;
  });

  $("pill-open-btn").addEventListener("click", () => {
    window.dtdDesktop.setCapsuleMode("expanded");
  });

  $("pill-close-btn").addEventListener("click", (e) => {
    e.stopPropagation();
    window.dtdDesktop.setCapsuleMode("hidden");
  });

  $("btn-nudge-log").addEventListener("click", () => {
    window.dtdDesktop.setCapsuleMode("expanded");
  });

  $("btn-nudge-snooze").addEventListener("click", () => {
    window.dtdDesktop.snoozeReminder(15);
  });

  $("btn-nudge-dismiss").addEventListener("click", () => {
    window.dtdDesktop.dismissReminder();
  });

  $("btn-shrink-pill").addEventListener("click", () => {
    window.dtdDesktop.setCapsuleMode("pill");
  });

  $("btn-close").addEventListener("click", () => {
    checkinInput.value = "";
    window.dtdDesktop.setCapsuleMode("collapse");
  });

  $("btn-open-eod").addEventListener("click", () => {
    window.dtdDesktop.openEodWindow();
  });

  $("btn-open-settings").addEventListener("click", () => {
    window.dtdDesktop.openSettingsWindow();
  });

  checkinForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = checkinInput.value.trim();
    if (!text) return;

    const res = await window.dtdDesktop.submitCheckIn({
      hour: hourSelect.value,
      duration: Number(durationSelect.value) || 1,
      text,
    });

    if (res && res.ok) {
      checkinInput.value = "";
      showToast(res.synced ? "Added to EOD draft ✓" : "Saved locally — syncs to EOD ✓");
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      checkinInput.value = "";
      window.dtdDesktop.setCapsuleMode("collapse");
    }
  });

  window.dtdDesktop.onCapsuleModeChange(applyState);
  window.dtdDesktop.getCapsuleState().then(applyState);
})();
