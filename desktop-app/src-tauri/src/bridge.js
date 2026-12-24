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
  // F11, which a browser answers by itself: the page's own full screen, so that its button says the same.
  window.addEventListener("keydown", (event) => {
    if (event.key !== "F11" || event.repeat) return;
    event.preventDefault();
    (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {});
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
