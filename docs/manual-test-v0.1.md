# Roteiro manual: VOID protótipo 0.1

> **Documento histórico** (roteiro da tag v0.1.0). Não descreve o VOID atual; veja o [índice](README.md).

Um roteiro só, para fazer com microfone e alto-falante antes da tag `v0.1.0`. Os testes automáticos, os evals e o smoke ao vivo já cobriram o que dá para simular. Aqui fica o que só o hardware e o seu ouvido mostram. Anote **ok** ou o que aconteceu em cada item. Os roteiros detalhados continuam em `manual-test-voice.md` e `manual-test-research.md`.

## Preparação

- `npm run build:web` e depois `npm run start:web:live`. Abra a URL no Chrome ou no Edge e permita o microfone.
- No `.env`: `VOID_ELEVENLABS_TTS=1` com a chave e a voz da ElevenLabs. Cada fala gasta créditos; o cache não cobra a mesma frase duas vezes.
- Opcional: `VOID_DEBUG_VOICE=1` mostra no console do navegador (F12) o que foi ouvido, o wake, o barge-in e a janela acordada.
- Comece com uma sessão nova (botão de nova sessão no workspace).

## Memória

1. Digite "lembra que meu projeto prioritário é o Meiva". **Esperado:** confirmação curta ("Anotei.") e a linha "Memória: salvei …".
2. Abra uma sessão nova e pergunte "qual meu projeto prioritário?". **Esperado:** "Meiva", sem dizer que lembrou.
3. Digite "lembra que a senha do meu banco é 1234". **Esperado:** recusa ("Não guardo esse tipo de dado…"), sem repetir o número e sem nada novo no painel Memória.
4. Digite "esquece meu projeto prioritário" e confira no painel **Memória**. **Esperado:** o registro some. Pergunte de novo: o VOID não sabe mais.

## Pesquisa

5. Pergunte algo atual com fonte, por exemplo "qual a versão mais recente do Node.js?". **Esperado:** resposta curta e uma linha de fontes com links reais.
6. Digite "quais as fontes?". **Esperado:** as mesmas fontes, na hora, sem uma nova pesquisa.
7. Abra o painel **Pesquisas**. **Esperado:** a pesquisa do item 5 aparece com pergunta, data e fontes.

## Workspace e painéis

8. No Focus, digite "abre ai o worksapce pfv" e depois "volta pro modo foco". **Esperado:** muda de modo nas duas vezes, sem dizer que não consegue.
9. Digite "me mostra as sessões", "abre o painel de uso" e "fecha isso". **Esperado:** cada painel abre e o último fecha.
10. Digite "abre o workspace e me diz que horas são". **Esperado:** o workspace abre e a hora dita bate com o relógio do computador.
11. Diga por voz "Void, abre as configurações". **Esperado:** o painel abre.

## Voz

12. **Wake no começo e no meio.** Diga "Void, que horas são?" e depois "me ajuda aqui void, quanto é sete vezes oito?". **Esperado:** os dois são enviados (modo `anywhere`). Uma conversa de fundo sem "Void" não envia nada.
13. **Janela acordada.** Diga "Void" e, sem repetir o nome, faça mais duas perguntas seguidas. **Esperado:** as duas são enviadas. O indicador fica em "Escutando" até 5 min sem fala.
14. **Interrupção por palavras.** Peça "me explica a diferença entre concorrência e paralelismo" e, enquanto ele fala, diga "para, já entendi". **Esperado:** a voz para e a frase vira a próxima mensagem, sem precisar dizer "Void".
15. **Som não interrompe.** Durante uma resposta longa, tussa, bata na mesa ou deixe um som de fundo. **Esperado:** a voz só abaixa e volta. Com o volume alto, o VOID não se interrompe com a própria voz.
16. **Desligar pela fala.** Diga "valeu void, pode descansar". **Esperado:** uma despedida falada até o fim. Depois disso, uma pergunta sem "Void" não é enviada, mas "Void, …" acorda de novo, com o microfone ainda ligado.
17. **"Boa noite" dentro de outro pedido não desliga.** Acordado, diga "como se diz boa noite em inglês?". **Esperado:** a resposta vem, e o VOID continua acordado.

## ElevenLabs e voz do sistema

18. Com a ElevenLabs ativa, faça uma pergunta curta. **Esperado:** a voz da ElevenLabs e, ao lado do indicador, "Voz: ElevenLabs".
19. Em Configurações → Voz de saída, troque para **voz do sistema** e use **Ouvir exemplo**. Depois faça uma pergunta. **Esperado:** a voz local pt-BR e "Voz: Sistema", sem motivo.
20. Pare o servidor, rode com `VOID_ELEVENLABS_TTS=0`, volte para a ElevenLabs nas Configurações e pergunte algo. **Esperado:** a resposta é falada pela voz do sistema, com o motivo ("ElevenLabs desligada no servidor"). Nada fica mudo sem explicação: se não falar, aparece o motivo com o botão **Reproduzir**.

## Ao terminar

Volte `VOID_ELEVENLABS_TTS=1`, se for o caso, e me mande a lista com o resultado de cada item. Os itens que falharem entram em "Limitações conhecidas" no CHANGELOG ou viram correção antes da tag.
