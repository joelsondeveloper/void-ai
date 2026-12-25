# Ensine o VOID a ouvir só você

O VOID confunde ruído, eco e outras vozes com comandos por três motivos estruturais: **dois microfones disputam a mesma fala**, **o fim de turno é decidido só pelo volume** e **a voz do próprio VOID toca fora do grafo de áudio que a escuta controla**. Trocar limiares não resolve nenhum dos três. A ordem que funciona começa por uma fundação gratuita: um único dono do microfone, com AudioWorklet e telemetria, e a CSP liberada para WASM. Em seguida entram o **Silero VAD (via `@ricky0123/vad-web`) com limiares bem mais rígidos que os padrões**, o cancelamento de eco `echoCancellation: "all"` (Chrome 141+) e um barge-in em dois estágios que só interrompe quando a fala vira pedido. O terceiro passo, que custa dinheiro e precisa da sua aprovação, é o **Deepgram Flux Multilingual**: fim de turno por modelo em português, aberto direto do navegador com token temporário. É ele que acaba com os cortes no meio do pensamento e devolve áudio de verdade ao Android. Só com a cadeia de áudio estável entra a **verificação do dono**: embeddings WeSpeaker CAM++ em ONNX rodando no aparelho, pontuando a frase inteira e calibrados para **nunca ignorar o Joelson**, com confiança acumulada dentro da janela de 5 minutos. É um filtro de atenção, não autenticação. Por último vem uma wake word acústica treinada para "void" (LiveKit WakeWord ou Hey Buddy), confirmada pelo texto do STT e pela voz do dono. Os modelos locais custam zero. O STT fica entre **~US$2 e ~US$33 por mês** conforme o tempo de socket aberto, e o crédito de US$200 da Deepgram cobre de meio ano a quase dois anos. Pela LGPD, a impressão de voz é dado biométrico sensível: no uso pessoal a lei não se aplica, mas para a v1 pública o desenho certo é consentimento destacado, armazenamento só no aparelho e um botão "Apagar minha voz".

## Três falhas de arquitetura explicam quase todo erro de escuta

A auditoria do commit `e8c428e` mostra que o problema não está nos números, e sim em quem controla o áudio. O primeiro defeito são **os dois microfones**. No desktop, com o motor "serviço do navegador" (o padrão quando não há pacote pt-BR local), o reconhecedor só recebe a track do VOID no motor local: `if (local) recognition.start(track); else recognition.start();` (`web/app/voice-input.ts:1025-1027`), e o mock de navegador fixa esse contrato (`web/browser/voice-input-scenarios.mjs:35-36`). Na prática, a track com AEC/NS/AGC aberta pelo VOID (`web/app/mic-session.ts:4-5`) alimenta só o medidor, o VAD por energia e o gatilho de barge-in. **A transcrição vem de uma segunda captura, aberta pelo Chrome**, e ninguém sabe se ela passa pelo cancelamento de eco. Durante o barge-in, o reconhecedor escuta por essa captura própria, não pela track tratada (`web/app/voice-input.ts:1025-1027`). No Android a disputa é pior: o teste A/B no Android 10 / Chrome 158 confirmou que o reconhecedor fica surdo, sem erro, quando o `getUserMedia` do VOID está aberto (`docs/voice.md:18-25`). Por isso o perfil touch nunca abre o microfone (`web/app/voice-input.ts:412`, `web/app/recognizer-turn.ts:28-30`), o nível das partículas é sintético (`web/app/voice-input.ts:705-708`) e **o VOID não tem acesso a nenhuma amostra de áudio no celular**.

O segundo defeito é **o fim de turno decidido só pelo volume**. O único VAD é um `NoiseGate` de RMS amostrado a cada 40 ms, com piso no percentil 30 do primeiro 1,5 s e limiar `min(0.08, max(0.006, ruído×2.5, ruído+0.006))` (`src/web/voice-listening.ts:157-194`). Três quadros altos (120 ms) já contam como fala (`web/app/voice-input.ts:1106-1111`), e qualquer final do reconhecedor também conta, mesmo abaixo do limiar (`web/app/voice-input.ts:956-960`). O fim vem da pausa adaptativa: com o teto padrão de 2 s, uma frase de formato "completo" encerra após **800 ms de silêncio** e uma neutra após 1,3 s. Só um conector no fim ("e", "mas", "que") espera os 2 s inteiros (`src/web/voice-listening.ts:197-219`). Como "final" vale sempre que o navegador fecha um segmento (`web/app/voice-input.ts:1113`), e o navegador fecha segmentos em pausas curtas, **uma hesitação no meio do pensamento cai na regra dos 800 ms**. Para piorar, o microfone é liberado enquanto o VOID processa (`web/app/voice-input.ts:625-650`), então uma correção dita logo após o envio se perde. Há também um efeito colateral sutil: `NoiseGate.observe()` continua rodando durante a fala do VOID (`web/app/voice-input.ts:1094`). O eco residual sobe o piso, e com ele sobem o limiar do barge-in (`threshold*2`) e o de fala logo depois da resposta.

O terceiro defeito é que **o TTS toca num `<audio>` fora do `AudioContext` compartilhado**. Cada parte da ElevenLabs vira um `new Audio()` alimentado por `MediaSource` ou blob (`web/app/voice-controller.ts:542-545`). Só o medidor se conecta ao contexto, via `captureStream()` (`web/app/audio-level.ts:17-24`). Por isso o duck é um salto de `audio.volume` para 0,3, sem rampa de `GainNode` (`web/app/voice-controller.ts:78`, `207-212`). O `speechSynthesis` nem isso permite no meio da frase (`web/app/voice-controller.ts:456`). E o `stop()` destrói o elemento (`web/app/voice-controller.ts:480-499`), o que impede retomar a fala depois de uma interrupção falsa. A proteção contra a própria voz se resume a tempo e texto: 700 ms de guarda após o áudio começar, 280 ms de energia acima de `max(limiar×2, 0.025)` para abaixar o volume (`web/app/voice-input.ts:54-58`, `1095-1104`), um filtro textual que chama de "eco" qualquer coisa com ≥60% das palavras presentes na parte atual ou na anterior do TTS (`src/web/voice-listening.ts:228-249`, `web/app/voice-controller.ts:215-219`) e 350 ms de guarda depois que a fala termina (`web/app/voice-input.ts:637-646`). Respostas curtas ("ok", "sim"), eco parafraseado e reverberação depois dos 350 ms passam como comandos. Com a janela acordada, tudo isso é enviado: em `acordado`, toda frase reconhecida vai para o modelo e renova a janela (`src/web/voice-state.ts:97-107`).

A wake word e a CSP fecham o quadro. Dormindo, o reconhecedor roda contínuo e reinicia a cada 250 ms sobre tudo o que o microfone ouve, e com o motor do navegador esse áudio vai para o serviço de fala do navegador (`web/app/voice-input.ts:899`, `1001-1002`). O modo padrão `anywhere` acorda com "void" em qualquer ponto da frase e envia a frase inteira, e as formas fracas `boi`/`voi`/`voy` acordam no início (`src/web/voice-listening.ts:10-34`). A própria documentação reconhece os dois falsos disparos (`docs/voice.md:145-148`). Não existe verificação de locutor em lugar nenhum do código. Quanto à CSP, a página emite `connect-src 'self'` e `script-src 'self' 'nonce-…' 'strict-dynamic'` sem `'wasm-unsafe-eval'` nem `worker-src` (`web/proxy.ts:9-27`). Isso **bloqueia tanto o WebSocket da Deepgram quanto a compilação de WebAssembly** de que dependem o vad-web, o onnxruntime-web e qualquer modelo de voz. Scripts servidos por `/api/` herdam `default-src 'none'` (`src/web/api.ts:1116-1117`), e não existe pasta `web/public/` para hospedar modelos. A Permissions-Policy já libera `microphone=(self)` (`web/next.config.mjs:21-35`).

Os testes não pegam nada disso porque **nenhum teste usa áudio real**. O analyser falso devolve um nível constante, o Chromium sobe sem `--use-file-for-fake-audio-capture` (`web/browser/singularity.test.mjs:68`) e o eco é simulado como texto em maiúsculas (`web/browser/voice-listening-scenarios.mjs:158-209`). O trace do `?debug=voz` também não registra RMS, piso, limiar nem energia do barge-in (`src/web/voice-trace.ts:9-13`). Sem esses números, qualquer ajuste é chute.

## Um dono do microfone, cinco portões em série

A arquitetura alvo inverte a propriedade do áudio: **o VOID abre um único `getUserMedia` por sessão**, no `AudioContext` compartilhado que a Fase 3 já criou (`web/app/audio-engine.ts:7-40`), e tudo depois disso consome a mesma track. Um AudioWorklet (`PcmTap`) entrega quadros PCM 16 kHz para cinco portões em série. O primeiro é o **cancelamento de eco do navegador**. O segundo é o **VAD neural**, que decide se há fala. Com o VOID dormindo, o terceiro é a **wake word**. O quarto é a **verificação do dono**, que decide se a fala é do Joelson. O quinto é o **STT com fim de turno semântico**, que decide quando ele terminou. Durante a fala do VOID, um sexto mecanismo arbitra o barge-in em dois estágios. O `MicSession` atual já expõe `track` e `level()` sobre o contexto compartilhado (`web/app/mic-session.ts:8-30`), então é a costura natural para o `PcmTap`. As interfaces `SpeechToText`, `Vad`, `WakeDetector` e `TurnManager` estão especificadas na pesquisa do próprio repositório, mas **não existem em código** (auditoria, seção 5). Criá-las primeiro, com implementações falsas, é o que permite testar cada portão isoladamente.

O primeiro portão começa pelas restrições de captura. Desde o Chrome 141, `echoCancellation` aceita `"all"`, que remove do microfone **todo o áudio que o sistema toca**, inclusive o `<audio>` da ElevenLabs. O recurso saiu para Windows, Mac, Linux, ChromeOS, Android e WebView ([blink-dev: Intent to Ship](https://groups.google.com/a/chromium.org/g/blink-dev/c/x5nfoaUAUWY)). Pelo MDN, `true` significa que o navegador decide, com obrigação de cancelar pelo menos o áudio remoto do WebRTC e apenas a recomendação de tentar "all" ([MDN echoCancellation](https://developer.mozilla.org/en-US/docs/Web/API/MediaTrackConstraints/echoCancellation)). Historicamente, o Chromium não cancelava o áudio local de Web Audio, daí o truque de passar a saída por um loopback de `RTCPeerConnection` ([DEV: Echo cancellation with Web Audio API and Chromium](https://dev.to/focused_dot_io/echo-cancellation-with-web-audio-api-and-chromium-mh3)). A troca é pequena: pedir `{ ideal: "all" }`, ler `track.getSettings().echoCancellation` e registrar no trace o que o navegador concedeu.

```ts
// MicSession: único getUserMedia da sessão
{ audio: { channelCount: 1, echoCancellation: { ideal: "all" },
           noiseSuppression: true, autoGainControl: true } }
// MicVAD (vad-web): getStream devolve a track acima; nunca abre outra
{ model: "v5", positiveSpeechThreshold: 0.55, negativeSpeechThreshold: 0.4,
  minSpeechMs: 300, preSpeechPadMs: 400, redemptionMs: 700 }
```

O segundo portão é o **Silero VAD via `@ricky0123/vad-web`**. Os padrões do `MicVAD` são permissivos de propósito, 0,3/0,25 com `redemptionMs` de 1.400 ([vad-web API](https://docs.vad.ricky0123.com/user-guide/api/)), e isso por si só explica muita reação a ruído. O próprio pacote usa 0,5/0,35 no modo não tempo real, e o exemplo da OpenAI usa 0,5 ([OpenAI Realtime VAD](https://developers.openai.com/api/docs/guides/realtime-vad.md)). O ponto de partida acima, com positivo ~0,5–0,6, negativo ~0,35–0,45 e `minSpeechMs` 250–400, é uma inferência a calibrar com gravações suas. O algoritmo explica por que esses parâmetros importam. Ele reamostra para 16 kHz e usa quadros de 512 amostras (~32 ms) no v5/v6 contra 1.536 (~96 ms) no legado. Entra em "falando" quando um quadro passa do limiar positivo, sai só depois de `redemptionMs` abaixo do negativo e marca como `onVADMisfire` o segmento com menos de `minSpeechMs` de fala real ([vad-web algorithm](https://docs.vad.ricky0123.com/user-guide/algorithm/)). Use `model: "v5"` ou `"v6"`, nunca o legado. Passe um `getStream` próprio para o vad-web **reaproveitar a track do `MicSession`** em vez de abrir um terceiro microfone. E não jogue o `NoiseGate` fora: ele vira um segundo critério (fala exige probabilidade Silero acima do limiar **e** energia acima do piso), com o piso **congelado enquanto o TTS toca** para o eco não contaminá-lo. O modelo Silero tem ~2 MB e processa um bloco de 30 ms em menos de 1 ms numa thread de CPU nativa ([silero-vad README](https://raw.githubusercontent.com/snakers4/silero-vad/v6.2.3/README.md)). No WASM de um Android modesto pode ser várias vezes mais lento, e isso não foi medido.

Supressão neural de ruído fica de reserva. O `noiseSuppression` do Chrome é gratuito e controla também efeitos de hardware em algumas plataformas ([Chrome blog](https://developer.chrome.com/blog/disabling-hardware-noise-suppression/)). Se o VAD ainda disparar com ventilador ou TV depois da calibração, o próximo degrau é RNNoise em AudioWorklet, leve o bastante para Android ([@sapphi-red/web-noise-suppressor](https://www.npmjs.com/package/@sapphi-red/web-noise-suppressor)), ou o DeepFilterNet3 empacotado para navegador, Apache-2.0/MIT e mais pesado ([deepfilternet3-noise-filter](https://cdn.jsdelivr.net/npm/deepfilternet3-noise-filter@1.3.0/README.md)). Qualquer supressor muda o timbre que chega ao verificador. Por isso ele tem de ser decidido **antes** do cadastro da voz, nunca depois.

### O barge-in passa a exigir pedido, não barulho

O barge-in em dois estágios copia o que os frameworks de produção convergiram em fazer, e coincide com o que você já pediu: interromper só quando a fala vira pedido, não por ruído (preferência registrada na memória do projeto). O LiveKit usa por padrão duração mínima de 0,5 s, timeout de interrupção falsa de 2 s e retomada da fala quando nenhuma transcrição chega nesse prazo ([LiveKit turn-taking](https://docs.livekit.io/agents/logic/turns/tuning.md)). O Pipecat descarta o áudio não tocado, grava no contexto só o texto efetivamente falado e oferece `MinWordsUserTurnStartStrategy(min_words=3)` para "ok" e "é" não interromperem ([Pipecat interruptions](https://docs.pipecat.ai/pipecat/fundamentals/interruptions.md)). No VOID, o **estágio provisório** dispara com `onSpeechStart` fora da janela de guarda (~200–500 ms após cada início de áudio) e abaixa o TTS em ~12 dB. O **estágio de confirmação** exige `onSpeechRealStart` (≥300–500 ms de fala), pelo menos duas palavras parciais que não sejam backchannel ("uhum", "aham", "tá", "sim", "ok", lista pt-BR inferida), nenhuma coincidência com o texto que o TTS está falando e, quando a verificação existir, um placar de dono não negativo. Um misfire, um backchannel ou um eco devolvem o volume. Uma interrupção sem transcrição em ~2 s **retoma a fala do ponto onde parou**. Para isso, o `stop()` de hoje precisa virar `pause()` com o buffer preservado até a confirmação. O filtro textual atual (`bargeVerdict`) continua como camada de eco, agora alimentado pela track com AEC. Vale acrescentar uma checagem barata de correlação entre o envelope do microfone e o envelope de saída, que já é medido via `captureStream()`. No `speechSynthesis`, que não abaixa no meio da frase e cuja referência de AEC é desconhecida, o barge-in por voz deve ficar **desligado**.

## Deepgram Flux acaba com os cortes e devolve o áudio ao Android

O fim de turno por modelo é a única correção real para "não cortar no meio do pensamento". O **Flux Multilingual (`flux-general-multi`) está em GA desde 29/04/2026, com português entre os idiomas de lançamento** ([Deepgram blog](https://deepgram.com/blog/introducing-flux-multilingual.md)). `pt-BR` é aceito e cai para `pt`, e `language_hint` pode ir na query ou mudar no meio do stream ([Flux language prompting](https://developers.deepgram.com/docs/flux/language-prompting)). O controle é fino. `eot_threshold` vai de 0,5 a 1,0 (padrão 0,7). `eager_eot_threshold` vai de 0,3 a 0,9 e liga os eventos `EagerEndOfTurn`/`TurnResumed`. `eot_timeout_ms` vai de 500 a 60.000 ms (padrão 5.000) e força o fim depois de silêncio longo. A Deepgram publica o preset de alta confiabilidade (0,85 / 8.000 ms) e o de baixa latência (eager 0,4 / 0,7 / 6.000 ms) ([Flux configuration](https://developers.deepgram.com/docs/flux/configuration)). Para o VOID, comece pelo **de alta confiabilidade**. Use o `EagerEndOfTurn` só para aquecer o pedido ao modelo e dispare o envio apenas no `EndOfTurn`, porque o orquestrador executa ferramentas com efeito colateral, e uma chamada especulativa desfeita por `TurnResumed` pode já ter agido. A pausa adaptativa atual vira rede de segurança, e o teto de 45 s continua.

A conexão dispensa WebSocket na Vercel. Uma rota `POST /api/voice/stt-token` chama `/v1/auth/grant` com a chave guardada no servidor e devolve um JWT. O TTL padrão é 30 s, configurável até 3.600 s, e **o token só precisa ser válido na abertura do socket**: a conexão pode durar mais que ele ([Deepgram token auth](https://developers.deepgram.com/docs/token-based-authentication)). O navegador abre `wss://api.deepgram.com/v2/listen?model=flux-general-multi&language_hint=pt&encoding=linear16&sample_rate=16000` com o PCM do `PcmTap`, e a CSP ganha `wss://api.deepgram.com` no `connect-src`, só quando o provedor estiver ligado. Uma incerteza concreta fica para o primeiro teste: a documentação de navegador mostra o subprotocolo `token, <API_KEY>` ([Sec-WebSocket-Protocol](https://developers.deepgram.com/docs/using-the-sec-websocket-protocol)), mas não diz se o JWT vai como `bearer` ou `token`. O SDK JS ou um teste rápido resolvem.

O efeito mais importante não está no texto. **Com o VOID dono da captura, o Android passa a ter áudio**, e com ele VAD real, nível real nas partículas e, mais adiante, verificação do dono. O caminho touch de hoje, uma sessão Web Speech por toque com o microfone fechado para o VOID, não oferece nenhuma dessas coisas. A **AssemblyAI** é a alternativa séria: STT-3.7-Realtime com português e fim de turno por modelo a US$0,30/h (US$0,45/h na variante Agent, recomendada para agentes multilíngues), US$50 de crédito e modos `min_latency`/`balanced`/`max_accuracy` com `min_turn_silence`/`max_turn_silence` ([AssemblyAI pricing](https://www.assemblyai.com/pricing.md), [AssemblyAI boas práticas](https://www.assemblyai.com/docs/voice-agent-best-practices)). A interface `SpeechToText` faz a troca custar um adaptador. O Soniox é mais barato (a partir de US$0,12/h, com endpointing "semântico"), mas tem documentação pública mais rala ([Soniox](https://soniox.com/speech-to-text/use-cases/voice-agents/portuguese)). Os modelos de streaming baratos da OpenAI **não têm detecção de turno** ([OpenAI gpt-live-transcribe](https://developers.openai.com/api/docs/models/gpt-live-transcribe.md), [OpenAI VAD](https://developers.openai.com/api/docs/guides/realtime-vad.md)). Ninguém publica um WER independente de pt-BR conversacional para esses provedores, então **o teste decisivo é com gravações suas**, com sotaque pernambucano e jargão misturado.

Se o Deepgram não for aprovado, o **Smart Turn v3.2** é o plano B gratuito. É BSD-2, só áudio, 8M parâmetros (8 MB em ONNX int8), cobre português entre 23 idiomas, recebe até 8 s de PCM 16 kHz e roda em ~10–100 ms de CPU ([pipecat-ai/smart-turn](https://github.com/pipecat-ai/smart-turn), [model card](https://huggingface.co/pipecat-ai/smart-turn-v3/raw/main/README.md)). Quando o VAD vir uma pausa, o VOID entrega a frase ao modelo num Worker, e se ele disser "incompleto", continua ouvindo. O custo é portar o log-mel estilo Whisper para JS, já que não há exemplo oficial de navegador. Os detectores do LiveKit pesam 300–400 MB e ficam presos ao SDK de agentes, o que os torna inviáveis aqui ([LiveKit turn detector](https://docs.livekit.io/agents/build/turns/turn-detector.md)).

## A voz do dono decide a atenção, não a permissão

A verificação de locutor entra como **portão entre "frase capturada" e `submit()`**, e também antes de aceitar a wake word dormindo. É exatamente o ponto que a auditoria aponta como encaixe natural. Ela exige o PCM da frase, portanto depende do `PcmTap`, e **não funciona no caminho touch atual**, onde o VOID não tem áudio nenhum. O modelo recomendado é o **WeSpeaker CAM++ (variante não-LM) em ONNX**: 7,2M parâmetros e **0,65% de EER no VoxCeleb1-O** ([3D-Speaker README](https://raw.githubusercontent.com/modelscope/3D-Speaker/main/README.md)), com ONNX pronto no zoo do WeSpeaker ([WeSpeaker pretrained.md](https://github.com/wenet-e2e/wespeaker/blob/master/docs/pretrained.md)). A variante não-LM importa. O WeSpeaker diz que o ajuste "large margin" funciona melhor em áudio acima de ~3 s, e os comandos do VOID têm 0,5–2 s. O ResNet34 (6,34M, ~1% EER) é o substituto equivalente. A licença é permissiva, mas as fontes divergem: o pretrained.md diz que os modelos seguem a licença do VoxCeleb, CC BY 4.0, que exige atribuição, enquanto o repositório no HF marca apache-2.0 ([HF Wespeaker resnet34](https://huggingface.co/Wespeaker/wespeaker-voxceleb-resnet34)). O tamanho estimado é de ~28 MB em fp32 e ~7–8 MB em int8. É uma conta por parâmetro que não foi conferida nos arquivos.

O ponto que mais pesa no esforço é o **front-end de fbank**. Os ONNX do WeSpeaker e do 3D-Speaker esperam log-mel Kaldi de 80 dimensões, janela de 25 ms, salto de 10 ms e normalização de média por frase. Isso é o padrão dos dois toolkits, mas não foi conferido nesta pesquisa. Há dois caminhos. O primeiro é escrever ~150 linhas de TypeScript e validá-las contra `torchaudio.compliance.kaldi.fbank`, porque um desvio silencioso dos padrões Kaldi piora o EER sem dar erro. O segundo é expor o extrator de embeddings de um build WASM do **sherpa-onnx** (Apache-2.0), que já roda diarização no navegador com fbank compatível ([sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx)). Se a API WASM expõe esse extrator diretamente, ninguém verificou. Para um protótipo de uma tarde, o `Xenova/wavlm-base-plus-sv` via Transformers.js faz a extração sozinho. O exemplo mostra ~0,96 para a mesma pessoa contra ~0,62 para outra ([HF Xenova/wavlm-base-plus-sv](https://huggingface.co/Xenova/wavlm-base-plus-sv)), mas o modelo é um transformer bem mais pesado e só serve para validar a ideia.

A precisão em comandos curtos é o obstáculo real. Num estudo com ResNet34, o EER no VoxCeleb1 vai de **1,96% com a frase inteira a 3,47% em 2 s e 8,04% em 1 s**. No campo distante (VOiCES), vai de 5,31% a **16,26% em 1 s** ([Gusev et al., arXiv 2002.06033](https://arxiv.org/pdf/2002.06033)). Daí saem cinco regras de desenho, inferidas da literatura e não de uma fonte única. **Pontue a frase inteira** no fim do turno, nunca fragmentos de 0,5 s. Acumule ao menos ~1,5–2 s quando precisar decidir antes, como no barge-in. **Cadastre bem**: 5–10 frases de 3–6 s em português natural, perto do microfone e a ~2 m, pela mesma cadeia de áudio (as mesmas restrições AEC/NS/AGC) que será usada na verificação. Guarde um centróide normalizado e os embeddings individuais. **Calibre para nunca ignorar o dono**: pontue frases suas que ficaram de fora do cadastro e áudio de impostores (TV, outras vozes, clipes públicos em PT) e escolha o limiar com falsa rejeição baixa, aceitando alguns falsos aceites. Comece em torno de 0,5–0,6 de cosseno, heurística que precisa ser calibrada, ofereça um controle de sensibilidade e normalize o placar com AS-norm contra uma coorte pequena embarcada como vetor. **Use confiança de sessão**: depois de uma frase aceita com folga, o limiar relaxa para as seguintes dentro da janela de 5 minutos, e uma frase na zona cinzenta é aceita se a sessão já está confiável. **Atualize com cautela**: só frases com placar bem acima do limiar e SNR limpo entram na impressão, com o centróide original como âncora contra deriva ou contaminação pela TV.

Não há benchmark de CAM++ em onnxruntime-web no celular. A estimativa de dezenas de ms no laptop e ~50–200 ms num Android intermediário para 2 s de áudio não foi medida. Como o modelo roda uma vez por frase, numa Web Worker, e em paralelo com o STT que já está transcrevendo, a latência adicional percebida tende a ser pequena. WASM fica como padrão e WebGPU como opção. Quantização int8 muda os embeddings e exige recalibrar.

Duas fronteiras precisam ficar explícitas. A primeira é segurança: **replay e clonagem passam**. Um áudio de WhatsApp, um vídeo seu na TV ou um TTS clonado com poucos segundos de voz pública serão aceitos, e nenhum dos cartões de modelo afirma robustez a spoofing ([SpeechBrain ECAPA](https://huggingface.co/speechbrain/spkrec-ecapa-voxceleb)). A verificação decide se o VOID presta atenção, nunca se uma ação perigosa acontece. As ações do agente desktop que você planeja (apagar arquivos, enviar mensagens; registro da memória do projeto) continuam exigindo confirmação na tela. A segunda é a LGPD. Embedding de voz vinculado a uma pessoa é **dado biométrico, portanto sensível** (art. 5 II). O tratamento exige consentimento "de forma específica e destacada, para finalidades específicas" (art. 11 I), revogável a qualquer momento (art. 8 §5), com direito à eliminação (art. 18 VI). Para uso "exclusivamente particular e não econômico" a lei não se aplica (art. 4 I) ([Lei 13.709/2018](https://www2.camara.leg.br/legin/fed/lei/2018/lei-13709-14-agosto-2018-787077-normaatualizada-pl.html)). Como a v1 vai ser aberta a outras pessoas (memória do projeto), o desenho deve nascer pronto para isso. A impressão de voz fica **só no aparelho** (IndexedDB/OPFS, opcionalmente cifrada com WebCrypto) e nunca vai para Neon, Supabase ou Vercel. Uma tela de consentimento dedicada diz "reconhecer sua voz para ignorar outras vozes; não é autenticação". O áudio bruto do cadastro é apagado depois de virar embedding. Um botão **"Apagar minha voz"** remove tudo e desliga o filtro. Os embeddings de outras pessoas, calculados de passagem, nunca são guardados. A base legal é consentimento, e não a exceção de autenticação do art. 11 II g, porque o VOID não autentica ninguém. A ANPD abriu em 2025 uma tomada de subsídios sobre dados biométricos ([Participa+Brasil TS 01/2025](https://www.gov.br/participamaisbrasil/ts-dados-biometricos)). Uma regulação final de 2026 não foi localizada. Isso tudo convive com a regra que já existe no repositório, de que áudio nunca sai da página nem vai para logs (`docs/voice.md:333-335`). Com STT em nuvem, a voz passa a sair da página, e a v1 precisa de um aviso para isso também.

### A wake word acústica fecha a porta com três trancas

Uma wake word treinada para "void" vem por último porque depende das peças anteriores. O caminho nativo de navegador mais maduro é o **LiveKit WakeWord v2**: cliente JS `@livekit/wakeword` sobre onnxruntime-web, modelo ONNX de ~7 MB, 89% de detecção a 0,5 falso alarme por hora no benchmark do próprio fornecedor e treino por TTS com `--language` ISO ([LiveKit Wakeword](https://docs.livekit.io/agents/multimodality/audio/wakeword.md)). Há três ressalvas. Os hard negatives automáticos só existem para inglês, o treino exige um projeto LiveKit Cloud no plano Build, e a licença não está declarada na página. O **Hey Buddy** é a rota totalmente aberta: código e modelos Apache-2.0, runtime de navegador de 90 kB mais um AudioWorklet de 1 kB, treino com 100 mil positivos e 100 mil adversariais gerados pelo Piper. Mas é voltado ao inglês, e o treino só roda em Linux ([Hey Buddy](https://huggingface.co/benjamin-paine/hey-buddy/raw/main/README.md)). O openWakeWord não tem runtime de navegador, e seus modelos prontos são não comerciais ([openWakeWord](https://raw.githubusercontent.com/dscripka/openWakeWord/HEAD/README.md)). O plano gratuito da Picovoice acabou em 30/06/2026 ([Home Assistant Community](https://community.home-assistant.io/t/fyi-picovoice-confirmed-free-tier-accesskeys-will-stop-working-after-june-30-2026/1012744)).

"Void" é uma sílaba só, a pior condição para falsos aceites, e nenhum número publicado cobre palavras tão curtas. O desenho compensa isso com três trancas. Primeiro, o detector acústico roda com limiar alto. Ao disparar, o VOID abre o STT com pre-roll de ~2 s e exige "void" no texto, reforçado como keyterm. Por fim, a verificação do dono pontua a mesma frase. Os positivos de treino devem incluir pronúncias pt-BR ("vóid", "vói-dji") geradas com vozes Piper pt_BR e com a própria ElevenLabs. Os hard negatives entram à mão: "vou", "voz", "boi", "voi", "avoid", "vale". Com as três trancas, as formas fracas da lista atual podem sair, e o modo `anywhere` deixa de ser perigoso, já que só a voz do dono mencionando "void" acorda o VOID. Há um ganho de privacidade e custo junto: dormindo, **nenhum áudio sai do aparelho** até a palavra ser detectada localmente. Hoje sai tudo, para o serviço do navegador.

## O Android fica em half-duplex até provar o contrário

O celular tem limites que nenhum ajuste de limiar contorna, e o plano precisa tratá-los como requisitos. No caminho touch atual (Web Speech por toque), **o VOID não recebe áudio**. Abrir `getUserMedia` ao mesmo tempo deixa o reconhecedor surdo (`docs/voice.md:18-25`). Nesse caminho, portanto, não há VAD neural, verificação do dono nem controle de AEC: o fim do turno é decidido pelo reconhecedor do Android (`web/app/recognizer-turn.ts:52`). Só a Fase 3 (STT em nuvem com captura própria) traz essas camadas ao celular. O barge-in já é half-duplex no touch (`web/app/voice-input.ts:621-623`), e deve continuar assim por padrão mesmo depois da nuvem. O AEC do Android varia muito de aparelho para aparelho, e TTS alto no viva-voz costuma vazar. Os próprios frameworks oferecem modos de mute durante a fala do bot, como o `AlwaysUserMuteStrategy` do Pipecat ([Pipecat user turn strategies](https://docs.pipecat.ai/server/utilities/user-turn-strategies)). O toque na tela continua sendo a interrupção (`web/app/console.tsx:477-498`). O barge-in por voz só deve ser liberado por aparelho, depois de um teste de eco que passe. O documento do Chrome 141 inclui o Android para `"all"`, mas não há medição de como ele funciona lá. Também não há medição de CPU do onnxruntime-web em Android de entrada, e o VAD roda continuamente enquanto o microfone está aberto. A primeira entrega no celular precisa medir ms por quadro e consumo de bateria antes de ligar Silero e verificação juntos. O TEN VAD (277 KB na web) seria a saída leve, mas sua licença "Apache 2.0 com condições adicionais" precisa ser lida antes ([TEN VAD](https://github.com/TEN-framework/ten-vad)).

## Métricas e testes transformam "parece melhor" em número

Nenhum framework publica metas padronizadas para essas taxas. As metas abaixo são propostas para o seu uso, e o mais importante é coletar os números antes de mexer. Os eventos vão para o `TraceType` do `?debug=voz`, o único lugar onde tipos novos precisam entrar: `vad.start|real_start|misfire|end` com probabilidade, RMS, piso e limiar; `barge.provisorio|confirmado|desfeito|retomado` com motivo e pico; `eco.rejeitado`; `verify.score` com placar, duração e decisão; `wake.acustico` com placar; `stt.eot` com tipo (`EndOfTurn`, `TurnResumed`, timeout); e `tts.primeiro_audio`. Como hoje, ficam de fora áudio e texto no envio remoto. A definição operacional de barge-in falso vem do LiveKit: interrupção sem transcrição em 2 s ([LiveKit](https://docs.livekit.io/agents/logic/turns/tuning.md)). A taxa de interrupção em X ms segue a medição descrita por Marcus Chen, em que o tempo da primeira sílaba até o silêncio do agente caiu de 380 ms para menos de 100 ms ([DEV](https://dev.to/realmarcuschen/voice-agent-latency-is-a-lie-the-number-you-care-about-is-barge-in-interrupt-rate-38fc)). A latência de resposta segue a NVIDIA: do último quadro do usuário ao primeiro quadro do agente, em p50/p95 ([NVIDIA metrics](https://docs.nvidia.com/nemo/labs-voice-agent/reference/evaluation/metrics-dictionary.md)).

| Métrica | Como medir | Meta proposta |
|---|---|---|
| Disparos falsos dormindo | wakes por hora com TV/conversa ambiente | < 1/h com KWS; hoje sem medição |
| Wake perdido | "void" dito 50 vezes a 1 m e a 3 m | ≤ 5% |
| Eco virando comando | comandos enviados por 10 min de TTS em caixa de som | 0 no desktop |
| Barge-in falso | provisórios sem transcrição em 2 s / total | < 10% e sempre com retomada |
| Latência de barge-in | primeira sílaba → TTS abaixado, p50/p95 | p95 < 300 ms |
| Corte prematuro | turnos em que o usuário fala de novo < 2 s depois do envio | < 3% |
| Dono ignorado (FRR) | frases do Joelson rejeitadas pelo verificador | < 2% com confiança de sessão |
| Outra voz aceita (FAR) | clipes de TV e de família aceitos | < 10% (é filtro, não tranca) |
| Custo de CPU | ms por quadro de VAD e por verificação, no seu Android | medir antes de fixar meta |
| Minutos de STT | socket aberto acordado vs. dormindo, por dia | dormindo = 0 com KWS |

Os testes precisam de áudio de verdade pela primeira vez. Nos **unitários**, as interfaces `Vad`, `Verifier` e `SpeechToText` recebem fixtures de quadros, e o `TurnManager` ganha relógio falso (Fase 4 do roadmap). Inclua um teste de paridade do fbank contra `torchaudio` com três arquivos. No **navegador**, o Chromium sobe com `--use-fake-device-for-media-stream --use-file-for-fake-audio-capture=cena.wav` numa sequência silêncio → ventilador → "void, abre o uso" → silêncio, verificando VAD, piso congelado durante o TTS, duck sobre `AnalyserNode` real e **um único `getUserMedia` por sessão** (o `mock.requests` já conta isso). Um **servidor WebSocket falso** emite parciais, `EagerEndOfTurn`, `TurnResumed` e `EndOfTurn`, e há testes de contrato para a rota de token (a chave nunca vaza) e para a CSP condicional. A **regressão offline** roda os clipes de ruído e de TTS gravados no seu Android pelo `NonRealTimeVAD` para ajustar limiares sem aparelho. Uma regra de privacidade vale aqui: **gravações da sua voz não entram no repositório**, que vai ficar público na v1. Ficam numa pasta ignorada pelo git, e o CI usa vozes sintéticas ou clipes públicos. Antes de tudo, rode `npm test` e `npm run test:web:browser` e guarde a linha de base, já que a aprovação no `e8c428e` não foi verificada.

## Seis fases, duas paradas para aprovação

Cada fase preserva a fachada `VoiceInput` e entra atrás de flag, seguindo o princípio que a suíte atual já sustenta. As paradas marcadas pedem decisão sua porque custam dinheiro, mudam a superfície de segurança ou tratam dado biométrico.

| Fase | Entrega | Critério de saída | Aprovação/custo |
|---|---|---|---|
| **1. Fundação** | Linha de base dos testes; trace com `vad.*`/`barge.*`/RMS/piso; `PcmTap` em AudioWorklet sobre o `MicSession`; microfone aberto entre turnos (Fase 7 do roadmap); CSP com `'wasm-unsafe-eval'` e `worker-src 'self' blob:`; `web/public/models/`; teste de `recognition.start(track)` com o motor do navegador no desktop | Uma semana de números reais de eco, piso e cortes; worklet e WASM carregando em produção | **Sim**: mudança de CSP; custo zero |
| **2. VAD, eco e barge-in** | vad-web v5 com `getStream` próprio e limiares calibrados; `echoCancellation: {ideal:"all"}`; piso congelado no TTS; barge-in em dois estágios com `pause()`/retomada; barge-in por voz desligado no `speechSynthesis`; regra de "completo" sem segmento fechado pelo navegador | Eco virando comando = 0 em 10 min; barge-in falso < 10%; CPU medida no Android | Não; zero |
| **3. STT com turno semântico** | `SpeechToText` + adaptador Deepgram Flux (preset 0,85/8.000 ms, keyterm "Void"), `/api/voice/stt-token`, `connect-src` condicional, VAD abrindo o socket com pre-roll; Android passa a usar captura própria; desktop dormindo segue no Web Speech até a Fase 5 | Corte prematuro < 3% nas suas gravações; turnos completos no Android | **Sim**: você cria `DEEPGRAM_API_KEY` na Vercel; crédito de US$200 |
| **4. Voz do dono** | Tela de consentimento; cadastro guiado; CAM++ ONNX em Worker; calibração com o seu áudio; confiança de sessão; "Apagar minha voz"; desligado por padrão | FRR < 2% em uma semana de uso; latência p95 medida | **Sim**: consentimento e cadastro feitos por você; zero |
| **5. Wake word acústica** | Modelo "void" (LiveKit WakeWord ou Hey Buddy) com negativos pt-BR; três trancas; remoção das formas fracas | < 1 disparo/h com TV; ≤ 5% de wakes perdidos | **Sim** se for LiveKit Cloud (plano Build); Hey Buddy é zero |
| **6. Opcionais** | Saída TTS em PCM no `AudioContext` (Fase 10 do roadmap) com `GainNode`; Smart Turn como segunda opinião ou plano B sem Deepgram; RNNoise se o ruído persistir | Só se as métricas pedirem | Zero |

A ordem tem uma lógica que não é óbvia. A verificação vem **depois** do VAD, do AEC e do STT porque o embedding depende da cadeia de áudio. Cadastrar a voz antes de trocar `echoCancellation`, supressor ou caminho de captura obrigaria a recadastrar e recalibrar. A wake word acústica vem por último porque só é segura com a verificação e a confirmação textual já funcionando. Ao contrário dela, o barge-in e o VAD não custam nada e atacam as reclamações mais frequentes, ruído e a própria voz. Por isso vêm primeiro.

## Custos e riscos cabem numa página

Os modelos locais (Silero, CAM++, Smart Turn, Hey Buddy) não custam nada além do download único, que fica em cache. O custo variável é o STT. A tabela usa os preços oficiais de 20/12/2026, com Flux Multilingual a **US$0,0078/min**, keyterm a +US$0,0013/min e US$200 de crédito sem validade nem cartão ([Deepgram pricing](https://deepgram.com/pricing.md)), e a AssemblyAI cobrando por hora de sessão ([AssemblyAI pricing](https://www.assemblyai.com/pricing.md)). Os cenários vão do socket aberto só nos turnos (~250 min/mês, perfil do relatório anterior) até 2 h/dia de streaming. O fornecedor cobra **o áudio transmitido, não só a fala**, então manter o socket aberto os 5 minutos inteiros multiplica a conta. É exatamente por isso que o VAD abre e fecha o socket.

| Item | ~250 min/mês (só turnos) | ~1.000 min (sessões de 5 min) | 1.800 min (1 h/dia) | 3.600 min (2 h/dia) |
|---|---|---|---|---|
| Deepgram Flux Multi | US$1,95 | US$7,80 | US$14,04 | US$28,08 |
| Flux + keyterm | US$2,28 | US$9,10 | US$16,38 | US$32,76 |
| Meses cobertos pelos US$200 (com keyterm) | ~88 | ~22 | ~12 | ~6 |
| AssemblyAI STT-3.7-Realtime (US$0,30/h) | US$1,25 | US$5,00 | US$9,00 | US$18,00 |
| AssemblyAI Agent (US$0,45/h) | US$1,88 | US$7,50 | US$13,50 | US$27,00 |
| Modelos locais, rota de token na Vercel | ~0 | ~0 | ~0 | ~0 |
| TTS ElevenLabs (não muda com este plano) | ~US$15 a 300 mil caracteres ([nineninesix](https://www.nineninesix.ai/blog/tts-api-pricing-comparison-2026)) | — | — | — |

Os US$200 cobrem cerca de 22.000 minutos de Flux com keyterm (US$200 ÷ US$0,0091). Em uso pessoal, isso é um ano ou mais sem tirar dinheiro do bolso, e o STT fica fora dos US$10 mensais do OpenRouter (valor da memória do projeto). Os preços promocionais da Deepgram não têm data de fim declarada.

| Risco ou item não verificado | Consequência | Mitigação |
|---|---|---|
| `'strict-dynamic'` vs. `audioWorklet.addModule`/`new Worker` sob a CSP atual | Worklet ou VAD não carregam em produção | Testar no build da Fase 1 antes de qualquer outra coisa |
| Subprotocolo do JWT da Deepgram (`bearer` vs `token`) | Socket recusado | Ler o SDK JS ou fazer um teste de 10 minutos |
| Qualidade de `"all"` no Android e AEC da captura interna do Web Speech | Eco persiste no celular | Half-duplex por padrão; liberar por aparelho |
| Versão e licença do vad-web; README do Silero diz MIT, selo diz CC BY-NC | Dúvida de licença na v1 | Conferir o LICENSE do repositório antes de publicar |
| Licença do LiveKit WakeWord e do VoxBlink2; "condições adicionais" do TEN VAD | Bloqueio na v1 pública | Preferir Hey Buddy/CAM++ VoxCeleb se não houver clareza |
| Tamanho real dos ONNX do CAM++ e fbank Kaldi em JS | Download maior; EER pior em silêncio | Medir arquivos; teste de paridade com torchaudio |
| EER de CAM++ em 1–2 s de português, e latência no Android | Dono ignorado ou VOID lento | Calibração própria, confiança de sessão, benchmark na Fase 4 |
| Falsos aceites de "void" (uma sílaba) | Disparos falsos | Três trancas; limiar alto |
| WER pt-BR conversacional do Flux; se é ajustado para pt-BR ou pt-PT | Transcrição ruim | Teste A/B com suas gravações; AssemblyAI como adaptador |
| Replay e clonagem de voz | Terceiro "vira" o dono | Verificação nunca libera ação sensível |
| Regulação final da ANPD sobre biometria | Requisitos novos para a v1 | Desenho já local, com consentimento e exclusão |

## Conclusão

A mudança de entendimento é que "ouvir só o Joelson" não é um recurso de IA que se pendura no fim da cadeia, e sim a consequência de o VOID enfim possuir o próprio áudio. Enquanto o navegador capturar a transcrição por um caminho e o VOID medir volume por outro, nem o VAD, nem o cancelamento de eco, nem a verificação de voz têm em que se apoiar. Com um dono só do microfone, as mesmas amostras servem ao VAD, ao barge-in, ao STT e ao verificador, e o Android, que hoje é o caso mais pobre, passa a receber tudo isso de uma vez.

A segunda lição é de calibração, não de modelo. Os padrões permissivos do Silero, a regra de 800 ms, o filtro de eco de 60% e um eventual limiar de verificação "de fábrica" são todos escolhas de operação que só os seus números podem fixar. Por isso a primeira entrega útil é telemetria, e a métrica que governa o verificador é a taxa de vezes em que ele ignora o dono, não a de impostores barrados. Um filtro que às vezes deixa a TV passar é tolerável. Um assistente que às vezes finge não ouvir o dono é abandonado.

---

## Adendo (20/12/2026): decisão do Joelson — só soluções gratuitas

Este adendo vale **acima** de qualquer trecho anterior que o contradiga. Nada pago, nem com crédito grátis: sem Deepgram, sem AssemblyAI, sem LiveKit Cloud, sem Picovoice.

| Peça | Antes (relatório) | Agora (grátis) |
|---|---|---|
| Detector de voz | Silero via vad-web | **Igual** (confirmar licença MIT do modelo e do pacote) |
| Eco | `echoCancellation: {ideal:"all"}` | **Igual** |
| Ruído extra | RNNoise opcional | **Igual** (RNNoise/DeepFilterNet WASM com licença aberta, só se as métricas pedirem) |
| Transcrição | Deepgram Flux | **Web Speech API** (grátis). No PC: preferir o pacote local pt-BR e, se o Chrome suportar, `recognition.start(track)` com a trilha do próprio VOID, para que eco/ruído/VAD valham também para o que vira texto (um único dono do microfone). Se `start(track)` não existir, usar a trilha própria só para VAD/verificação e deixar o reconhecimento como hoje, documentando a limitação |
| Fim de turno | Flux (semântico) | **Smart Turn v3.x (Pipecat, BSD-2, ONNX ~8 MB) no navegador**, rodando sobre o áudio do PcmTap, combinado com os finais do Web Speech: o turno só fecha quando o Smart Turn diz "terminou" ou quando passa um teto de silêncio maior (ex.: 3 s). Hesitação e conectivos não cortam |
| Voz do dono | WeSpeaker CAM++ | **Igual** (no aparelho, grátis) |
| Wake word | LiveKit WakeWord ou Hey Buddy | **Hey Buddy (Apache-2.0)** ou outro treinador aberto, treinado no PC do Joelson com voz sintética pt-BR + negativos ("vou", "voz", "boi", "avoid"); se a qualidade não bastar, manter a wake word por texto com a confirmação pela voz do dono |
| TTS | ElevenLabs | **Sem mudança** (já existente; fora do escopo) |

### Consequências honestas

- **Android continua limitado.** O reconhecimento do Android abre o próprio microfone e não aceita a trilha do VOID, então no celular não há VAD nem verificação de voz durante o reconhecimento. O celular segue em modo turno (toque = acordar, half-duplex). Opcional e experimental: transcrição no próprio aparelho com Whisper pequeno via Transformers.js/WebGPU, só se medir latência aceitável (meta: resposta em até 2 s para uma frase curta); senão, fica documentado como limitação.
- **Precisão em pt-BR fica a do Web Speech** (boa no PC, variável com ruído). O ganho vem de não deixar ruído/eco/outras vozes chegarem ao reconhecimento e de não cortar no meio da ideia.
- **Custo: zero.** Todos os modelos são auto-hospedados em `web/public/models/` (CSP `'self'`).

### Fases revisadas

1. Fundação (igual).
2. VAD, eco e barge-in em dois estágios (igual).
3. **Fim de turno grátis**: Smart Turn no navegador + teste de `recognition.start(track)` + reconhecimento usando a trilha única quando suportado. Critério: corte prematuro < 3% nas gravações do Joelson.
4. Voz do dono (igual).
5. Wake word acústica grátis (Hey Buddy ou equivalente aberto), com as três trancas.
6. Opcionais (RNNoise; Whisper no Android experimental).

---

## Adendo (22/12/2026): exceção do reator — STT em nuvem grátis só para o aparelho do peito

Este adendo vale **acima** do adendo de 20/12 **somente para o reator** (`hardware/reator/`). Para o navegador e o Android, nada muda: continuam com o Web Speech e as fases revisadas acima.

**Por que a exceção existe.** O ESP32-S3 do reator não roda reconhecimento de fala em português. Não há Whisper que caiba nele, e o MultiNet da Espressif só entende comandos fixos em inglês e chinês. Ele também não tem o Web Speech. Então alguém de fora precisa transcrever. A regra "nenhum áudio sai além do reconhecedor do navegador" não tem como valer ali como está escrita. O Joelson liberou uma exceção com condições.

**Motores, em ordem:**

| Ordem | Motor | Quando |
|---|---|---|
| 1 | Groq, `whisper-large-v3-turbo` (camada grátis) | padrão |
| 2 | Cloudflare Workers AI, `@cf/openai/whisper-large-v3-turbo` (camada grátis) | reserva automática: o Groq falhou, demorou ou bateu no limite |
| 3 | Whisper no PC do Joelson, via Void Link | **modo privado** |

**Condições (decisão do Joelson, 22/12/2026):**

1. **O áudio só sai do reator depois do wake word ou durante a sessão acordada.** Nunca há transmissão contínua. O detector de "void" roda no próprio reator, e cada frase sobe inteira, recortada pelo detector de voz.
2. **O servidor do VOID não guarda áudio**, nem em log, nem em erro, nem no banco. O áudio fica só na memória durante a chamada ao motor. Só o texto transcrito vira turno. O trace registra duração, motor e latência, nunca o conteúdo.
3. **Política dos provedores**, conferida em 22/12/2026. A regra é que um provedor que treine com o áudio sai.
   - **Groq.**
     - Não treina: o Services Agreement, §4.2, diz que a Groq não tem permissão para usar Inputs ou Outputs para treinar modelos sem autorização do cliente ([Services Agreement](https://console.groq.com/docs/legal/services-agreement)).
     - Retenção: por padrão não retém dados de inferência, mas a rota `/audio/transcriptions` entra nos logs de confiabilidade e abuso, guardados por **até 30 dias** ([Your Data](https://console.groq.com/docs/your-data)).
     - A mesma página diz que todo cliente pode ligar o **Zero Data Retention**. **Exigência: ligar o ZDR no console da Groq antes de usar.** Sem ZDR, o áudio pode ficar até 30 dias nos logs deles.
     - Não achei uma regra diferente para a camada grátis.
   - **Cloudflare.**
     - Não usa o conteúdo processado pelo Workers AI para treinar modelos, e áudio conta como conteúdo do cliente.
     - Não retém entrada nem saída depois de responder ([Data usage](https://developers.cloudflare.com/workers-ai/platform/data-usage/)).
     - As exceções são AI Gateway com log ou cache e o modo batch. **Exigência: chamar a API REST direta, sem AI Gateway e sem batch.**
   - Os dois passam na regra.
4. **Modo privado:** uma chave nas configurações (Painel → Reator). Ligada, o reator manda a frase direto ao Whisper do PC pela rede local, e só o texto vai ao VOID. Ligada, só o Whisper do PC transcreve. Se o PC estiver desligado ou o Link fora do ar, o reator **avisa** pela voz (frase pré-gravada) e pelo anel, e **não cai para a nuvem**. O backend aplica a chave, e o reator não tem como contorná-la.
5. **Voz do dono (Fase 4): na v1, o reator não tem.** Atualizado em 22/12/2026, este item vale acima dos subitens abaixo. O modelo de 28 MB não roda no ESP32. A proteção é o wake word treinado com a voz do Joelson. Nunca se manda impressão de voz nem áudio ao servidor para verificar o dono. O raciocínio original era este:
   - No reator, a verificação, se existir, roda no próprio ESP32. A impressão de voz fica na NVS cifrada e nunca vai para nenhum serviço, nem para o servidor do VOID.
   - Ninguém verificou se o CAM++ cabe: são 7,2M parâmetros, uns 7 MB em int8, contra 8 MB de PSRAM que também abrigam a tela, o AFE e o wake word. Provavelmente não cabe.
   - Se não couber, o reator funciona **sem** verificação do dono, só com o wake word e a confirmação de "void" pelo texto. A verificação **não** migra para o servidor.
6. **Limites grátis e estouro.**
   - Limites:
     - Groq: a tabela pública mostra 10 pedidos/min, 100/dia, 1.800 s de áudio/hora e 7.200 s/dia para o `whisper-large-v3-turbo`. A página diz que os números são do plano Developer, então os do plano grátis podem ser outros; conferir em `console.groq.com/settings/limits`. A Groq cobra no mínimo 10 s por pedido, e é provável que o limite de segundos conte assim também.
     - Cloudflare: 10.000 neurons/dia, que dão uns 214 min de áudio, com reinício às 00:00 UTC e 720 pedidos/min.
   - **Ao estourar, cai para a reserva. Nunca cai para algo pago sem perguntar.** Na Cloudflare, a conta fica no plano Workers Free, que dá erro em vez de cobrar.
   - Se os dois estourarem, o reator avisa que a cota acabou até amanhã. Com o modo privado disponível, ele sugere ligar.
7. **Chaves:** o Joelson cria e põe na Vercel, marcadas como Sensitive: `GROQ_API_KEY`, `CLOUDFLARE_ACCOUNT_ID` e `CLOUDFLARE_AI_TOKEN` (token com permissão Workers AI Read + Edit). Elas nunca aparecem no chat, no repositório ou no reator. O reator só conhece o próprio token de aparelho.

**O que isso não muda:** a regra "ações só a partir do turno do dono", a de que a voz do dono é filtro de atenção e não autenticação, e a de que gravações da voz do Joelson não entram no repositório.

## Adendo (24/12/2026): sincronizar a impressão de voz entre os aparelhos

**Estado:** aprovado em 24/12/2026, com o código entre aparelhos. S1 e a parte da tela da S2 estão no código, desligadas até você concordar na tela. O filtro por voz continua desligado.

**O que ficou diferente do desenho:**

- **Sem QR.** O código é digitado. Um QR só ajudaria no celular, que ainda não usa a impressão.
- **O reforço por aparelho fica para depois** da medição no segundo aparelho: primeiro as notas da impressão como ela chega, sem mistura.
- **A chave de grupo** fica no aparelho cifrada pela mesma chave não exportável da impressão.
- **Vai só a média** das 8 frases (192 números) e a data, num pacote de tamanho fixo. As 8 impressões separadas ficam no primeiro aparelho.
- **Conferência** ao abrir, ao voltar para a tela, quando a internet volta e a cada hora. Mais que isso manteria o banco grátis acordado.

### A regra que muda

| | Antes | Com este adendo |
|---|---|---|
| Regra | "A impressão vocal nunca sai do aparelho" | A impressão **só sai se você ligar a sincronização**, e **só cifrada** com uma chave que o servidor não tem |
| Padrão | — | Desligada. Sem ligar, vale a regra antiga, sem exceção |
| Consentimento | O do cadastro | O do cadastro **e** um novo, próprio da sincronização |
| Áudio | Nunca sai nem é guardado | Igual |

O texto atual do cadastro promete "só neste navegador, neste aparelho". Ele continua verdadeiro para quem não ligar a sincronização, e a tela nova diz claramente o que muda.

### A chave: código entre aparelhos

O primeiro aparelho sorteia uma chave de grupo (AES-GCM, 256 bits) e cifra a impressão antes de enviar. O servidor guarda o pacote cifrado. A chave passa de um aparelho para outro assim:

1. No aparelho que já tem a voz: **Adicionar aparelho**. Ele mostra um código de 16 caracteres (80 bits sorteados) e o QR do mesmo código. Vale 10 minutos e um uso.
2. Ele cifra a chave de grupo com outra chave derivada do código (HKDF-SHA-256) e envia só o resultado. **O código nunca vai ao servidor.**
3. No aparelho novo, já logado, você digita o código. Ele baixa os dois pacotes, abre a chave de grupo e depois a impressão. O servidor apaga o pacote da chave.
4. A chave de grupo fica no IndexedDB. Para poder adicionar outros aparelhos, ela precisa ser legível pelo código da página do VOID; a impressão continua cifrada como hoje.

| Alternativa | Por que não é a recomendada |
|---|---|
| Frase-senha sua | Uma frase fraca pode ser adivinhada, sem limite de tentativas, por quem copiar o banco. E é mais uma senha para lembrar |
| Chave derivada da passkey (extensão PRF) | O suporte varia por sistema, e a passkey do Windows Hello não é a mesma do celular. Fica como melhoria futura |
| Chave derivada da senha de login | O servidor recebe a senha no login; não seria ponta a ponta |

Se você perder todos os aparelhos, a impressão não volta: são 8 frases de novo.

### O que o servidor guarda e vê

Uma linha: número da geração, modelo, versão do processamento, vetor de inicialização, pacote cifrado e data. Ele vê que a impressão existe, quando mudou e de qual modelo é. Não vê os números.

Modelo, processamento e geração entram na autenticação da cifra (AAD), então trocá-los invalida o pacote. Cada aparelho recusa uma geração menor que a última que viu. As rotas exigem a sessão logada, e nada disso vai para logs, memória ou modelos de IA.

**Limite honesto:** o servidor também entrega o código da página. Um servidor invadido poderia servir uma página que lê a chave. A cifra protege contra vazamento do banco, de cópias e de logs, não contra o próprio site adulterado. E uma voz não se troca como uma senha: por isso fica desligada por padrão.

### Reforço em cada aparelho

- A impressão sincronizada vale logo que chega. **Reforçar neste aparelho** pede 2 ou 3 frases no microfone dele.
- Cada frase só entra se já combinar com a impressão sincronizada. Assim a TV ou outra pessoa não entram no reforço.
- Nota da frase = a maior entre a comparação com a sincronizada e a comparação com a mistura (70% sincronizada, 30% local). Os pesos são ponto de partida; medimos antes de fixar.
- O reforço **fica só naquele aparelho** e não altera a impressão dos outros.
- Sempre explícito: a calibração passiva continua sem acesso à impressão.

### Mesmo modelo e mesmo processamento

- Um só identificador: `campplus-zh-en-advanced` + versão do processamento (fbank de 80 bandas, 16 kHz, normalização) + SHA-256 do arquivo ONNX. Se diferir em qualquer parte, o aparelho **não usa** a impressão e pede atualização ou novo cadastro.
- Teste comum aos três: os mesmos WAVs precisam gerar o mesmo vetor (cosseno ≥ 0,999 contra a referência).

| Aparelho | Situação |
|---|---|
| Web no PC e app de PC | Mesmo código da página, prontos para usar |
| App do Android | **Ainda não consegue usar.** O reconhecedor fica com o microfone. Precisa da captura nativa (Fase C) e do CAM++ em Kotlin com onnxruntime-android |
| Web no celular | Não consegue, e não há solução prevista: a página não recebe o som |

### Apagar minha voz, em todos

1. O servidor apaga os pacotes na hora e guarda só uma marca de "apagada", com o número da geração.
2. O aparelho onde você apagou limpa impressão, reforço e chave na mesma hora.
3. Os outros conferem a marca ao abrir, ao voltar para a tela e antes de usar a impressão, e se limpam.
4. **Um aparelho sem internet só apaga quando reconectar.** Para isso não ficar em aberto, um aparelho que passa 7 dias sem falar com o servidor para de usar a impressão até conferir.
5. As cópias de segurança do banco guardam o pacote cifrado até expirarem. Sem a chave, ele não se abre.

A tela mostra cada aparelho e se ele já confirmou. "Parar de sincronizar", separado, apaga só o que está no servidor e mantém a voz em cada aparelho.

### Texto do novo consentimento (proposta)

> **Usar a sua voz em todos os seus aparelhos**
>
> Hoje a impressão da sua voz fica só neste aparelho. Se você ligar isto, **ela passa a sair daqui, sempre cifrada**.
>
> - **O que sai:** os números da impressão, embaralhados por uma chave que só os seus aparelhos têm. Nenhum áudio.
> - **O servidor do VOID** guarda o pacote fechado. Ele não tem a chave e não consegue ler os números.
> - **Para adicionar um aparelho,** você digita nele um código mostrado aqui.
> - **O risco que fica:** se o próprio site do VOID for adulterado, a chave pode ser lida. E voz não se troca como senha.
> - **Apagar minha voz** passa a valer para todos os aparelhos e para o servidor. Um aparelho desligado apaga quando voltar à internet.
>
> [ **Concordo e quero sincronizar** ]  [ Agora não ]

### Etapas, uma PR por etapa

| Etapa | Entrega | Depende de |
|---|---|---|
| S1 | Tabela e rotas; cifra, código e apagar em todos; testes com dois navegadores e um servidor que tenta ler, trocar e voltar o pacote | Este "ok" |
| S2 | Tela: consentimento, adicionar aparelho, lista, reforço; web no PC e app de PC | S1 |
| S3 | Android: captura nativa e CAM++ em Kotlin | Fase C do Android, na outra sessão |

O filtro continua desligado: tudo entra no modo observar, e o limiar sai das suas notas reais em cada microfone. Tudo grátis: WebCrypto, o mesmo banco e modelos que já usamos.

### Decisões tomadas (24/12/2026)

1. **Chave:** código entre aparelhos.
2. **Sem contato por 7 dias:** o aparelho para de usar a impressão até conferir.
3. **Ordem:** web no PC e app de PC agora, Android depois.
4. **A voz não é senha:** nenhuma rota aceita a voz como prova de quem é, e ações sensíveis continuam pedindo confirmação na tela.
5. **O filtro só liga** depois de testes com mais TV, outra pessoa e um segundo aparelho.

### Primeiras notas reais (Chrome no Windows, 24/12/2026)

Dono: 0,48 a 0,81. TV: 0,15 a 0,29. Sem sobreposição, mas com pouca TV e um só microfone.
