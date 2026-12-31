import type { LoopTool } from "../conversation/toolLoop.js";
import { type DesktopTurn, touchToConfirm } from "../desktop/DesktopService.js";
import type { Pending } from "../desktop/DesktopStore.js";
import { desktopCommand } from "../desktop/intents.js";
import { cause } from "../web/logCause.js";
import { type Claim, type Notice, type Reminder, secretaryLimits, SecretaryReadOnly, type SecretaryStore, type Task } from "./SecretaryStore.js";
import { dayTurn, describeSchedule, mannerAt, momentAt, nightAt, overrideUntil, readSchedule, sayDays, saySleep, saySpan, type Schedule,
  type ScheduleChange, shiftOf, sleepProposal, type Span } from "./schedule.js";
import { type Day, flat, hourMs, joinWords, minuteMs, nextOccurrence, numbersIn, readWhen, type Rule, sayDay, sayDuration, sayMinute, sayRule, sayWeekdays, sayWhen, wallClock, weekday,
  dayMs, type When, type WhenContext } from "./time.js";

/** The open question of a session, shared with the Void Link: "sim" answers the last thing asked, whoever asked it. */
export interface Questions {
  question(sessionId: string): Promise<Pending | undefined>;
  ask(sessionId: string, pending: Pending): Promise<void>;
  takeQuestion(sessionId: string): Promise<Pending | undefined>;
  dropQuestion(sessionId: string): Promise<void>;
  pendingConfirmation(sessionId: string): Promise<unknown>;
  /** A paired phone that rings with VOID closed. */
  phoneRings(): Promise<boolean>;
}

type About =
  | { op: "when"; text: string; important: boolean; options: { words: string[]; at: number }[] }
  | { op: "cancel"; ids: string[]; said: string }
  | { op: "untask"; id: string; title: string }
  | { op: "sleep"; kind: "sleepday" | "sleepweek"; spans: { key: string; span: Span }[] };

const previewReply = "Esta é uma prévia: aqui o secretário não grava nem avisa. Use o VOID de produção.";
/** Said until a paired phone rings by itself (phase 4A): a reminder nobody hears is a trap. */
const whileOpen = " Eu aviso se o VOID estiver aberto em algum aparelho.";
const ackMs = 30 * minuteMs, snoozeMs = 12 * hourMs, defaultSnoozeMs = 10 * minuteMs;

// --- Subjects and matching -------------------------------------------------------------------------------------------

const opener = /^(?:[\s,.:;!-]+|(?:de|do|da|para|pra|que|e|ai|por favor|void)(?![a-z]))+/;
/** "de tomar o remédio, é importante!" → the subject, and whether it insists. */
export function subject(source: string): { text: string; important: boolean } {
  let text = source.normalize("NFC").trim();
  const mark = /[\s,.;]*(?:(?:isso\s+)?(?:e|eh)\s+)?(?:muito\s+|bem\s+)?(?:importante|urgente)[\s.!]*$/.exec(flat(text));
  const important = !!mark && mark.index > 0 && /(?:^|[\s,.;])(?:e|eh)\s|[,.;]\s*(?:muito\s+|bem\s+)?(?:importante|urgente)/.test(mark[0]);
  if (important) text = text.slice(0, mark.index);
  text = text.slice(opener.exec(flat(text))?.[0].length ?? 0).replace(/[\s,.;:!-]+$/, "").replace(/\s+(?:as|às|para|pra|em|no|na|até|e)$/iu, "").replace(/\s+/g, " ").trim();
  return { text: text.slice(0, secretaryLimits.textChars), important };
}

/** The reminder said back to the user: "ligar pra minha mãe" → "ligar pra sua mãe". */
const toYou = (text: string) => text.replace(/(?<!\p{L})(minha|meu)(s?)(?!\p{L})/giu, (_, word: string, plural: string) => (/^minha/i.test(word) ? "sua" : "seu") + plural);

const common = new Set(["lembrete", "lembretes", "tarefa", "tarefas", "aquele", "aquela", "para", "pra", "com", "das", "dos", "uma", "uns", "que", "meu", "minha", "lista"]);
const stems = (text: string) => flat(text).split(/[^a-z0-9]+/).filter((word) => word.length > 2 && !common.has(word)).map((word) => word.slice(0, 5));
/** The items that have every word of what was said. */
export function matching<T>(items: readonly T[], name: (item: T) => string, said: string): T[] {
  const wanted = stems(said);
  return wanted.length ? items.filter((item) => { const have = stems(name(item)); return wanted.every((stem) => have.includes(stem)); }) : [];
}

// --- What is said when the time comes --------------------------------------------------------------------------------

/** The sentence of a notice, always written here: no model, and never a text the page sent. */
export function announcement(notices: readonly Notice[], now: number, zone: string): string {
  const late = (notice: Notice) => now - notice.dueAt > secretaryLimits.lateMs;
  // Snoozed or insisted on, it was given before.
  const never = (notice: Notice) => late(notice) && !notice.attempt && !notice.tries;
  const since = (ms: number) => ms >= 2 * dayMs ? `${Math.floor(ms / dayMs)} dias` : sayDuration(ms);
  if (notices.length === 1) {
    const [notice] = notices as [Notice], text = toYou(notice.text);
    if (never(notice)) return `Não avisado na hora: ${text}, ${lateWhen(notice.occurrence, now, zone)}. Já faz ${since(now - notice.occurrence)}.`;
    if (late(notice)) return `Você tinha um lembrete ${lateWhen(notice.occurrence, now, zone)}: ${text}. Já faz ${since(now - notice.occurrence)}.`;
    return notice.tries ? `De novo, porque é importante: ${text}.` : `Lembrete: ${text}.`;
  }
  const all = notices.every(never);
  const said = notices.map((notice) => `${toYou(notice.text)}${!all && never(notice) ? ", não avisado" : ""}${late(notice) ? `, ${lateWhen(notice.occurrence, now, zone)}` : ", agora"}`);
  return `${notices.some(late) ? "Você tinha" : "Você tem"} ${notices.length} lembretes${all ? " não avisados na hora" : ""}: ${said.join("; ")}.`;
}
const lateWhen = (at: number, now: number, zone: string) => {
  const { day, minute } = wallClock(at, zone), today = wallClock(now, zone).day;
  return `${day === today ? "" : `${sayDay(day, today)}, `}às ${sayMinute(minute)}`;
};

// --- Phrases -----------------------------------------------------------------------------------------------------------

const please = "(?:(?:void|ei|oi|ok|por favor|pfv|entao|ai|agora)[\\s,!.]+)*";
const remind = /(?<![a-z])(?:(?:(?:voce |vc |tu )?(?:pode|podia|poderia|consegue|quero que (?:voce|vc)|preciso que (?:voce|vc))\s+)?me\s+(?:lembr(?:a|e|ar)|avis(?:a|e|ar))|(?:pode\s+)?(?:lembr[ae]|avis[ae])-me|nao\s+(?:me\s+)?deix[ae]\s+(?:eu\s+)?esquecer|(?:me\s+)?(?:cri(?:a|e|ar)|coloc(?:a|ar)|coloque|bot(?:a|e)|poe|faz|faca|marc(?:a|ar)|marque|adicion(?:a|e|ar))\s+(?:um\s+|outro\s+)?lembrete|(?:novo\s+)?lembrete(?=\s*:|\s+(?:de|para|pra)\s)|lembr[ae](?=\s+(?:de|do|da)\s))(?![a-z])/;
const byPlace = /(?<![a-z])(?:quando|assim que)\s+(?:eu\s+)?(?:chegar|sair|estiver|voltar|entrar|passar)(?![a-z])/;
const listReminders = new RegExp(`^${please}(?:o que (?:e que )?(?:voce|vc|tu) (?:vai|tem (?:que|pra|para)|precisa) me (?:lembrar|avisar)|(?:quais (?:sao )?|que |mostra |lista |me diz |tem algum )?(?:os )?(?:meus )?(?:proximos )?lembretes?(?: (?:que )?(?:eu tenho|tenho|ativos|marcados|pendentes))?|(?:tenho|eu tenho) (?:algum )?lembretes?)(?: (?:de |para |pra )?(?:hoje|amanha))?[\\s?.!]*$`);
const cancelReminder = new RegExp(`^${please}(?:pode )?(?:cancel(?:a|e|ar)|apag(?:a|ue|ar)|remov(?:e|a|er)|tir(?:a|e|ar)|exclu(?:i|a|ir)|desmarc(?:a|ar)|desmarque)\\s+(?:(tod[oa]s (?:os )?(?:meus )?lembretes)|(?:o|os|esse|este|aquele|meu)?\\s*(lembretes?)?\\s*(?:(d[eoa]s?|para|pra|que e)\\s+)?(.*?))[\\s.!]*$`, "d");
const moveReminder = new RegExp(`^${please}(?:pode )?(?:mud(?:a|e|ar)|pass(?:a|e|ar)|mov(?:e|a|er)|remarc(?:a|ar)|remarque|troc(?:a|ar)|troque|adia|adie|adiar)\\s+(?:o |esse )?(?:horario do )?(lembrete )?(?:d[eoa]s? )(.+)$`);
const snooze = new RegExp(`^${please}(?:(?:pode )?(?:adi(?:a|e|ar)|solta|soneca)(?:\\s+(?:isso|esse|essa|ele|o lembrete|o aviso|mais))?(?:\\s+(?:por|em|para|pra))?|me (?:lembr[ae]|avis[ae]) (?:de novo|novamente|disso de novo|outra vez|mais tarde))(?![a-z])\\s*(.*)$`);
const acknowledge = new RegExp(`^${please}(?:ok|okay|feito|ta feito|ja fiz(?: isso)?|fiz|ja foi|pronto|ja tomei|tomei|ja paguei|paguei|ja liguei|liguei|concluido|beleza|blz|valeu|entendi|ja vi)(?: void| obrigad[oa]| valeu)?[\\s.!]*$`);
const quiet = new RegExp(`^${please}(?:(?:ativ(?:a|ar)|lig(?:a|ar)|coloca|modo|entra em)\\s+)*(?:o\\s+)?(?:modo\\s+)?(?:nao (?:me )?perturb(?:e|a|ar)|nao me incomod[ae]|(?:fica|fique) (?:quieto|em silencio)|silencio|me deixa (?:quieto|em paz))(?![a-z])\\s*(.*)$`);
const open = new RegExp(`^${please}(?:(?:ja )?pode (?:voltar a )?(?:falar|avisar)(?: (?:de novo|agora|normal|normalmente|alto))?|(?:desativ(?:a|ar)|deslig(?:a|ar|ue)|tir(?:a|ar)|sai do) (?:o )?(?:modo )?nao perturbe|pode me perturbar)[\\s.!]*$`);
const listNoun = "(?:lista(?:\\s+de\\s+(?:tarefas|afazeres|pendencias))?(?!\\s+de\\s)|tarefas|pendencias|afazeres)(?![a-z])";
const addTask = new RegExp(`^${please}(?:pode )?(?:anot(?:a|e|ar)|coloc(?:a|ar)|coloque|bot(?:a|e|ar)|poe|adicion(?:a|e|ar)|inclu(?:i|a|ir)|acrescent(?:a|e|ar))\\s+(?:ai\\s+)?(?:(.+?)\\s+)?(?:n?[ao]s?|em)\\s+(?:minhas?\\s+)?${listNoun}\\s*[:,]?\\s*(?:que\\s+(?:eu\\s+)?(?:preciso|tenho que)\\s+)?(.*)$`, "d");
const newTask = new RegExp(`^${please}(?:(?:cri(?:a|e|ar)|adicion(?:a|e|ar)|anot(?:a|e|ar))\\s+(?:uma?\\s+)?(?:nova\\s+)?tarefa|nova tarefa|tarefa(?=\\s*:))\\s*(?:de\\s+|para\\s+|pra\\s+)?[:,]?\\s*(.+)$`, "d");
const listTasks = new RegExp(`^${please}(?:o que (?:e que )?(?:ainda )?(?:me )?falta(?: (?:eu )?fazer)?(?: hoje)?|o que (?:eu )?(?:ainda )?tenho (?:que|pra|para) fazer(?: hoje)?|(?:quais (?:sao )?|mostra |lista |me diz )?(?:as )?(?:minhas )?(?:tarefas|pendencias)|(?:mostra |le )?(?:a )?minha lista(?: de tarefas)?)[\\s?.!]*$`);
const priority = new RegExp(`^${please}(?:a )?(?:minha )?prioridade (?:de |para |pra )?hoje (?:e|eh|sera|vai ser)\\s*:?\\s+(.+)$`, "d");
const finished = new RegExp(`^${please}(?:eu )?(?:ja )?(?:terminei|conclui|acabei|finalizei|fiz|risca|pode riscar)\\s+(?:a tarefa\\s+)?(?:de\\s+)?(.+?)(?:\\s+da (?:minha )?lista)?[\\s.!]*$`);
const removeTask = new RegExp(`^${please}(?:pode )?(?:tir(?:a|e|ar)|remov(?:e|a|er)|apag(?:a|ue|ar)|exclu(?:i|a|ir))\\s+(?:a tarefa\\s+(?:de\\s+)?(.+?)|(.+?)\\s+(?:da|das)\\s+(?:minhas?\\s+)?${listNoun})[\\s.!]*$`, "d");
const hoursHint = /(?<![a-z])(?:turno|expediente|trabalh|trampo|folg|entro|entrar|saio|sair|largo|trajeto|deslocamento|levo|demoro|gasto|sono|durmo|dormir|horarios?|cedo|noite)/;
const toolHint = /(?<![a-z])(?:lembr|avis|esquec|tarefa|lista|pendenc|afazer|prioridade|turno|expediente|trabalh|folg|trajeto|durmo|dormir|sono|perturb|adia|anota)/;

/** The words of a match's group in the user's own spelling. */
const own = (source: string, match: RegExpExecArray, group: number) => {
  const range = (match as RegExpExecArray & { indices?: ([number, number] | undefined)[] }).indices?.[group];
  return range ? source.slice(...range) : "";
};

/** `open`: said and not answered yet. A card whose notices left this list was answered on another device, or by voice. */
export interface SyncReply { enabled: boolean; now: number; revision: number; open: string[]; notices: { key: string; text: string; at: number; manner: string; important: boolean }[] }

/**
 * The secretary: plain phrases about reminders, tasks and hours, answered by the code before any model, and the
 * notices each device claims. The model only gets one tool, for phrases no rule here knows.
 */
export class SecretaryService {
  constructor(readonly store: SecretaryStore, private readonly questions: Questions, private readonly now: () => number = Date.now) {}

  /** A phrase of the secretary, or undefined: the message is for someone else. Never throws. */
  async command(turn: DesktopTurn): Promise<string | undefined> {
    let recognized = false;
    try { return await this.reply(turn, () => { recognized = true; }); }
    catch (error) {
      if (error instanceof SecretaryReadOnly) return previewReply;
      console.error(`VOID secretário: ${cause(error)}`);
      return recognized ? "Não consegui mexer na sua agenda agora, e nada foi mudado. Tente de novo em instantes." : undefined;
    }
  }

  private async reply(turn: DesktopTurn, recognized: () => void): Promise<string | undefined> {
    const source = turn.message.normalize("NFC").trim(), text = flat(source).replace(/\s/g, " ");
    if (!source || source.length > 400) return undefined;
    const { sessionId } = turn;
    const open_ = await this.questions.question(sessionId);
    if (open_?.kind === "secretary") {
      const answer = await this.settle(turn, open_.about as About, source, recognized);
      if (answer !== undefined) return answer;
    }

    const again = snooze.exec(text);
    if (again) {
      const answer = await this.snooze(source.slice(source.length - again[1]!.length), recognized);
      if (answer !== undefined) return answer;
    }
    if (acknowledge.test(text)) {
      // "ok" to a question of the Link is the Link's.
      if (open_ || await this.questions.pendingConfirmation(sessionId)) return undefined;
      const last = await this.store.lastSpoken(ackMs);
      if (!last) return undefined;
      recognized();
      await this.store.answer({ token: last.token }, "done");
      return last.notices.some(({ repeats }) => repeats) ? "Certo, feito por hoje." : "Certo, feito.";
    }
    const hush = quiet.exec(text);
    if (hush) return this.hush(hush[1]!, recognized);
    if (open.test(text)) return this.speakAgain(recognized);
    if (listReminders.test(text)) { recognized(); return this.sayReminders(/amanha/.test(text) ? 1 : /hoje/.test(text) ? 0 : undefined); }
    if (/^(?:isso )?(?:e|eh) (?:muito )?(?:importante|urgente)[\s.!]*$/.test(text)) {
      const marked = await this.store.markImportant(sessionId, this.now() - 5 * minuteMs);
      return marked && `Certo, "${toYou(marked.text)}" é importante: eu insisto até você responder.`;
    }
    const cancelling = cancelReminder.exec(text);
    if (cancelling) {
      const answer = await this.cancel(sessionId, source, cancelling, recognized);
      if (answer !== undefined) return answer;
    }
    const moving = moveReminder.exec(text);
    if (moving) {
      const answer = await this.move(source.slice(source.length - moving[2]!.length), !!moving[1], recognized);
      if (answer !== undefined) return answer;
    }
    const created = await this.create(sessionId, source, text, recognized);
    if (created !== undefined) return created;
    const listed = await this.taskReply(sessionId, source, text, recognized);
    if (listed !== undefined) return listed;
    if (hoursHint.test(text)) {
      const schedule = await this.store.schedule();
      const change = readSchedule(source, schedule, this.now());
      if (change) { recognized(); return this.applyHours(sessionId, change, schedule); }
    }
    return undefined;
  }

  private context(schedule: Schedule): WhenContext {
    const now = this.now();
    return { now, zone: schedule.zone, early: schedule.early, evening: schedule.evening, dayTurn: dayTurn(schedule, wallClock(now, schedule.zone).day),
      asleep: (at) => nightAt(schedule, at) };
  }

  private ask(sessionId: string, about: About) { return this.questions.ask(sessionId, { kind: "secretary", about }); }

  // --- Answers to the secretary's own questions ----------------------------------------------------------------------

  private async settle({ sessionId, handsFree }: DesktopTurn, about: About, source: string, recognized: () => void): Promise<string | undefined> {
    const command = desktopCommand(source), yes = command?.kind === "answer" ? command.yes : undefined;
    if (about.op === "when") {
      const text = flat(source);
      if (yes === false) { await this.questions.takeQuestion(sessionId); return "Certo, deixei pra lá."; }
      // Another request is not the answer to this one.
      if (remind.test(text) || text.split(/\s+/).length > 12) return undefined;
      const schedule = await this.store.schedule();
      const chosen = about.options.filter(({ words }) => words.some((word) => new RegExp(`(?<![a-z])${word}(?![a-z])`).test(text)));
      const read = readWhen(source, this.context(schedule)).when;
      const when: When | undefined = read?.kind === "once" || read?.kind === "repeat" ? this.closest(read, about.options, chosen) : chosen.length === 1 ? { kind: "once", at: chosen[0]!.at } : read;
      if (!when) return undefined;
      recognized();
      if (!await this.questions.takeQuestion(sessionId)) return undefined;
      return this.keep(sessionId, about.text, about.important, when, schedule);
    }
    if (yes === undefined) return undefined;
    // Heard with no touch, it may be anyone's "sim": the question stays open for the user's own, as in the Void Link.
    if (yes && handsFree) return touchToConfirm;
    recognized();
    if (!await this.questions.takeQuestion(sessionId)) return undefined;
    if (about.op === "cancel") {
      if (!yes) return "Certo, continua marcado.";
      return await this.store.cancelReminders(about.ids) ? `Cancelado: ${about.said}.` : "Esse lembrete já não existia.";
    }
    if (about.op === "untask") {
      if (!yes) return "Certo, continua na lista.";
      return await this.store.updateTask(about.id, { status: "removed" }) ? `Tirei da lista: ${toYou(about.title)}.` : "Essa tarefa já não estava na lista.";
    }
    if (!yes) return "Certo, o seu horário de sono fica como está.";
    await this.store.setDays(about.kind, about.spans);
    return "Certo, ajustei o seu sono.";
  }

  /** "da tarde" or "domingo" said alone picks an option; a whole new time ("às 16h de segunda") replaces them. */
  private closest(read: When, options: { words: string[]; at: number }[], chosen: { at: number }[]): When {
    return read.kind === "once" && chosen.length === 1 && options.length > 1 && !options.some(({ at }) => at === read.at) ? { kind: "once", at: chosen[0]!.at } : read;
  }

  // --- Reminders -------------------------------------------------------------------------------------------------------

  private async create(sessionId: string, source: string, text: string, recognized: () => void): Promise<string | undefined> {
    const match = remind.exec(text);
    if (!match) return undefined;
    const before = source.slice(0, match.index), after = source.slice(match.index + match[0].length);
    const verb = match[0], polite = /pode|podia|poderia|consegue/.test(verb);
    if (source.includes("?") && !polite) return undefined;
    if (byPlace.test(text)) {
      recognized();
      return "Lembrete por lugar ainda não funciona: ele chega com a etapa dos aparelhos. Se quiser, me diga um horário.";
    }
    const schedule = await this.store.schedule();
    // Around the verb: "amanhã às 9 me lembra de X" and "me lembra de X amanhã às 9" are the same.
    const read = readWhen(`${after.replace(/\?/g, "")} | ${before}`, this.context(schedule));
    const [body = "", lead = ""] = read.rest.split("|");
    if (flat(lead).replace(/(?<![a-z])(?:void|ei|oi|ola|ok|por favor|entao|ai|agora|e|bom dia|boa tarde|boa noite|ah|olha)(?![a-z])/g, "").replace(/[\s,.!]/g, "")) return undefined;
    const { text: what, important } = subject(body);
    const aboutMemory = /^\s*que(?![a-z])/.test(flat(after)), explicit = /lembrete|esquecer/.test(verb), withMe = /me|esquecer/.test(verb);
    if (!read.when && !what && explicit && !aboutMemory) { recognized(); return "Lembrar do quê, e quando? Diga tudo numa frase, como \"me lembra de sair às 17h\"."; }
    if (!read.when) {
      // "me lembra como faz isso" is a conversation; "me lembra de pagar a luz" is a reminder without a time.
      const doing = /^\s*(?:de|do|da|para|pra)\s+(?:me\s+)?[a-z]{2,}(?:ar|er|ir|or)(?:-[a-z]+)?(?![a-z])/.test(flat(after));
      if (aboutMemory || !what || !(explicit || (withMe && doing))) return undefined;
      recognized();
      this.writable();
      await this.ask(sessionId, { op: "when", text: what, important, options: [] });
      return `Quando eu te lembro de ${toYou(what)}?`;
    }
    // "lembra que amanhã eu viajo" is for the memory; "me lembra que…" with a time is a reminder.
    if (aboutMemory && !withMe) return undefined;
    recognized();
    this.writable();
    if (!what) return "Lembrar do quê? Diga o assunto e a hora na mesma frase.";
    return this.keep(sessionId, what, important, read.when, schedule);
  }

  /** Nothing is asked where nothing could be kept. */
  private writable() { if (this.store.readOnly) throw new SecretaryReadOnly(); }

  private async keep(sessionId: string, text: string, important: boolean, when: When, schedule: Schedule): Promise<string> {
    if (when.kind === "ask") {
      await this.ask(sessionId, { op: "when", text, important, options: when.options });
      return when.question;
    }
    const saved = await this.store.createReminder({ text, at: when.at, rule: when.kind === "repeat" ? when.rule : undefined, zone: schedule.zone, important, sessionId });
    if (saved === "full") return `Já há ${secretaryLimits.reminders} lembretes ativos. Cancele algum antes.`;
    const { manner } = mannerAt({ ...schedule, override: null }, when.at, { kind: "reminder", important });
    return `Certo: ${this.sayTime(when.at, when.kind === "repeat" ? when.rule : null, schedule.zone)}: ${toYou(text)}.` +
      (important ? " Como é importante, eu insisto até você responder." : manner === "notify" ? " Nessa hora você vai estar no trabalho ou no trajeto: eu só notifico, sem falar." : "") + await this.reach();
  }

  private async reach() { return await this.questions.phoneRings() ? "" : whileOpen; }

  private sayTime(at: number, rule: Rule | null, zone: string): string {
    const now = this.now();
    return rule ? `${sayRule(rule, wallClock(now, zone).day)}, começando ${sayWhen(at, now, zone)}` : sayWhen(at, now, zone);
  }

  private async sayReminders(ahead?: number): Promise<string> {
    const { zone } = await this.store.schedule(), now = this.now(), today = wallClock(now, zone).day;
    const rules = new Map((await this.store.reminders()).map((reminder) => [reminder.id, reminder.rule]));
    const shown = (await this.store.upcoming()).filter(({ dueAt, tries }) => tries === 0 &&
      (ahead === undefined || sayDay(wallClock(dueAt, zone).day, today).startsWith(ahead ? "amanhã" : "hoje")));
    const name = ahead === undefined ? "" : ahead ? " para amanhã" : " para hoje";
    if (!shown.length) return `Você não tem lembretes${name}.`;
    const said = shown.slice(0, 8).map((notice) => {
      const rule = rules.get(notice.reminderId);
      return `${toYou(notice.text)}, ${notice.dueAt < now ? `atrasado, de ${lateWhen(notice.dueAt, now, zone).replace(/^às/, "hoje às")}` : sayWhen(notice.dueAt, now, zone)}${rule ? ` (${sayRule(rule, today).split(",")[0]})` : ""}`;
    });
    return `Você tem ${shown.length === 1 ? "1 lembrete" : `${shown.length} lembretes`}${name}: ${said.join("; ")}${shown.length > 8 ? `; e mais ${shown.length - 8}` : ""}.`;
  }

  /** The one reminder the words point at; a sentence when they point at several. */
  private async pick(said: string): Promise<Reminder | string | undefined> {
    const found = matching(await this.store.reminders(), ({ text }) => text, said);
    if (found.length < 2) return found[0];
    const { zone } = await this.store.schedule();
    return `Há ${found.length} parecidos: ${found.slice(0, 5).map(({ text, at, rule }) => `${toYou(text)} (${rule ? "recorrente" : sayWhen(at, this.now(), zone)})`).join("; ")}. Qual deles?`;
  }

  private async cancel(sessionId: string, source: string, match: RegExpExecArray, recognized: () => void): Promise<string | undefined> {
    const [, all, word, link, said = ""] = match;
    if (all) {
      const reminders = await this.store.reminders();
      recognized();
      this.writable();
      if (!reminders.length) return "Você não tem lembretes.";
      await this.ask(sessionId, { op: "cancel", ids: reminders.map(({ id }) => id), said: reminders.length === 1 ? "1 lembrete" : `${reminders.length} lembretes` });
      return `Cancelo ${reminders.length === 1 ? "o seu único lembrete" : `todos os ${reminders.length} lembretes`}?`;
    }
    if (!word && !link) return undefined;
    if (!said && word) {
      const reminders = await this.store.reminders();
      if (reminders.length !== 1) { recognized(); return reminders.length ? "Qual lembrete eu cancelo?" : "Você não tem lembretes."; }
    }
    const picked = said ? await this.pick(said) : (await this.store.reminders())[0];
    if (!picked) {
      if (!word) return undefined;
      recognized();
      return `Não achei lembrete com "${own(source, match, 4)}".`;
    }
    recognized();
    if (typeof picked === "string") return picked;
    this.writable();
    const { zone } = await this.store.schedule();
    await this.ask(sessionId, { op: "cancel", ids: [picked.id], said: toYou(picked.text) });
    return `Cancelo "${toYou(picked.text)}", ${picked.rule ? sayRule(picked.rule, wallClock(this.now(), zone).day) : `de ${sayWhen(picked.at, this.now(), zone)}`}?`;
  }

  private async move(source: string, named: boolean, recognized: () => void): Promise<string | undefined> {
    const schedule = await this.store.schedule(), { when, rest } = readWhen(source, this.context(schedule));
    if (!when) return undefined;
    const picked = await this.pick(rest);
    if (!picked) { if (!named) return undefined; recognized(); return `Não achei lembrete com "${subject(rest).text}".`; }
    recognized();
    if (typeof picked === "string") return picked;
    if (when.kind === "ask") return `${when.question} Diga de novo com o horário completo.`;
    // "muda o do remédio para as 8h": a habit keeps its days and changes its time.
    const { minute } = wallClock(when.at, schedule.zone);
    const moved = when.kind === "repeat" ? when : picked.rule && picked.rule.every !== "hour"
      ? readRule({ ...picked.rule, minute }, this.now(), schedule) : when;
    if (!moved) return "Essa repetição já acabou.";
    const rule = moved.kind === "repeat" ? moved.rule : null;
    return await this.store.moveReminder(picked.id, moved.at, rule)
      ? `Mudei: ${toYou(picked.text)}, ${this.sayTime(moved.at, rule, schedule.zone)}.` : "Esse lembrete já não existia.";
  }

  private async snooze(said: string, recognized: () => void): Promise<string | undefined> {
    const last = await this.store.lastSpoken(snoozeMs);
    const phrase = said.trim().replace(/[.!]+$/, "");
    if (!last) { if (phrase && !/\d|minuto|hora|amanh|noite|tarde/i.test(phrase)) return undefined; recognized(); return "Não há aviso recente para adiar."; }
    const schedule = await this.store.schedule(), context = this.context(schedule);
    let at = this.now() + defaultSnoozeMs;
    if (phrase) {
      const direct = readWhen(phrase, context).when, amount = readWhen(`daqui a ${phrase}`, context);
      const read = amount.when && !amount.rest ? amount.when : direct;
      if (!read) return undefined;
      recognized();
      if (read.kind !== "once") return "Para quando eu adio? Diga um horário ou quantos minutos.";
      at = read.at;
    }
    recognized();
    await this.store.answer({ token: last.token }, "snoozed", at);
    return `Adiado: ${joinWords(last.notices.map(({ text }) => toYou(text)))}, ${sayWhen(at, this.now(), schedule.zone)}.${await this.reach()}`;
  }

  // --- Quiet -------------------------------------------------------------------------------------------------------------

  private async hush(tail: string, recognized: () => void): Promise<string | undefined> {
    const schedule = await this.store.schedule(), now = this.now(), context = this.context(schedule);
    const phrase = tail.replace(/^(?:ate|por|durante|pelas proximas)\s+/, "").replace(/[\s.!]+$/, "");
    let until = overrideUntil(schedule, now);
    if (phrase && !/^(?:agora|por favor|void)$/.test(phrase)) {
      // "por 2 horas" is a length; "até as 18h", a time.
      const [direct, amount] = [phrase, `daqui a ${phrase}`].map((said) => readWhen(said, context)) as [ReturnType<typeof readWhen>, ReturnType<typeof readWhen>];
      const read = [amount, direct].find(({ when, rest }) => when && !rest)?.when;
      if (!read) return undefined;
      if (read.kind !== "once") { recognized(); return "Até que horas? Diga o horário completo, como \"não perturbe até as 18h\"."; }
      until = read.at;
    }
    recognized();
    await this.store.setSetting("override", { mode: "quiet", until });
    return `Certo, fico quieto até ${sayWhen(until, now, schedule.zone).replace(/^hoje, /, "")}. O importante ainda fala, e o resto eu junto num aviso só. Para voltar antes, diga "pode falar".`;
  }

  private async speakAgain(recognized: () => void): Promise<string | undefined> {
    const schedule = await this.store.schedule(), now = this.now();
    const { moment, until } = momentAt(schedule, now), hushed = schedule.override?.mode === "quiet" && schedule.override.until > now;
    if (!hushed && moment !== "work") return undefined;
    recognized();
    await this.store.setSetting("override", moment === "work" && until ? { mode: "open", until } : null);
    return moment === "work" && until ? `Certo, falo normalmente até ${sayMinute(wallClock(until, schedule.zone).minute)}, mesmo no seu turno.` : "Certo, voltei a falar.";
  }

  // --- Tasks -------------------------------------------------------------------------------------------------------------

  private async taskReply(sessionId: string, source: string, text: string, recognized: () => void): Promise<string | undefined> {
    if (listTasks.test(text)) { recognized(); return this.sayTasks(); }
    const adding = addTask.exec(text), fresh = adding ? undefined : newTask.exec(text);
    const said = adding ? own(source, adding, 1) || own(source, adding, 2) : fresh ? own(source, fresh, 1) : "";
    if (adding || fresh) {
      if (source.includes("?")) return undefined;
      const { text: title } = subject(said);
      recognized();
      if (!title) return "Anotar o quê? Diga, por exemplo: \"anota na lista: comprar pão\".";
      const schedule = await this.store.schedule(), today = wallClock(this.now(), schedule.zone).day;
      // "pagar a luz até sexta": a deadline, without a notice of its own.
      const deadline = /(?<![a-z])ate\s/.test(flat(title)) ? readWhen(title, this.context(schedule)) : undefined;
      const dueDay = deadline?.when?.kind === "once" ? wallClock(deadline.when.at, schedule.zone).day : undefined;
      const clean = dueDay ? subject(deadline!.rest).text : title;
      const added = await this.store.addTask({ title: clean || title, dueDay });
      if (added === "full") return `Já há ${secretaryLimits.tasks} tarefas abertas. Conclua ou tire alguma antes.`;
      return `Anotado na lista: ${toYou(added.title)}${dueDay ? `, até ${sayDay(dueDay, today)}` : ""}.`;
    }
    const first = priority.exec(text);
    if (first && !source.includes("?")) {
      const { text: title } = subject(own(source, first, 1));
      if (!title) return undefined;
      recognized();
      const today = wallClock(this.now(), (await this.store.schedule()).zone).day;
      const [known] = matching(await this.store.tasks(), (task) => task.title, title);
      if (known) await this.store.updateTask(known.id, { priorityDay: today });
      else if (await this.store.addTask({ title, priorityDay: today }) === "full") return `Já há ${secretaryLimits.tasks} tarefas abertas. Conclua ou tire alguma antes.`;
      return `Certo, a prioridade de hoje é ${toYou(known?.title ?? title)}.`;
    }
    const ending = finished.exec(text), removing = ending ? undefined : removeTask.exec(text);
    const words = ending?.[1] ?? removing?.[1] ?? removing?.[2];
    if (!words || source.includes("?")) return undefined;
    const found = matching(await this.store.tasks(), (task) => task.title, words);
    if (!found.length) { if (!removing) return undefined; recognized(); return `Não achei "${own(source, removing, 1) || own(source, removing, 2)}" na lista.`; }
    recognized();
    if (found.length > 1) return `Há ${found.length} parecidas: ${found.slice(0, 5).map(({ title }) => toYou(title)).join("; ")}. Qual delas?`;
    const [task] = found as [Task];
    if (removing) {
      this.writable();
      await this.ask(sessionId, { op: "untask", id: task.id, title: task.title });
      return `Tiro "${toYou(task.title)}" da lista?`;
    }
    await this.store.updateTask(task.id, { status: "done" });
    const left = (await this.store.tasks()).length;
    return `Feito: ${toYou(task.title)}. ${left ? left === 1 ? "Falta 1 tarefa." : `Faltam ${left} tarefas.` : "A lista está vazia."}`;
  }

  private async sayTasks(): Promise<string> {
    const { zone } = await this.store.schedule(), today = wallClock(this.now(), zone).day;
    const rank = (task: Task) => `${task.priorityDay === today ? 0 : 1}${task.dueDay ?? "9999"}`;
    const tasks = (await this.store.tasks()).sort((a, b) => rank(a) < rank(b) ? -1 : rank(a) > rank(b) ? 1 : 0);
    if (!tasks.length) return "Não falta nada: a sua lista está vazia.";
    const said = tasks.slice(0, 8).map((task) => toYou(task.title) + (task.priorityDay === today ? " (prioridade de hoje)" : "") +
      (task.dueDay ? task.dueDay < today ? " (atrasada)" : ` (até ${sayDay(task.dueDay, today)})` : ""));
    return `${tasks.length === 1 ? "Falta 1 tarefa" : `Faltam ${tasks.length} tarefas`}: ${said.join("; ")}${tasks.length > 8 ? `; e mais ${tasks.length - 8}` : ""}.`;
  }

  // --- Hours -------------------------------------------------------------------------------------------------------------

  private async applyHours(sessionId: string, change: ScheduleChange, schedule: Schedule): Promise<string> {
    const now = this.now(), today = wallClock(now, schedule.zone).day;
    let said: string, touched: Day[] = [];
    switch (change.kind) {
      case "help": return change.text;
      case "show": return describeSchedule(schedule, now);
      case "word":
        await this.store.setSetting(change.word, change.minute);
        return `Certo, ${change.word === "early" ? "\"cedo\"" : "\"à noite\""} agora é às ${sayMinute(change.minute)}.`;
      case "commute": {
        const commute = { go: change.go ?? schedule.commute.go, back: change.back ?? schedule.commute.back };
        await this.store.setSetting("commute", commute);
        const minutes = (value: number) => value < 60 ? `${value} min` : sayMinute(value);
        said = `Certo, trajeto de ${minutes(commute.go)} na ida e ${minutes(commute.back)} na volta.`;
        break;
      }
      case "sleep":
        await this.store.setSetting("sleep", change.span);
        said = `Certo, seu sono é ${saySleep(change.span)}.`;
        break;
      case "week": {
        await this.store.setWeek(change.days, change.span, { whole: change.whole, from: today });
        const week = { ...(change.whole ? {} : schedule.week), ...Object.fromEntries(change.days.map((day) => [day, change.span])) };
        said = `Certo, seu turno agora é ${saySpan(change.span)}, ${sayWeekdays(change.days)}.`;
        return said + await this.proposeSleep(sessionId, { ...schedule, week, days: {}, sleepDays: {}, sleepWeek: {} }, undefined, today);
      }
      case "days":
        await this.store.setDays("day", change.days.map((key) => ({ key, span: change.span })));
        said = change.span ? `Certo: ${sayDays(change.days, today)}, você trabalha ${saySpan(change.span)}.` : `Certo, folga: ${sayDays(change.days, today)}.`;
        touched = change.days;
        break;
      case "edge": {
        const spans: { key: string; span: Span }[] = [];
        const weekly = change.weekly;
        const moved = (span: Span | undefined): Span | undefined => {
          if (!span) return undefined;
          if (change.edge === "start") return { start: change.minute, end: span.end <= change.minute ? span.end + 1440 : span.end };
          // "saio às 6" of an afternoon shift is 18h only when said so: the end is the next such time after the start.
          return { start: span.start, end: change.minute <= span.start ? change.minute + 1440 : change.minute };
        };
        const keys = weekly ? weekly.map(String) : change.days;
        for (const key of keys) { const span = moved(weekly ? schedule.week[Number(key)] : shiftOf(schedule, key)); if (span && span.end - span.start <= 16 * 60) spans.push({ key, span }); }
        if (!spans.length) return "Não sei a outra ponta desse turno. Diga as duas, por exemplo: \"sexta eu trabalho das 6h às 14h\".";
        if (weekly) await this.store.setWeek(weekly, spans[0]!.span, { whole: false, from: today });
        else await this.store.setDays("day", spans);
        said = `Certo: ${weekly ? sayWeekdays(weekly) : sayDays(spans.map(({ key }) => key), today)}, você trabalha ${saySpan(spans[0]!.span)}.`;
        touched = weekly ? [] : spans.map(({ key }) => key);
      }
    }
    return said + await this.proposeSleep(sessionId, await this.store.schedule(), touched, today);
  }

  /** A shift that cuts the night: the same sleep moved out of its way, kept only with a "sim". */
  private async proposeSleep(sessionId: string, schedule: Schedule, touched: Day[] | undefined, today: Day): Promise<string> {
    if (touched) {
      const nights = sleepProposal(schedule, touched).filter(({ day }) => day > today);
      if (!nights.length) return "";
      await this.ask(sessionId, { op: "sleep", kind: "sleepday", spans: nights.map(({ day, span }) => ({ key: day, span })) });
      return ` Isso invade o seu sono. Ajusto para ${saySleep(nights[0]!.span)}${nights.length > 1 ? " nessas noites" : ""}?`;
    }
    // The pattern itself: any seven days of it stand for every week.
    const nights = new Map<number, Span>();
    for (const { day, span } of sleepProposal(schedule, Array.from({ length: 7 }, (_, index) => wallClock(Date.parse(today) + (index + 7) * 24 * hourMs, "UTC").day))) nights.set(weekday(day), span);
    if (!nights.size) return "";
    await this.ask(sessionId, { op: "sleep", kind: "sleepweek", spans: [...nights].map(([key, span]) => ({ key: String(key), span })) });
    return ` Isso invade o seu sono. Ajusto para ${saySleep([...nights.values()][0]!)} nessas noites?`;
  }

  // --- The model's tool ----------------------------------------------------------------------------------------------------

  /** For phrases no rule knows. The model only rewrites the user's words; the same code reads the date and writes. */
  tools(turn: DesktopTurn): LoopTool[] {
    if (!toolHint.test(flat(turn.message))) return [];
    return [{
      label: "Secretário", status: "Vendo a sua agenda…",
      spec: {
        name: "secretary",
        description: "Lembretes, tarefas e horários do usuário. Use só quando ele pedir isso neste turno. Reescreva o pedido em `request`, em português, numa destas formas, " +
          "com os números e as datas que ele disse, sem calcular nem inventar: \"me lembra de <o quê> <quando>\" (some \", é importante\" se ele disser), \"cancela o lembrete de <o quê>\", " +
          "\"muda o lembrete de <o quê> para <quando>\", \"meus lembretes\", \"anota na lista: <tarefa>\", \"terminei <tarefa>\", \"o que falta?\", " +
          "\"<dia ou essa semana> eu trabalho das <h> às <h>\", \"<dia> eu folgo\", \"não perturbe até <h>\". A resposta já vem pronta: repita a data dela; se for uma pergunta, faça a pergunta.",
        parameters: { type: "object", additionalProperties: false, required: ["request"], properties: { request: { type: "string", maxLength: 300 } } },
      },
      run: async (args) => {
        const request = (args as { request?: unknown } | null)?.request;
        if (typeof request !== "string" || !request.trim() || request.length > 300) return "Pedido inválido.";
        if (turn.untrusted?.()) return "Recusado: este turno leu texto de fora do usuário. Peça que ele repita o pedido numa mensagem própria.";
        if (desktopCommand(request)?.kind === "answer") return "Recusado: o sim ou o não é do usuário, numa mensagem dele. Faça a pergunta e espere.";
        if (!grounded(request, turn.message)) return "Recusado: há número ou data que o usuário não disse neste turno. Pergunte a ele.";
        return await this.command({ ...turn, message: request }) ?? "Não entendi esse pedido. Pergunte ao usuário o que falta (o quê e quando).";
      },
    }];
  }

  // --- Devices ---------------------------------------------------------------------------------------------------------------

  /** `repeats`: for a paired device, which rings without internet, also the other times of the recurring ones. */
  async sync(repeats = false): Promise<SyncReply> {
    // The revision first: a change in the middle is asked for again.
    const now = this.now(), revision = await this.store.revision(), notices = await this.store.sync();
    return { enabled: !this.store.readOnly, now, revision,
      open: this.store.readOnly ? [] : (await this.store.unanswered()).filter(({ status }) => status === "spoken").map(({ key }) => key),
      notices: repeats ? await this.withRepeats(notices, now) : await this.timed(notices, now) };
  }

  /** Times held until the same moment (the end of "não perturbe") ring as one, the last: so does `claim`. */
  private async withRepeats(notices: Notice[], now: number): Promise<SyncReply["notices"]> {
    const known = new Set(notices.map(({ key }) => key));
    const more = (await this.store.repeats(now + secretaryLimits.horizonMs)).filter(({ key }) => !known.has(key));
    const timed = await this.timed([...notices, ...more], now), last = new Map<string, string>();
    const slot = ({ key, at }: { key: string; at: number }) => `${key.split(":")[1]} ${at}`;
    for (const one of timed) last.set(slot(one), one.key);
    return timed.filter((one) => last.get(slot(one)) === one.key).sort((a, b) => a.at - b.at);
  }

  /** When and how each one is to be given, by the user's hours. */
  private async timed(notices: Notice[], now: number): Promise<SyncReply["notices"]> {
    const schedule = await this.store.schedule();
    return notices.map((notice) => {
      const due = Math.max(now, notice.dueAt), { manner, until } = mannerAt(schedule, due, { kind: "reminder", important: notice.important });
      return { key: notice.key, text: toYou(notice.text), at: manner === "hold" && until ? until : notice.dueAt, manner: manner === "hold" ? "speak" : manner, important: notice.important };
    });
  }

  /** For the signal to the devices (src/secretary/signal.ts): a plain read. */
  async coming(): Promise<{ now: number; notices: SyncReply["notices"] }> {
    const now = this.now();
    return { now, notices: await this.withRepeats(await this.store.upcoming(now + secretaryLimits.horizonMs), now) };
  }

  /**
   * Undefined: nothing to say, or another device is saying it. `locked`: nobody is at this computer, so with a phone
   * that rings it takes nothing; the phone is with the user, and tells late if it was off.
   */
  async claim(deviceId: string, can?: ReadonlyArray<"speak" | "notify">, locked = false): Promise<{ token: string; manner: Claim["manner"]; text: string; keys: string[]; more: boolean; leaseMs: number } | undefined> {
    if (locked && await this.questions.phoneRings()) return undefined;
    const claim = await this.store.claim(deviceId, can);
    return claim && { token: claim.token, manner: claim.manner, text: await this.say(claim.notices), keys: claim.notices.map(({ key }) => key), more: claim.more, leaseMs: secretaryLimits.leaseMs };
  }

  /** The text to speak now, or undefined: the device lost its turn and stays quiet. */
  async start(token: string, deviceId: string): Promise<{ text: string; keys: string[] } | undefined> {
    const notices = await this.store.start(token, deviceId);
    return notices.length ? { text: await this.say(notices), keys: notices.map(({ key }) => key) } : undefined;
  }

  /** The same sentence `start` returned, for the audio: written again here, never taken from the page. */
  async speech(token: string, deviceId: string): Promise<string | undefined> {
    const notices = await this.store.spokenBy(token, deviceId);
    return notices.length ? this.say(notices) : undefined;
  }

  /** The time is that of the start: the audio asked for a second later says the same words. */
  private async say(notices: Notice[]) {
    return announcement(notices, notices[0]?.spokenAt ?? this.now(), (await this.store.schedule()).zone);
  }

  /** A button of a notice: "Feito", "Adiar", "Dispensar". `at`: when it was pressed, if there was no internet then. */
  async answer(key: string, answer: "done" | "snoozed" | "ignored", minutes: number, at?: number): Promise<number> {
    const now = this.now(), pressed = Math.min(at ?? now, now);
    return (await this.store.answer({ key }, answer, answer === "snoozed" ? Math.max(now, pressed + minutes * minuteMs) : undefined)).length;
  }

  /** Panel › Secretário, ready to show: the page computes no date. */
  async overview() {
    const [reminders, upcoming, unanswered, tasks, schedule] = await Promise.all([this.store.reminders(), this.store.upcoming(), this.store.unanswered(), this.store.tasks(), this.store.schedule()]);
    const now = this.now(), { zone } = schedule, today = wallClock(now, zone).day;
    const quiet = schedule.override?.mode === "quiet" && schedule.override.until > now ? sayWhen(schedule.override.until, now, zone) : null;
    const said = (at: number) => at < now ? lateWhen(at, now, zone) : sayWhen(at, now, zone);
    return {
      enabled: !this.store.readOnly, quiet, hours: describeSchedule(schedule, now),
      reminders: reminders.flatMap(({ id, text, rule, important }) => {
        const next = upcoming.find(({ reminderId }) => reminderId === id);
        return next ? [{ id, text: toYou(text), when: said(next.dueAt), repeats: rule ? sayRule(rule, today) : null, important, waiting: next.dueAt < now - secretaryLimits.lateMs }] : [];
      }),
      unanswered: unanswered.map(({ key, text, occurrence, status }) => ({ key, text: toYou(text), when: lateWhen(occurrence, now, zone), missed: status === "missed" })),
      tasks: tasks.map(({ id, title, dueDay, priorityDay }) => ({ id, title: toYou(title), due: dueDay && sayDay(dueDay, today), priority: priorityDay === today })),
    };
  }

  /** The panel's "Não perturbe": the same as saying it. */
  async quiet(on: boolean): Promise<string> {
    if (on) return await this.hush("", () => {}) ?? "";
    await this.store.setSetting("override", null);
    return "Certo, voltei a falar.";
  }
}

function readRule(rule: Rule, now: number, schedule: Schedule): Extract<When, { kind: "repeat" }> | undefined {
  const at = nextOccurrence(rule, now, schedule.zone, (time) => nightAt(schedule, time));
  return at === undefined ? undefined : { kind: "repeat", rule, at };
}

/** Every number of the model's sentence was said by the user ("3 da tarde" may come back as 15h). */
export function grounded(request: string, message: string): boolean {
  const said = new Set(numbersIn(message)), folded = flat(message);
  if (/meia/.test(folded)) said.add(30);
  if (/meio[- ]dia/.test(folded)) said.add(12);
  if (/meia[- ]noite/.test(folded)) said.add(0);
  return numbersIn(request).every((value) => said.has(value) || (value > 12 && value < 24 && said.has(value - 12)) || (value === 1 && /(?<![a-z])(?:um|uma)(?![a-z])/.test(flat(request))));
}
