# Roteiro: a fala das ações (0.4.17), pelo celular

Em produção (void-ai-roan.vercel.app), com o PC ligado e o Void Link rodando (`npm run link`), e o app Void Link no celular. Fale pelo microfone do VOID no celular, ou digite com a leitura automática ligada.

O que conferir em cada passo: a ação acontece **na hora**, e a resposta vem com a voz do VOID (seca, curta, às vezes com uma frase solene), **diferente** da frase fixa entre parênteses. Se vier a frase fixa, anote o passo: é a reserva (modelo lento, falhou ou cota acabou).

1. **PC, sucesso.** "abre o bloco de notas no PC" → o Bloco de Notas abre no PC; o VOID diz que abriu, com outra redação que não "(Abri Bloco de Notas.)".
2. **Celular, sucesso.** "abre o youtube" (falando do celular) → o YouTube abre no celular; a resposta fala do celular, não do PC.
3. **Falha.** "abre o app xyzqualquer no PC" → nada abre; o VOID diz que não achou o app, sem inventar.
4. **Confirmação.** "fecha o bloco de notas no PC" → o VOID pergunta, com palavras dele, se fecha o Bloco de Notas no PC, e termina dizendo para responder "sim" (ou o servidor acrescenta isso). Responda "sim" → fecha, e o VOID confirma. Repita e responda "não" → nada fecha.
5. **Pausa.** "pausar Link" → resposta com a voz do VOID. "abre a calculadora no PC" → nada abre; ele diz que o Link está pausado. "retomar Link" para voltar.
6. **Offline.** Feche o Void Link no PC (tecla `q`) e diga "abre o bloco de notas no PC" → em uns 3 s ele diz que o PC não respondeu. Abra o Link de novo.
7. **Rotina.** "roda a rotina <uma sua>" → os passos rodam; ele resume quantos deram certo, com a voz dele.
8. **Spotify.** Com o Spotify aberto: "toca Djavan no spotify", depois "pausa o spotify", depois "volume do spotify em 30". A resposta nunca diz o nome da música, do artista nem do aparelho; só onde toca (PC/celular).
9. **Dado continua fixo.** "o que eu copiei?" (com algo copiado no PC) → a resposta é a frase fixa com o texto; isso é de propósito: o conteúdo nunca vai ao modelo.
10. **Tempo.** Em todos os passos, a resposta não deve demorar mais de ~3 s depois da ação.
11. **Custo.** Painel de controle → Uso → atualizar: deve aparecer a linha "Fala das ações" com o custo médio por resposta (esperado perto de US$ 0,0001).

Se quiser comparar com as frases fixas: `VOID_ACTION_NARRATION=off` na Vercel (Production) e redeploy.
