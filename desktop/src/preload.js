const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("dtdDesktop", {
  // Capsule state & actions
  getCapsuleState: () => ipcRenderer.invoke("capsule:get-state"),
  setCapsuleMode: (mode) => ipcRenderer.invoke("capsule:set-mode", mode),
  submitCheckIn: (payload) => ipcRenderer.invoke("capsule:submit-checkin", payload),
  snoozeReminder: (minutes) => ipcRenderer.invoke("capsule:snooze-reminder", minutes),
  dismissReminder: () => ipcRenderer.invoke("capsule:dismiss-reminder"),
  openEodWindow: () => ipcRenderer.invoke("app:open-eod"),
  openSettingsWindow: () => ipcRenderer.invoke("app:open-settings"),

  // Settings actions
  getSettings: () => ipcRenderer.invoke("settings:get"),
  saveSettings: (patch) => ipcRenderer.invoke("settings:save", patch),
  triggerReminderNow: () => ipcRenderer.invoke("app:trigger-reminder"),

  // Events pushed from main process
  onCapsuleModeChange: (callback) => {
    const handler = (_event, state) => callback(state);
    ipcRenderer.on("capsule:state-updated", handler);
    return () => ipcRenderer.removeListener("capsule:state-updated", handler);
  },
});
