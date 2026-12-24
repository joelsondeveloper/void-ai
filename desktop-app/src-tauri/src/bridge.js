// Runs before the page. web/app/desktop-shell.ts is the other side.
(() => {
  if (window !== window.top || location.origin !== __ORIGIN__) return;
  // The window is created with the tray's choice; a reload of the page must see the current one.
  const key = "void:desktop-listening";
  let listening = (sessionStorage.getItem(key) ?? __LISTENING__) === "on";
  const remember = (on) => { listening = on; sessionStorage.setItem(key, on ? "on" : "off"); };
  window.addEventListener("void:desktop", (event) => {
    if (typeof event.detail?.listening === "boolean") remember(event.detail.listening);
  });
  Object.defineProperty(window, "voidDesktop", { value: Object.freeze({
    get listening() { return listening; },
    report(report) {
      // Turning the microphone off in the page lasts until it reloads, as in a browser. Turning it on also undoes the
      // tray's switch.
      if (report.type === "listening" && report.on) remember(true);
      window.__TAURI_INTERNALS__.invoke("report", { report }).catch(() => {});
    },
  }) });
})();
