import { desktopCommand } from "../desktop/intents.js";
import { deployment } from "../storage/deploy.js";
import { interfaceCommand } from "./ui-intents.js";

/**
 * A preview deployment has no model key on purpose. So that voice can still be tried there (interrupting a long reply,
 * other voices in the room), it answers with fixed sentences: no model, no paid call, and no action leaves it.
 */
export function rehearsing(env: NodeJS.ProcessEnv): boolean {
  return deployment(env) === "preview" && !env.OPENROUTER_API_KEY?.trim();
}

/** About 40 s in the system voice. None of the words that stop VOID ("para", "espera", "chega") is in it. */
export const longStory = "Era uma vez um faroleiro que morava numa ilha pequena, longe do continente. Toda noite ele subia cento e vinte " +
  "degraus, acendia a lâmpada e anotava no caderno os barcos que passavam. Numa madrugada de neblina, ouviu um sino que não conhecia. " +
  "Desceu até as pedras com uma lanterna e encontrou um barco azul, sem ninguém dentro, com um gato dormindo sobre as cordas. " +
  "O faroleiro levou o gato no colo, esquentou leite e voltou ao trabalho. Desde então, quando a neblina cobre o mar, o gato sobe na frente " +
  "e fica olhando o horizonte. Os pescadores contam que nenhum barco se perdeu ali depois daquela noite. E o caderno do faroleiro " +
  "ganhou uma segunda coluna, com o nome de cada peixe que o gato escolheu no jantar.";

const story = /\b(?:hist[oó]ria|texto longo|conte|conta|fale|fala|explique|explica)\b/i;
const joke = /\bpiada\b/i;
const opens = /\babr(?:e|a|ir)\s+(?:(?:o|a|os|as|meu|minha)\s+)?(.{1,60}?)[\s.!]*$/i;

/** The fixed answer to a message. Undefined for the interface's own commands ("abre o workspace"), which run as always. */
export function rehearse(message: string): string | undefined {
  if (interfaceCommand(message)) return undefined;
  const opened = opens.exec(message)?.[1];
  if (opened) return `Simulação: abri ${opened}. Nada foi aberto de verdade.`;
  if (desktopCommand(message)?.kind === "action") return "Simulação: fiz a ação pedida. Nada mudou de verdade.";
  if (joke.test(message)) return "O que o mar disse ao faroleiro? Nada, só fez uma onda.";
  if (story.test(message)) return longStory;
  return `Modo de teste. Ouvi: ${message.trim().slice(0, 300)}`;
}
