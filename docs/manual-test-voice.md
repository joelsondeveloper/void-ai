# Roteiro manual: escuta e fala (voz v2)

Para quem tem microfone e alto-falante. Os testes automáticos simulam o áudio; este roteiro cobre o que só o hardware mostra. Anote, para cada passo, **ok** ou o que aconteceu de diferente (e a "Última frase reconhecida" do painel quando a escuta errar).

## Preparação

1. `npm run build:web` e depois `npm run start:web:live` (ou `start:web` para MOCK). Abra `http://localhost:<porta>` no Chrome ou Edge.
2. Para ver o que o reconhecedor ouve, pare o servidor, rode com `VOID_DEBUG_VOICE=1` e abra o console do navegador (F12 → Console, nível "Verbose"/"Debug").
3. Para testar a ElevenLabs: `VOID_ELEVENLABS_TTS=1` e a chave e a voz no `.env`. **Cada fala gasta créditos**; o cache evita gastar de novo com a mesma frase.
4. Configurações → Microfone: confirme "Modo mãos livres" ligado, "Motor de reconhecimento: Reconhecimento local pt-BR". Feche e permita o microfone no anel.

## 1. Variantes do wake

Com o indicador em "Escuta local · diga “VOID”", diga cada uma, espere a resposta e espere o Void voltar a esperar o wake (ou recarregue a página):

| Diga | Esperado |
| --- | --- |
| "Void, que horas são?" | envia "que horas são?" |
| "Ei Void, conta uma piada" | envia "conta uma piada" |
| "Oi voide, tudo bem?" | envia "tudo bem?" |
| "Fala Void" (sozinho) | acorda ("Escutando · fale agora"), envia a próxima frase |
| "E aí Void, abre o uso" | abre o painel de uso |
| "Ok Void, abre as pesquisas" | abre Pesquisas |
| "Você poderia me ajudar num projeto void" | envia a frase inteira, com "void", e o Void responde a ela |
| "Me ajuda void" | envia "Me ajuda void" |
| "O void do TypeScript é estranho" | envia a frase inteira (modo `anywhere`); com `VOID_WAKE_MODE=start`, nada |
| "A gente quer avoid isso" | nada |
| "O boi do pasto" | nada ("boi" é forma fraca: só vale no começo) |
| conversa de fundo sem "Void" | nada |

Lembre do custo do modo `anywhere`: em mãos livres, falar "void" numa conversa perto do microfone envia a frase. Repita as três primeiras linhas com `VOID_WAKE_MODE=start` e confirme que não acordam. Com `VOID_DEBUG_VOICE=1`, o console mostra "wake aceito" (com "no meio da frase" quando for o caso), "wake recusado (modo …)" e as alternativas. Se uma variante sua não acordar, veja o texto bruto e acrescente em `VOID_WAKE_WORDS` (lembre que a variável **substitui** a lista: inclua as padrão que quiser manter).

## 2. Frases que cortavam

1. Diga devagar: "quero saber o clima **e**" … (pausa de 1,5 s) … "a previsão de amanhã". Esperado: **uma** mensagem com a frase inteira.
2. Repita terminando a primeira parte em "mas", "então", "que", "tipo", "pra", "de".
3. Diga uma frase completa curta ("abre as configurações"). Esperado: envio rápido (menos de 1 s depois de parar de falar).
4. Ajuste "Pausa entre falas (máxima)" para 1 s e 3 s e repita o item 1. Com 1 s a frase longa pode voltar a cortar; com 3 s não deve cortar.

## 3. Frase longa com pausa no meio

Fale por uns 20 segundos com duas ou três pausas curtas de respiração. Esperado: uma mensagem só, sem perder o último trecho. Se o fim faltar, anote se o indicador mostrava o parcial entre aspas antes de enviar.

## 4. Comando com nome próprio

Diga: "abre o workspace", "pesquisa sobre Next.js", "o que é a Tavily", "eu trabalho na Florarte", "a Meiva usa ElevenLabs e OpenRouter". Veja na conversa como cada nome chegou. Se algum chegar errado sempre do mesmo jeito (ex.: "uor space"), acrescente em `VOID_VOICE_CORRECTIONS="uor space=workspace"`. No console de depuração, verifique se aparece a mensagem de que o reconhecedor não aceita dicas de vocabulário (então só a correção vale).

## 5. Interromper o Void falando (barge-in)

1. Peça algo longo ("me explica a diferença entre concorrência e paralelismo").
2. Enquanto ele fala, diga "para, já entendi". Esperado: a voz para em menos de meio segundo e a frase é enviada **sem dizer Void**.
3. Deixe o Void falar sem interromper, com o volume alto e o microfone perto da caixa de som. Esperado: ele **não** se interrompe sozinho com o próprio som. Se interromper, anote o volume e o dispositivo (fone, caixa, notebook) e teste com `VOID_BARGE_IN=off` para confirmar a causa.
4. Tussa ou bata na mesa durante a fala. Um barulho curto não deve interromper.

## 6. Texto com versão e números

Peça respostas que contenham (ou escreva e use "Reproduzir resposta"): "Node v26.13.1", "24h por dia", "reunião às 14h30", "prazo 16/11/2026", "custa R$ 1.234,56", "subiu 4,5%", "pesa 512 kB", "a API e a URL do SQL", "um emoji 🎉 no meio… e um travessão — aqui". Esperado: lido por extenso, sem "cifrão", sem ler o emoji, com pausas nas reticências e travessões. O texto na tela não muda. Ajuste pronúncias em `src/web/voice-lexicon.ts` (e rode `build:web` de novo para a voz do navegador).

## 7. Resposta longa

1. Peça uma resposta grande ("me dá um guia completo de TypeScript com exemplos"). Com a ElevenLabs, esperado: a primeira frase começa rápido, o resto vem em seguida sem salto de entonação perceptível entre as partes.
2. Com `VOID_VOICE_RESPONSE_CHARS=300`, repita. Esperado: fala um resumo curto e termina com "A resposta completa está na tela."
3. No modo LIVE, num turno de voz simples ("conta uma curiosidade"), observe se a voz começa **antes** de o texto terminar de aparecer. Num pedido que usa ferramenta ("lembra que eu moro em Recife", "pesquisa as novidades do Node"), esperado: em geral só fala depois que a resposta final aparece. Se o modelo escrever uma primeira frase antes de chamar a ferramenta e ela for falada, a voz deve parar e recomeçar pela resposta final quando ela começar diferente. Anote se isso acontecer: é o caso menos agradável da regra.

## 8. Cota acabando

1. `VOID_VOICE_DAILY_CHARS=200` e reinicie. Peça duas ou três respostas.
2. Esperado: na primeira que estoura, **um** aviso ("Limite local de geração de voz atingido. Usando voz local pt-BR.") e a voz do navegador fala; nas seguintes, a voz do navegador fala sem aviso novo.
3. Se uma resposta estourar no meio, a voz do navegador continua de onde a ElevenLabs parou, sem repetir.

## 9. Troca de motor local e do navegador

1. Configurações → "Motor de reconhecimento: Serviço do navegador". O indicador mostra "Serviço do navegador". Repita o passo 1 com duas variantes.
2. Volte para "Reconhecimento local".
3. Fale baixinho ou longe do microfone três vezes depois de acordar o Void. Se o motor local não entender, esperado: o aviso "O reconhecimento local não entendeu as últimas falas…" com os botões **Usar o serviço do navegador** e **Agora não**. O motor **não** muda até você clicar.

## 10. Painel de voz

Configurações → Voz de saída: mude a velocidade e a voz, clique **Ouvir exemplo**. Esperado: a frase de exemplo com a voz e a velocidade escolhidas, com "VOID" lido como "Vóid". Com a ElevenLabs, o segundo clique não gasta créditos (cache).

## 11. A voz fala toda resposta, ou diz por que não falou

Rode com `VOID_DEBUG_VOICE=1` e o console do navegador aberto (nível "Verbose").

1. Pergunta digitada ("me conta algo curto"). Esperado: a voz fala. No console, `[voz] falar: sim, provedor: elevenlabs, …`. Se não falar, deve aparecer ao lado do indicador uma mensagem com o motivo e **Reproduzir**; anote a mensagem e a linha `falar: não` do console.
2. Pergunta por voz em mãos livres ("void, me conta algo curto"). Mesmo esperado.
3. Desmarque "Ativar voz" e pergunte algo. Esperado: "Voz desligada nas Configurações." + **Reproduzir**; o botão fala a resposta.
4. Com a caixa de som alta e o microfone perto, deixe o Void responder sem falar nada. Se a voz for cortada, deve aparecer "A resposta foi interrompida porque o microfone ouviu fala durante a leitura." + **Reproduzir**: é o eco do próprio áudio disparando o barge-in. Repita com `VOID_BARGE_IN=off` para confirmar.
5. Recarregue a página e, sem clicar em nada, espere uma resposta chegar (por exemplo, a de uma pergunta enviada em outra aba). Esperado: "O navegador bloqueou a leitura automática." + **Reproduzir**.

## O que anotar no relatório

Navegador e versão, dispositivo de áudio, motor de reconhecimento, para cada item ok/falhou, e para falhas da escuta a "Última frase reconhecida" do painel ou a linha do console de depuração; para falhas da fala, a mensagem mostrada e a linha `[voz] falar: …`. Não cole áudio nem transcrições de conversas privadas.
