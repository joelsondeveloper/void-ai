# Voz do Void: escuta e fala

O que mudou na voz v2, como funciona e o que dá para configurar. A auditoria que motivou as mudanças está em `docs/voice-audit.md`; o roteiro para testar com microfone está em `docs/manual-test-voice.md`.

## Estado da reformulação da voz (pausada em 13/12/2026)

A missão seguiu o roteiro de `docs/research/voice-any-device.md` ("Migração em doze passos"). As fases 0 a 3 estão em produção e foram aprovadas em aparelho real: no PC (partículas, interrupção por voz, dormir e acordar) e no Android (modo turno pelo toque). As fases seguintes ficam para depois.

| Fase | PR | O que entregou |
|---|---|---|
| 0 · Instrumentar | #21, #23 | Motor do navegador como padrão sem o pacote local; diagnóstico em Configurações; painel `?debug=voz` com o traço do microfone e o teste A/B |
| 1 · Modo turno no celular | #24 | Um `start()` por frase, sem `getUserMedia` junto; o toque acorda; só finais com confiança; 3 sessões mudas = aviso; half-duplex e toque para interromper |
| 2 · Sonda | #25 | Perfil do aparelho e escada de motores com o motivo de cada degrau pulado; eventos do traço tipados |
| 3 · Áudio compartilhado | #26 | Um só `AudioContext` por página; `MicSession` e `LevelMeter` fora do `VoiceInput` |
| Wake word no PC | #27 | "Void" com reforço próprio nas dicas de frases; variantes faladas só no começo; recusas no painel |
| Máquina de estados | este (0.3.2) | Desligado, dormindo e acordado separados; as partículas e o status vêm só do estado; frase sem "void" dormindo mostra um aviso |

### Resultado do teste A/B no Android (12/12/2026)

Android 10, Chrome 158, frase "void, que horas são":

- **A (só o reconhecedor):** ouviu, final com confiança 0,82.
- **B (com o `getUserMedia` do VOID aberto junto):** nada. Sem `soundstart`, sem erro, enquanto a captura paralela media pico de 0,493. **Disputa de microfone confirmada.**
- **C (uma frase por sessão):** ouviu; final 0,12 s depois do `speechend`; a sessão encerrou sozinha em 4,4 s.
- Parciais sempre com confiança 1. A linha de contadores ficou zerada porque um toque recusado não deixava registro (corrigido na Fase 1 com o evento `toque`).

### O que falta (roteiro)

| Fase | Entrega |
|---|---|
| 4 · TurnManager | Máquina de estados pura com relógio injetado (janela, pausa, dedupe, `sleepPending`, barge); os testes lentos passam a usar relógio falso |
| 5 · Interface SpeechToText | `WebSpeechProvider` (local e navegador) atrás de uma interface; erros tipados |
| 6 · Escada de fallback | A escada da Fase 2 passa a escolher o motor, no lugar do getter `engine` |
| 7 · Microfone aberto entre turnos | Manter a faixa durante o processamento, atrás de flag; um `getUserMedia` por sessão |
| 8 · Segurar para falar | Botão, pressão longa no toque e barra de espaço |
| 9 · Nuvem | Deepgram Flux com token efêmero (`/api/voice/stt-token`), AudioWorklet PCM 16 kHz, `VOID_STT_PROVIDER=deepgram`. **Parada:** confirmar documentação e custo, e você cria `DEEPGRAM_API_KEY` na Vercel |
| 10 · Saída no contexto compartilhado | TTS em PCM agendado, `GainNode` para o duck, sequência `audioSession` no iPhone |
| 11 · Perfis como padrão | O perfil da sonda decide a interação; fim da lógica de motor duplicada no `console.tsx` |
| **Nova · Wake word no celular** | Ver abaixo |
| 12 · Opcionais | APK Capacitor, tray Electron. Só anotado |

#### Fase nova: wake word no celular

Objetivo: dizer "void" com a tela ligada, sem tocar. Um detector **local**, no navegador, usa o microfone do VOID só para ouvir "void". Ao detectar, **solta o microfone antes** de iniciar o reconhecimento (o mesmo cuidado do modo turno: nunca dois donos), e devolve-o quando o turno acaba. **Opt-in**, só com a tela ligada e a aba visível; nenhum áudio sai do aparelho.

Candidatos a avaliar (nada escolhido):

- **openWakeWord:** o código é Apache 2.0, mas os modelos prontos são CC BY-NC-SA 4.0 (não comercial). O README diz que só suporta inglês, que não tem port para JavaScript ("not currently on the roadmap") e que treinar uma palavra nova exige gerar milhares de exemplos sintéticos por TTS, sem voz pt-BR no fluxo deles. Rodaria com `onnxruntime-web` só depois de portar o pré-processamento. Tamanho dos modelos não confirmado.
- **Vosk no navegador (`vosk-browser`, WASM):** reconhecimento offline com gramática restrita (só "void" e "desconhecido"); existe modelo pequeno pt-BR. Licença e tamanho (estimado em dezenas de MB) a confirmar.
- **Modelo próprio pequeno** (palavra-chave com TensorFlow.js ou ONNX), treinado com gravações da sua voz e exemplos sintéticos.

Critérios: licença que permita o uso, download aceitável no celular, consumo de bateria com a tela ligada, falsos positivos em frases comuns ("vou lá", "o lava") e latência até soltar o microfone.

### Problema registrado: "Void" transcrito como "Voz" (24/12/2026)

Na WebView2 159, o serviço de fala do navegador transcreveu "Void, que horas são agora em São Paulo?" como "**Voz**, que horas são…", com confiança 1,00, em todas as rodadas com texto. A fala era sintética (voz Maria do Windows); não foi medido com voz humana.

**Decisão do Joelson:** "voz" **não** entra nas variantes da wake word. É uma palavra comum e daria falso disparo. Quem resolve é a wake word acústica (Fase 5 da missão abaixo), que ouve o som em vez do texto.

## Missão "ouvir só o dono" (só soluções gratuitas, desde 20/12/2026)

Roteiro: as "Fases revisadas" do adendo de `docs/research/voice-owner.md`. Nada pago, nem com crédito grátis; modelos com licença aberta conferida, auto-hospedados em `web/public/models/` (tabela em `web/public/models/LICENSES.md`); nenhum áudio vai a serviço externo além do reconhecimento do navegador de hoje. Cada peça nova fica atrás de uma flag, desligada por padrão, até a fase ser aprovada.

| Fase | Entrega | Estado |
|---|---|---|
| 1 · Fundação | Linha de base, telemetria no `?debug=voz`, captura PCM 16 kHz em AudioWorklet sobre o único microfone, microfone aberto entre turnos (flag) | **0.4.14** |
| 2 · VAD, eco e barge-in | Silero VAD no aparelho, `echoCancellation: "all"`, barge-in em dois estágios estrito, CSP com WebAssembly | **0.4.16**, atrás de flags; calibração com os números reais |
| 3 · Fim de turno grátis | Smart Turn no navegador; teste de `recognition.start(track)` | **0.4.20**, atrás de flags |
| 4 · Voz do dono | CAM++ no aparelho, consentimento, "Apagar minha voz" | **0.4.23**, atrás de flag, só observando |
| 5 · Wake word acústica | Hey Buddy ou equivalente aberto, treino no PC | — |
| 6 · Opcionais | RNNoise; Whisper no Android | só se as métricas pedirem |

### Fase 1: fundação (0.4.14)

- **Flags** (Painel `?debug=voz` → "Flags da voz", guardadas por aparelho em `localStorage`, chave `void:voz-flags`; código em `src/web/voice-flags.ts`). Desde a calibração passiva (abaixo), as aprovadas vêm ligadas; `pcm`, `micAberto`, `metricas`, `vozDoDono` e `wakeAcustico` seguem desligadas:
  - **Captura PCM 16 kHz (AudioWorklet)** (`pcm`): `web/public/worklets/pcm-tap.js` roda na thread de áudio, sobre o mesmo nó de origem do medidor de volume (nunca um segundo `getUserMedia`). Filtra (passa-baixa de 4ª ordem em 6,4 kHz), reamostra para 16 kHz e entrega quadros de 512 amostras (32 ms, o quadro do Silero VAD v5) com o RMS. `web/app/pcm-tap.ts` guarda os últimos 2 s (pre-roll) para as próximas fases. Nada é gravado nem enviado. Uma falha (navegador sem AudioWorklet) vira o evento `pcm.erro` e não muda mais nada.
  - **Microfone aberto entre turnos** (`micAberto`): enquanto o VOID trabalha, a captura fica aberta só com o medidor de volume, sem reconhecimento (antes ela fechava e reabria a cada turno). Serve para medir o corte prematuro: fala logo depois do envio. Enquanto o VOID fala sem barge-in, continua fechando como antes.
  - **Guardar as métricas neste aparelho** (`metricas`): os totais (só contagens e milissegundos, nunca texto ou áudio) ficam em `localStorage` (`void:voz-metricas`), mesmo com o painel fechado, para juntar uma semana de números. "Zerar" apaga.
- **Telemetria** (`src/web/voice-metrics.ts`, só números): o painel mostra, para a página ou para o aparelho:
  - **Cortes prematuros:** mensagens em que a pessoa voltou a falar até 2 s depois do envio (evento `fala.inicio` com `desdeEnvioMs`). Só existe com "Microfone aberto entre turnos".
  - **Barge-in falso:** `barge.provisorio` (a voz abaixou), `barge.confirmado` (parou por palavras reais) e `barge.desfeito` (com o motivo: eco, sem palavras, ruído, wake, fim da fala). Falso = desfeito ÷ provisório.
  - **Primeiro som da resposta:** do envio ao primeiro som (`tts.audio`), p50 e p95.
  - **Piso de ruído:** a cada 5 s, o piso que o `NoiseGate` aprendeu, o limiar, o RMS médio e o pico (`ruido`), separado enquanto o VOID fala (o eco sobe o piso), e o RMS da captura PCM quando ligada.
  - **Fim da frase:** o que encerrou cada frase (pausa por formato completo/neutro/incompleto, ou o teto de 45 s), a fala e o silêncio final (`turno.fim` ganhou `forma` e `pausaMs`).
  - `mic.aberto` registra o que o navegador concedeu: `eco` (`echoCancellation`), `ruido`, `agc` e a taxa.
- **Fixtures WAV** (`tests/fixtures/voice/`, geradas por `scripts/voice-fixtures.ts`, determinísticas): fala sintética (trem de pulsos por formantes de vogais, em sílabas), silêncio, ventilador, TV, eco da própria voz, hesitação "é... tipo..." e ventilador seguido de fala. Nenhuma voz de pessoa: o repositório vai ficar público. Servem ao medidor de volume e à captura PCM; o VAD neural da Fase 2 precisa de fala real e terá fixtures próprias de domínio público.
- **CSP:** a captura PCM carrega com a política atual (`'strict-dynamic'` deixa um script confiável iniciar worklets e workers, inclusive de `blob:`). O que ela recusava era **WebAssembly**, liberado na 0.4.16 (Fase 2, abaixo).

### Fase 2: VAD, eco e barge-in (0.4.16)

Três flags novas no mesmo painel, ligadas por padrão desde a calibração passiva.

- **VAD neural Silero** (`vad`): o Silero VAD v6 (16 kHz, opset 15, MIT, 1,25 MB em `web/public/models/`) roda no aparelho com o onnxruntime-web (WebAssembly, uma thread, sem worker) sobre os quadros da captura PCM, que a flag liga sozinha. O modelo carrega uma vez por página (`web/app/vad.ts`); a máquina de estados (`src/web/voice-vad.ts`) segue o algoritmo documentado do vad-web com os limiares do plano: entra em fala com probabilidade ≥ 0,55, sai depois de 700 ms abaixo de 0,40, e menos de 300 ms de fala é um disparo falso. Com a flag:
  - fala precisa da probabilidade **e** do volume acima do piso do `NoiseGate` (0,55 para começar, 0,40 para continuar: uma sílaba fraca no meio da frase conta);
  - sobre a voz do VOID, o primeiro estágio (abaixar a voz) dispara com 80 ms de fala do modelo, não com 280 ms de volume; um disparo falso (tosse, porta, < 300 ms) devolve o volume na hora (`barge.desfeito` motivo `vad: curta`); o segundo estágio (parar) exige que a fala tenha passado de 300 ms, além das palavras;
  - se o modelo não carregar, o evento `vad.erro` registra e o volume decide sozinho, como antes.
  - Não usamos o pacote `@ricky0123/vad-web`: ele abre a própria cadeia de áudio, e o `PcmTap` já entrega o quadro de 512 amostras a 16 kHz que o Silero pede. Um só `getUserMedia`, conferido em navegador real.
- **Barge-in estrito** (`bargeEstrito`): para interromper, duas palavras que não sejam concordância ("tá", "ok", "sim", "uhum", "certo", "beleza"… lista em `src/web/voice-listening.ts`) e que não repitam o que o VOID diz; o piso de ruído fica congelado enquanto o VOID fala (o eco não sobe o limiar); sobre a voz do sistema (`speechSynthesis`, que não abaixa no meio da frase) a voz não interrompe, só o toque. A voz da ElevenLabs continua interrompível.
- **Cancelar eco de todo o áudio** (`ecoTotal`): pede `echoCancellation: { ideal: "all" }` (Chrome 141+): o navegador tira do microfone tudo o que o sistema toca, não só chamadas. Como `ideal`, nunca falha; um navegador antigo lê como `true`. O `mic.aberto` mostra o que foi concedido (`eco=all` ou `eco=true`).
- **Telemetria nova:** `vad.carregado` (tempo de carga, uma vez por página), `vad.erro`, `vad.fim` (cada trecho de fala: real ou curto demais, com a duração) e `vadMs` (ms por quadro, mediana da janela de 5 s) na linha do piso. O painel ganhou a linha "VAD neural".
- **CSP** (detalhes e impacto em [deploy.md](deploy.md#política-de-conteúdo-csp)): `'wasm-unsafe-eval'` no `script-src` e `worker-src 'self' blob:`.
- **Números nas fixtures** (Silero real em Node, `tests/voice-vad.test.ts`): silêncio p95 0,013, ventilador p95 0,045 (máx. 0,12, nunca fala), fala sintética p95 0,998. A fala sintética das fixtures basta para o Silero, então não precisamos de gravações de terceiros. TV e eco **são** fala para o VAD: quem os separa é o cancelamento de eco e, na Fase 4, a voz do dono. Em Edge, num PC: carga em ~1,4 s, ~1,4 ms por quadro de 32 ms (~4% de uma thread).
- **Calibração:** 0,55/0,40/300 ms/700 ms são o ponto de partida; a calibração passiva só os torna mais exigentes. Android segue no modo turno: sem captura própria, sem VAD.

### Fase 3: fim de turno grátis (0.4.20)

Duas flags novas, ligadas por padrão desde a calibração passiva:

- **Fim de frase pelo modelo Smart Turn** (`fimDeTurno`): o Smart Turn v3.2 (pipecat-ai, BSD-2-Clause, int8, 8,7 MB em `web/public/models/`) ouve **o som** da fala, não o texto, e diz se a pessoa terminou ou só parou para pensar. Roda no aparelho, num worker (`web/app/turn.worker.ts`), com o mesmo onnxruntime-web da Fase 2, sobre os últimos 8 s da captura PCM (a flag liga a captura sozinha). A regra do adendo (`src/web/turn-decision.ts`):
  - só enquanto o VOID está acordado (a frase seria enviada); dormindo, esperando "void", vale a regra da pausa, e o modelo não roda nas pausas da TV;
  - 250 ms depois da última fala o modelo é consultado com o áudio da frase (desde meio segundo antes do início, até 8 s);
  - "terminou" (probabilidade ≥ 0,5) fecha a frase na hora; "continua" segura a frase, e se a pessoa volta a falar a resposta antiga é descartada e o modelo é consultado de novo na próxima pausa;
  - 3 s de silêncio fecham a frase de qualquer jeito; o teto de 45 s continua;
  - se o modelo não carregar ou falhar, `turno.erro` registra e volta a regra da pausa.
  - A entrada do modelo é o espectrograma log-mel do Whisper (80 × 800), portado para TypeScript (`src/web/voice-turn.ts`, FFT de 400 pontos em base mista) e conferido contra o `WhisperFeatureExtractor` do transformers, que a inferência oficial usa: diferença máxima 1e-5 (`scripts/whisper-features-reference.py` gera a referência).
- **Reconhecimento do navegador na trilha do VOID** (`trilhaUnica`): o pacote local já recebia a trilha do VOID (`start(track)`); o serviço do navegador recebia `start()` e abria o microfone padrão por conta própria. Com a flag, o serviço também recebe a trilha (um microfone só, com o cancelamento de eco que o VOID pediu). Um navegador que recusa (`TypeError`) cai no `start()` antigo, `rec.trilha usada=false` registra, e a página não pergunta de novo.
- **Telemetria:** `turno.modelo` (carga), `turno.avaliado` (probabilidade, ms, silêncio e duração do áudio de cada consulta), `turno.erro`, `rec.trilha`, e `turno.fim` com `por=modelo` ou `por=silencio` e a probabilidade. Linha "Smart Turn" no painel.
- **Números** (300 amostras em português do conjunto de teste oficial, CC-BY-4.0, todas de voz sintética, que é o que ele tem em português; medido com o código do VOID, `scripts/eval-turn.ts`):

  | Limiar | Acerto | "Terminou" cedo demais | "Continua" quando acabou |
  |---|---|---|---|
  | 0,5 (padrão) | 95,0% | 5,1% | 4,9% |
  | 0,7 | 93,7% | 4,4% | 8,5% |

  O benchmark oficial em português dá 94,5%. Tempo por consulta: ~360 ms em Node com a máquina livre; ~760 ms no Edge com a máquina carregada, no worker (a página não trava). Carga: ~2,4 s, uma vez por página. Na prática a frase fecha ~0,6–1 s depois da fala quando o modelo diz "terminou", contra 1,3–2 s da regra da pausa (250 ms de espera mais o tempo da consulta). Uma hesitação "é... tipo..." só fecha a frase se o modelo ouvir "terminou" nela.
- **Download:** o Silero (1,25 MB), o Smart Turn (8,7 MB) e o onnxruntime (~15 MB de WebAssembly) só vêm quando a flag que os usa abre o microfone; com as flags desligadas, nada (teste de navegador). Ficam em cache: os `.onnx` 30 dias (um modelo novo entra com outro nome de arquivo), o onnxruntime um dia.
- **Calibração:** a passiva sobe o limiar 0,5 até 0,65 numa sala barulhenta; os 3 s do teto não mudam. Android segue no modo turno, sem captura própria.

### Calibração passiva e padrões ligados

VAD neural, eco `all`, barge-in estrito, Smart Turn, trilha do VOID e calibração passiva vêm **ligados por padrão** na web e nos apps, que abrem a mesma página. Os interruptores ficam em Configurações › Voz › **Ajustes da escuta** e no `?debug=voz`; um segue o outro.

- **Quem já usava o painel:** a versão antiga gravava todas as flags, inclusive as que ninguém tocou. Um "desligado" antigo é ignorado uma vez; um "ligado" antigo vale. O que for desligado daqui em diante fica desligado (`v: 2` em `void:voz-flags`).
- **Se algo falhar, volta ao comportamento antigo sozinho:**

  | Falha | O que acontece |
  |---|---|
  | O Silero não carrega, quebra no meio ou passa 2 s sem responder | `vad.erro`; o volume decide sozinho até a próxima captura |
  | O Smart Turn não carrega ou falha | `turno.erro`; regra da pausa pelo resto da página |
  | O Smart Turn não responde antes do teto de 3 s, em duas frases seguidas | idem, motivo `sem resposta` |
  | O navegador recusa a trilha, ou dá erro sem ter reconhecido nada nela | `rec.trilha usada=false`; o serviço volta ao próprio microfone |
  | Duas frases com som e nenhuma palavra pela trilha | idem, motivo `sem texto` |

- **A trilha vai em 16 kHz.** Medido neste PC em 24/12/2026, com fala sintética passada direto ao `start(track)`, sem microfone:

  | Trilha | Edge | Chrome |
  |---|---|---|
  | 48 kHz (a do microfone) | vazio, 2 de 2 | vazio, 2 de 2 |
  | 16 kHz | frase certa, 3 de 3 | frase certa, 2 de 2 |

  O navegador aceita a trilha de 48 kHz e não devolve texto nem erro. `MicSession.speechTrack` cria a de 16 kHz com um segundo `AudioContext` sobre o mesmo microfone. Celulares não usam: nenhum reconhecedor deles aceita trilha.
- **Calibração passiva** (`calibracao`, `src/web/voice-calibration.ts`), sem pedir nada:
  - ao abrir o microfone, **Calibrando** aparece ao lado do estado (some na tela limpa) até juntar 2 s sem fala; daí sai o ruído do ambiente. Com uma TV sempre ligada, o aviso some em 20 s e os padrões valem até haver silêncio;
  - nas três primeiras frases **enviadas** ao VOID, mede as sílabas mais fracas da sua voz. Fala que não vira mensagem (TV, conversa) não conta. Uma frase da TV que o VOID aceite como sua conta: só o filtro da voz do dono separa isso;
  - se o ruído muda 1,8 vez ou mais e assim fica por 3 s, mede de novo, e também as próximas frases;
  - nada é medido enquanto o VOID fala.
- **Limites:** nenhum limiar fica abaixo do padrão aprovado, só acima.

  | Ajuste | Padrão | Máximo |
  |---|---|---|
  | VAD, começar a fala | 0,55 | 0,70 |
  | VAD, continuar | 0,40 | 0,55 |
  | Energia mínima | piso do `NoiseGate` | 35% das suas sílabas fracas, até 0,02 |
  | Smart Turn, limiar | 0,5 | 0,65 |
  | Smart Turn, espera | 250 ms | 400 ms |

- **O que fica no aparelho:** o último registro, só números e a hora (`void:voz-calibracao`). Nada de áudio. A calibração não tem acesso à impressão de voz e nunca a cria nem altera.
- **Painel:** o bloco **Calibração** mostra cada uma (quando, por quê, ruído, voz, limiares) e entra no "Copiar tudo". Evento `calibracao`.
- **Nos WAVs de teste, com o Silero real:** o silêncio mantém os padrões; o ventilador ligado depois recalibra em até 7 s e nunca vira fala; a TV a 35% do volume cai de 35 para 26 quadros aceitos. **Uma TV tão alta quanto você continua sendo fala.**
- **Celular (web e app do Android):** os padrões e os interruptores são os mesmos, mas não têm efeito. O reconhecedor precisa do microfone só para ele, e o VOID não recebe o som. Depende da captura nativa (Fase C do Android).

### Fase 4: voz do dono, só observando (0.4.23)

Uma flag nova, desligada por padrão: **Voz do dono: cadastro e nota de cada frase, sem bloquear** (`vozDoDono`). Texto da
tela, frases e plano aprovados em [voice-owner-consent.md](voice-owner-consent.md).

- **Consentimento antes de tudo.** Desde a 0.4.57 a seção "Voz do dono" está sempre em Configurações › Voz (e no
  `?debug=voz`), com a flag desligada; ela liga quando uma voz é cadastrada ou recebida. Nada é baixado nem gravado antes de **Concordo e quero cadastrar** (teste de navegador confere).
- **Cadastro guiado de 8 frases** (`web/app/owner-voice.tsx`, lógica em `src/web/owner-enrolment.ts`). São seis de perto,
  uma delas mais baixinho ("como se fosse tarde da noite"), e duas de onde você costuma falar. Entre elas, comandos
  seus: "abre o YouTube no celular", "toca Djavan no Spotify".
  - A escuta do VOID para durante o cadastro, que abre o microfone com as mesmas restrições de eco e ruído da escuta.
  - Cada gravação termina 1 s depois da fala. Precisa de fala suficiente, nível bom e nenhum estouro; senão, o VOID
    diz o motivo e pede de novo.
  - No fim, cada impressão é comparada com a média das outras. Uma frase que destoa (cosseno < 0,35) é gravada de novo.
- **CAM++ no aparelho** (`src/web/voice-owner.ts` e `web/app/owner.worker.ts`):
  - zh/en "advanced" do 3D-Speaker, Apache-2.0, 28 MB, 192 números;
  - o fbank Kaldi foi portado para TypeScript e bate com o kaldi-native-fbank até 1e-3; a impressão no navegador bate
    com a do Python acima de 0,999 (`scripts/owner-reference.py` gera a referência);
  - roda num worker e só carrega com a flag ligada e uma voz cadastrada (ou no cadastro).
- **Só no aparelho** (`web/app/owner-store.ts`): IndexedDB `void-voice-owner`, cifrado com AES-GCM numa chave do
  WebCrypto que não pode ser exportada. Guarda a média, as 8 impressões, o nome do modelo e a data; nenhum áudio, nenhum
  texto. O áudio do cadastro vira impressão e é descartado. Se o modelo mudar, a impressão é apagada e o VOID pede um
  novo cadastro.
- **Apagar minha voz:** pede confirmação, apaga o banco e a chave, desliga a flag e confirma "Sua voz foi apagada deste
  aparelho".
- **Só observando.** Com voz cadastrada, cada frase recebe uma nota (cosseno com a média, 0 a 1). A nota vale da fala
  até o último trecho sonoro, sem o silêncio que fecha a frase, e aparece no `?debug=voz` (`dono.nota`). Nada é
  bloqueado, e a impressão da frase é descartada na hora. O filtro (ignorar quem não é o dono) vem depois, com o limiar
  escolhido a partir das suas notas.
- **Android:** no modo turno o VOID não recebe o áudio; o painel diz "indisponível neste aparelho".
- **Telemetria:** `dono.modelo`, `dono.nota` (nota, ms, duração, acordado ou não), `dono.cadastro`, `dono.apagado`,
  `dono.erro`, e a linha "Voz do dono" no painel (p10, p50 e p90 das notas, tempo por nota). Nunca a impressão.
- **Números:** em 20 falantes do Multilingual LibriSpeech em português (CC-BY-4.0, só para medir), o EER foi de 1,0% com
  1 s de fala e 0,5% com 2 s; detalhes em [voice-owner-consent.md](voice-owner-consent.md). No teste de navegador, a
  mesma voz do cadastro tirou 0,91–0,93. Tempo: ~550 ms por frase de 1–2 s no Node com a máquina carregada, no worker.

### Ignorar outras vozes (0.4.55, desligado por padrão)

Segundo interruptor da voz do dono (`filtroDono`; precisa de `vozDoDono` e do cadastro). Só acordado: dormindo, nada muda. Código em `src/web/owner-filter.ts`.

- **Trechos:** a fala é cortada a cada 2 s, ou em 0,7 s de silêncio, e o CAM++ compara cada trecho com a sua impressão (`dono.trecho`). Menos de 1 s de fala não é julgado: a sua própria voz dá nota baixa em pedaços curtos.
- **Notas:** 0,50 ou mais é você; abaixo de 0,40 é outra pessoa; entre os dois é dúvida, e nada é descartado. No teste do dono (26/12/2026): dono 0,66 a 0,83, outra pessoa 0,24; no de 24/12, dono 0,48 a 0,81 e TV 0,15 a 0,29.
- **Palavras:** o reconhecedor não dá a hora de cada palavra; vale a hora em que ela apareceu, com folga de 0,3 a 1,2 s. Uma palavra sai só quando toda a folga cai em trecho de outra pessoa (`dono.descartado`). Fala fraca demais para julgar, entre dois trechos de outra pessoa a até 4 s um do outro, também é dela (0.4.58).
- **Frase só de outros (0.4.58):** com dois ou mais trechos de outra pessoa e nenhum seu ou em dúvida, nada é enviado. Um "sim" seu, curto demais para julgar, dito no meio dela se perde.
- **Fim da frase:** a voz de outra pessoa não começa a sua frase nem a segura aberta. A mensagem espera no máximo 1,5 s pela última nota, e só quando ainda não há certeza.
- **Se falhar** (modelo, memória, demora): a mensagem vai inteira.
- **Limites:** duas vozes ao mesmo tempo ficam no mesmo trecho e não são separadas; perto da troca de voz podem sobrar uma ou duas palavras; outra pessoa ainda pode dizer "void" ou interromper a fala. Não é senha.

### Voz do dono entre os seus aparelhos (0.4.47)

Opcional e desligada até você concordar, na tela **Voz do dono**, com um consentimento próprio. O desenho e os limites estão no adendo de [research/voice-owner.md](research/voice-owner.md); o texto, em [voice-owner-consent.md](voice-owner-consent.md).

- **Ligar:** no aparelho com a voz cadastrada, **Usar em todos os meus aparelhos**. Depois **Adicionar aparelho** mostra um código de 16 letras e números, que vale 10 minutos e uma vez.
- **No aparelho novo:** entre na conta, abra **Configurações › Voz › Voz do dono**, toque em **Usar a voz da minha conta** e digite o código.
- **O servidor não lê nada.** O aparelho cifra a média da impressão com AES-GCM antes de enviar, e o código só existe nas duas telas (`src/web/owner-sync.ts`). O banco guarda o pacote, a versão do modelo, os aparelhos e a data do consentimento (`src/web/owner-vault.ts`, tabelas `voice_print*`). As rotas `/api/voice-print` exigem a sessão.
- **Apagar minha voz** apaga aqui e no servidor na hora. Cada outro aparelho apaga ao abrir o VOID com internet, mesmo com a flag desligada, e a tela lista quem ainda não confirmou. Sem internet, o pedido fica guardado e é repetido.
- **Parar de sincronizar** apaga só o pacote do servidor.
- **Outro modelo:** o pacote leva o modelo, a versão do processamento e o SHA-256 do arquivo. Se diferir, o aparelho não usa a impressão.
- **Telemetria:** evento `dono.sync`. Nunca o código, a chave ou os números.

### Fase 5: wake word "void" acústica, só observando (0.4.29)

Uma flag nova, desligada por padrão: **Wake word acústica “void”, só observando** (`wakeAcustico`). Ela **nunca acorda o
VOID**: quem decide continua sendo a palavra "void" no texto do reconhecimento do navegador. As três trancas (só acordar
com o som e o texto juntos, com a voz do dono, e no lugar do texto) ficam para depois da aprovação, com os números.

- **Detector:** o Hey Buddy (Apache-2.0), em três modelos ONNX no aparelho: espectrograma mel, o "speech embedding" do
  Google (96 números a cada 80 ms) e uma "cabeça" pequena que olha 1,44 s (16 × 96) e dá a chance de ter sido "void".
  O código é `src/web/voice-wake.ts`, e o worker, `web/app/wake.worker.ts`. A conta no navegador bate com a do Python do
  Hey Buddy até 1e-3 (`scripts/wakeword-reference.py` gera a referência, `tests/voice-wake.test.ts` confere).
- **A cabeça "void" ainda não existe:** sai do treino no Colab (abaixo) como `web/public/models/void-wakeword.onnx`. Até lá,
  com a flag ligada, o `?debug=voz` mostra `wake.erro … ainda não foi treinado` e a escuta segue como antes. Os testes usam a
  cabeça pública "hey buddy" no lugar dela.
- **Só em volta da fala:** um passo (a cada 120 ms) custa ~165 ms no Node com a máquina carregada, mais que o próprio
  intervalo. Por isso o detector só roda durante uma frase (o VAD ou o nível dizem quando), a partir do 1,44 s antes
  dela, um passo de cada vez no worker. A nota sai um pouco depois do fim da frase, o que só observando não atrapalha.
- **Telemetria:** `wake.modelo`, `wake.erro` e `wake.acustico` por frase (pico, passos, ms por passo, se estava dormindo
  e se o texto acordou). A linha "Wake acústica" do painel conta as frases dormindo, o pico p50/p90 e como o som e o texto
  concordam: "os dois acordariam", "só o som" (alarme falso ou o texto errou) e "só o texto". Limite de disparo
  observado: 0,5.
- **Download:** ~3,5 MB (mel 1,1 MB, embedding 1,3 MB, cabeça ~1 MB) mais o onnxruntime, só com a flag ligada, e 30 dias
  em cache. Com as flags desligadas nada é baixado (teste de navegador).

#### Treinar o "void" no Colab grátis (sem nenhuma gravação sua)

[`scripts/wakeword/void_wakeword_colab.ipynb`](../scripts/wakeword/void_wakeword_colab.ipynb) treina **dois modelos** com
as mesmas falas:

| Arquivo | Para quem | Como |
|---|---|---|
| `void.onnx` | navegador | Hey Buddy, [`treinar_void.py`](../scripts/wakeword/treinar_void.py) |
| `void.tflite` + `void.json` | celular (Android) e reator (ESP32-S3) | microWakeWord, [`treinar_micro.py`](../scripts/wakeword/treinar_micro.py): int8, em fluxo |

Os dois scripts vão dentro do notebook (`montar_notebook.py` o gera, e um teste confere que estão iguais).

1. Abra o notebook no GitHub e clique em **Open in Colab** (ou, no Colab, Arquivo › Abrir notebook › GitHub, e cole o
   endereço do arquivo).
2. **Ambiente de execução › Alterar o tipo de ambiente de execução › GPU T4**, Salvar.
3. **Ambiente de execução › Executar tudo**; autorize o Google Drive.
4. Espere. A estimativa, **ainda não medida no Colab**, é de 3 a 5 h. Se a sessão cair, **Executar tudo** de novo: o
   modelo que já terminou é pulado e as falas são reaproveitadas do Drive.
5. O navegador baixa `void.onnx`, `void.tflite`, `void.json`, `void-micro.zip` e os dois relatórios; mande os seis. O
   `.zip` traz o contrato do front-end (`contrato.json`) e WAVs sintéticos com os quadros, a entrada int8, a saída e a
   média esperados em cada passo, para conferir o porte no Android e no reator.

O que entra nos dois treinos:
- **Positivas em português:** "void", "vóide", "ei, void"… nas três vozes pt-BR do Piper com dados CC0 (cadu, faber,
  jeff), com variação de velocidade e entonação, ruído, música e eco de sala.
- **Negativas em português:** "vou", "voz", "boi", "evita", "void-se", "o vídeo", "avoid", "boy" e comandos comuns sem "void".
- **O mesmo teste:** 10% das falas ficam fora dos dois treinos e medem os dois modelos.

O que muda de um para o outro:
- **Só no do navegador:** falas em inglês da voz do próprio Hey Buddy e os embeddings prontos dele (conjunto "medium",
  21,7 GB, feito de áudio público). Não servem ao microWakeWord, que ouve outra coisa: 40 faixas do micro_frontend.
- **Só no do celular e do reator:** as positivas têm de **terminar** em "void", porque ele dispara no fim da palavra; "void,
  abre o YouTube" fica de fora. Os negativos longos são as negativas pt-BR com pausas por cima de ruído e música, e medem
  os falsos disparos por hora. O corte do manifesto (`probability_cutoff`) sai dessa medição.

**Limites:** são só três vozes, então os modelos podem ouvir pior vozes muito diferentes. O do celular e do reator tem um a
mais: os negativos prontos do microWakeWord, com muitas horas de conversa de verdade, são **CC-BY-NC** e não entram. Sem
eles, espere mais falsos disparos com TV e conversa do que o relatório mostra. O reator ainda precisa do teste na placa e,
se for o caso, das gravações do plano dele (`hardware/reator/wakeword/`), que ficam fora do Colab.

## Máquina de estados da voz (`src/web/voice-state.ts`, 0.3.2)

Antes a tela tinha dois visuais para três situações e os misturava: com o microfone aberto esperando "void", o núcleo mostrava o anel de escuta, as partículas reagiam e a frase sem "void" era descartada sem aviso. Agora um módulo puro (sem DOM, o tempo vem em cada evento, testado com relógio falso em `tests/voice-state.test.ts`) decide o estado. A animação das partículas e o texto de status vêm **só** dele, nunca de "microfone aberto". O `VoiceInput` alimenta a máquina com eventos e segue o que ela decide.

| Estado | Microfone | Visual | Status |
|---|---|---|---|
| **DESLIGADO** | fechado | núcleo pequeno, apagado e quase parado (`off`), diferente do sono | "Microfone desligado" (celular: "Toque para falar") |
| **DORMINDO** | aberto, procurando "void" (só no computador) | poeira (`sleep`), com reação bem sutil ao volume | "Escuta local · diga “VOID”" |
| **ACORDADO** | aberto, tudo é enviado | anel (`listen`) | "Escutando · fale agora" e "Ouvindo · m:ss" |
| **PENSANDO** | fechado | `think` / `research` | "Pensando…" |
| **FALANDO** | fechado ou vigiando o barge-in | `speak` | "Falando" |

| De | Evento | Para | Observação |
|---|---|---|---|
| DESLIGADO | clique no microfone | ACORDADO | o clique vale como a palavra de ativação; janela de 5 min |
| DESLIGADO | escuta abre sozinha (permissão já concedida, computador) | DORMINDO | é como o site abre quando a permissão já foi dada |
| DESLIGADO | mensagem digitada | PENSANDO | no fim, volta a DESLIGADO |
| DORMINDO | frase com "void" | ACORDADO | a frase é enviada, sem a palavra |
| DORMINDO | clique no microfone | ACORDADO | o mesmo microfone aberto; nada é reaberto |
| DORMINDO | frase sem "void" | DORMINDO | nada é enviado e aparece o aviso "Dormindo — diga “void” ou clique no microfone"; nunca um descarte silencioso |
| DORMINDO | mensagem digitada | PENSANDO | no fim, volta a DORMINDO: digitar não manda o som da sala |
| ACORDADO | frase | ACORDADO → PENSANDO | enviada sem precisar de "void" (um "void" no começo sai); a janela renova |
| PENSANDO / FALANDO | fim da resposta | ACORDADO | janela renovada; enquanto pensa ou fala, a contagem fica parada |
| ACORDADO | fim da janela (fora do meio de uma frase) | DORMINDO | o microfone continua aberto procurando "void" |
| ACORDADO | "dorme", "pode dormir" e parecidos, como frase inteira (`src/web/voice-sleep.ts`) | DORMINDO | na hora, sem ir ao modelo |
| qualquer | despedida ou pedido maior (`ui_voiceSleep`) | DORMINDO | depois da despedida falada; falar por cima dela cancela |
| qualquer | usuário desliga o microfone, ou erro irrecuperável | DESLIGADO | só o usuário desliga o microfone |
| qualquer | aba oculta ou Configurações abertas | DESLIGADO (pausa) | a janela sobrevive a uma pausa de até 2 min; ao voltar, retoma ACORDADO ou DORMINDO |

**Celular** (perfil toque, sem escuta contínua): não existe DORMINDO escutando. O toque leva direto a ACORDADO; o fim da janela ou "pode dormir" vai para DESLIGADO com "Toque para falar".

**Ao abrir o site:** se a escuta abre sozinha (computador, mãos livres, permissão do microfone já concedida numa visita anterior), começa em **DORMINDO**. Em qualquer outro caso (primeira visita, permissão a pedir ou negada, celular), começa em **DESLIGADO**.

**Botão do microfone:** DESLIGADO → "Clique para falar" (ACORDADO); DORMINDO → "Clique para falar" (ACORDADO) e "Desligar microfone"; ACORDADO → "Desligar microfone". No Focus do computador o botão fica sob a legenda; no Workspace, na barra de mensagem.

**Sons:** sair de DORMINDO ou DESLIGADO toca o som de acordar; voltar a um deles, o de dormir.

**`?debug=voz`** mostra o estado atual ("Estado da voz · DORMINDO") e as últimas transições com o motivo (evento `estado`: `de`, `para`, `motivo`).

## Escuta (`web/app/voice-input.ts`, `src/web/voice-listening.ts`)

### Motor de reconhecimento e celular (Fase 0, hotfix)

- **Causa do microfone travado:** o serviço do navegador era opt-in. Sem o pacote local pt-BR (todo celular, e Chrome de computador sem o pacote), `engine` ficava `null` e o microfone nunca abria. Agora o **serviço do navegador é o padrão** quando o local não está disponível (`configureFallback` começa ligado; só `void:voice-browser-recognition=off` o desliga). Aviso discreto "O áudio é reconhecido pelo serviço do navegador" com botão **Desligar**; a mesma opção está em Painel de controle → Voz.
- **Toque inicial (no celular, substituído pelo modo turno abaixo):** `getUserMedia`, `AudioContext.resume()` e o primeiro `play()` acontecem dentro do toque. No celular o botão é **Tocar para falar**; depois de recarregar a página, um celular que já concedeu o microfone **não** abre sozinho (o áudio não destrava sem toque): pede o toque. `webkitAudioContext` serve iPhones antigos.
- **Consulta do pacote** que nunca responde: depois de 4 s vira "indisponível" e o motor do navegador assume.
- **Diagnóstico de voz** (Painel de controle → Avançado → Diagnóstico da escuta): contexto seguro, permissão do microfone, Permissions-Policy efetiva (microfone e `on-device-speech-recognition`), motor e estado do pacote, último erro (nome e código), navegador detectado e, se for um navegador embutido (WhatsApp, Instagram, Facebook, TikTok…), a instrução de abrir no Chrome/Safari (`src/web/voice-diagnostics.ts`).
- **Cabeçalhos:** `Permissions-Policy: microphone=(self), on-device-speech-recognition=(self), …`; a CSP não precisa mudar (o reconhecimento do navegador não passa pelo `connect-src`).
- **Confirmado em aparelho real (Android 10, Chrome 158):** com `getUserMedia` aberto, o reconhecedor fica mudo e não dá erro. Daí o modo turno.

### Modo turno no celular (Fase 1)

Vale quando o ponteiro principal é o dedo (`(pointer: coarse)`) **e** o motor é o serviço do navegador. O computador segue com a captura aberta, a palavra de ativação e a interrupção por voz. Código: `web/app/recognizer-turn.ts` (uma sessão do reconhecedor), `src/web/voice-turns.ts` (regras puras) e os métodos `startTurns`/`openTurn`/`finishTurn` de `VoiceInput`.

- **Um microfone, um dono.** O VOID não abre `getUserMedia` nem `AudioContext` para escutar. As partículas usam um nível **sintético**, movido pelos eventos do reconhecedor: mostra que o VOID ouve, não o volume real.
- **Um turno é um `start()`** com `continuous=false`; o próprio reconhecedor encerra quando a pessoa para. O turno seguinte abre 500 ms depois de um fim sem mensagem, ou 350 ms depois que o VOID termina de falar.
- **O toque é a palavra de ativação.** "Tocar para falar" abre a janela acordada (5 min por padrão), renovada a cada mensagem e resposta. Um "void" no começo da frase é retirado; só "void" não envia nada. "boi" e "voi" ficam, porque aqui são palavras comuns.
- **Só o resultado final vira mensagem,** e com confiança diferente de 0 (o Android marca parciais como finais com confiança 0). Os parciais aparecem na tela.
- **Três sessões seguidas sem texto final** desligam o microfone com aviso e "Tocar para tentar de novo". Com o reconhecedor do Android encerrando em cerca de 5 s de silêncio, isso dá **uns 15 s calado**, antes do fim da janela de 5 min.
- **Half-duplex:** o VOID não escuta enquanto trabalha ou fala. Um toque na tela (fora de botões, campos e janelas, sem arrastar) interrompe a fala e volta a escutar.
- **Janela encerrada ou despedida** desligam o microfone: no celular ninguém espera a palavra "void". Ao voltar de outro app em até 2 min, com a janela ainda aberta, a escuta continua sozinha.
- **Bipe:** o Android pode tocar um som a cada `start()`. A página não consegue ouvi-lo nem desligá-lo; o painel `?debug=voz` pergunta "Tocou um bipe quando o microfone abriu?" e grava o evento `bipe`.
- **Evento `toque`** no painel: todo pedido de início fica registrado, com `recusado=` quando o microfone não pôde abrir.
- **Testado pelo usuário no Android em 12/12/2026:** tocar, falar, ouvir, falar de novo sem tocar e interromper com toque.
- **Não testado em iPhone:** o perfil também vale lá.

### Sonda e perfil do aparelho (Fase 2)

`web/app/voice-probe.ts` lê o que o navegador oferece, sem pedir permissão, abrir o microfone nem usar a rede. `src/web/voice-profile.ts` (puro) transforma isso em um **perfil** e em uma **escada**: reconhecimento local → nuvem → serviço do navegador → segurar para falar → teclado. Cada degrau pulado diz o motivo. Nuvem (Fase 9) e segurar para falar (Fase 8) aparecem como "ainda não disponível".

- **Onde ver:** Painel de controle → Avançado, e no painel `?debug=voz` (entra no "Copiar tudo").
- **Só diagnóstico:** o microfone ainda escolhe o motor sozinho; a escada passa a mandar na Fase 6. Se o motor local falhar durante o uso, "Motor em uso" mostra o motor real, e a escada segue mostrando a escolha inicial.
- **Por capacidade, não por nome:** o user-agent só identifica navegadores embutidos (WhatsApp, Instagram…).
- Os eventos do traço agora são tipados (`TraceType`, em `src/web/voice-trace.ts`).

### Um só AudioContext (Fase 3)

- `web/app/audio-engine.ts`: `audioEngine` guarda o **único** `AudioContext` da página, usado pelo microfone, pelo medidor da resposta (`audio-level.ts`) e pelos toques do núcleo. `unlock()` cria ou retoma dentro do toque. O contexto fica aberto entre conversas; se não quiser iniciar, é descartado e o próximo toque cria outro. `LevelMeter` é o RMS, um para a entrada e um para a saída.
- `web/app/mic-session.ts`: `MicSession` é um microfone aberto (faixa, nível e eventos). Fechar a sessão para a faixa, e o indicador de microfone do navegador apaga.
- Sem mudança de comportamento. O teste A/B do painel mantém o próprio contexto de propósito: ele repete o arranjo antigo.

### Palavra de ativação

- **Modo** (`VOID_WAKE_MODE`, padrão `anywhere`):
  - **No começo** (os dois modos): o wake é a primeira palavra do que foi dito, ou a primeira depois de um **cumprimento no início** ("ei", "oi", "olá", "fala", "e aí", "ok", "hey", "alô", "opa"). O wake (e o cumprimento) sai e **o resto é o comando**: "ei vóide, abre o uso" envia "abre o uso"; "void" sozinho só acorda.
  - **No meio** (só `anywhere`): uma forma **forte** em qualquer posição acorda e **a frase inteira é enviada, com "void"**: "você poderia me ajudar num projeto void" vai exatamente assim.
  - `VOID_WAKE_MODE=start` volta à regra antiga: no meio da frase nunca acorda.
- **Forma forte** (acorda em qualquer posição no modo `anywhere`): só `void`. **Formas fracas** (só no começo ou depois de cumprimento, nos dois modos): as grafias faladas `voide, vóide, vói` e as confusões `voy, voyd, boid, boide, boi`. "vou" e "vô" nunca acordam. Testes de falso positivo: "vou lá", "o lava", "vou lavar a louça", "voltei", "vou", "me explica o vóide".
- **Dicas de frases:** onde o Chrome oferece `SpeechRecognition.phrases` ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition/phrases); escala de 0 a 10, padrão 1), "Void" vai com reforço **6** e os outros nomes com 3. Sem suporte, nada muda. O painel `?debug=voz` mostra "Dica de frases" (aplicadas, sem suporte ou recusadas) e as últimas frases ouvidas sem "void" (evento `wake.recusado`, com o texto).
- Antes desta versão, `voide` e `vóide` acordavam também no meio da frase. "o boi do pasto" nunca acorda; "boi, que horas são" acorda.
- Sempre palavra inteira, sem diferenciar acento e maiúsculas: "avoid", "avoid isso", "devoide", "voidance" nunca acordam.
- Vale para resultado parcial (mostra "Escutando" mais cedo) e final (decide o envio), em qualquer das alternativas do reconhecedor. Dentro da janela acordada (inatividade), nada disso é exigido de novo.
- **Custo do modo `anywhere`:** no modo mãos livres, citar "void" numa conversa perto do microfone ("o void do TypeScript é estranho", "esse projeto void") **passa a enviar a frase** ao Void. Quem fala muito de `void` em código ou tem conversas ao fundo deve usar `VOID_WAKE_MODE=start`.
- O reconhecedor devolve até **3 alternativas** (`maxAlternatives = 3`). Esperando o wake, vale a primeira alternativa que tiver o wake; já acordado, vale a melhor alternativa.
- `VOID_WAKE_WORDS` (servidor) **substitui** a lista: separada por vírgula, até 32 entradas de até 32 caracteres; pode ter mais de uma palavra ("hey void"). Vazia ou inválida mantém o padrão. Entradas novas são fortes; as da lista de formas fracas acima continuam fracas.
- Risco conhecido: "boi" e "voi" são palavras comuns. Uma frase que **começa** com "boi" acorda o Void. Se isso incomodar, tire-os da lista com `VOID_WAKE_WORDS`.

### Vocabulário

- Onde o navegador oferece `SpeechRecognitionPhrase` (dicas de contexto do Web Speech API), o reconhecedor recebe `Void, workspace, Meiva, Florarte, Remix, Next.js, Tavily, ElevenLabs, OpenRouter, TypeScript` e os nomes dos painéis, com **boost 3** (escala 0 a 10, 1 é neutro). Sem o recurso, nada é enviado; se o motor responder `phrases-not-supported`, o Void segue sem dicas.
- Em todo caso, uma **correção pós-reconhecimento** é aplicada só ao texto enviado: "uor space" → "workspace", "next js" → "Next.js", "eleven labs" → "ElevenLabs", "tavili" → "Tavily"… A correção casa sequências inteiras de palavras; palavras comuns sozinhas ("space", "next", "flor") não mudam.
- `VOID_VOICE_CORRECTIONS` acrescenta ou substitui entradas: `ouvido=certo;outro ouvido=Outro Certo` (até 64).

### Fim da frase

- **Limiar adaptativo:** o Void mede o ruído da sala no primeiro 1,5 s de cada captura (percentil 30 do RMS) e usa `max(ruído × 2,5, ruído + 0,006)`, entre 0,006 e 0,08. Durante a medição, nunca é mais exigente que o antigo 0,015 (falar logo depois do clique funciona). Depois, quadros quietos seguem a sala rápido e quadros altos entram devagar: um ventilador ligado no meio é aprendido em segundos.
- **Pausa adaptativa:** "Pausa entre falas" nas Configurações agora é o **teto** (padrão 2 s, antes 1 s fixo).
  - Frase que termina em conector ("e", "mas", "então", "que", "tipo", "pra", "de", "com", artigos…): espera o teto.
  - Frase que parece completa (o reconhecedor fechou o trecho, ou termina em palavra de comando como "configurações", "uso", "obrigado"): 40 % do teto, no mínimo 0,45 s.
  - Outros casos: 65 % do teto, no mínimo 0,6 s.
- **Resultados interinos** (`interimResults = true`) só servem para mostrar o texto parcial, detectar a fala e o wake mais cedo. **Só o final é enviado.**
- **Final atrasado:** depois do `stop()`, espera 4 s se ainda há um parcial aberto (1,5 s se não há). Se o final não vier, o **último parcial é usado**; o último trecho não se perde.
- **Motor local com dificuldade:** três falas seguidas com som e sem transcrição (acordado, motor local) mostram "O reconhecimento local não entendeu as últimas falas…" com **Usar o serviço do navegador** / **Agora não**. O Void nunca troca sozinho. A escolha fica em "Motor de reconhecimento" nas Configurações.

### Barge-in (interromper o Void falando)

- Só no modo mãos livres. `VOID_BARGE_IN=on|off`, padrão **on**.
- Enquanto o Void fala, o microfone fica aberto com `echoCancellation`, `noiseSuppression` e `autoGainControl`. Com `bargeAberto` (ligada por padrão, 0.4.55), o reconhecimento também já roda, inclusive sobre a voz do sistema (0.4.58), que não pode ser abaixada no meio da frase: nada do que ele ouve é usado até o duck, e as palavras de antes do duck são do VOID e saem da mensagem. Sem a flag, só o detector de volume roda, até haver som.
- Janela de proteção: os primeiros **700 ms** depois que o áudio começa a sair são ignorados (cauda do alto-falante). Depois, há três estados:
  - **duck**: som acima de `max(limiar × 2, 0,025)` por **280 ms** seguidos não para nada. A voz cai para **0,3** do volume (o `<audio>` da ElevenLabs na hora; a voz do sistema a partir da próxima frase, porque o navegador não muda o volume de uma frase já tocando) e o reconhecimento começa sobre a mesma captura.
  - **commit**: sai um texto que passaria pelo envio normal (palavras reais, não só hesitação, não só a palavra de ativação) e que **não é eco**: comparado sem acento e sem caixa, por palavras, com a parte que o Void fala agora e a anterior; 60% ou mais das palavras ouvidas ali é eco. Aí a voz para ("interrompida", com **Reproduzir**) e o que foi dito vira a próxima mensagem, sem precisar de "Void".
  - **restore**: nada disso em `VOID_BARGE_CONFIRM_MS` (padrão **3.000 ms**): o volume volta e nada é enviado. Um som curto demais para o VAD ("para") tem 1,2 s para a palavra chegar.
  - **palavras de parada** (`bargeAberto`): "para", "pare", "espera", "espere", "chega", "silêncio" ou a palavra de ativação, sozinhas, param na hora e não são enviadas (`barge.parada`). Se o VOID está dizendo a mesma palavra, ou uma que comece com as mesmas quatro letras, é eco e não interrompe. Com a voz do sistema, que avisa cada palavra, só conta o que ela disse nos últimos segundos.
  - **a fala acaba com você no meio da frase:** o que você está dizendo continua valendo, e um "sim" já é resposta.
- `VOID_DEBUG_VOICE=1` mostra `[voz] barge: duck`, `barge: commit` e `barge: restore (sem palavras | ruído | wake | eco | fim da fala)`.
- Com `VOID_BARGE_IN=off`, o comportamento antigo volta: microfone fechado enquanto o Void fala.

### Janela acordada

- Depois de "Void", o Void fica acordado por **Inatividade** (Configurações, 5 a 30 min, padrão 5; um valor salvo menor volta a 5) e envia tudo o que for dito sem pedir a palavra de novo. Cada mensagem enviada renova a janela; enquanto o Void processa ou fala, ela fica parada.
- O indicador mostra **Ouvindo · m:ss**. Ao fim, volta a DORMINDO ("diga VOID") e nada é enviado sem a palavra; uma frase sem ela mostra o aviso de que o Void está dormindo.
- A janela não cai por reinício do reconhecedor, por falhas recuperáveis (início recusado, conexão do serviço do navegador, fins rápidos repetidos, início lento: até 3 novas tentativas, cada uma um pouco depois), por troca de motor local ↔ navegador, por reabrir o microfone, por barge-in nem por uma sessão nova criada por voz. Uma pausa do microfone (aba oculta, Configurações abertas) mantém a janela se durar até **2 minutos**.
- Encerram antes: o modelo chamar `ui_voiceSleep` (abaixo), desligar o microfone ou o modo mãos livres, a aba oculta por mais de 2 minutos e um erro irrecuperável (permissão negada, microfone perdido).
- `VOID_DEBUG_VOICE=1` mostra cada mudança: `[voz] acordado: sim, 5:00 (wake | clique no microfone | barge-in | …)`, `acordado: não (fim da janela | pode dormir | aba oculta por muito tempo | …)` e cada transição da máquina (`[voz] estado de=dormindo para=acordado motivo=…`).

### Encerrar a escuta pelo sentido

- O orquestrador tem a ferramenta `ui_voiceSleep` ("Encerra a escuta contínua: o VOID volta a esperar a palavra de ativação."), nos turnos de voz e de texto. Ele a chama quando o usuário claramente quer encerrar ("valeu void, boa noite", "pode descansar"), não quando "boa noite" ou "tchau" fazem parte de outro pedido. Desde a 0.4.35, a frase que só pede para dormir ("dorme", "pode dormir", "vai descansar") é resolvida pela página, porque o modelo às vezes conversava em vez de chamar a ferramenta. O resto continua sem lista de palavras.
- A despedida é falada até o fim; depois, a janela fecha e o Void volta a esperar "Void". O microfone continua aberto no modo mãos livres.
- A trava de honestidade corrige "encerrei a escuta", "desliguei o microfone", "vou descansar" e parecidos quando a ferramenta não rodou no turno ("A escuta continua ligada.").

### Depuração sem cabo: `?debug=voz` (Fase 0 da migração)

Em **Configurações › Avançado › Diagnóstico da escuta**, toque em **Abrir o diagnóstico da voz**: abre e fecha sem recarregar, na web e nos dois apps. Ou abra o VOID com `?debug=voz` no fim do endereço (`https://void-ai-roan.vercel.app/?debug=voz`). Um painel aparece por cima da página, nos dois modos, com:

- **Parciais em uma linha:** os `rec.resultado final=false` de uma frase dividem uma linha, com o último texto, `parciais` (quantos) e `duranteMs`. A hora da linha é a do primeiro. O final tem linha própria; frase sem ele é uma que ficou só com o parcial.
- **Eventos** em memória (os últimos 400; a tela mostra 80), do mais novo para o mais antigo: `mic.pedido`, `mic.aberto`, `mic.mudo`, `mic.fechado` (o `getUserMedia` do VOID); `rec.inicio`, `rec.onstart`, `rec.audiostart`, `rec.speechstart`, `rec.resultado` (com confiança), `rec.erro` (inclui `no-speech`), `rec.fim` (duração, resultados e o pico do microfone do VOID na mesma sessão), `rec.reinicio`, `rec.abortado`; `turno.fim` (por pausa ou teto), `turno.enviado`, `tts.audio` (tempo entre o envio e o primeiro som).
- **Contadores:** `mute` são sessões do reconhecedor que terminaram sem nenhum resultado, `muteInARow` as seguidas. `rec.fim` com `resultados=0` e `picoMic` alto é o sinal de microfone perdido: o VOID ouviu som e o reconhecedor, não.
- **Teste A/B** do relatório (`docs/research/voice-any-device.md`), sem console: **A** só o reconhecimento; **B** com o microfone do VOID aberto junto; **C** só o reconhecimento com `continuous=false`. A escuta do VOID fica desligada enquanto o teste roda.
- **Copiar tudo** põe o diagnóstico em texto na área de transferência (inclui o que foi reconhecido e o navegador).

Sem `?debug=voz` nada é guardado. Com ele, tudo fica na memória da página, some ao fechar e nada é enviado. A exceção, opcional, é a flag "Guardar as métricas neste aparelho" (Fase 1 da missão "ouvir só o dono"): só contagens e milissegundos, no `localStorage` deste aparelho. Com `VOID_DEBUG_VOICE=1` os mesmos eventos saem também no console (nível Verbose).

### Diagnóstico

- O indicador mostra o estado (aguardando wake, escutando, finalizando, "fale para interromper"), o motor e o texto parcial entre aspas.
- Painel de controle → Avançado → Diagnóstico da escuta: estado, motor em uso, se o barge-in está ligado, **última frase reconhecida**, último motivo de falha em português e o código técnico.
- `VOID_DEBUG_VOICE=1`: o **console do navegador** (nível debug) mostra, para cada resultado final, o texto bruto, as alternativas e "wake aceito"/"wake recusado", além de interrupções e parciais usados no lugar do final. Nada é gravado, nada é enviado, nada vai para o log do servidor. Sem a variável, nenhum texto reconhecido aparece no console.

## Fala

### Texto falado (`src/web/voice-text.ts`, `src/web/voice-lexicon.ts`)

`speakableText` prepara só o que vai para a voz; o texto na tela não muda. Além da limpeza de Markdown, links e código que já existia:

- versões: "v26.13.1" → "versão 26 ponto 13 ponto 1"; "1.000" e "12.500.000" são milhares (pt-BR) e viram "1000";
- horas: "24h" → "vinte e quatro horas", "14h30"/"14:30" → "catorze horas e trinta minutos";
- datas: "16/11/2026" → "16 de novembro de 2026", "01/03" → "primeiro de março" (só com dia e mês de dois dígitos ou com ano; "1/2" fica);
- dinheiro por extenso: "R$ 1.234,56" → "mil duzentos e trinta e quatro reais e cinquenta e seis centavos"; US$ e €; acima de um milhão fica em dígitos;
- porcentagem, decimais e unidades: "4,5%" → "4 vírgula 5 por cento"; kB, KB, MB, GB, TB, ms, km, kg, GHz, MHz, Mbps;
- siglas e termos técnicos pelo **dicionário de pronúncia** em `src/web/voice-lexicon.ts` (siglas só em maiúsculas, termos em qualquer caixa, sempre palavra inteira);
- emojis e símbolos que a voz lê mal somem; reticências, travessões espaçados, setas e parênteses viram pausas.

Para editar a pronúncia, mude `src/web/voice-lexicon.ts`, reinicie o servidor (ElevenLabs) e rode `npm run build:web` (voz do navegador).

### Respostas escritas para falar

No turno de voz (`source: "voice"`) e quando a leitura automática está ligada (o navegador envia `spoken: true` nos turnos de texto), o prompt pede frases curtas, uma ideia por frase, sem listas, tabelas, títulos, Markdown ou emojis, e números curtos por extenso. O marcador de silêncio (`<ignore/>`) continua só no turno de voz.

### ElevenLabs (`src/web/voice.ts`, rota `POST /api/sessions/:id/messages/:turn/voice`)

- **voice_settings** por requisição, validados; valor inválido desativa a ElevenLabs com uma mensagem que nomeia a variável (nunca o valor da chave):

  | Variável | Faixa | Padrão |
  | --- | --- | --- |
  | `ELEVENLABS_STABILITY` | 0 a 1 | 0,45 |
  | `ELEVENLABS_SIMILARITY_BOOST` | 0 a 1 | 0,75 |
  | `ELEVENLABS_STYLE` | 0 a 1 | 0 (style acima de 0 aumenta a latência) |
  | `ELEVENLABS_SPEAKER_BOOST` | true/false | true |
  | `ELEVENLABS_SPEED` | 0,7 a 1,2 | 1 |

- **Modelo:** `ELEVENLABS_MODEL_ID` entre `eleven_flash_v2_5` (padrão: começa mais rápido, um pouco menos natural), `eleven_multilingual_v2` (mais natural em pt-BR, mais lento; não recebe `language_code`) e `eleven_turbo_v2_5`.
- **Partes e stitching:** a resposta é falada em partes: a **primeira frase sozinha** (começa a tocar rápido) e o resto em partes de até 1.000 caracteres. Cada parte vai com `next_text` e, a partir da segunda, com `previous_request_ids` (ids devolvidos pela ElevenLabs no cabeçalho `request-id`, até 3) ou `previous_text` quando não há id. O cliente pede `{ part: n }`; a resposta traz `X-Voice-Part` e `X-Voice-Parts`. O texto sempre vem do servidor.
- **Streaming:** o servidor usa `/v1/text-to-speech/:voz/stream`, confere o primeiro bloco e repassa o áudio conforme chega. No navegador, `MediaSource` toca o MP3 enquanto baixa; sem `MediaSource` com `audio/mpeg`, espera o arquivo da parte.
- **Falar por frases durante a escrita — a regra:** num turno falado com streaming (modo LIVE), o Void emite a **primeira frase completa** (`active.speech` no snapshot) para ser falada enquanto o resto é escrito, **uma vez só** e só se:
  1. nenhuma ferramenta rodou ainda no turno e não é um pedido explícito de pesquisa (respostas com ferramenta e pesquisa costumam ser reescritas);
  2. a frase não afirma pesquisa, gravação/esquecimento na memória ou mudança na interface (o que a trava de honestidade poderia reescrever);
  3. a frase está completa (há texto depois dela), não é marcação, não é o marcador de silêncio, não termina em abreviação ("Sr.").

  Quando a resposta final chega, o navegador compara: se ela começa pela mesma frase, continua com o resto; se começa diferente (foi corrigida), **para e fala a final do começo**. Se o turno falhar ou virar ruído, para.
- **Cache:** áudio em memória por (voz, modelo, voice_settings, texto normalizado), LRU com `VOID_VOICE_CACHE_MB` (padrão 8; 0 desliga). Um acerto não faz requisição nem gasta cota. Falhas nunca entram no cache.

### Cotas e fallback

- Limites locais, mesmos padrões de antes: `VOID_VOICE_RESPONSE_CHARS` (2.000 por resposta, 100 a 5.000), `VOID_VOICE_DAILY_CHARS` (6.000 por dia), `VOID_VOICE_MINUTE_REQUESTS` (6 por minuto, 1 a 60). Fora da faixa, vale o padrão. Cada parte conta como uma requisição.
- Resposta acima do limite por resposta: em vez de falhar, fala um **resumo curto** (o RESUMO do pesquisador quando a resposta veio de uma pesquisa, senão as primeiras frases, até 600 caracteres) e "A resposta completa está na tela."
- Cota local ou da ElevenLabs esgotada: o primeiro aviso aparece uma vez ("… Usando voz local pt-BR."); depois a voz do navegador assume em silêncio. Se uma parte do meio falhar, a voz do navegador continua **de onde parou**, sem repetir.
- Voz do navegador: a mesma escolha de voz pt-BR por nome; agora fala **uma frase por vez** (frases longas são cortadas em vírgula ou espaço, até 280 caracteres) em vez de blocos fixos de 200.

### Quando a voz não toca

Uma resposta nunca fica muda sem explicação. Se não for falada, aparece ao lado do indicador de voz (e no Focus, abaixo do anel) uma mensagem curta com o motivo e o botão **Reproduzir**:

| Motivo mostrado | Quando |
| --- | --- |
| O navegador bloqueou a leitura automática. | o navegador recusou tocar sem um gesto (`NotAllowedError` do `<audio>`, `not-allowed` da voz do sistema). O Void sempre tenta antes; o primeiro clique ou tecla na página toca a resposta bloqueada |
| Voz desligada nas Configurações. | "Ativar voz" desmarcado |
| Volume da voz em zero. | volume no mínimo |
| Nenhuma voz local pt-BR disponível neste dispositivo. | voz do sistema sem voz pt-BR local (ou ElevenLabs falhou e não há voz local) |
| A resposta foi interrompida pelo toque na tela. | celular: toque na tela durante a fala |
| A resposta foi interrompida porque o microfone ouviu fala durante a leitura. | barge-in: palavras reais (não eco) por cima da resposta |
| Esta resposta não tem texto para ler em voz alta. | a resposta é só código, tabela ou links |

**Reproduzir** fala a resposta mesmo com "Ativar voz" desmarcado (foi um pedido explícito). Uma resposta falada depois limpa o aviso; **Parar** não gera aviso.

Com `VOID_DEBUG_VOICE=1`, cada decisão vira uma linha no console do navegador: `[voz] falar: sim|não, provedor: elevenlabs|local, motivo: … (resposta | primeira frase antecipada)`. Nada é enviado ao servidor.

### Qual voz falou

Ao lado do indicador (e no Focus, abaixo do anel) fica a última voz que falou: **Voz: ElevenLabs** ou **Voz: Sistema · motivo**. O motivo aparece quando a ElevenLabs era a escolha e não falou (cota, limite local, erro do provedor, ElevenLabs desligada no servidor); com a voz do sistema escolhida nas Configurações, não há motivo. Depois do primeiro aviso de cota, o fallback não repete o aviso, mas o motivo continua visível aqui.

No servidor, `VOID_DEBUG_VOICE=1` escreve no terminal uma linha por pedido de voz: `VOID [voz] turno=<8 primeiros caracteres do id> parte=<n> [antecipada] http=<status> [erro=<código>] cache=hit|miss 1º byte=<ms> ms`. Nunca o texto falado, nunca a chave.

Um pedido de voz novo substitui o que ainda está em andamento (a ElevenLabs aceita um de cada vez) em vez de ser recusado como `voice_usage_limit`.

### Painel de voz

Painel de controle → Voz (Saída): ativar voz, provedor (ElevenLabs ou voz do sistema), voz do sistema, volume, velocidade (com o valor) e **Ouvir exemplo**, que fala uma frase fixa com a voz e a velocidade escolhidas (na ElevenLabs, `POST /api/voice/sample`, que o cache torna gratuito a partir da segunda vez).

## Variáveis

| Variável | Onde | Padrão | Efeito |
| --- | --- | --- | --- |
| `VOID_WAKE_WORDS` | servidor → navegador | lista padrão | palavras de ativação, separadas por vírgula |
| `VOID_WAKE_MODE` | servidor → navegador | `anywhere` | `start` só acorda com o wake no começo da frase |
| `VOID_VOICE_CORRECTIONS` | servidor → navegador | — | correções extras `de=para;de=para` |
| `VOID_BARGE_IN` | servidor → navegador | `on` | `off` fecha o microfone enquanto o Void fala |
| `VOID_BARGE_CONFIRM_MS` | servidor → navegador | `3000` | quanto tempo o duck espera palavras reais antes do restore (500 a 5.000) |
| `VOID_DEBUG_VOICE` | servidor e navegador | — | `1` liga os traços no console do navegador (o que foi ouvido, wake, barge, janela acordada, cada decisão de falar) e uma linha por pedido de voz no terminal do servidor |
| `VOID_ELEVENLABS_TTS` | servidor | — | `1` permite a ElevenLabs |
| `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID`, `ELEVENLABS_MODEL_ID` | servidor | —, —, flash | chave, voz e modelo |
| `ELEVENLABS_STABILITY`, `_SIMILARITY_BOOST`, `_STYLE`, `_SPEAKER_BOOST`, `_SPEED` | servidor | ver tabela acima | voice_settings |
| `VOID_VOICE_RESPONSE_CHARS`, `VOID_VOICE_DAILY_CHARS`, `VOID_VOICE_MINUTE_REQUESTS` | servidor | 2.000, 6.000, 6 | limites locais |
| `VOID_VOICE_CACHE_MB` | servidor | 8 | cache de áudio (0 desliga) |

As variáveis de escuta chegam ao navegador em `GET /api/system` (`listening`). Elas nunca carregam chaves.

## Sugestão de voz para o personagem (0.2)

A personalidade da 0.2 (`src/conversation/personality.md`) é calma, fria e precisa. Uma voz que combina com ela:

- **Voz:** masculina, grave, de fala pausada e articulada, sem entusiasmo de locutor. Na biblioteca da ElevenLabs, busque algo como "deep", "calm", "narrative" ou "authoritative" em português, e ouça a frase de teste do painel de configurações antes de escolher. **O VOID não troca de voz sozinho:** você escolhe e coloca o ID em `ELEVENLABS_VOICE_ID`.
- **Ajustes sugeridos**, todos configuráveis no `.env` e lidos a cada início do servidor:

| Variável | Hoje (padrão) | Sugestão | Por quê |
| --- | --- | --- | --- |
| `ELEVENLABS_STABILITY` | 0,45 | 0,70 | menos variação de emoção entre frases: soa frio e constante |
| `ELEVENLABS_SIMILARITY_BOOST` | 0,75 | 0,80 | mais fiel ao timbre grave da voz escolhida |
| `ELEVENLABS_STYLE` | 0 | 0 a 0,10 | estilo alto exagera a interpretação; o personagem não é teatral |
| `ELEVENLABS_SPEED` | 1,0 | 0,92 | um pouco mais lento: calma e precisão, sem arrastar |
| `ELEVENLABS_SPEAKER_BOOST` | true | true | mantém a presença em alto-falante de notebook |

Exemplo de `.env` (valores, sem chave):

```
ELEVENLABS_STABILITY=0.7
ELEVENLABS_SIMILARITY_BOOST=0.8
ELEVENLABS_STYLE=0.05
ELEVENLABS_SPEED=0.92
```

A voz falada também é mais curta que o texto: no máximo 45 palavras por resposta (`src/conversation/styleGuard.ts`, `lengthLimits.voice`).

## Privacidade

Áudio e transcrições não vão para logs. A transcrição enviada vira uma mensagem da conversa, como uma digitada, e nada além disso: o servidor não registra texto de voz em log; `provider_attempts` guarda só modelo, caracteres, resultado e limites. O cache de áudio fica só na memória do processo. O modo `VOID_DEBUG_VOICE=1` escreve o texto reconhecido apenas no console do navegador local; no terminal do servidor, só turno, parte, status, código, cache e tempo.
