"use client";

import { useMemo, useRef, useState, type FormEvent, type MouseEvent, type ReactNode } from "react";
import { useMaterialize } from "./materialize";
import { currencyOf, displayHeading, formatMoney, formMessage, moneyColumn, type Cell, type Display, type DisplayAction, type DisplayElement, type StepState } from "../../src/web/display-catalog";
import { HudAlert, HudButton, HudChart, HudChip, HudDisclosure, HudField, HudFrame, HudGrid, HudList, HudMeter, HudSelect, HudSlider,
  HudStack, HudStat, HudSwitch, HudTable, HudTabs, HudTimeline } from "./hud";

/**
 * DisplaySchema v2 drawn with the HUD kit (0.4.6). Every piece of the catalog (src/web/display-catalog.ts) maps to one
 * primitive, so a generated display has the app's lines, type and grays and nothing else: there is no prop that could
 * carry a color. The schema arrives validated; a piece that failed is a Placeholder, drawn as a dashed empty frame.
 *
 * Actions are named and run by the host (`onAction`), only on a trusted click or submit: a display can ask, it can never
 * act by itself.
 */

const format = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 12 });
const shown = (value: Cell | undefined) => typeof value === "number" ? format.format(value) : value ?? "—";
const gaps = { s: 2, m: 4, l: 6 } as const;

type Run = (action: DisplayAction) => void;
/**
 * A real gesture: a trusted event while the page holds transient user activation (a script's requestSubmit fires a
 * trusted submit event, but without the person's activation).
 */
const gesture = (event: { nativeEvent: Event }) => event.nativeEvent.isTrusted &&
  (typeof navigator === "undefined" || !("userActivation" in navigator) || navigator.userActivation.isActive);
type Props = Record<string, unknown>;
const str = (props: Props, name: string) => typeof props[name] === "string" ? props[name] as string : undefined;
const num = (props: Props, name: string) => typeof props[name] === "number" ? props[name] as number : undefined;

function DisplayForm({ display, element, onAction }: { display: Display; element: DisplayElement; onAction: Run | undefined }) {
  const children = (element.children ?? []).map((id) => ({ id, element: display.elements[id]! })).filter(({ element }) => !!element);
  const [values, setValues] = useState<Record<string, string | number | boolean>>(() => Object.fromEntries(children.map(({ id, element: child }) =>
    [id, child.type === "Switch" ? false : child.type === "Slider" ? num(child.props, "min") ?? 0
      : child.type === "Select" ? (child.props.options as string[])[0] ?? "" : ""])));
  const set = (id: string, value: string | number | boolean) => setValues((previous) => ({ ...previous, [id]: value }));
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!gesture(event) || !onAction) return;
    onAction({ name: "enviar_mensagem", text: formMessage(str(element.props, "message") ?? "", children.filter(({ element: child }) => child.type !== "Text")
      .map(({ id, element: child }) => {
        const value = values[id];
        return { label: str(child.props, "label") ?? "", value: typeof value === "boolean" ? (value ? "sim" : "não") : typeof value === "number" ? format.format(value) : value ?? "" };
      })) });
  };
  return <form className="display-form" aria-label={str(element.props, "label")} onSubmit={submit}>
    <p className="hud-label">{str(element.props, "label")}</p>
    {children.map(({ id, element: child }) => {
      const label = str(child.props, "label") ?? "";
      switch (child.type) {
        case "Field": return <HudField key={id} label={label} type={child.props.kind === "number" ? "number" : "text"} inputMode={child.props.kind === "number" ? "decimal" : undefined}
          placeholder={str(child.props, "placeholder")} hint={str(child.props, "hint")} value={String(values[id] ?? "")} onChange={(event) => set(id, event.target.value)}/>;
        case "Select": return <HudSelect key={id} label={label} value={String(values[id])} onChange={(value) => set(id, value)}
          options={(child.props.options as string[]).map((option) => ({ value: option, label: option }))}/>;
        case "Switch": return <HudSwitch key={id} label={label} checked={values[id] === true} onChange={(checked) => set(id, checked)}/>;
        case "Slider": return <HudSlider key={id} label={label} min={num(child.props, "min") ?? 0} max={num(child.props, "max") ?? 1}
          step={num(child.props, "step") ?? 1} value={Number(values[id])} format={(value) => format.format(value)} onChange={(value) => set(id, value)}/>;
        default: return <Piece key={id} display={display} id={id} onAction={onAction}/>;
      }
    })}
    <div className="display-actions"><HudButton type="submit" disabled={!onAction}>{str(element.props, "submit")}</HudButton></div>
  </form>;
}

function DisplayTabs({ display, element, onAction }: { display: Display; element: DisplayElement; onAction: Run | undefined }) {
  const ids = element.children ?? [];
  const [value, setValue] = useState(ids[0] ?? "");
  return <HudTabs label={str(element.props, "label") ?? ""} value={value} onChange={setValue} tabs={ids.map((id) => {
    const tab = display.elements[id]!;
    return { id, label: tab.type === "Tab" ? str(tab.props, "label") ?? id : "Indisponível",
      content: tab.type === "Tab" ? <HudStack gap={4}>{children(display, tab, onAction)}</HudStack> : <Piece display={display} id={id} onAction={onAction}/> };
  })}/>;
}

function DisplayButton({ props, onAction }: { props: Props; onAction: Run | undefined }) {
  const action = props.action as DisplayAction;
  const click = (event: MouseEvent<HTMLButtonElement>) => {
    if (gesture(event) && onAction) onAction(action);
  };
  // What a click does is said before the click: the message it sends, word for word, or the panel it opens.
  const says = action.name === "enviar_mensagem" ? "Envia ao VOID: " + action.text : "Abre o painel " + action.panel;
  const variant = props.variant === "secondary" || props.variant === "quiet" ? props.variant : "primary";
  return <HudButton variant={variant} title={says} aria-description={says} disabled={!onAction} onClick={click}>{str(props, "label")}</HudButton>;
}

function children(display: Display, element: DisplayElement, onAction: Run | undefined): ReactNode[] {
  return (element.children ?? []).map((id) => <Piece key={id} display={display} id={id} onAction={onAction}/>);
}

function Piece({ display, id, onAction }: { display: Display; id: string; onAction: Run | undefined }): ReactNode {
  const element = display.elements[id];
  if (!element) return null;
  const { props } = element;
  switch (element.type) {
    case "Stack": return <HudStack gap={gaps[(str(props, "gap") ?? "m") as keyof typeof gaps] ?? 4}
      direction={props.direction === "row" ? "row" : "column"} className="display-stack">{children(display, element, onAction)}</HudStack>;
    case "Grid": return <HudGrid columns={(num(props, "columns") ?? 2) as 1 | 2 | 3 | 4} gap={gaps[(str(props, "gap") ?? "m") as keyof typeof gaps] ?? 4}>
      {children(display, element, onAction)}</HudGrid>;
    case "Frame": return <HudFrame title={str(props, "title")} tone={props.tone === "ativo" || props.tone === "decisao" ? props.tone : "neutro"}>
      <HudStack gap={4}>{children(display, element, onAction)}</HudStack></HudFrame>;
    case "Text": return props.variant === "titulo" ? <h4 className="display-heading">{str(props, "text")}</h4>
      : <p className="display-text" data-variant={str(props, "variant") ?? "corpo"}>{str(props, "text")}</p>;
    case "Stat": {
      // Money reads the pt-BR way, "US$ 12,40"; any other unit stays a small suffix.
      const symbol = currencyOf(str(props, "unit"));
      const value = props.value as Cell;
      return <HudStat label={str(props, "label") ?? ""} value={symbol && typeof value === "number" ? formatMoney(value, symbol) : shown(value)}
        unit={symbol && typeof value === "number" ? undefined : str(props, "unit")} detail={str(props, "detail")} size={props.size === "s" ? "s" : "m"}/>;
    }
    case "Meter": return <HudMeter label={str(props, "label") ?? ""} value={num(props, "value") ?? 0} max={num(props, "max") ?? 1} text={str(props, "text")}
      shape={props.shape === "ring" ? "ring" : "bar"}/>;
    case "Chart": return <HudChart title={str(props, "title") ?? ""} summary={str(props, "summary") ?? ""} kind={props.kind === "line" ? "line" : "bar"}
      data={props.points as { label: string; value: number }[]} highlight={num(props, "highlight")} format={(value) => format.format(value)}/>;
    case "Table": {
      const columns = props.columns as string[], rows = props.rows as Cell[][];
      return <HudTable caption={str(props, "caption") ?? ""} rows={rows.map((row, index) => ({ index, row }))} rowKey={({ index }) => String(index)}
        columns={columns.map((header, column) => {
          // "Preço (R$)" over numbers: the header loses the symbol and each cell reads "R$ 19,00".
          const numeric = rows.every((row) => typeof row[column] === "number" || row[column] === null);
          const money = numeric ? moneyColumn(header) : undefined;
          return { key: String(column), label: money?.label ?? header, align: numeric ? "end" as const : "start" as const,
            cell: ({ row }: { row: Cell[] }) => {
              const value = row[column];
              return money && typeof value === "number" ? formatMoney(value, money.symbol) : shown(value);
            } };
        })}/>;
    }
    case "List": return <HudList label={str(props, "label") ?? ""}
      items={(props.items as { title: string; meta?: string }[]).map((item, index) => ({ id: String(index), title: item.title, meta: item.meta }))}/>;
    case "Timeline": return <HudTimeline label={str(props, "label") ?? ""}
      steps={(props.steps as { title: string; state: StepState; time?: string; detail?: string }[]).map((step, index) => ({ id: String(index), ...step }))}/>;
    case "Chip": return <span className="display-chip"><HudChip tone={(str(props, "tone") ?? "neutro") as "neutro"}>{str(props, "text")}</HudChip></span>;
    case "Alert": return <HudAlert title={str(props, "title") ?? ""} tone={props.tone === "decisao" || props.tone === "falha" ? props.tone : "neutro"}
      actions={element.children?.length ? children(display, element, onAction) : undefined}>{str(props, "text")}</HudAlert>;
    case "Disclosure": return <HudDisclosure summary={str(props, "summary") ?? ""}><HudStack gap={4}>{children(display, element, onAction)}</HudStack></HudDisclosure>;
    case "Tabs": return <DisplayTabs display={display} element={element} onAction={onAction}/>;
    case "Button": return <DisplayButton props={props} onAction={onAction}/>;
    case "Form": return <DisplayForm display={display} element={element} onAction={onAction}/>;
    default: return <div className="display-placeholder" role="note" data-reason={str(props, "reason")}>Peça indisponível</div>;
  }
}

export function DynamicDisplay({ schema, onAction, index = 0 }: { schema: Display | null; onAction?: Run; index?: number }) {
  const ref = useRef<HTMLElement>(null);
  // Every new display (or a revision of it) surges from the core's particles (phase 5, materialize.ts).
  const key = useMemo(() => schema ? JSON.stringify(schema) : null, [schema]);
  useMaterialize(ref, key, { index });
  if (!schema) return <p className="muted">Peça ao VOID para exibir uma tabela, gráfico ou cartão.</p>;
  // One heading: when the first piece already carries the title ("Planos" over "Comparação de planos"), the host's goes.
  const heading = displayHeading(schema);
  return <section ref={ref} className="dynamic-display" aria-label={schema.title}>
    {heading && <h3 className="display-title hud-label">{heading}</h3>}
    <Piece display={schema} id={schema.root} onAction={onAction}/>
  </section>;
}
