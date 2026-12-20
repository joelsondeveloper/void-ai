/**
 * How people name apps and folders, shared by the VOID (origin rule, resolution of the user's own aliases) and the
 * Void Link (which of the candidates is installed). Built-in descriptions ("aquele editor de código") map to an
 * ordered list of candidate apps; the user's own aliases ("chama o VS Code de editor") map to one name.
 */
export const fold = (text: string) => text.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase();

export const words = (text: string) => fold(text).split(/[^a-z0-9+]+/).filter(Boolean);

/** "aquele editor de código", "o meu navegador": the words around a name that point at it without being it. */
export function bareName(text: string): string {
  return fold(text).replace(/\s+/g, " ").trim()
    .replace(/^(?:(?:aquele|aquela|aqueles|esse|essa|este|esta|o|a|os|as|um|uma|meu|minha|seu|sua|o meu|a minha)\s+)+/, "")
    .replace(/\s+(?:ai|ae|la|aqui|de novo|pra mim|para mim)$/, "").trim();
}

/** Built-in descriptions and nicknames, each with the apps it may mean, most likely first. */
export const appPhrases: Readonly<Record<string, readonly string[]>> = {
  "editor de codigo": ["visual studio code", "cursor", "sublime text", "notepad++", "intellij idea", "pycharm"],
  "editor de programacao": ["visual studio code", "cursor", "sublime text"],
  ide: ["visual studio code", "cursor", "visual studio", "intellij idea"],
  "vs code": ["visual studio code"], vscode: ["visual studio code"], code: ["visual studio code"],
  "editor de texto": ["bloco de notas", "notepad++", "word"],
  "bloco de notas": ["bloco de notas", "notepad"], notepad: ["bloco de notas", "notepad"],
  navegador: ["google chrome", "microsoft edge", "firefox", "brave", "opera"],
  browser: ["google chrome", "microsoft edge", "firefox", "brave", "opera"],
  chrome: ["google chrome"], edge: ["microsoft edge"], firefox: ["firefox", "mozilla firefox"],
  terminal: ["terminal", "windows terminal", "windows powershell", "prompt de comando"],
  "linha de comando": ["terminal", "windows terminal", "prompt de comando"],
  powershell: ["windows powershell", "powershell"], prompt: ["prompt de comando", "terminal", "windows terminal"], cmd: ["prompt de comando", "terminal"],
  explorador: ["explorador de arquivos", "file explorer"], explorer: ["explorador de arquivos", "file explorer"], "explorador de arquivos": ["explorador de arquivos", "file explorer"],
  "meus arquivos": ["explorador de arquivos", "file explorer"], arquivos: ["explorador de arquivos", "file explorer"],
  calculadora: ["calculadora", "calculator"], calculator: ["calculadora", "calculator"],
  planilha: ["excel"], "planilhas": ["excel"], excel: ["excel"],
  word: ["word"], "documento do word": ["word"], powerpoint: ["powerpoint"], slides: ["powerpoint"],
  email: ["outlook", "email", "mail"], "e mail": ["outlook", "email", "mail"],
  loja: ["microsoft store"], "loja do windows": ["microsoft store"],
  "gerenciador de tarefas": ["gerenciador de tarefas", "task manager"],
  "ajustes do windows": ["configuracoes", "settings"], "configuracoes do windows": ["configuracoes", "settings"],
  camera: ["camera"], fotos: ["fotos", "photos"], relogio: ["relogio", "clock"], alarme: ["relogio", "clock"],
  paint: ["paint"], musica: ["spotify"], spotify: ["spotify"],
  zap: ["whatsapp"], whats: ["whatsapp"], whatsapp: ["whatsapp"], discord: ["discord"], steam: ["steam"], obs: ["obs studio"],
};

/** Folders the Link always knows, by the names people use, with their Windows shell location. */
export const knownFolders: Readonly<Record<string, string>> = {
  downloads: "shell:Downloads", download: "shell:Downloads", baixados: "shell:Downloads", "arquivos baixados": "shell:Downloads",
  documentos: "shell:Personal", "meus documentos": "shell:Personal",
  "area de trabalho": "shell:Desktop", desktop: "shell:Desktop",
  imagens: "shell:My Pictures", fotos: "shell:My Pictures",
  musicas: "shell:My Music", videos: "shell:My Video",
};

/** The user's own words for things, saved by voice, as the VOID passes them to the origin rule. */
export interface AliasBook {
  /** alias (folded) → app name, as the user said it. */
  apps: Readonly<Record<string, string>>;
  /** Names of folders the user registered on the Link. */
  folders: readonly string[];
  /** Names of saved routines. */
  routines: readonly string[];
  /** Names of saved Spotify links (the links themselves stay in the store). */
  links?: readonly string[];
}

export const emptyAliases: AliasBook = { apps: {}, folders: [], routines: [] };

/** The names an app request may mean, most likely first: the user's alias, then the built-in phrases, then itself. */
export function appCandidates(name: string, aliases: AliasBook = emptyAliases): string[] {
  const bare = bareName(name);
  const own = aliases.apps[bare];
  const list = [...(own ? [fold(own)] : []), bare, ...(appPhrases[bare] ?? []), ...(own ? appPhrases[fold(own)] ?? [] : [])];
  return [...new Set(list)];
}

/** Edit distance with adjacent transpositions ("calculadra" is one edit from "calculadora"). */
export function distance(a: string, b: string): number {
  const rows = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => i === 0 ? j : j === 0 ? i : 0));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const row = rows[i]!, previous = rows[i - 1]!;
      row[j] = Math.min(previous[j]! + 1, row[j - 1]! + 1, previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j]!, rows[i - 2]![j - 2]! + 1);
    }
  }
  return rows[a.length]![b.length]!;
}

/** A word the user said, exactly or with one slip when it is long (speech recognition, typing). */
export function saidWord(word: string, said: ReadonlySet<string>): boolean {
  if (said.has(word)) return true;
  if (word.length < 6) return false;
  for (const other of said) if (Math.abs(other.length - word.length) <= 1 && distance(other, word) <= 1) return true;
  return false;
}

const stop = new Set(["www", "com", "net", "org", "app", "http", "https", "html", "the", "and", "for", "microsoft", "windows",
  "google", "de", "do", "da", "dos", "das", "para", "com", "em", "no", "na", "um", "uma"]);

/** One meaningful word of `target` (3+ letters, not a filler) was said. */
export function mentions(target: string, said: ReadonlySet<string>): boolean {
  return words(target).some((word) => word.length >= 3 && !stop.has(word) && saidWord(word, said));
}

/** A phrase (several words) appears in the folded message, word for word. */
export function hasPhrase(message: string, phrase: string): boolean {
  const text = ` ${words(message).join(" ")} `;
  return text.includes(` ${words(phrase).join(" ")} `);
}

/**
 * Whether the user's message points at this app: by its own words, a nickname or description that may mean it
 * ("aquele editor de código" → Visual Studio Code), or an alias of the user's own.
 */
export function appMentioned(name: string, message: string, aliases: AliasBook = emptyAliases): boolean {
  const said = new Set(words(message));
  const target = fold(name);
  if (mentions(target, said)) return true;
  const means = (candidates: readonly string[]) => candidates.some((candidate) => candidate === target ||
    (candidate.length >= 4 && target.includes(candidate)) || (target.length >= 4 && candidate.includes(target)));
  for (const [phrase, candidates] of Object.entries(appPhrases)) if (hasPhrase(message, phrase) && means(candidates)) return true;
  for (const [alias, own] of Object.entries(aliases.apps)) {
    if (hasPhrase(message, alias) && (fold(own) === target || means(appPhrases[fold(own)] ?? []) || target.includes(fold(own)))) return true;
  }
  return false;
}
