// The status window: only text, only from the app. src-tauri/src/main.rs is the other side.
const at = (id) => document.getElementById(id);
const call = (command, args) => window.__TAURI_INTERNALS__.invoke(command, args);
const help = {
  starting: "Conectando ao VOID.", online: "Este PC obedece ao que você pede ao VOID.", offline: "Sem resposta do VOID. Tento de novo sozinho.",
  unpaired: "O VOID ainda não reconhece este PC, ou o pareamento foi revogado.", down: "O Link caiu e volta em instantes.",
  busy: "Feche o terminal do “npm run link”: o app assume sozinho em alguns segundos.",
  elevated: "Feche o VOID e abra sem “Executar como administrador”.", missing: "Falta a pasta “link” ao lado do VOID.exe. Extraia o pacote inteiro.",
};
let shown = "", paused = false;

function draw(view) {
  const text = JSON.stringify(view);
  if (text === shown) return;
  shown = text;
  paused = view.paused;
  at("state").textContent = view.status;
  at("state").dataset.mark = view.mark;
  at("help").textContent = view.state === "online" && paused ? "Nenhuma ação roda até você retomar." : help[view.state] + (view.why ? ` Motivo da última queda: ${view.why}` : "");
  at("pair").hidden = view.state !== "unpaired";
  if (!at("name").value) at("name").value = view.computer;
  at("pairing").textContent = view.state === "unpaired" ? view.pairing : "";
  at("pause").hidden = view.state !== "online" && !paused;
  at("pause").textContent = paused ? "Retomar Link" : "Pausar Link";
  const facts = [["PC", view.name || "—"], ["Conexão", { push: "imediata (push)", poll: "consulta a cada 3 s (até 30 s com o PC parado)" }[view.mode] ?? "—"],
    ["Escuta", view.voice], ["App", view.app_version], ["Link", view.link_version || "—"]];
  at("facts").replaceChildren(...facts.flatMap(([name, value]) => [element("dt", name), element("dd", value)]));
  at("actions").replaceChildren(...view.actions.length ? view.actions.map(({ at: when, ok, text }) => {
    const item = element("li", (ok ? "" : "Falhou · ") + text);
    if (!ok) item.className = "failed";
    item.prepend(element("time", new Date(when).toLocaleTimeString("pt-BR")));
    return item;
  }) : [Object.assign(element("li", "Nenhuma desde que o app abriu."), { className: "none" })]);
}

function element(tag, text) { return Object.assign(document.createElement(tag), { textContent: text }); }

const refresh = () => call("link_view").then(draw).catch(() => {});
at("pair").addEventListener("submit", (event) => {
  event.preventDefault();
  call("link_pair", { code: at("code").value, name: at("name").value }).then(() => { at("code").value = ""; refresh(); });
});
at("pause").addEventListener("click", () => call("link_pause", { on: !paused }).then(refresh));
setInterval(refresh, 1_000);
refresh();
