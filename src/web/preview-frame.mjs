import React from "react";
import { createRoot } from "react-dom/client";

const root = createRoot(document.getElementById("preview"));
const source = document.getElementById("worker-source").textContent;
const url = URL.createObjectURL(new Blob([JSON.parse(source)], { type: "text/javascript" }));
const worker = new Worker(url);
URL.revokeObjectURL(url);
const { port1: port, port2 } = new MessageChannel();
worker.postMessage(null, [port2]);

// Block elements that navigate, execute, load resources or modify the document head, and the two that would bring
// their own colors and fonts past the style filter below (a <style> sheet, the old <font>).
const blockedTags = new Set(("a area audio base body embed fencedframe font foreignObject frame frameset head html iframe image img link " +
  "meta noscript object param portal script source style title track use video animate animateMotion animateTransform set").toLowerCase().split(" "));

// The last barrier of the open level (0.4.6): a style object keeps layout and spacing; anything that paints (color,
// background, border, outline, SVG fill and stroke) takes only the app's tokens, var(--v-*). Fonts, shadows, filters,
// gradients, images, transforms and animations never pass. docs/research/stark-ui.md, "O sandbox fica; o estilo livre sai".
const layoutStyle = new Set(("display flex flexDirection flexWrap flexFlow flexGrow flexShrink flexBasis alignItems alignContent alignSelf " +
  "justifyContent justifyItems justifySelf placeItems placeContent placeSelf gap rowGap columnGap grid gridTemplate gridTemplateColumns " +
  "gridTemplateRows gridTemplateAreas gridColumn gridColumnStart gridColumnEnd gridRow gridRowStart gridRowEnd gridArea gridAutoFlow " +
  "gridAutoColumns gridAutoRows order width minWidth maxWidth height minHeight maxHeight inlineSize blockSize minInlineSize maxInlineSize " +
  "margin marginTop marginRight marginBottom marginLeft marginInline marginBlock marginInlineStart marginInlineEnd marginBlockStart marginBlockEnd " +
  "padding paddingTop paddingRight paddingBottom paddingLeft paddingInline paddingBlock paddingInlineStart paddingInlineEnd paddingBlockStart " +
  "paddingBlockEnd position top right bottom left inset overflow overflowX overflowY textAlign verticalAlign whiteSpace wordBreak overflowWrap " +
  "boxSizing aspectRatio visibility cursor listStyle fontVariantNumeric fontWeight fontSize lineHeight textTransform letterSpacing " +
  "borderRadius borderWidth borderStyle opacity tableLayout").split(" "));
const paintStyle = new Set(("color background backgroundColor border borderTop borderRight borderBottom borderLeft borderColor borderInline " +
  "borderBlock outline outlineColor fill stroke caretColor accentColor textDecorationColor columnRuleColor").split(" "));
const paintAttribute = /^(?:fill|stroke|color|bgcolor|stopColor|floodColor|lightingColor|text|link|vlink|alink)$/i;
const token = /var\(--v-[a-z0-9-]+\)/gi;
const layoutFunctions = /^(?:calc|min|max|clamp|minmax|repeat|fit-content)$/i;

function layoutValue(value) {
  if (typeof value === "number") return Number.isFinite(value);
  const rest = value.replace(token, "0");
  if (/[#"'\\;{}<>!@]|url|var\(|gradient|image|expression/i.test(rest)) return false;
  for (const [, name] of rest.matchAll(/([a-z-]+)\s*\(/gi)) if (!layoutFunctions.test(name)) return false;
  return /^[a-z0-9.%\s,+\-*/()]*$/i.test(rest);
}

/** Paint takes the tokens and the few words that carry no color of their own. */
function paintValue(value) {
  if (typeof value !== "string") return false;
  const rest = value.replace(token, " ").replace(/\b(?:none|transparent|currentcolor|inherit|solid|dashed|dotted|double|\d*\.?\d+(?:px|em|rem)?)\b/gi, " ");
  return rest.trim() === "";
}

// A refused color never falls back to a default that paints (SVG fills black, a UA background): the shape or the box
// turns transparent and the panel shows through (0.4.6).
const refusedPaint = { fill: "none", stroke: "none", background: "transparent", backgroundColor: "transparent" };

function allowedStyle(property, value) {
  if (property.startsWith("--")) return false;
  if (layoutStyle.has(property)) return layoutValue(value);
  return paintStyle.has(property) && paintValue(value);
}
const blockedProps = /^(?:on|src|href|xlink|form|ref|dangerously|innerhtml|is$|ping$|action$|key$|children$|constructor$|prototype$|__proto__$|download$|poster$|background$)/i;
const events = new Set(("onClick onDoubleClick onChange onInput onSubmit onReset onKeyDown onKeyUp onFocus onBlur " +
  "onPointerDown onPointerMove onPointerUp onPointerEnter onPointerLeave onPointerCancel onWheel").split(" "));

let alive = true;
let pendingAt = 0;
const fail = () => {
  if (!alive) return;
  alive = false;
  clearInterval(watchdog);
  worker.terminate();
  port.close();
  root.render(React.createElement("p", { role: "alert" }, "A prévia foi interrompida. Peça ao VOID para revisar a interface."));
};

const watchdog = setInterval(() => {
  if (pendingAt && performance.now() - pendingAt > 2_000) fail();
  else if (!pendingAt) { pendingAt = performance.now(); port.postMessage({ type: "ping" }); }
}, 500);

function eventTarget(node) {
  return { value: typeof node?.value === "string" ? node.value.slice(0, 16_000) : "",
    checked: node?.checked === true, name: node?.name ?? "", id: node?.id ?? "" };
}

function element(node, depth, budget) {
  if (--budget.nodes < 0 || depth > 64) throw new Error("Preview tree limit");
  if (typeof node === "string" || node === null) return node;
  if (typeof node !== "object" || !Number.isSafeInteger(node.id) || !Array.isArray(node.children) ||
      typeof node.tag !== "string" || !/^[a-zA-Z][a-zA-Z0-9]*$/.test(node.tag) ||
      !Array.isArray(node.events) || !node.props || typeof node.props !== "object") throw new Error("Invalid preview tree");
  const { id, tag } = node;
  if (blockedTags.has(tag.toLowerCase())) return null;

  const props = { key: id };
  for (const [key, value] of Object.entries(node.props)) {
    if (!/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(key) || blockedProps.test(key)) continue;
    if (key === "style") {
      if (value && typeof value === "object") props.style = Object.fromEntries(Object.entries(value).flatMap(([property, v]) => {
        if (!/^[a-zA-Z][a-zA-Z0-9]*$/.test(property)) return [];
        if ((typeof v === "string" || typeof v === "number") && allowedStyle(property, v)) return [[property, v]];
        return Object.hasOwn(refusedPaint, property) ? [[property, refusedPaint[property]]] : [];
      }));
    } else if (paintAttribute.test(key)) {
      if (paintValue(value)) props[key] = value;
      else if (/^(?:fill|stroke)$/i.test(key)) props[key.toLowerCase()] = "none";
    } else if (["string", "number", "boolean"].includes(typeof value)) props[key] = value;
  }
  for (const name of node.events) {
    if (!events.has(name)) continue;
    props[name] = (event) => {
      if (name === "onSubmit" || name === "onReset") event.preventDefault();
      if (!alive) return;
      port.postMessage({ type: "event", id, event: name, target: eventTarget(event.target),
        currentTarget: eventTarget(event.currentTarget), detail: { type: event.type, key: event.key,
          clientX: event.clientX, clientY: event.clientY, button: event.button,
          shiftKey: event.shiftKey, ctrlKey: event.ctrlKey, altKey: event.altKey, metaKey: event.metaKey } });
    };
  }
  if (tag === "form") props.onSubmit ??= event => event.preventDefault();
  if (tag === "input" && props.type === "file") return null;
  return React.createElement(tag, props, ...node.children.map(child => element(child, depth + 1, budget)));
}

worker.addEventListener("error", (event) => { event.preventDefault(); fail(); });
port.onmessage = ({ data }) => {
  if (data.type === "pong") { pendingAt = 0; return; }
  if (data.type !== "tree" || typeof data.tree !== "string" || data.tree.length > 350_000) { fail(); return; }
  try {
    const tree = JSON.parse(data.tree);
    if (!Array.isArray(tree)) throw new Error("Invalid preview root");
    const budget = { nodes: 2_500 };
    root.render(tree.map(node => element(node, 0, budget)));
  } catch { fail(); }
};
window.addEventListener("pagehide", () => { worker.terminate(); port.close(); clearInterval(watchdog); }, { once: true });
window.addEventListener("keydown", event => { if (event.key === "Escape") parent.postMessage("void-preview-escape", "*"); });
