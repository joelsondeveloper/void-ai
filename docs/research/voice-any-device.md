# Tire o microfone das mãos do navegador

O VOID falha no Chrome do Android porque, no motor "serviço do navegador", deixa **dois donos abrirem o mesmo microfone**. O `getUserMedia` do medidor de volume e do VAD fica aberto enquanto o reconhecedor do Android abre o microfone padrão por conta própria, já que `start(track)` não existe no Android. Os relatos documentados dessa combinação descrevem exatamente o sintoma relatado: o microfone abre, nada é reconhecido e **nenhum erro aparece**. O código transforma isso num laço silencioso de reinícios que nunca chega ao tratamento de falha. Remendar o Web Speech no Android não resolve. A correção que dura é inverter a propriedade: o VOID passa a ser o **único dono da captura** (um `getUserMedia` e um `AudioContext` por sessão, com um AudioWorklet gerando PCM 16 kHz) e manda esse áudio para um **STT em nuvem com streaming**. A recomendação é o **Deepgram Flux Multilingual**, que tem português e fim de turno conversacional embutido, aberto direto do navegador com um **token efêmero** gerado por uma rota Vercel. Assim não é preciso WebSocket na Vercel, e a única mudança de CSP é acrescentar `wss://api.deepgram.com` ao `connect-src`. O Web Speech vira um degrau opcional, grátis e privado, só no desktop. Por cima disso entram uma máquina de estados de turno pura, uma sonda de capacidades que escolhe o caminho por aparelho, um `AudioContext` compartilhado para a fala tocar no iPhone e uma migração por trás da fachada `VoiceInput` atual, para a suíte de testes continuar verde. O STT custa de **US$2 a US$17 por mês** no volume de um usuário, e o crédito inicial de US$200 cobre isso por pelo menos um ano, mesmo no cenário mais caro. O TTS da ElevenLabs continua sendo o item caro. O empacotamento recomendado é continuar web/PWA. Um APK Capacitor só vale a pena se você quiser a palavra "void" escutada com a tela desligada.

## O Android perde a disputa pelo microfone sem emitir um único erro

Uma ressalva antes do diagnóstico: o relatório anterior culpava um motor `null` (pacote pt-BR local ausente com o fallback desligado). Isso **não vale mais para o `main` atual** (`b0f3443`). O fallback para o reconhecedor do navegador agora vem ligado por padrão (`web/app/voice-input.ts:173`, `docs/voice.md:9`), e é por isso que o microfone abre. A falha mudou de lugar: agora acontece depois que o microfone abre.

No Android, o Chrome não usa o motor do desktop. Ele repassa o reconhecimento ao `android.speech` do sistema, normalmente o serviço do Google, sem garantia de qual provedor está por trás ([blink-dev: Web Speech no Android](https://groups.google.com/a/chromium.org/g/blink-dev/c/VkyIJ3ymAZI)). O reconhecimento no aparelho (`processLocally`, `available()`, `install()`) foi lançado como **opção só para desktop** ([blink-dev: On-device Web Speech API](https://groups.google.com/a/chromium.org/g/blink-dev/c/VNOok2dbmHM)), e o caniuse lista `available()` como não suportado no Chrome para Android e no Safari ([caniuse](https://caniuse.com/mdn-api_speechrecognition_available_static)). O ponto decisivo é que `start(MediaStreamTrack)`, a API criada justamente porque o reconhecedor "always takes the user's default microphone as input", saiu para Windows, Mac e Linux, **mas não para Android** ([blink-dev: MediaStreamTrack no Web Speech](https://groups.google.com/a/chromium.org/g/blink-dev/c/4ibjEVQ-i0s)). Por isso o VOID, no Android, sempre cai no motor do navegador e chama `recognition.start()` sem track (`web/app/voice-input.ts:775-777`), depois de já ter aberto o próprio `getUserMedia`, ligado a um `AnalyserNode` e amostrado a cada 40 ms (`voice-input.ts:527, 554-581`). O stream só fecha em `release()`.

A evidência externa sobre o que acontece em seguida é antiga, mas consistente. No Chrome do Android, gravar com `getUserMedia` e usar `webkitSpeechRecognition` ao mesmo tempo deixa a gravação muda ou o reconhecimento sem resultado, **sem erro**, enquanto o mesmo código funciona no desktop ([Stack Overflow 25920854](https://kaweah.freedombox.rocks/kiwix/content/stackoverflow.com_en_all_2023-11/questions/25920854/failure-to-record-audio-while-using-webkitspeechrecognition-on-android-chrome)). Em 2021 outro desenvolvedor descreveu o mesmo sintoma: "It starts and stops correctly, but no events are triggered/received" ([chromium-html5](https://groups.google.com/a/chromium.org/g/chromium-html5/c/bIHNjzDG0IU)). O código do VOID transforma isso num buraco negro. Quando o reconhecedor termina com `no-speech` ou só `onend`, isso é tratado como fim normal e ele reinicia em 250 ms (`voice-input.ts:744-753`). O contador de falhas só sobe para sessões com **menos de 300 ms**. Sessões que morrem após alguns segundos de "silêncio" zeram o contador, e o laço nunca chega a `recognitionFailed`. Esses reinícios também **não são registrados** nem com `VOID_DEBUG_VOICE=1`, porque só retentativas e troca de motor são logadas (`voice-input.ts:801, 813`). O usuário vê "Serviço do navegador · diga “VOID”", ouve um bipe a cada reinício e não recebe mensagem nenhuma.

Há um segundo fator, de produto e não de plataforma. No celular, "Tocar para falar" chama `start("hands-free")` (`web/app/console.tsx:801-803`), que **espera a palavra "void"** antes de enviar qualquer coisa (`voice-input.ts:701-714, 896-906`). O rótulo promete "falar", mas o código espera uma wake word. E mesmo quando o áudio chega, a semântica de resultados do Android é diferente da do desktop. Desenvolvedores relataram sessão encerrando após 1–2 s de silêncio apesar de `continuous = true`, bipe a cada início ([Stack Overflow 42134899](https://kiwix.lema.org/stackoverflow.com_en_all_2023-11/questions/42134899/webkitspeechrecognition-on-android-chrome)) e frases devolvidas duas vezes como finais, com os intermediários chegando como `isFinal` com confiança 0 ([Stack Overflow 35112561](https://kiwix.lema.org/stackoverflow.com_en_all_2023-11/questions/35112561/speech-recognition-api-duplicated-phrases-on-android)). O VOID deduplica finais só pelo índice (`voice-input.ts:674, 696-710`) e não filtra por `confidence`, então um comando pode sair embaralhado ("abre abre o abre o uso").

### Causas classificadas e a assinatura de cada uma no telefone

| # | Causa | Força da evidência | Assinatura que confirma no aparelho |
|---|---|---|---|
| 1 | **Contenção de microfone**: `getUserMedia` aberto enquanto o reconhecedor do Android abre o microfone padrão; o reconhecedor fica sem áudio e entra no laço `onend` → reinício, sem erro (`voice-input.ts:527, 579, 747, 751-753, 777`) | Alta: relatos documentados, `start(track)` ausente no Android, e o próprio `docs/voice.md:14` antecipa "o reconhecimento e o `getUserMedia` disputam o microfone" | `start`/`end` se repetindo sem nenhum `result`; bipes periódicos; "Última frase reconhecida · nenhuma ainda" **e** nenhum erro no diagnóstico; o teste A/B abaixo funciona sem `getUserMedia` e para com ele |
| 2 | **"Tocar para falar" inicia o modo mãos-livres**, que só envia depois de ouvir "void" (`console.tsx:801-803`) | Certa no código; não se sabe se "void" foi dito no teste | Dizer "void, que horas são". Se "Última frase reconhecida" nunca muda, a causa é a #1 ou a #4 |
| 3 | **Semântica de resultados do Android**: `continuous` ignorado, intermediários como finais, finais duplicados (`voice-input.ts:665-668, 674, 696-710`) | Média: relatos de 2016–2017, sem confirmação para 2026 | No console, `[voz] final:` crescente ou repetido ("abre", "abre o", "abre o uso"); mensagem duplicada no chat |
| 4 | **Serviço de reconhecimento do sistema ausente, desativado ou sem pt-BR** (sem Google Play Services, app Google desativado, sem rede) | Média/baixa: documentado em ROM sem Google ([Stack Overflow 60445404](https://kiwix.lema.org/stackoverflow.com_en_all_2023-11/questions/60445404/issues-with-web-speech-api-in-android-chrome)) | Código `network`, `service-not-allowed` ou `language-not-supported` no diagnóstico; o ditado do Gboard também falha |
| 5 | **`start()` fora do gesto**: o reconhecedor inicia depois de dois `await` (`voice-input.ts:527, 570, 777`) | Baixa: nenhuma fonte diz que o Android exige gesto aqui | Código `not-allowed` com "O navegador bloqueou o reconhecimento…" |
| 6 | **Temporizadores de início** (8 s para `onstart`, 4 s para o Web Audio) estourando num aparelho lento (`voice-input.ts:567-569, 676-678`) | Baixa | "O reconhecimento demorou para iniciar" ou "O navegador não ativou o áudio automaticamente" |
| 7 | **Chime do núcleo** num segundo `AudioContext` disputando o foco de áudio (`web/app/void-core.tsx:37-46`) | Baixa: só inferência | O sintoma some com "Sons de acordar e dormir" desligado |

### Como confirmar com o cabo, sem o cabo e com um teste A/B

O caminho com cabo é a depuração remota oficial. No Android, ative Opções do desenvolvedor → **Depuração USB**. No computador, abra `chrome://inspect#devices` e marque **Discover USB devices**. Ligue o cabo direto, sem hub, e aceite o aviso no telefone. Quando o modelo aparecer, clique em **Inspect** na aba do VOID para abrir o DevTools da página do celular. A alternativa manual é `adb forward tcp:9222 localabstract:chrome_devtools_remote` ([Chrome for Developers](https://developer.chrome.com/docs/devtools/remote-debugging)). O mesmo DevTools inspeciona o Samsung Internet e PWAs instaladas, e `about:webapk` mostra o estado da PWA instalada ([web.dev](https://web.dev/learn/pwa/tools-and-debug)). Tem duas pegadinhas. `VOID_DEBUG_VOICE=1` é variável **do servidor**: chega ao navegador por `GET /api/system` (`docs/voice.md:173`), então configure-a num deploy de preview. E os traços saem em `console.debug`, então o console precisa estar no nível **Verbose**. Mesmo assim, como `onstart`, `onend` e `no-speech` não são logados hoje, a causa #1 aparece como **silêncio total no console**, o que já é um indício. A Fase 0 do plano corrige essa cegueira.

Sem cabo, o painel Configurações → Microfone já mostra estado, motor, última frase, último erro e código (`console.tsx:660-677`). Um print logo depois de tentar separa a #1 (sem frase e sem erro) da #4 (com código). O teste que fecha a questão é um A/B no mesmo telefone, colado no console remoto da página do VOID (com a permissão de microfone já concedida). Se `start()` reclamar `not-allowed`, ligue a função a um botão.

```js
async function teste(comGetUserMedia) {
  const stream = comGetUserMedia ? await navigator.mediaDevices.getUserMedia({ audio: true }) : null;
  const R = window.SpeechRecognition || window.webkitSpeechRecognition;
  const r = new R(); r.lang = "pt-BR"; r.continuous = true; r.interimResults = true;
  const t0 = performance.now(), log = (...a) => console.log(((performance.now() - t0) / 1000).toFixed(1) + "s", ...a);
  ["start", "audiostart", "soundstart", "speechstart", "speechend", "audioend"].forEach(e => r.addEventListener(e, () => log(e)));
  r.onresult = e => { for (let i = e.resultIndex; i < e.results.length; i++) log("result", i, e.results[i].isFinal, e.results[i][0].confidence, e.results[i][0].transcript); };
  r.onerror = e => log("error", e.error);
  r.onend = () => { log("end"); stream?.getTracks().forEach(t => t.stop()); };
  r.start();
}
// fale "void, que horas são" em cada um:
// teste(false)  → deve produzir "result"
// teste(true)   → se não produzir nada, a causa #1 está confirmada
```

O mesmo log responde à causa #3 de graça: mostra se `continuous` é respeitado, se os finais chegam duplicados e se os intermediários vêm com `isFinal` e confiança 0. As fontes sobre o Android são de 2014 a 2021, e não encontrei documentação oficial de 2025–2026 sobre o comportamento atual. **Só esse teste no seu aparelho transforma a hipótese em fato.**

## Um único dono do microfone organiza todo o resto

Hoje toda a escuta vive em uma classe de ~930 linhas (`VoiceInput`, `web/app/voice-input.ts:162-925`). Ela cuida de captura, VAD, ciclo de vida do reconhecedor, wake word textual, janela acordada, fim de turno, barge-in, fallback de motor, sonda do pacote pt-BR e permissões, com cerca de **15 temporizadores independentes** e limpeza copiada à mão em seis lugares. O contador `generation` existe só para se defender das corridas entre eles. Quase toda decisão supõe um reconhecedor Web Speech contínuo emitindo eventos interim/final. Há ainda **três `AudioContext`**: um por `start()`, um singleton em `audio-level.ts` e outro em `void-core.tsx`, os dois últimos sem o fallback `webkitAudioContext`. O microfone é **liberado a cada turno** durante o processamento e reaberto depois (`voice-input.ts:412-414, 490-503`). Ligar um Deepgram hoje exigiria reescrever `recognize()`, `endUtterance()`, `finish()`, `recognitionFailed()`, `duck()`/`checkBarge()` e o getter `engine`, quase o arquivo inteiro. A parte boa é que os helpers puros de `src/web/voice-listening.ts` (wake, correções, `NoiseGate`, pausa adaptativa, `bargeVerdict`) e as duas costuras existentes, `BargeVoice` (`voice-input.ts:117-122`) e `LoadRemoteVoice` (`web/app/voice-controller.ts:17`), já servem para o desenho novo.

### Componentes e interfaces

O desenho alvo gira em torno de uma **sessão de microfone** (um `getUserMedia` e um `AudioContext` compartilhado) com provedores de STT plugáveis:

```
CapabilityProbe ──► VoiceProfile (caminho escolhido + motivos)         Telemetria (eventos tipados, sem áudio/texto)
AudioEngine (1 AudioContext, desbloqueado no toque; serve microfone, saída e chimes)
  └─ MicSession (1 getUserMedia por sessão; track mantida entre turnos; trata devicechange/ended)
       ├─ LevelMeter  → level() para o núcleo de partículas
       ├─ Vad         (NoiseGate hoje; plugável: energia | Silero)
       ├─ PreRoll     (anel de ~2 s de PCM, para não cortar a primeira sílaba nem o "void")
       └─ PcmTap      (AudioWorklet → Int16 16 kHz) para provedores em nuvem
WakeDetector:   TextWake (matchWake sobre transcrições) | AcousticWake (futuro) | None (PTT)
SpeechToText:   WebSpeechLocal | WebSpeechBrowser | CloudStreaming (Deepgram) | ServerBatch (opcional)
InteractionMode: HandsFree | PushToTalk | TapSession (o "toque já é a wake word")
TurnManager:    FSM pura com relógio injetado: janela acordada, fim de turno, dedupe, sleepPending, barge-in
OrchestratorClient: sendMessage(text, "voice") + sinal de processamento (o orquestrador fica intocado)
SpeechOutput:   VoiceController (ElevenLabs → speechSynthesis), expõe BargeVoice e eventos de reprodução
```

```ts
interface SpeechToText {
  readonly kind: "webspeech-local" | "webspeech-browser" | "cloud-stream" | "server-batch";
  readonly caps: { usesOwnMic: boolean; continuous: boolean; endpointing: boolean;
                   interim: boolean; alternatives: number; costPerMinute: boolean };
  start(i: { track?: MediaStreamTrack; pcm?: AsyncIterable<Int16Array>; preRoll?: Int16Array;
             lang: "pt-BR"; hints: readonly string[] }): void;
  finalize(): void;   // Web Speech: stop(); Deepgram: ForceEndTurn/CloseStream
  abort(): void;
  on(e: "partial", cb: (t: string) => void): void;
  on(e: "final", cb: (alts: string[]) => void): void;
  on(e: "endpoint", cb: () => void): void;            // fim de turno do provedor, se caps.endpointing
  on(e: "error", cb: (err: SttError) => void): void;  // {code, recoverable} tipado, não string em português
  on(e: "ended", cb: () => void): void;
}
interface WakeDetector { feedTranscript?(text: string, final: boolean): WakeMatch | null; onAcousticWake?(cb: () => void): void; }
interface Vad { observe(frame: Float32Array, t: number): "speech-start" | "speech" | "silence" | "speech-end" | null; }
```

A flag `usesOwnMic` é a lição do Android transformada em contrato. Um provedor que abre o próprio microfone (Web Speech sem track) **não pode coexistir com o `MicSession`** em plataformas que não compartilham o dispositivo. Quando o perfil diz "não compartilha", o `TurnManager` fecha a track antes de iniciar esse provedor e abre mão do VAD e do nível reais. Os erros passam a ser um enum (`no-speech`, `network`, `not-allowed`, `unsupported-lang`, `quota`, `auth`…) com política de retentativa por código, no lugar das strings livres de hoje (`voice-input.ts:533-536, 794`). Também entra a regra que falta no código atual: **três sessões seguidas com áudio e sem nenhum resultado contam como falha recuperável**, o que fecha o laço silencioso da causa #1.

### A máquina de estados do turno

O `TurnManager` é o único dono de temporizadores. Recebe eventos (VAD, provedor, reprodução, visibilidade, `ui_voiceSleep`), emite comandos e roda com relógio falso nos testes.

| Estado | O que roda | Microfone | Sai para |
|---|---|---|---|
| `Off` | nada | fechado | `Opening` no toque |
| `NeedsGesture` | aguarda toque (touch sem `userActivation`, contexto suspenso, permissão `prompt`) | fechado | `Opening` |
| `Opening` | `getUserMedia` + `resume()` | abrindo | `Asleep` (mãos livres) ou `Awake.Idle` (toque/PTT) |
| `Asleep` | só detecção de wake; na nuvem, stream **só durante segmentos de VAD**, com pre-roll | aberto | `Awake.Capturing` no wake |
| `Awake.Idle` | janela contando (5 min) | aberto | `Capturing` com fala; `Asleep`/`Off` na expiração |
| `Awake.Capturing` | parciais na tela | aberto | `Finalizing` por `endpoint` do provedor, pausa do VAD, soltar o PTT ou teto de 45 s |
| `Awake.Finalizing` | espera o final (≤ `finalWaitMs`), promove parcial pendente | aberto | `Dispatching`, ou `Idle` se vazio/duplicado |
| `Dispatching` | orquestrador processando; janela **segurada** | **aberto, sem transcrever** (muda o comportamento atual) | `Speaking.Monitor` ou `Awake.Idle` |
| `Speaking.Monitor` | TTS tocando; VAD após guarda de 700 ms | aberto | `Ducked` com som sustentado |
| `Speaking.Ducked` | TTS a 0,3 de ganho; STT ligado; `bargeVerdict` | aberto | `Capturing` (commit) ou `Monitor` (restore) |
| `Suspended` | aba oculta ou configurações; carência de 120 s | fechado | estado anterior, ou `Asleep` após a carência |
| `Error` | recuperável → retentativa (≤3) → próximo degrau | — | degrau seguinte, ou teclado + PTT |

O `ui_voiceSleep` vira o evento `sleepRequested`: as saídas de `Speaking` e de `Dispatching` vão para `Asleep` em vez de `Awake.Idle`, com a mesma semântica de hoje (`voice-input.ts:280-292`), só que explícita. Um commit de barge-in limpa o `sleepPending`, como hoje (`voice-input.ts:631-633`).

### Sonda de capacidades e degraus por aparelho

A sonda decide por **capacidade, não por user-agent**. As entradas são `isSecureContext`, Permissions-Policy, `getUserMedia`, `AudioContext`/`webkitAudioContext`, `AudioWorkletNode`, `SpeechRecognition` e o resultado de `available()` para pt-BR local, `'audioSession' in navigator`, `MediaSource`/`ManagedMediaSource`, `pointer: coarse`, `userActivation`, navegador embutido (o UA fica só para isso, como já faz `src/web/voice-diagnostics.ts`), estado da permissão, a flag `stt.cloud` vinda de `/api/system` e a preferência de privacidade do usuário ("nunca mandar áudio para fora"). Cada degrau pulado registra o motivo, e o painel de diagnóstico mostra a cadeia inteira. Os fatos que ordenam os degraus são estes. O Web Speech é "parcial" no Chrome e no Safari e desabilitado por padrão no Firefox ([caniuse](https://caniuse.com/speech-recognition)). Em 2026 houve relatos de Web Speech quebrado no Edge v147 ([Microsoft Tech Community](https://techcommunity.microsoft.com/discussions/edgeinsiderdiscussions/web-speech-api-not-working-in-edge-v-147/4514880/replies/4523467)). No Electron ele devolve erro `network`, e o reconhecimento on-device virou um stub "unavailable" a partir das versões 42.10 e 43.5 ([Electron PR 52955](https://releases.electronjs.org/pr/52955)). E, segundo o Chromium, a Apple "não tem atualmente ninguém trabalhando na Web Speech API" ([blink-dev](https://groups.google.com/a/chromium.org/g/blink-dev/c/P8P-x7AnC6I)).

| Perfil | Ordem de STT | Interação padrão | Barge-in | Observação |
|---|---|---|---|---|
| Chrome/Edge desktop **com** pacote pt-BR local | WebSpeechLocal → Nuvem → WebSpeechBrowser → PTT → teclado | Mãos-livres com "void" | VAD + eco textual | Grátis e privado; nenhuma fonte confirma pacote pt-BR no Chrome, então a sonda decide |
| Chrome/Edge desktop **sem** pacote | Nuvem → WebSpeechBrowser → PTT → teclado | Mãos-livres | VAD + eco textual | No desktop o dispositivo é compartilhado; o browser engine segue viável |
| Firefox desktop | Nuvem → PTT → teclado | Mãos-livres, fones recomendados | VAD + eco textual, limiar maior | Sem Web Speech utilizável |
| Safari macOS | Nuvem → PTT → teclado | Mãos-livres | VAD + eco textual | `webkitSpeechRecognition` só como experimento |
| Android Chrome, Samsung Internet, PWA instalada | Nuvem → WebSpeechBrowser em **modo turno** (sem `getUserMedia` paralelo, `continuous=false`) → PTT → teclado | **Toque abre a sessão acordada de 5 min**; "void" em repouso é opcional | VAD + eco textual, limiar maior e duração mínima | Web Speech no Samsung Internet não verificado |
| iPhone Safari e PWA na tela inicial | Nuvem → PTT → teclado | Toque abre a sessão; **half-duplex** (microfone surdo enquanto o VOID fala) | Botão grande "interromper" | Web Speech no iOS exige Siri ativada e falha na segunda tentativa ([TechNetExperts](https://www.technetexperts.com/ios-safari-speechrecognition-not-working/amp/)) |
| Navegador embutido (WhatsApp, Instagram) | Nuvem se houver `getUserMedia` → teclado | Aviso "abra no navegador" + PTT | — | Microfone instável nesses contextos |
| Capacitor Android (opcional) | SpeechRecognizer nativo → Nuvem pela WebView → PTT | Toque; wake em serviço de primeiro plano opcional | Nativo ou VAD | Ver a seção de empacotamento |
| Electron/Tauri desktop (opcional) | Nuvem → PTT | Atalho global | VAD + eco textual | Web Speech não funciona |

A decisão de produto mais importante dessa tabela é que **no celular o toque é a wake word**. Pedir "void" depois de um toque, como faz hoje "Tocar para falar", é redundante e foi justamente o que confundiu o teste. O "void" continua sendo o gatilho no desktop e, por opção, no estado de repouso do celular.

## Deepgram Flux com token efêmero dispensa WebSocket na Vercel

### Qual STT e por quê

| Provedor | Português e fim de turno | Autenticação no navegador | Preço publicado | Qualidade pt (benchmark de fornecedor, audiolivros) |
|---|---|---|---|---|
| **Deepgram Flux Multilingual** | Português desde o GA de 29/04/2026; `EndOfTurn` por modelo, `EagerEndOfTurn`/`TurnResumed`, `ForceEndTurn`, `Configure` com keyterms no meio do stream ([Deepgram Flux](https://developers.deepgram.com/reference/speech-to-text/listen-flux), [blog](https://deepgram.com/blog/introducing-flux-multilingual.md)) | JWT de `POST /v1/auth/grant`, TTL padrão de 30 s (até 3.600 s), válido só na abertura do socket ([Deepgram](https://developers.deepgram.com/guides/fundamentals/token-based-authentication)) | **US$0,0078/min** (~US$0,47/h) e US$200 de crédito sem cartão ([DIY AI](https://diyai.io/ai-tools/speech-to-text/deepgram-pricing-2026/)) | Sem número para o Flux; o Deepgram v3, mais antigo, teve 11,3% ([Gladia](https://www.gladia.io/competitors/benchmarks)) |
| AssemblyAI v3 | `pt` em `language_codes`; evento `Turn` com `end_of_turn_confidence`; `ForceEndpoint`, `KeepAlive`, sessão de até 3 h ([AssemblyAI](https://www.assemblyai.com/docs/streaming/api-spec/streaming-websocket.md)) | Token temporário em `?token=` | **US$0,15/h**, cobra o socket aberto mesmo ocioso ([Cekura](https://www.cekura.ai/blogs/assemblyai-pricing)) | 4,4% (Universal v3) |
| Soniox | Endpointing; `languageHints` ([README](https://cdn.jsdelivr.net/npm/@soniox/speech-to-text-web@1.4.0/README.md)) | Chave temporária pedida por função assíncrona | **US$0,12/h**; cobra o keepalive ([Soniox](https://soniox.com/pricing)) | 4,3% (v4) |
| ElevenLabs Scribe realtime | Commit manual ou por VAD; lista de idiomas não verificada ([ElevenLabs](https://elevenlabs.io/docs/eleven-api/guides/how-to/speech-to-text/realtime/client-side-streaming.md)) | Token de uso único, 15 min | Não levantado | 3,0% (Scribe v2) |

A escolha é o **Flux Multilingual com `language_hint` em português**. Dos quatro, é o único com fim de turno *conversacional* documentado e controlável, que é exatamente o problema que gera mais reclamação em modos de voz: ser cortado no meio da frase. O crédito de US$200 paga mais de um ano de uso pessoal, e `Configure` permite reforçar "VOID" como keyterm, o que ataca o risco de o reconhecedor escrever "voide" ou "vóide". Esse risco é hipótese, não medição. Há três incertezas honestas. Não há WER independente de pt-BR conversacional para nenhum provedor (o benchmark da Gladia é de um concorrente, sobre fala lida). Não está claro se o Flux foi ajustado para pt-BR ou pt-PT. E a página do `Sec-WebSocket-Protocol` só mostra `['token', API_KEY]`, sem documentar o subprotocolo para JWT (`bearer`?) ([Deepgram](https://developers.deepgram.com/docs/using-the-sec-websocket-protocol)). Por isso a interface `SpeechToText` vem antes do provedor: um adaptador AssemblyAI ou ElevenLabs Scribe custa um arquivo. A ElevenLabs merece um teste A/B por concentrar STT e TTS num fornecedor só. O teste decisivo é com **gravações suas, com sotaque pernambucano e jargão misturado PT/EN**.

O `EagerEndOfTurn` pede cuidado num assistente com ferramentas. Ele permite começar a resposta antes da confirmação do fim de turno, mas o orquestrador do VOID executa tool calls com efeitos colaterais, e uma chamada especulativa desfeita por `TurnResumed` pode já ter agido. Use o evento só para **aquecer** (abrir o SSE, pré-carregar contexto) e dispare o `sendMessage` apenas no `EndOfTurn`.

### Como o navegador conecta: token efêmero, não WebSocket na Vercel

O padrão recomendado é **mídia direto do navegador para o provedor, com o servidor só emitindo credenciais**. Uma Route Handler nova, `POST /api/voice/stt-token`, marcada como `force-dynamic`, autentica a sessão do VOID, aplica limite de taxa (no mesmo espírito das cotas de TTS de `src/web/voice.ts`), chama `/v1/auth/grant` com a chave guardada no servidor e devolve o JWT em milissegundos. A região `gru1` já está no `vercel.json`. O navegador abre `wss://api.deepgram.com/v2/listen?model=flux-general-multi&language_hint=pt&encoding=linear16&sample_rate=16000`. Como o token só precisa valer na abertura, **um TTL do tamanho da sessão (60–300 s)** basta, e cada reconexão pede um token novo. Nenhuma função da Vercel segura o socket, e a chave de longa duração nunca sai do servidor.

A alternativa existe, mas é pior para este caso. A Vercel serve WebSockets em Functions com `upgradeWebSocket()` do `@vercel/functions` ≥3.10.0. Isso exige Fluid compute (já ligado no `vercel.json`), prende a conexão a uma instância e **fecha a conexão na duração máxima da função** ([Vercel WebSockets](https://vercel.com/docs/functions/websockets)). Na prática, você pagaria duração de função pela conversa inteira, precisaria reconectar no meio de sessões longas e colocaria a Vercel no caminho de cada quadro de áudio, só para ganhar log e cota no servidor, coisas que a rota de token já resolve. Só vale considerar se algum dia o áudio precisar passar por processamento próprio no servidor.

A CSP precisa de uma mudança pequena e condicional. Hoje `web/proxy.ts:20` emite `connect-src 'self'` (mais `ws:` em dev), o que **bloquearia o socket em silêncio**. Com o provedor ativo, a linha vira `connect-src 'self' wss://api.deepgram.com`, ou `wss://streaming.assemblyai.com` se trocar de provedor, gerada a partir da mesma configuração que liga `stt.cloud`, para não abrir a origem sem necessidade. O módulo do AudioWorklet servido de `'self'` não exige mudança. Se um dia entrar o VAD Silero em ONNX, será preciso `'wasm-unsafe-eval'` e assets hospedados em `/public` (inferência a partir do funcionamento da CSP, a confirmar no build). A Permissions-Policy `microphone=(self)` já está correta (`web/next.config.mjs:23-24`). Fica de fora o isolamento cross-origin (COOP/COEP): o multithread do WASM não compensa os efeitos colaterais para um modelo do tamanho do Silero ([vad-web](https://docs.vad.ricky0123.com/user-guide/browser/)).

### O caminho do áudio, a wake word e o barge-in na nuvem

A captura usa `getUserMedia({audio:{channelCount:1, echoCancellation:true, noiseSuppression:true, autoGainControl:true}})`. É o conjunto padrão do vad-web e do exemplo de Scribe da ElevenLabs ([vad-web](https://docs.vad.ricky0123.com/user-guide/browser/); [ElevenLabs](https://elevenlabs.io/docs/eleven-api/guides/how-to/speech-to-text/realtime/client-side-streaming.md)). O `AudioContext` roda na taxa **nativa**, e um AudioWorklet faz a dizimação para 16 kHz Int16, em quadros de 50–100 ms, a faixa recomendada pela AssemblyAI ([AssemblyAI](https://www.assemblyai.com/docs/streaming/api-spec/streaming-websocket.md)). **PCM 16 kHz mono é o único formato aceito pelos quatro provedores**, enquanto o MediaRecorder muda de contêiner por navegador. O mesmo `MicSession` alimenta o VAD, o medidor das partículas e o PcmTap. Assim os três funcionam também no Android, coisa que a captura dupla impedia.

Em repouso, o VOID não transmite continuamente. O VAD local abre o socket no início de fala, envia o pre-roll de ~2 s (cobre o tempo de pedir token e conectar), roda o `matchWake` sobre a transcrição e fecha o socket depois de alguns segundos de silêncio. Dentro da sessão acordada, o socket fica aberto e o fim de turno vem do `EndOfTurn` do Flux. A pausa adaptativa atual vira guarda (provedor sem endpointing, ou o Flux calado além do `eot_timeout_ms`), e o teto de 45 s continua. No PTT, soltar o botão envia `ForceEndTurn`. A reconexão usa backoff de 250 ms a 8 s, token novo e replay do anel de áudio do turno incompleto. `visibilitychange → hidden` encerra a conversa de forma limpa, porque navegadores móveis suspendem a captura em segundo plano.

O barge-in mantém o que já funciona e troca o gatilho. O `bargeVerdict` textual de hoje (≥60% das palavras ouvidas presentes na fala atual do TTS) segue sendo o filtro de eco. O commit passa a exigir som acima de um limiar maior durante o TTS **e** pelo menos duas palavras parciais que não sejam eco. Essa é a mesma receita da Deepgram registrada no relatório anterior: descartar transcrições iguais ao que o TTS acabou de dizer e confirmar por palavras, não por energia ([Deepgram](https://developers.deepgram.com/guides/deep-dives/audio-preprocessing-barge-in)). No iPhone, onde o modo de processamento de voz desvia o áudio para o alto-falante de ouvido (próxima seção), o padrão é half-duplex com o botão "interromper".

## Um só AudioContext faz a fala tocar no iPhone e no Android

O lado da fala está mais bem separado que o da escuta. O `VoiceController` pede cada parte à ElevenLabs por POST com timeout de 15 s e toca MP3 em streaming via `MediaSource` quando `audio/mpeg` é suportado. Sem suporte, espera o blob inteiro. Se a ElevenLabs falhar, cai para `speechSynthesis` a partir da parte que falhou, e o autoplay bloqueado é recuperado no próximo toque (`web/app/voice-controller.ts:357-428, 571-599, 273-280`). Três pontos quebram em celular. O primeiro: o iPhone não tem o `MediaSource` clássico, só o `ManagedMediaSource`, desde o Safari 17.1, e **só com a reprodução remota desativada** ou com uma alternativa AirPlay ([WebKit: Safari 17.1](https://webkit.org/blog/14735/)). Como o código testa só `MediaSource`, a inferência é que o iPhone espera cada parte inteira antes de tocar. O segundo: o nível de saída vem de `captureStream()` do `<audio>` num `AudioContext` próprio, criado no evento `playing`, fora do gesto e sem fallback `webkit` (`web/app/audio-level.ts:8-66`). O suporte do Safari a `captureStream()` em elementos de mídia não foi verificado, então as partículas podem ficar paradas quando o VOID fala no iPhone. O terceiro: o chime de acordar abre um terceiro contexto, também sem fallback.

O desenho recomendado põe toda a saída no **mesmo `AudioContext` do `AudioEngine`**, criado e retomado (`resume()`) dentro do toque que abre a sessão. Esse é o desbloqueio de autoplay para qualquer navegador. A fala chega em PCM: peça à ElevenLabs um formato PCM (confirme que o seu plano oferece), converta cada pedaço para Float32 e agende `AudioBufferSourceNode`s em sequência, com `nextStartTime = max(ctx.currentTime, nextStartTime)`. Esses nós passam por um `GainNode`, que faz o duck de 0,3 do barge-in como rampa, e por um `AnalyserNode`, que alimenta o `outputLevel()` das partículas sem `captureStream`. Uma lista dos nós ativos permite que o commit de barge-in pare tudo na hora. O pipeline evita as diferenças de codec e contêiner do MSE/MMS. O caminho `<audio>`+MSE de hoje vira degrau de fallback (com `disableRemotePlayback = true` e `ManagedMediaSource` no iPhone), e o `speechSynthesis` fica como último degrau.

O iOS exige uma sequência específica. O Web Audio é **silenciado pela chave de silêncio** do iPhone, enquanto `<audio>` continua tocando. Um engenheiro do WebKit disse que a saída é `navigator.audioSession.type = "playback"`, disponível desde o iOS 17 ([WebKit bug 237322](https://auto-bugs.webkit.org/show_bug.cgi?id=237322)). Com uma track de microfone viva, o tipo efetivo passa a `play-and-record`, que tem prioridade sobre os outros e "pode mudar o roteamento do volume (por exemplo, para o alto-falante de ouvido)" ([MDN Audio Session API](https://developer.mozilla.org/en-US/docs/Web/API/Audio_Session_API)). E o bug que mais dói continua aberto na prática: ao ativar o microfone no iOS, o volume de reprodução cai e a saída pode ir para o alto-falante de ouvido. Ele foi relatado do iOS 13.5 ao 18.6 e confirmado ainda em março de 2026, e nenhum dos contornos é confiável ([WebKit bug 218012](https://bugs.webkit.org/show_bug.cgi?id=218012)). A sequência de melhor esforço é: com a API presente, `play-and-record` antes do `getUserMedia`; ao fim da conversa, parar as tracks e voltar a `playback`, para que respostas só de TTS não sejam mudadas pela chave. A interface deve sugerir fones ou volume alto no iPhone. No PTT do iOS, fechar o microfone entre turnos é razoável, ao contrário do restante do desenho.

No Android, a captura com cancelamento de eco provavelmente põe o Chrome em modo de comunicação, o que muda o volume de mídia, e fones Bluetooth tendem a cair de A2DP para HFP enquanto o microfone está aberto. Nenhum dos dois foi verificado em fonte nesta pesquisa. Para o STT a 16 kHz isso não importa, mas o usuário percebe a voz do VOID mais baixa ou mais "telefônica", e vale um teste no seu aparelho.

## A web resolve; o APK só compra a escuta em segundo plano

Com a voz dependendo só de `getUserMedia` e de um STT em nuvem, **o mesmo código roda** no Chrome, no Safari, na PWA do iPhone, numa WebView Capacitor e no Electron. Por isso a recomendação é continuar web/PWA e tratar os empacotamentos como extras com propósito definido. Cada plataforma tem limites que nenhum código web contorna. No iPhone, a PWA instalada **volta a pedir permissão de microfone a cada abertura**. O WebKit acompanha isso no bug 327237, com relato ainda em outubro de 2026 ([WebKit 215884](https://bugs.webkit.org/show_bug.cgi?id=215884)). E o conteúdo web perde o microfone ao ir para segundo plano ([Apple Developer Forums 689182](https://developer.apple.com/forums/thread/689182)). A sessão de 5 minutos funciona em todo lugar porque começa com um gesto e com o app em primeiro plano. Uma wake word que escute com a tela bloqueada não funciona em nenhum navegador.

| Opção | O que acrescenta à voz | Custo (dez/2026) | Esforço | Veredito |
|---|---|---|---|---|
| **Web + PWA** (base) | STT em nuvem em todo lugar; sessão por toque | Zero além do uso de STT/TTS | Já é o produto | **Fazer** |
| TWA Android | Nada: é o próprio Chrome | 0 por sideload, ou US$25 na Play | Baixo | Pular |
| **Capacitor Android (APK)** | SpeechRecognizer nativo com modo on-device pelo plugin Capgo; serviço de primeiro plano `microphone` para escutar "void" com a tela desligada | **0** via adb, fluxo avançado ou conta de distribuição limitada gratuita (até 20 aparelhos); US$25 para publicar | Moderado (o serviço exige um plugin Kotlin próprio) | Fase opcional |
| Capacitor iOS | SFSpeechRecognizer/SpeechAnalyzer; background só como continuação da sessão | US$99/ano + um Mac | Alto | Fora do orçamento |
| Electron ou Tauri desktop | Atalho global, bandeja, wake com a janela escondida; Web Speech **não** funciona | 0 sem assinatura | Baixo/moderado (você já conhece Electron) | Depois, se o atalho global fizer falta |

O APK Android tem um propósito concreto: um serviço de primeiro plano com `foregroundServiceType="microphone"` e `FOREGROUND_SERVICE_MICROPHONE` permite uma escuta sempre ligada, com notificação persistente. Mas esse serviço **não pode ser criado com o app em segundo plano nem no boot** ([Android Developers](https://developer.android.com/develop/background-work/services/fgs/service-types)). O plugin `@capgo/capacitor-speech-recognition` (v8) traz `SpeechRecognizer` com parciais e modo on-device, com limitações declaradas: lista de idiomas vazia no Android 13+ e supressão do bipe só de melhor esforço ([Capgo README](https://cdn.jsdelivr.net/npm/@capgo/capacitor-speech-recognition@8.1.10/README.md)). Para uso pessoal no Brasil, a verificação de desenvolvedor em vigor desde 30/09/2026 não trava nada: adb e o "fluxo avançado" continuam instalando apps não registrados, e a conta de distribuição limitada é gratuita, sem documento, para até 20 aparelhos ([Android Developers Blog](https://android-developers.googleblog.com/2026/06/android-developer-verification.html?hl=pt_BR)). Apontar o Capacitor para a URL da Vercel faz cada deploy atualizar o app na hora. A documentação oficial reservaria isso para desenvolvimento, aviso que não confirmei; para um APK pessoal, serve. Para o detector acústico, o **plano gratuito da Picovoice acabou em 30/06/2026** ([Home Assistant Community](https://community.home-assistant.io/t/fyi-picovoice-confirmed-free-tier-accesskeys-will-stop-working-after-june-30-2026/1012744)). Sobra o openWakeWord, cuja qualidade para uma palavra pt-BR customizada é incerta. A wake word textual sobre o STT continua sendo o caminho mais barato.

## Testes: áudio falso no CI, aparelho real no bolso

A cobertura de lógica é boa. São 12 arquivos `node:test` dirigidos por um `RecognitionMock` (awake, barge, engine-default, listening e os de TTS), mais cenários Playwright que trocam `getUserMedia`, `AudioContext` e `SpeechRecognition` por mocks dentro do Chromium (`web/browser/voice-input-scenarios.mjs:1-40`). O buraco é o caminho físico. Nenhum teste passa áudio real, roda reconhecedor real, emula celular, abre WebKit ou Firefox, ou fala com um STT em nuvem. O analyser falso devolve um nível constante, e os testes de tempo dependem de `sleep` real de segundos, porque `VoiceInput` lê `performance.now()` diretamente. Antes de qualquer refatoração, rode `npm test` e `npm run test:web:browser` e guarde a linha de base: a aprovação no `b0f3443` não foi verificada.

| Camada | O que acrescentar | Ferramenta |
|---|---|---|
| Unidade | `TurnManager` com relógio falso (pausa, `finalWait`, confirmação de barge, expiração, `sleepPending`), substituindo os `sleep` de vários segundos; sonda e perfis | `node:test` |
| Contrato | Rota de token (auth, limite de taxa, **chave nunca vaza**, como em `tests/voice-service.test.ts`); CSP com a origem do provedor só quando ligado; adaptador Deepgram contra um servidor WebSocket falso que emite parciais, `EndOfTurn` e erros | `node:test` + `ws` local |
| Navegador com áudio falso | Chromium com `--use-fake-ui-for-media-stream`, `--use-fake-device-for-media-stream` e `--use-file-for-fake-audio-capture=fala.wav` (WAV obrigatório): silêncio → ruído → "void, abre o uso" → silêncio. Verifica a calibração do `NoiseGate`, o VAD, `level() > 0` e o duck sobre um `AnalyserNode` real, com o STT simulado | Playwright ([dkarlovi](https://dkarlovi.github.io/testing-speech-recognition)) |
| Firefox | `media.navigator.permission.disabled` e `media.navigator.streams.fake` nas `firefoxUserPrefs`; verifica que a sonda pula o Web Speech ([Omar El B.](https://omarelb.substack.com/p/til-2-set-up-playwright-with-fake)) | Playwright |
| WebKit | **Sem áudio falso conhecido**: só testes da sonda e da degradação da interface | Playwright |
| Emulação móvel | `devices["Pixel 7"]`, `devices["iPhone 15"]`: sem auto-start sem `userActivation`, toque abre a sessão, PTT no perfil iOS | Playwright |
| Captura única | **Um `getUserMedia` por sessão em N turnos** (`mock.requests` já permite contar) e nenhum `getUserMedia` concorrente com provedor `usesOwnMic` no perfil Android | Playwright |
| Reconhecedor real (opcional) | Um WAV em pt-BR deve enviar "abre o uso"; o autor relata que só funciona com `channel: "chrome"`; marcado como instável e não bloqueante | Playwright |

Nenhum CI reproduz o reconhecedor do Android nem o roteamento de áudio do iPhone, então o aparelho real é obrigatório. A matriz mínima de um dev solo é um Android intermediário (Chrome, Samsung Internet e PWA instalada), um iPhone com o iOS atual (aba e tela inicial) e Chrome, Firefox e Safari no desktop. O Android se depura de graça por `chrome://inspect`. O iPhone exige o Web Inspector do Safari num Mac, e o Simulador do Xcode roda o Mobile Safari real ([web.dev](https://web.dev/learn/pwa/tools-and-debug)). Sem Mac, o substituto é instrumentação na própria página: um painel `?debug=voz` com os últimos eventos (`gUM`, `start`, `result`, `error`, `end`, `fallback`, `turn.end{by}`, `barge`, `tts.firstAudio`) e um envio opcional de **contadores, sem áudio e sem texto**, para uma rota que grava no Neon. Isso mantém a regra de privacidade atual (`docs/voice.md:76`). O Samsung Remote Test Lab oferece aparelhos Samsung reais. A injeção de áudio real do BrowserStack é só para Android e está em beta privado nos planos Team Pro ou superiores ([BrowserStack](https://www.browserstack.com/docs/live/media/audio-injection-android)), então fica fora do orçamento.

## Centavos de STT, dólares de TTS, zero de empacotamento

As estimativas usam o perfil do relatório anterior: 1.000 turnos por mês, ~8 s de fala do usuário e ~300 caracteres de resposta falada por turno. Para o STT, há três hipóteses de socket aberto: só ~15 s por turno, sessões de 5 minutos inteiras, e as sessões mais ~20 h/mês de fala ambiente disparando o VAD em repouso (mãos-livres sempre ligado num desktop). Confira os preços nas páginas oficiais antes de assinar: o preço do Flux vem de fonte secundária.

| Item | Base de preço | Mês estimado |
|---|---|---|
| STT Deepgram Flux, socket só no turno (~250 min) | US$0,0078/min ([DIY AI](https://diyai.io/ai-tools/speech-to-text/deepgram-pricing-2026/)) | **~US$1,95** |
| STT Flux, sessões de 5 min (~1.000 min) | idem | **~US$7,80** |
| STT Flux, sessões + repouso por VAD (~2.200 min) | idem | **~US$17** |
| Crédito inicial Deepgram | US$200 sem cartão | Cobre de ~1 a ~8 anos nesses cenários |
| STT alternativo Soniox / AssemblyAI (sessões) | US$0,12/h ([Soniox](https://soniox.com/pricing)) / US$0,15/h com cobrança do socket ocioso ([Cekura](https://www.cekura.ai/blogs/assemblyai-pricing)) | ~US$2 / ~US$2,50 |
| TTS ElevenLabs Flash/Turbo (~300 mil caracteres) | US$50 por milhão; Multilingual US$100 ([nineninesix](https://www.nineninesix.ai/blog/tts-api-pricing-comparison-2026)) | **~US$15** (US$30 no Multilingual) |
| Vercel: rota de token | Invocações de milissegundos | Desprezível |
| Vercel WebSocket proxy (alternativa descartada) | Duração de função durante toda a conversa | Não estimado; maior que zero e sem benefício |
| APK Android pessoal | adb / conta limitada gratuita | **0** (US$25 para publicar na Play) |
| iOS nativo | Apple Developer Program | US$99/ano + Mac |
| Wake word Picovoice | Plano gratuito encerrado | Fora |
| Injeção de áudio BrowserStack | Team Pro+ | Fora |

A leitura é simples. O STT em nuvem, que o desenho atual evitava por privacidade e custo, **é o item mais barato da conta**, e o crédito inicial elimina o custo nos primeiros anos. O custo real é o TTS. A alavanca para ele já está no produto: respostas faladas curtas e o detalhe na tela. Falar 150 caracteres em vez de 300 corta a conta da ElevenLabs pela metade. O custo que exige disciplina é o modo repouso: se o VAD em repouso disparar com TV ou conversa ambiente, os minutos sobem. Por isso o repouso fica desligado por padrão no celular, e a telemetria precisa contar os minutos de socket em repouso.

## Migração em doze passos, sem quebrar a suíte

O princípio é o da auditoria de arquitetura: cada passo preserva o comportamento **atrás da fachada `VoiceInput`**. O construtor `(speech, update, submit, authorizeHandsFree, voice)` e o `InputState`, que os testes usam (`tests/support/voiceInputHarness.ts:1-30`), não mudam até o fim. Os testes lentos atuais (voice-awake, voice-barge, voice-input, voice-engine-default) continuam como testes da fachada, e cada módulo extraído ganha testes rápidos próprios. As mudanças de comportamento deliberadas ficam atrás de flags.

| Fase | Entrega | Testes | Critério de saída |
|---|---|---|---|
| **0. Instrumentar** (1–2 dias) | Logar `onstart`, `onend`, `no-speech`, reinícios e pedidos de `getUserMedia`; painel `?debug=voz` com buffer em memória; rodar o teste A/B no seu Android | Linha de base de `npm test` e `test:web:browser` gravada; nenhum teste muda | Causa do Android confirmada com log, não com hipótese |
| **1. Remendo Android** (2–4 dias) | No perfil touch + motor do navegador: **modo turno** (fechar a track antes de `recognition.start()`, `continuous=false`, estado por `onspeechstart`/`onresult`); finais filtrados por `confidence > 0` e por prefixo repetido; **3 sessões sem resultado = falha recuperável**; "Tocar para falar" abre a janela acordada direto; TTS em half-duplex nesse perfil | Novos cenários no harness: finais duplicados, sessões mudas, perfil touch; os antigos intactos | Comando falado chega inteiro no seu Android, mesmo ainda com Web Speech |
| **2. Sonda e telemetria** | Módulo puro `CapabilityProbe` + eventos tipados; só alimenta o diagnóstico | Unitários novos | Painel mostra perfil e degraus pulados |
| **3. AudioEngine, MicSession, LevelMeter** | Extrair `open/release/sample/level`; um `AudioContext` compartilhado com fallback `webkit`; `audio-level.ts` e chimes migrados | Mocks globais existentes continuam valendo | Um só contexto por sessão |
| **4. TurnManager** | FSM pura com relógio injetado (janela, pausa, dedupe, `sleepPending`, barge) | Asserções de awake/barge portadas para relógio falso; testes lentos mantidos | Zero temporizadores soltos em `VoiceInput` |
| **5. Interface SpeechToText** | `WebSpeechProvider` (local/navegador) embrulhando `recognize()`; `SttError` tipado | `RecognitionMock` satisfaz o provedor sem mudança | Suíte verde sem alteração de asserções |
| **6. Escada de fallback** | Objeto ladder substitui o getter `engine` e `recognitionFailed`; local→navegador continua o primeiro par | voice-engine-default e voice-awake passam como estão | Degraus registrados com motivo |
| **7. Microfone aberto em `Dispatching`** | Manter a track entre turnos, atrás de flag | Asserções que esperam `live = 0` no processamento atualizadas; teste de **um `getUserMedia` por sessão** | Nenhuma reabertura por turno |
| **8. Push-to-talk** | Segurar o botão "Clique para falar", pressão longa no toque, barra de espaço | Cenário Playwright com emulação móvel | PTT funciona com qualquer provedor |
| **9. Provedor em nuvem** | `/api/voice/stt-token`, CSP condicional, AudioWorklet PCM 16 kHz, pre-roll, adaptador Deepgram Flux atrás de `VOID_STT_PROVIDER=deepgram` | Servidor WS falso, contrato da rota, CSP, Chromium com WAV falso | Turnos completos no Android e no iPhone pela nuvem; WER aceitável nas suas gravações |
| **10. Saída no AudioContext compartilhado** | TTS em PCM agendado, `GainNode` para duck, `AnalyserNode` para as partículas, sequência `audioSession` no iOS; MSE/`<audio>` e `speechSynthesis` como degraus | Testes de TTS atuais + cenários de interrupção | Fala audível no iPhone com chave de silêncio e microfone aberto (ou aviso explícito) |
| **11. Perfis como padrão** | Celular → toque abre a sessão + nuvem; iOS → half-duplex; remover as duplicatas de lógica de motor em `console.tsx:192-203` | Emulação Pixel/iPhone; projetos Firefox/WebKit | Matriz de aparelhos reais aprovada |
| **12. Opcionais** | APK Capacitor com serviço de primeiro plano; tray Electron; detector acústico | Próprios | Só se a sessão por toque não bastar |

As fases 0 e 1 rendem resultado em dias e mantêm o Web Speech. Servem para confirmar o diagnóstico e devolver a voz ao seu celular enquanto a refatoração acontece. Mas são um remendo sobre um comportamento do Android documentado só por relatos antigos e que pode mudar a qualquer atualização do Chrome ou do app Google. A fase 9 é a que tira o VOID dessa dependência.

## Conclusão

A falha no Android parece um bug de plataforma, mas é sintoma de uma escolha de arquitetura: o VOID deixou o navegador ser dono do microfone e construiu o próprio VAD, o medidor das partículas e o barge-in em cima de uma segunda captura que o sistema podia silenciar sem avisar. Quando o VOID passa a ser dono da captura, todas essas peças passam a funcionar em qualquer aparelho. O STT vira um consumidor substituível de PCM, e a privacidade deixa de depender de um pacote on-device que nenhum celular tem. Ela passa a depender de regras que o próprio VOID controla: socket aberto só depois do toque ou do VAD, fechado no fim do turno, sem guardar áudio. O degrau Web Speech local continua disponível para quem quer zero envio no desktop.

A segunda lição é de produto. Nos celulares, o gesto é a wake word e a janela de 5 minutos é a conversa, e o iPhone pede half-duplex em vez de full-duplex por causa de um bug de roteamento que a Apple não corrigiu em seis versões. Projetar para essas regras, e não contra elas, sai mais barato e mais confiável do que um APK ou uma wake word sempre ligada. O APK fica como upgrade consciente para um único desejo: chamar "void" com a tela desligada. A próxima ação concreta é a Fase 0 no seu telefone. O log de cinco minutos com `chrome://inspect` decide se o remendo da Fase 1 basta como ponte ou se vale ir direto para a nuvem.
