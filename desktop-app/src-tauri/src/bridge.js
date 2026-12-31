// Runs before the page. web/app/desktop-shell.ts is the other side.
(() => {
  if (window !== window.top || location.origin !== __ORIGIN__) return;
  // The window is created with the tray's choice; a reload of the page must see the current one.
  const key = "void:desktop-listening";
  let listening = (sessionStorage.getItem(key) ?? __LISTENING__) === "on";
  const remember = (on) => { listening = on; sessionStorage.setItem(key, on ? "on" : "off"); };
  const miniKey = "void:desktop-mini";
  let mini = (sessionStorage.getItem(miniKey) ?? "__MINI__") === "true";
  // "Mostrar bolinha flutuante": only the page changes it.
  const bubbleKey = "void:desktop-bubble";
  let bubble = (sessionStorage.getItem(bubbleKey) ?? "__BUBBLE__") === "true";
  // "Mostrar o texto na tela bloqueada": also changed by the page only.
  const lockKey = "void:desktop-lock-text";
  let lockText = (sessionStorage.getItem(lockKey) ?? "__LOCK_TEXT__") === "true";
  // Windows is locked: a phone that rings goes first. The app tells it again after every load.
  let locked = false;
  // Minimized or behind another window: the page stops drawing. The app tells it again after every load.
  let seen = true;
  window.addEventListener("void:desktop", (event) => {
    if (typeof event.detail?.seen === "boolean") seen = event.detail.seen;
    if (typeof event.detail?.locked === "boolean") locked = event.detail.locked;
    if (typeof event.detail?.mini === "boolean") sessionStorage.setItem(miniKey, String(mini = event.detail.mini));
    if (typeof event.detail?.listening === "boolean") remember(event.detail.listening);
  });
  // F11, which a browser answers by itself: the page's own full screen, so that its button says the same.
  window.addEventListener("keydown", (event) => {
    if (event.key !== "F11" || event.repeat) return;
    event.preventDefault();
    (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {});
  });
  // While a page is hidden and has never played anything, WebView2 does not even load an <audio>: in the tray, the first
  // reply hung, and the system's voice took over later. A moment of silence played on every load opens the way for the
  // rest of the page's life. If the page is hidden before that, the app lets it be seen (the window stays hidden).
  const tell = (stuck) => window.__TAURI_INTERNALS__.invoke("report", { report: { type: "sound", stuck } }).catch(() => {});
  let ready = false, asked = false;
  const unstick = () => {
    if (ready || asked || !document.hidden) return;
    asked = true;
    tell(true);
    // A PC without a sound output: the page must not stay visible, drawing, behind a hidden window.
    setTimeout(opened, 3_000);
  };
  const opened = () => {
    if (ready) return;
    ready = true;
    document.removeEventListener("visibilitychange", unstick);
    if (asked) tell(false);
  };
  const silence = () => {
    const samples = 800, wav = new DataView(new ArrayBuffer(44 + samples * 2));
    [..."RIFF"].forEach((c, i) => wav.setUint8(i, c.charCodeAt(0)));
    wav.setUint32(4, 36 + samples * 2, true);
    [..."WAVEfmt "].forEach((c, i) => wav.setUint8(8 + i, c.charCodeAt(0)));
    wav.setUint32(16, 16, true);
    wav.setUint16(20, 1, true);
    wav.setUint16(22, 1, true);
    wav.setUint32(24, 8_000, true);
    wav.setUint32(28, 16_000, true);
    wav.setUint16(32, 2, true);
    wav.setUint16(34, 16, true);
    [..."data"].forEach((c, i) => wav.setUint8(36 + i, c.charCodeAt(0)));
    wav.setUint32(40, samples * 2, true);
    return URL.createObjectURL(new Blob([wav], { type: "audio/wav" }));
  };
  const first = new Audio(silence());
  first.addEventListener("ended", () => { URL.revokeObjectURL(first.src); opened(); });
  document.addEventListener("visibilitychange", unstick);
  first.play().catch(() => {});
  unstick();
  Object.defineProperty(window, "voidDesktop", { value: Object.freeze({
    get listening() { return listening; },
    get mini() { return mini; },
    get bubble() { return bubble; },
    get seen() { return seen; },
    get locked() { return locked; },
    get lockText() { return lockText; },
    report(report) {
      // Turning the microphone off in the page lasts until it reloads, as in a browser. Turning it on also undoes the
      // tray's switch.
      if (report.type === "listening" && report.on) remember(true);
      if (report.type === "bubble") sessionStorage.setItem(bubbleKey, String(bubble = report.on));
      if (report.type === "lock-text") sessionStorage.setItem(lockKey, String(lockText = report.on));
      window.__TAURI_INTERNALS__.invoke("report", { report }).catch(() => {});
    },
  }) });
})();
