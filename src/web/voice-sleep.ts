/**
 * "Dorme", "pode dormir", "vai descansar": the whole phrase is a request for VOID to go back to waiting for its name.
 * The page answers it by itself, at once: leaving it to the model (ui.voiceSleep) failed whenever the model talked about
 * sleeping instead of calling the tool. Only a phrase that says nothing else counts; anything longer, about the PC or
 * about the person ("eu vou dormir", "que horas devo dormir") still goes to the model, which keeps its tool.
 */
const opening = "(?:(?:ei|ok|ta|ta bom|certo|beleza|valeu|obrigad[oa]|agora|ja|entao) )*(?:void |voide )?(?:(?:ok|agora|ja|entao|voce) )*";
const order = "(?:(?:pode|vai|va|volta|volte|voltar|ir|a) )*(?:dorme|dormir|durma|descansa|descansar|descanse)";
const mode = "(?:(?:entra|entre|volta|volte|ativa|ative|pode entrar) (?:em |no |n?o |para o |pro )?)?modo (?:de )?(?:dormir|sono|descanso)";
const closing = "(?: (?:agora|ja|void|voide|por favor|um pouco|por enquanto|obrigad[oa]|valeu))*";
const request = new RegExp(`^${opening}(?:${order}|${mode})${closing}$`);

export function sleepRequest(text: string): boolean {
  const plain = text.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  return request.test(plain);
}
