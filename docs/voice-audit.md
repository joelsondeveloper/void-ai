# Auditoria da escuta do Void (voz v2)

> **Documento histórico** (auditoria anterior à voz v2). Não descreve o VOID atual; veja o [índice](README.md).

Feita em 18/11/2026 sobre `feat/research-agent` (`639caf2`), antes de qualquer mudança. Suíte de base: 630 testes, 617 passam, 13 pulados (FTS5 indisponível nesta máquina), 0 falhas.

Não há microfone nesta máquina. Tudo abaixo foi reproduzido com os cenários de navegador (`web/browser/`), que trocam só as APIs de áudio do navegador (nível do analisador, o que o reconhecedor entrega e quando) e usam o servidor MOCK de verdade.

## Os fluxos como eram

**Arquivos.** `web/app/voice-input.ts` (microfone), `web/app/console.tsx` (estado e botões), `web/app/voice-controller.ts` (voz de saída), `src/web/voice.ts` (ElevenLabs), `src/web/voice-text.ts` (texto falado).

**Modos.**
- *Manual* ("Clique para falar"): abre o microfone já "acordado" por 12 s, transcreve uma frase, envia e fecha.
- *Mãos livres*: abre o microfone quando a aba está visível e a permissão já foi concedida. Fica em `wake` até ouvir "Void"; depois fica acordado por `idleMs` (5 min por padrão). Durante o processamento e enquanto o Void fala, o microfone é **fechado** (`release`) e reaberto 350 ms depois do fim da fala.

**Motores.**
- *Local* (`processLocally = true`, pacote pt-BR do dispositivo), preferido.
- *Navegador* (serviço do navegador), só com consentimento ("Usar o serviço do navegador quando o reconhecimento local falhar"); usado quando o local não existe ou falha.

**Ciclo de vida do reconhecimento.** `continuous = true`, `interimResults = false`, uma alternativa (`[0]`). Cada fim (`onend`, `no-speech`, `aborted`) reinicia o reconhecedor em 250 ms; três fins seguidos em menos de 300 ms viram falha. Qualquer outro erro leva a um só destino: parar e pedir clique (ou trocar para o navegador, se consentido).

**VAD.** A cada 40 ms, RMS do analisador; "fala" se RMS ≥ **0,015 fixo** por 3 quadros. A frase termina depois de **1 s de silêncio fixo** (`pauseMs`) ou 45 s de duração. Então `recognition.stop()` e espera **1,5 s fixa** pelo resultado final; o que chegar depois é descartado (os handlers já foram anulados).

**Wake.** `/^[\s\p{P}]*void(?![\p{L}\p{N}_])/iu` sobre o texto final acumulado: só no começo, só a grafia "void", só a primeira alternativa.

**Envio.** O texto final, sem a palavra de ativação, vai como `source: "voice"`. Duplicatas em 2 s são ignoradas.

## Falhas reproduzidas

Os seis cenários de `web/browser/voice-listening-scenarios.mjs` foram escritos primeiro e rodados contra o build do código antigo (`npm run build:web` em `639caf2` + os cenários novos). **Os seis falharam**, cada um pelo motivo abaixo. Depois das mudanças, os seis passam.

| # | Cenário | O que aconteceu no código antigo | Causa raiz |
| --- | --- | --- | --- |
| 1 | "boy qual é a boa" com "void qual é a boa" na 2ª alternativa; depois "ei vóide, conta uma novidade" | Nada enviado (esperou 30 s pelo texto na conversa) | O wake só aceita a grafia exata "void", só no começo e só na alternativa `[0]`; `maxAlternatives` nem era configurado. Saudações e variantes (`vóide`, `voide`, `boid`…) nunca acordam. |
| 2 | Ventilador com nível 0,02 durante toda a captura; frase por cima | A frase não foi enviada em 5 s | O limiar fixo 0,015 fica **abaixo** do ruído: todo quadro conta como fala, o silêncio nunca chega, a frase só terminaria pelo teto de 45 s. |
| 3 | O reconhecedor entrega o final 2,2 s depois do `stop()` | "Nenhuma fala reconhecida" e nada enviado | Espera fixa de 1,5 s; ao expirar, os handlers são anulados e o final que chega depois é perdido. Sem resultados interinos, não havia nem um parcial para aproveitar. |
| 4 | "quero saber o clima e" + 1,2 s de pausa + "a previsão de amanhã" | Enviou só a primeira metade | Pausa fixa de 1 s, igual para frase completa e para frase que termina em "e". |
| 5 | Usuário fala por cima do Void | Microfone fechado durante a fala (0 faixas ao vivo) | Não havia barge-in: o microfone é liberado em toda reprodução. |
| 6 | Três falas com som e transcrição vazia no motor local | Nenhum aviso (o teste estourou 30 s esperando a sugestão) | Falha silenciosa: o código só conhecia "parar e pedir clique" para erros, e transcrição vazia nem era erro. |

Log da reprodução: `not ok 1` a `not ok 6`, com `locator.waitFor: Timeout` nos casos 1 a 4, `expected: 1, actual: 0` (faixas ao vivo) no caso 5 e `test timed out after 30000ms` no caso 6.

Também observado, sem cenário próprio: o wake e o texto enviado não tinham nenhuma correção para nomes próprios ("uor space"), nenhuma dica de vocabulário ao reconhecedor, e o painel não mostrava o que foi ouvido nem o motor em uso depois de parar.

## O que não dá para reproduzir aqui

- Qualidade real do reconhecimento pt-BR (local e do navegador), sotaque, distância do microfone.
- Se o navegador desta máquina oferece `SpeechRecognitionPhrase` (dicas de vocabulário). O Chrome anunciou intenção de lançar em desktop (versão estimada 140), sem confirmação de lançamento encontrada; o código detecta o recurso e trata `phrases-not-supported`.
- Eco real do alto-falante com `echoCancellation`. O cenário 5 simula o nível do eco, não o cancelamento.

Esses pontos estão no roteiro manual (`docs/manual-test-voice.md`).
