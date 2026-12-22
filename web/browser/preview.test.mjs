import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { compileComponent } from "../../src/web/component-compiler.ts";
import { previewDocument } from "../../src/web/component-preview.ts";

const example = `
  import React, { useState } from "react";
  function Bars({ points }) {
    return <svg aria-label="Gráfico" viewBox="0 0 100 100">
      {points.map((point, i) => <rect key={i} x={i * 12} width={10} height={point} fill="coral" />)}
    </svg>;
  }
  export default function Dashboard() {
    const [points, setPoints] = useState([10, 20]);
    const [value, setValue] = useState("30");
    return <main style={{ display: "grid", gap: 14 }}>
      <style>{".plot{max-width:24rem}@media(max-width:480px){.plot{max-width:100%}}"}</style>
      <label>Valor<input value={value} onChange={event => setValue(event.target.value)} /></label>
      <button onClick={() => setPoints([...points, Number(value)])}>Adicionar despesa</button>
      <output>{points.reduce((a, b) => a + b, 0)}</output>
      <section className="plot"><Bars points={points} /></section>
    </main>;
  }
`;

const restricted = `
  export default function Dashboard() {
    const [status, setStatus] = React.useState("pronto");
    async function check() {
      try { await fetch(globalThis.testUrl); setStatus("rede disponível"); }
      catch { setStatus(typeof document + ":" + typeof Worker); }
    }
    return <><button onClick={check}>Verificar fronteira</button>
      <button onClick={() => { for (;;) {} }}>Interromper</button>
      <output>{status}</output>
      <a href="https://example.invalid/">Navegar</a>
      <img src="https://example.invalid/x" />
      <div dangerouslySetInnerHTML={{ __html: "<b>HTML externo</b>" }} /></>;
  }
`;

// A component that tries every way of painting by itself, next to the HUD primitives it is meant to use (0.4.6).
// The compiler refuses the plain spellings (fontFamily is built here so this text gets past it); the frame is tested on
// its own, as the last barrier.
const painted = `
  export default function Painted() {
    return <Stack gap="m">
      <Frame title="Primitivas" tone="ativo">
        <Grid columns={2}><Stat label="Receita" value={42000} unit="R$"/><Meter label="Cota" value={7.5} max={10}/></Grid>
        <Chart title="Vendas" summary="Três meses" points={[{ label: "jan", value: 10 }, { label: "fev", value: 14 }]} highlight={1}/>
        <Table caption="Estoque" columns={["Item", "Qtd"]} rows={[["caneta", 120]]}/>
        <Alert title="Falhou" tone="falha"><Button variant="secondary">Tentar</Button></Alert>
        <Chip tone="aguardando">aguardando</Chip>
      </Frame>
      <p id="red" style={{ color: "red", background: "yellow", gap: 6, borderColor: "lime", outline: "2px solid blue" }}>vermelho</p>
      <p id="token" style={{ color: "var(--v-fg-3)", border: "var(--v-hair) solid var(--v-line)", padding: "var(--v-s2)" }}>token</p>
      <p id="sneaky" style={{ width: "url(x)", margin: "calc(4px + 2px)", ["font" + "Family"]: "Comic Sans MS", transform: "rotate(4deg)" }}>calc</p>
      <svg viewBox="0 0 30 10" width="180" height="60"><rect id="coral" width="10" height="10" fill="coral" stroke="white"/><rect id="current" x="10" width="10" height="10" fill="currentColor"/><rect id="styled" x="20" width="10" height="10" style={{ fill: "white" }}/></svg>
      <div id="white" style={{ background: "white", height: 40 }}>fundo</div>
      <font color="magenta">fonte</font>
    </Stack>;
  }
`;

test("isolated worker supports React state, events, SVG and CSS and can be terminated", { timeout: 30_000 }, async (t) => {
  let requests = 0;
  let origin;
  const server = createServer((req, res) => {
    if (req.url === "/preview" || req.url === "/restricted" || req.url === "/painted") {
      const source = req.url === "/preview" ? example : req.url === "/painted" ? painted
        : "globalThis.testUrl = " + JSON.stringify(origin + "/sensitive") + ";\n" + restricted;
      const { policy, html } = previewDocument(compileComponent("Test", source).compiled);
      res.writeHead(200, { "Content-Type": "text/html", "Content-Security-Policy": policy });
      res.end(html);
    } else if (req.url === "/sensitive") {
      requests++;
      res.end("should never reach the worker");
    } else {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end('<iframe title="preview" sandbox="allow-scripts" src="/preview"></iframe>');
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  origin = "http://127.0.0.1:" + server.address().port;
  const edge = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
  const executablePath = process.env.VOID_BROWSER_EXECUTABLE || (process.platform === "win32" && existsSync(edge) ? edge : undefined);
  const browser = await chromium.launch({ executablePath, ...(executablePath ? {} : { channel: "chromium" }), args: ["--disable-lcd-text"] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(origin);
  const frame = page.frameLocator("iframe");
  await frame.getByText("30", { exact: true }).waitFor();
  await frame.getByRole("textbox", { name: "Valor" }).fill("45");
  await frame.getByRole("button", { name: "Adicionar despesa" }).click();
  await frame.getByText("75", { exact: true }).waitFor();
  assert.equal(await frame.locator("rect").count(), 3);
  assert.equal(await frame.locator("main main").evaluate(node => getComputedStyle(node).gap), "14px", "layout styles pass");
  assert.equal(await frame.locator("#preview style").count(), 0, "a style element of the component never reaches the page");
  assert.equal(await frame.locator("rect").first().getAttribute("fill"), "none", "a literal SVG color turns transparent");
  assert.equal(await frame.locator("body").evaluate(() => self.origin), "null");

  await page.locator("iframe").evaluate(node => { node.src = "/restricted"; });
  await frame.getByRole("button", { name: "Verificar fronteira" }).click();
  await frame.getByText("undefined:undefined", { exact: true }).waitFor();
  assert.equal(requests, 0);
  assert.equal(await frame.locator("img,a,b").count(), 0);
  await frame.getByRole("button", { name: "Interromper" }).click();
  await frame.getByRole("alert").waitFor();
  assert.equal(await page.locator("iframe").count(), 1);

  // The open level paints only with the app's tokens: every color the frame computes is a gray.
  await page.locator("iframe").evaluate(node => { node.src = "/painted"; });
  await frame.getByText("Primitivas").waitFor();
  await frame.getByRole("meter", { name: "Cota" }).waitFor();
  await frame.getByRole("table").getByText("caneta").waitFor();
  const styleOf = (selector) => frame.locator(selector).evaluate(node => {
    const style = getComputedStyle(node);
    return { color: style.color, background: style.backgroundColor, border: style.borderTopColor, outline: style.outlineStyle,
      gap: style.gap, padding: style.paddingTop, margin: style.marginTop, font: style.fontFamily, transform: style.transform, inline: node.getAttribute("style") };
  });
  const red = await styleOf("#red");
  assert.equal(red.gap, "6px", "layout passes");
  assert.equal(red.background, "rgba(0, 0, 0, 0)");
  assert.equal(red.outline, "none");
  assert.doesNotMatch(red.inline ?? "", /red|yellow|lime|blue/);
  const token = await styleOf("#token");
  assert.equal(token.color, "rgb(166, 166, 166)", "a token paints");
  assert.equal(token.padding, "8px");
  const sneaky = await styleOf("#sneaky");
  assert.equal(sneaky.margin, "6px", "calc of lengths passes");
  assert.equal(sneaky.transform, "none");
  assert.doesNotMatch(sneaky.font, /Comic/);
  // A refused color turns transparent, never a solid default (the SVG black, a white box): the panel shows through.
  const refused = await frame.locator("#coral, #styled, #white").evaluateAll(nodes => nodes.map(node => {
    const style = getComputedStyle(node);
    return { id: node.id, fill: style.fill, stroke: style.stroke, background: style.backgroundColor };
  }));
  assert.deepEqual(refused, [
    { id: "coral", fill: "none", stroke: "none", background: "rgba(0, 0, 0, 0)" },
    { id: "styled", fill: "none", stroke: "none", background: "rgba(0, 0, 0, 0)" },
    { id: "white", fill: "rgb(0, 0, 0)", stroke: "none", background: "rgba(0, 0, 0, 0)" },
  ]);
  assert.equal(await frame.locator("#current").getAttribute("fill"), "currentColor");
  assert.equal(await frame.locator("font").count(), 0);
  const colors = await frame.locator("body").evaluate(() => {
    const found = new Set();
    for (const node of [document.body, ...document.body.querySelectorAll("*")]) {
      const style = getComputedStyle(node);
      for (const value of [style.color, style.backgroundColor, style.borderTopColor, style.borderBottomColor, style.fill, style.stroke]) {
        if (value && value !== "none") found.add(value);
      }
    }
    return [...found];
  });
  const gray = (value) => {
    const match = value.match(/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)/);
    return !match || (match[1] === match[2] && match[2] === match[3]);
  };
  assert.deepEqual(colors.filter((value) => !gray(value)), [], "every computed color is a gray");
  if (process.env.VOID_WEB_SCREENSHOTS) {
    await page.setViewportSize({ width: 760, height: 900 });
    await page.locator("iframe").evaluate((node) => { node.style.cssText = "width:720px;height:860px;border:0"; });
    await page.locator("iframe").screenshot({ path: process.env.VOID_WEB_SCREENSHOTS + "/fase4-nivel-aberto.png" });
  }
  assert.equal(requests, 0);
});
