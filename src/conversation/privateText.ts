/**
 * Text no model may read again. Before 0.4.18 a clipboard read was answered with its content ("Na área de
 * transferência: «…»"), and that answer stayed in the conversation, whose turns go back to the models (history,
 * session summary, style checks). Those old answers are cut on the way out of the store; new ones never hold it.
 */
const clipboardAnswer = /Na área de transferência:\s*«[\s\S]*»/g;

export const clipboardOmitted = "(conteúdo da área de transferência omitido)";

export function withoutClipboard(text: string): string {
  return text.replace(clipboardAnswer, clipboardOmitted);
}
