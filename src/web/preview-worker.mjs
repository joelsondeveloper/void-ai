import React from "react";
import reconcile from "react-reconciler";
import { DefaultEventPriority, NoEventPriority } from "react-reconciler/constants.js";

const noop = () => {};
const hostContext = {};
let priority = NoEventPriority;
let sequence = 0;

function remove(parent, child) {
  const index = parent.children.indexOf(child);
  if (index >= 0) parent.children.splice(index, 1);
}

function append(parent, child) {
  remove(parent, child);
  parent.children.push(child);
}

function insert(parent, child, before) {
  remove(parent, child);
  parent.children.splice(parent.children.indexOf(before), 0, child);
}

const renderer = reconcile({
  supportsMutation: true,
  supportsMicrotasks: true,
  isPrimaryRenderer: true,
  scheduleMicrotask: queueMicrotask,
  scheduleTimeout: setTimeout,
  cancelTimeout: clearTimeout,
  noTimeout: -1,
  getRootHostContext: () => hostContext,
  getChildHostContext: () => hostContext,
  getPublicInstance: () => null,
  createInstance: (tag, props) => ({ id: ++sequence, tag, props, children: [] }),
  createTextInstance: (text) => ({ text }),
  appendInitialChild: append,
  appendChild: append,
  appendChildToContainer: append,
  insertBefore: insert,
  insertInContainerBefore: insert,
  removeChild: remove,
  removeChildFromContainer: remove,
  clearContainer: (root) => { root.children.length = 0; },
  finalizeInitialChildren: () => false,
  shouldSetTextContent: () => false,
  prepareForCommit: () => null,
  resetAfterCommit: (root) => root.flush(),
  commitUpdate: (node, _type, _old, props) => { node.props = props; },
  commitTextUpdate: (node, _old, text) => { node.text = text; },
  hideInstance: (node) => { node.hidden = true; },
  hideTextInstance: (node) => { node.hidden = true; },
  unhideInstance: (node) => { node.hidden = false; },
  unhideTextInstance: (node) => { node.hidden = false; },
  detachDeletedInstance: noop,
  getCurrentUpdatePriority: () => priority,
  setCurrentUpdatePriority: (value) => { priority = value; },
  resolveUpdatePriority: () => priority || DefaultEventPriority,
  maySuspendCommit: () => false,
  maySuspendCommitOnUpdate: () => false,
  maySuspendCommitInSyncRender: () => false,
  shouldAttemptEagerTransition: () => false,
  trackSchedulerEvent: noop,
  resolveEventType: () => null,
  resolveEventTimeStamp: () => -1,
  NotPendingTransition: null,
  HostTransitionContext: React.createContext(null),
});

const h = React.createElement;

function Counter({ label }) {
  const [value, setValue] = React.useState(0);
  return h("div", { className: "widget" },
    h("span", { className: "widget-label" }, label),
    h("button", { type: "button", "aria-label": label + ": diminuir", onClick: () => setValue(v => v - 1) }, "−"),
    h("output", { "aria-live": "polite" }, value),
    h("button", { type: "button", "aria-label": label + ": aumentar", onClick: () => setValue(v => v + 1) }, "+"));
}

function Toggle({ label }) {
  const [checked, setChecked] = React.useState(false);
  return h("label", { className: "widget" },
    h("input", { type: "checkbox", checked, onChange: event => setChecked(event.target.checked) }), label);
}

// The HUD primitives of the open level (0.4.6): the same vocabulary as the catalog, drawn by the preview's stylesheet
// (component-preview.ts) on the app's tokens. They take no style: a generated component composes them instead of
// writing colors, fonts or shadows.
const number = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 12 });
const shown = value => typeof value === "number" ? number.format(value) : value ?? "—";
// Money the pt-BR way, as the host draws it (display-catalog.ts, formatMoney): "US$ 12,40".
const currencies = { "r$": "R$", brl: "R$", "us$": "US$", "u$": "US$", usd: "US$", "$": "US$", "€": "€", eur: "€", "£": "£", gbp: "£" };
const cents = new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (value, unit) => {
  const symbol = typeof unit === "string" ? currencies[unit.trim().toLowerCase()] : undefined;
  return symbol && typeof value === "number" ? (value < 0 ? "-" : "") + symbol + "\u00a0" + cents.format(Math.abs(value)) : undefined;
};
const pick = (value, allowed, fallback) => allowed.includes(value) ? value : fallback;

function Stack({ gap = "m", direction = "column", children }) {
  return h("div", { className: "v-stack", "data-gap": pick(gap, ["s", "m", "l"], "m"), "data-direction": pick(direction, ["column", "row"], "column") }, children);
}
function Grid({ columns = 2, children }) {
  return h("div", { className: "v-grid", "data-columns": pick(Number(columns), [1, 2, 3, 4], 2) }, children);
}
function Frame({ title, tone = "neutro", children }) {
  return h("section", { className: "v-frame", "data-tone": pick(tone, ["neutro", "ativo", "decisao"], "neutro") },
    title ? h("h2", { className: "v-label" }, title) : null, children);
}
function Stat({ label, value, unit, detail }) {
  const said = money(value, unit);
  return h("div", { className: "v-stat" }, h("span", { className: "v-label" }, label),
    h("span", { className: "v-stat-value" }, said ?? shown(value), unit && !said ? h("span", { className: "v-stat-unit" }, unit) : null),
    detail ? h("p", { className: "v-muted" }, detail) : null);
}
function Meter({ label, value = 0, max = 1, text }) {
  const ratio = Math.max(0, Math.min(1, max ? value / max : 0));
  const said = text ?? Math.round(ratio * 100) + "%";
  return h("div", { className: "v-meter", role: "meter", "aria-label": label, "aria-valuemin": 0, "aria-valuemax": max, "aria-valuenow": value, "aria-valuetext": said },
    h("div", { className: "v-meter-head" }, h("span", { className: "v-label" }, label), h("span", null, said)),
    h("div", { className: "v-meter-track", "aria-hidden": "true" }, h("span", { className: "v-meter-fill", style: { width: ratio * 100 + "%" } })));
}
function Chart({ title, summary, points = [], highlight }) {
  const max = Math.max(1, ...points.map(point => Math.abs(Number(point.value) || 0)));
  return h("figure", { className: "v-chart" }, h("figcaption", { className: "v-label" }, title),
    h("ul", { "aria-label": summary ?? title }, points.map((point, index) => h("li", { key: index, "data-highlight": index === highlight ? "true" : "false" },
      h("span", null, point.label),
      h("span", { className: "v-chart-track", "aria-hidden": "true" }, h("span", { className: "v-chart-bar", style: { width: Math.abs(Number(point.value) || 0) / max * 100 + "%" } })),
      h("span", null, shown(point.value))))));
}
function Table({ caption, columns = [], rows = [] }) {
  return h("div", { className: "v-table" }, h("table", null, h("caption", { className: "v-label" }, caption),
    h("thead", null, h("tr", null, columns.map((column, index) => h("th", { key: index, scope: "col" }, column)))),
    h("tbody", null, rows.map((row, index) => h("tr", { key: index }, row.map((cell, column) => h("td", { key: column }, shown(cell))))))));
}
function List({ label, items = [] }) {
  return h("ul", { className: "v-list", "aria-label": label }, items.map((item, index) => h("li", { key: index },
    h("span", null, typeof item === "string" ? item : item.title), item.meta ? h("span", { className: "v-muted" }, item.meta) : null)));
}
function Chip({ tone = "neutro", children }) {
  return h("span", { className: "v-chip v-label", "data-tone": pick(tone, ["neutro", "ativo", "concluido", "aguardando", "falha"], "neutro") }, children);
}
function Alert({ title, tone = "neutro", children }) {
  const kind = pick(tone, ["neutro", "decisao", "falha"], "neutro");
  return h("div", { className: "v-alert", "data-tone": kind, role: kind === "falha" ? "alert" : "status" },
    h("p", { className: "v-alert-title" }, title), children);
}
function Button({ variant = "primary", type = "button", children, ...rest }) {
  return h("button", { ...rest, type, className: "v-button", "data-variant": pick(variant, ["primary", "secondary", "quiet"], "primary") }, children);
}
function Field({ label, hint, ...input }) {
  const id = React.useId();
  return h("div", { className: "v-field" }, h("label", { htmlFor: id }, label), h("input", { ...input, id, className: "v-input" }),
    hint ? h("p", { className: "v-muted" }, hint) : null);
}

/** In the order loadVoidComponent receives them (component-preview.ts names the parameters). */
const primitives = [Counter, Toggle, Stack, Grid, Frame, Stat, Meter, Chart, Table, List, Chip, Alert, Button, Field];

globalThis.addEventListener("message", ({ ports: [port] }) => {
  const send = port.postMessage.bind(port);
  const fail = () => send({ type: "error" });
  const handlers = new Map();
  let scheduled = false;
  const root = {
    children: [],
    flush() {
      if (scheduled) return;
      scheduled = true;
      setTimeout(() => {
        scheduled = false;
        handlers.clear();
        let count = 0;
        const serialize = (node, depth) => {
          if (++count > 2_500 || depth > 64) throw new Error("Preview tree limit");
          if (node.hidden) return null;
          if ("text" in node) return node.text.slice(0, 16_000);
          const props = Object.create(null);
          const events = [];
          for (const [key, value] of Object.entries(node.props)) {
            if (key === "children" || key === "ref") continue;
            if (typeof value === "function" && /^on[A-Z]/.test(key)) {
              events.push(key);
              handlers.set(node.id + ":" + key, value);
            } else if (["string", "number", "boolean"].includes(typeof value)) {
              props[key] = typeof value === "string" ? value.slice(0, 16_000) : value;
            } else if (key === "style" && value && typeof value === "object") {
              props.style = Object.fromEntries(Object.entries(value).slice(0, 256).filter(([, v]) =>
                typeof v === "number" || (typeof v === "string" && v.length <= 2_000)));
            }
          }
          return { id: node.id, tag: node.tag, props, events, children: node.children.map(child => serialize(child, depth + 1)) };
        };
        try {
          const tree = JSON.stringify(root.children.map(node => serialize(node, 0)));
          if (tree.length > 350_000) throw new Error("Preview payload limit");
          send({ type: "tree", tree });
        } catch { fail(); }
      }, 16);
    },
  };

  port.onmessage = ({ data }) => {
    if (data.type === "ping") { send({ type: "pong" }); return; }
    const handler = handlers.get(data.id + ":" + data.event);
    if (!handler) return;
    try {
      renderer.discreteUpdates(() => handler({
        ...data.detail, target: data.target, currentTarget: data.currentTarget,
        preventDefault: noop, stopPropagation: noop,
      }));
    } catch { fail(); }
  };
  try {
    // The opaque frame and its inherited CSP confine the worker. Remove subworker
    // creation and APIs that can allocate or block independently of its lifetime.
    for (const name of ["Worker", "SharedWorker", "WebAssembly", "SharedArrayBuffer", "Atomics",
      "BroadcastChannel", "indexedDB", "caches", "OffscreenCanvas"]) {
      Object.defineProperty(globalThis, name, { value: undefined, configurable: false });
    }
    const module = { exports: {} };
    const require = (name) => {
      if (name === "react") return React;
      throw new Error("Preview imports only React");
    };
    const Component = globalThis.loadVoidComponent(require, module, module.exports, React, ...primitives);
    if (!Component) throw new Error("No default component");
    const container = renderer.createContainer(root, 1, null, false, null, "preview", fail, fail, fail, fail, null);
    renderer.updateContainer(React.createElement(Component), container, null, null);
  } catch { fail(); }
}, { once: true });
