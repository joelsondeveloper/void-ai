# O app Android do VOID como assistente (Android 17)

Especificação de 24/12/2026, aprovada no mesmo dia com os ajustes da seção 8. Objetivo: uma bolinha flutuante sobre qualquer app, a escuta contínua opcional, a voz processada no próprio aparelho (só o texto vai ao VOID), a resposta falada com a mesma voz da ElevenLabs e a interface inteira do VOID dentro do app. O Void Link de ações continua como está ([android-link.md](android-link.md)).

Regras da missão, que valem para todas as fases:

- O áudio nunca sai do aparelho, e a impressão de voz fica só nele.
- A escuta só funciona com o interruptor ligado. Ele vem desligado.
- As ações saem só do turno do dono, e a confirmação só do "sim" dele.
- Nunca "Forçar parada". O app desliga a escuta parando o próprio serviço, e nem o app nem os testes usam `am force-stop`.
- Só soluções grátis, uma branch e uma PR por fase, e a próxima versão livre na hora do merge.

## 1. Resumo

O Android 17 deixa fazer quase tudo isso, desde que **o microfone seja aberto com o VOID visível**. Essa é a restrição que manda no desenho:

- **A bolinha não abre o microfone por conta própria.** Uma janela sobre outros apps (`TYPE_APPLICATION_OVERLAY`) não conta como app visível para o microfone. Então o toque na bolinha abre uma tela transparente pequena do VOID, a mesma técnica da `FrontActivity` da 0.4.21, e é essa tela que escuta.
- **A escuta contínua precisa de um serviço em primeiro plano do tipo `microphone`, iniciado com o app visível.** O serviço tem notificação fixa e pode ficar horas ligado, de tela apagada: a documentação não dá limite de tempo para esse tipo. Ele não pode ser religado sozinho depois de reiniciar o celular. Depois de um reinício, você liga de novo.
- **O reconhecimento de fala fica no aparelho.** O app usa o reconhecedor on-device do Android (`createOnDeviceSpeechRecognizer`), que falha em vez de mandar o áudio para a nuvem. O reconhecedor comum, mesmo com `EXTRA_PREFER_OFFLINE`, pode mandar o áudio para fora, e o app nunca usa esse caminho. O pacote pt-BR é conferido e baixado pelo próprio Android.
- **Sem wake word acústica, a escuta contínua usa a palavra "void" no texto.** O Silero detecta a fala e o reconhecedor do aparelho transcreve cada trecho. Só o texto que começa com "void" vai ao VOID, e o resto é descartado no celular. Quando o modelo da Fase 5 existir, ele entra antes do reconhecedor e reduz o consumo.
- **A bateria é o custo real da escuta contínua.** A estimativa é de **~1,5 a 4% por hora** com o interruptor ligado, porque o processador não dorme enquanto o microfone grava. São estimativas: a documentação não dá números, e a Fase C mede. Com o interruptor desligado, a bolinha custa quase nada.

## 2. Restrições do Android 17, conferidas na documentação oficial

### 2.1 Microfone em serviço de primeiro plano

Fontes: [tipos de serviço](https://developer.android.com/develop/background-work/services/fgs/service-types), [início em segundo plano](https://developer.android.com/develop/background-work/services/fgs/restrictions-bg-start) e [tipos obrigatórios desde o Android 14](https://developer.android.com/about/versions/14/changes/fgs-types-required).

| Regra | Consequência no VOID |
|---|---|
| O tipo `microphone` exige `FOREGROUND_SERVICE_MICROPHONE` (normal, concedida na instalação) e `RECORD_AUDIO` (pedida em tempo de execução) antes do `startForeground()`. Sem elas, o serviço lança `SecurityException`. | O app pede o microfone na primeira vez que o interruptor é ligado. |
| "Você não pode criar um serviço de microfone com o app em segundo plano", mesmo que o app tenha uma isenção de início. | O interruptor só liga o serviço a partir de uma tela do VOID: o app, ou a tela transparente aberta pela bolinha. |
| Os serviços iniciados com o app visível recebem o acesso "enquanto em uso" (WIU). | O serviço ligado pela tela mantém o microfone depois que a tela fecha. |
| A lista de exceções do WIU inclui o toque numa notificação e o app que fornece o `VoiceInteractionService`. Ela não inclui a permissão "Exibir sobre outros apps", nem o FCM, nem o boot. | O botão "Ligar escuta" da notificação funciona sem abrir o app. A bolinha precisa da tela transparente. |
| O serviço de microfone não pode ser iniciado a partir do `BOOT_COMPLETED`. | Depois de reiniciar o celular, a escuta fica desligada e uma notificação oferece religar. |
| O limite de tempo vale só para `dataSync`, `mediaProcessing` e `shortService`. Não há limite documentado para `microphone`. | A escuta pode ficar horas ligada. O teste longo da Fase C confirma. |

### 2.2 Áudio em segundo plano (Android 17)

Fonte: [endurecimento do áudio em segundo plano](https://developer.android.com/about/versions/17/changes/bg-audio).

Sem uma tela visível, tocar áudio, pedir o foco de áudio e mudar o volume exigem um serviço em primeiro plano que não seja `SHORT_SERVICE`. O app tem target 37, então o serviço também precisa do acesso WIU. Sem isso, a reprodução fica muda sem erro, e o pedido de foco devolve `AUDIOFOCUS_REQUEST_FAILED`.

- Com a escuta contínua ligada, o próprio serviço de microfone satisfaz a regra, porque foi iniciado com o app visível.
- Pela bolinha, a resposta toca enquanto a tela transparente está aberta. Ela fica aberta até o fim da fala, como um painel compacto.
- A janela sobre outros apps não é citada como "visível" para o áudio, então o desenho não depende dela.

### 2.3 Janela sobre outros apps (a bolinha)

Fontes: [WindowManager.LayoutParams](https://developer.android.com/reference/android/view/WindowManager.LayoutParams) e [início em segundo plano](https://developer.android.com/develop/background-work/services/fgs/restrictions-bg-start).

- `TYPE_APPLICATION_OVERLAY` aparece acima dos apps e abaixo da barra de status e do teclado. O sistema pode mover a janela, mudar o tamanho ou escondê-la a qualquer momento.
- A bolinha recebe os próprios toques. Toques fora dela passam para o app de baixo, porque a janela tem só o tamanho da bolinha e não usa `FLAG_NOT_TOUCHABLE` em tela cheia. As regras de toque não confiável do Android 12 tratam de janelas que cobrem outros apps, o que não é o caso.
- No Android 15+, "Exibir sobre outros apps" só isenta o início de serviço em segundo plano se houver uma janela sobre outros apps visível. A bolinha é essa janela. Isso permite manter o serviço da bolinha (`specialUse`, sem microfone), mas **não dá o microfone**.
- As [bolhas de conversa](https://developer.android.com/develop/ui/views/notifications/bubbles) do Android não servem: elas dependem de uma notificação de conversa e de o usuário liberar bolhas para o app.

### 2.4 Bateria, Doze e otimização

Fontes: [Doze e App Standby](https://developer.android.com/training/monitoring-device-state/doze-standby), [detalhes de energia](https://developer.android.com/topic/performance/power/power-details) e [wake locks](https://developer.android.com/develop/background-work/background-tasks/awake/wakelock).

- Um serviço em primeiro plano mantém o processo vivo e não tem a rede bloqueada pelo bucket de espera. O Doze ignora wake locks, mas um app gravando o microfone com serviço em primeiro plano não é tratado como parado. O comportamento exato no Doze profundo com a tela apagada não está documentado e é medido na Fase C.
- Pedir para ignorar a otimização de bateria (`REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`) é desaconselhado e restrito pela política do Google Play. O APK é instalado fora da loja, então a política não se aplica. Mesmo assim, o app **não pede** a isenção por padrão. Ela só entra se a Fase C mostrar que o fabricante (Samsung, Xiaomi) mata o serviço, e então como instrução para você ligar à mão.
- Com a escuta desligada, o app não usa wake lock, e a bolinha não acorda o processador.

### 2.5 Microfone disputado com outros apps

Fonte: [compartilhamento da entrada de áudio](https://developer.android.com/media/platform/sharing-audio-input).

- Dois apps comuns nunca gravam ao mesmo tempo. A chamada telefônica sempre fica com o áudio, e um app comum recebe silêncio durante a chamada. Quem tem tela visível ganha de quem está em segundo plano.
- Em ligação, chamada de vídeo ou gravação de vídeo, a escuta do VOID recebe silêncio. O app detecta isso pelo `AudioRecordingCallback` (`isClientSilenced`), pausa a escuta, mostra "pausada pela chamada" na notificação e volta sozinho ao fim.
- O VOID grava com a fonte `VOICE_RECOGNITION`, que não é marcada como sensível à privacidade, então não toma o microfone de outro app.

### 2.6 Reconhecimento no aparelho em pt-BR

Fontes: [SpeechRecognizer](https://developer.android.com/reference/android/speech/SpeechRecognizer), [RecognizerIntent](https://developer.android.com/reference/android/speech/RecognizerIntent), [ModelDownloadListener](https://developer.android.com/reference/android/speech/ModelDownloadListener) e [RecognitionSupport](https://developer.android.com/reference/android/speech/RecognitionSupport).

- A própria documentação avisa que o reconhecedor comum "provavelmente transmite o áudio a servidores remotos", e que `EXTRA_PREFER_OFFLINE` é uma preferência que pode não ter efeito. Por isso o app usa só `createOnDeviceSpeechRecognizer` (API 31). Se `isOnDeviceRecognitionAvailable` for falso, ele falha, e o VOID diz que o reconhecimento local não está disponível em vez de recorrer à nuvem. A API está marcada como obsoleta num nível futuro placeholder ("10000"), mas funciona no Android 17. Se ela sumir, a escuta para, e nunca cai para a nuvem.
- O pacote pt-BR é conferido com `checkRecognitionSupport` (API 33). Ele aparece numa de três listas: instalado (`getInstalledOnDeviceLanguages`), na fila (`getPendingOnDeviceLanguages`) ou disponível para baixar (`getSupportedOnDeviceLanguages`). O download é pedido com `triggerModelDownload` e acompanhado com o `ModelDownloadListener` (API 34). O Android pode pedir a sua aprovação. A documentação não diz se pt-BR existe num aparelho específico: o app confere no seu.
- **Um único dono do microfone.** Desde a API 33, `EXTRA_AUDIO_SOURCE` entrega ao reconhecedor um `ParcelFileDescriptor` com o PCM do próprio app (16 kHz, mono, 16 bits). Assim, o VAD, a voz do dono e o reconhecedor leem o mesmo áudio. Se o reconhecedor ignorar o extra, ele abre o microfone sozinho. A Fase C testa isso no seu celular antes de depender do recurso.
- Os métodos rodam na thread principal, inclusive dentro de um serviço. A documentação diz que a API "não foi feita para reconhecimento contínuo". O app abre uma sessão por trecho de fala detectado pelo VAD, e nunca deixa o reconhecedor aberto direto.
- O manifesto precisa de `<queries>` para `android.speech.RecognitionService`.

### 2.7 Papel de assistente padrão (investigado em 24/12/2026)

Fontes: código e manifesto do SDK do Android 17 (API 37), [papéis do Android](https://source.android.com/docs/core/permissions/android-roles), [VoiceInteractionService](https://developer.android.com/reference/android/service/voice/VoiceInteractionService), Samsung sobre o [botão lateral](https://www.samsung.com/ie/support/mobile-devices/how-to-customise-the-side-button-with-new-features-on-your-galaxy-phone-and-tablet/) e o [Perplexity como assistente](https://www.samsung.com/ie/support/mobile-devices/how-to-use-perplexity-on-the-samsung-galaxy-s26-series/).

**A wake word no DSP está fechada para o VOID.** As permissões lidas no manifesto do SDK:

| Permissão | Nível | Um app instalado por você recebe? |
|---|---|---|
| `MANAGE_HOTWORD_DETECTION` (criar `AlwaysOnHotwordDetector` ou `HotwordDetector`) | `internal\|preinstalled` | Não: só apps que vêm de fábrica |
| `CAPTURE_AUDIO_HOTWORD` (receber o áudio da wake word) | `signature\|privileged\|role` | Não, e o papel de assistente não a concede |
| `MANAGE_SOUND_TRIGGER` | `signature\|privileged\|role` | Não, idem |

Os métodos são `@SystemApi`. O próprio código avisa que a versão por software "tem impacto notável na bateria", porque mantém o microfone aberto. A pesquisa paralela do dono chegou ao mesmo resultado.

**O que o papel de assistente dá de verdade:**

- **O microfone a partir do segundo plano.** Quem fornece o `VoiceInteractionService` pode iniciar o serviço de microfone sem tela visível. Sem isso, a escuta que liga sozinha (carregador, Wi-Fi de casa) só funciona enquanto um serviço ligado pela tela continuar vivo, e para depois de reiniciar o celular.
- **O botão lateral.** Na Samsung: Configurações → Recursos avançados → Botão lateral → Manter pressionado → Assistente digital, e a engrenagem escolhe o app. A Samsung documenta isso com o Perplexity. O VOID na lista do SM-A566E é conferido na Fase F. Com isso, o botão deixa de abrir o menu de desligar, que continua em Lateral + Volume para baixo.
- **"Exibir sobre outros apps"** já concedida pelo papel.

**O que ele não dá:** economia direta de bateria. A escuta roda no processador do mesmo jeito.

**Decisão do dono:** a Fase F vem antes da C, porque a escuta automática depende dela.

**Como ficou na 0.4.41** (`Assistant.kt`):

- O Android exige três nomes no XML do serviço: a sessão, um reconhecedor de fala e `supportsAssist`. O reconhecedor do VOID (`NoRecognition`) não reconhece nada e não é oferecido a outros apps.
- O papel não pode ser pedido por um app (`requestable="false"`): a linha das configurações abre a tela do Android.
- `setDisabledShowContext` recusa o texto e a imagem da tela, que o Android entregaria ao assistente.
- Bloqueado, a `UnlockActivity` pede o desbloqueio e só então abre a escuta: quem segura um celular bloqueado não é o dono.
- O papel também permite pedir SMS e chamadas. O app não declara essas permissões, então não as recebe.

### 2.8 Painel ao ouvir "void", sem bolinha

O Android 17 deixa: com "Exibir sobre outros apps", o serviço da escuta pode pôr uma janela sobre o app aberto a qualquer momento. As restrições são estas:

- A janela não aparece sobre a tela de bloqueio nem sobre telas que o sistema protege (senhas, permissões).
- O microfone não depende dela: já está aberto pelo serviço da escuta.
- A fala da resposta toca porque o serviço de microfone começou com acesso "enquanto em uso" (seção 2.2).

## 3. Modelos no aparelho

| Peça | Escolha | Licença (conferida) | Tamanho | Custo |
|---|---|---|---|---|
| Runtime | `com.microsoft.onnxruntime:onnxruntime-android` | MIT (LICENSE do repositório) | `libonnxruntime.so` ~6 MB por ABI, só arm64 | grátis |
| VAD | Silero v5, o mesmo `silero_vad_16k_op15.onnx` de `web/public/models/` | MIT (LICENSE do repositório; o selo CC BY-NC do README está desatualizado) | ~2 MB | grátis |
| Voz do dono | CAM++, o mesmo `campplus-zh-en-advanced.onnx` da Fase 4 | Apache-2.0 (3D-Speaker, pesos e ONNX do sherpa-onnx; tabela em `web/public/models/LICENSES.md`) | o mesmo arquivo | grátis |
| Reconhecimento | o reconhecedor on-device do Android, pt-BR | do sistema | pacote do Android | grátis |
| Wake word | o modelo da Fase 5 quando existir; antes disso, a palavra "void" no texto | — | — | grátis |
| Voz da resposta | ElevenLabs pela rota de fala que a interface já usa | já contratada | — | o de hoje |

- **Alternativa observando.** O spotter de palavras do sherpa-onnx (Apache-2.0) é de vocabulário aberto: a palavra é dada como texto, sem treinar. O modelo inglês GigaSpeech tem ~5 MB em int8. Ele roda na Fase E ao lado do modelo da Fase 5, só registrando acertos e alarmes falsos, sem acordar o VOID. Não há medição com sotaque brasileiro, e a licença dos pesos é conferida antes de entrar.
- O fbank do CAM++ é portado para Kotlin e conferido contra a implementação TypeScript da Fase 4, com as mesmas fixtures e a mesma tolerância: similaridade de cosseno acima de 0,999.

## 4. Arquitetura

```
 bolinha (overlay, serviço specialUse)  ──toque──▶ ListenActivity (transparente, visível)
        │ segurar                                      │ AudioRecord 16 kHz
        ▼                                              ▼
 VoidActivity (WebView com a interface)      ┌────────────────────────────┐
                                             │ VoicePipeline (no aparelho)  │
 interruptor ─▶ ListenService (microphone) ─▶│ VAD Silero → [wake word] →   │
                                             │ voz do dono → reconhecedor   │
                                             │ on-device pt-BR → texto      │
                                             └──────────────┬─────────────┘
                                                            │ só texto
                                                            ▼
                                     VOID (turno da sessão) → resposta → fala ElevenLabs
```

- **Interface no app.** Uma `VoidActivity` com WebView carrega a interface de produção. A WebView não tem a ponte do Capacitor: a página remota não chama nada nativo. A ponte fica só na tela local do Void Link, como hoje. O login é o de sempre, dentro da WebView, e o cookie fica no `CookieManager` do app. Na WebView, o reconhecimento de fala do navegador não existe, então o botão de falar da interface chama o reconhecimento nativo por uma interface JavaScript mínima, que só devolve texto.
- **O texto vai pelo turno da sessão, como se você tivesse digitado.** O app manda o texto pela rota de turno que a interface já usa, com o mesmo cookie, e marca de onde veio (bolinha, escuta contínua ou tela). A resposta falada vem da mesma rota de fala da interface (texto do servidor, voz da ElevenLabs), e o app toca o áudio com `MediaPlayer`. Com a tela do VOID aberta, é a página que fala, como hoje.
- **O Void Link continua igual.** O mesmo app, o mesmo pareamento e o mesmo catálogo. Um comando dito pela bolinha que vira ação no celular passa pelo caminho de sempre (`from: "phone"`).
- **Sem modelo novo no servidor.** O servidor não recebe áudio nem impressão de voz. Ele só aprende o campo de origem do turno, para o histórico e para a regra de confirmação abaixo.

### 4.1 Segurança da escuta contínua

- **Ações e confirmações.** As ações continuam saindo só do texto do seu turno, como no servidor de hoje. Para "confirmação só com o meu sim", um "sim" vindo da escuta contínua só confirma quando o filtro de voz do dono está ligado e reconheceu você. Sem o filtro, a confirmação pede o toque na bolinha ou na tela. Isso fecha a porta para um "sim" da TV.
- **O que é descartado.** Um trecho que não começa com "void" (ou sem a wake word, depois da Fase E) é descartado no celular. Ele não vai ao servidor nem a um log. O trace mostra só contagens e tempos, nunca o texto.
- **Sinais visíveis.** O indicador de microfone do Android fica aceso enquanto a escuta está ligada. A notificação fixa diz "VOID ouvindo" e tem o botão "Desligar". A bolinha muda de cor.

## 5. Bateria esperada (estimativa, a medir)

Nenhuma página oficial dá números de consumo para captura contínua. As contas abaixo são estimativas de ordem de grandeza, e a Fase C as substitui pelo `dumpsys batterystats` do seu celular.

| Estado | O que roda | Estimativa |
|---|---|---|
| Bolinha, escuta desligada | uma janela parada, sem microfone e sem wake lock | desprezível (<0,2%/h) |
| Toque na bolinha | microfone e reconhecedor por alguns segundos, mais a rede do turno | o de uma pergunta ao assistente do Google |
| Escuta contínua em silêncio | `AudioRecord` e Silero (~2–5 ms de CPU por quadro de 32 ms num núcleo pequeno, ~10%); o processador não dorme | **~1,5–3%/h** |
| Escuta contínua com conversa ou TV por perto | o reconhecedor abre a cada trecho de fala | **~3–6%/h** |
| Com a wake word acústica (Fase E) | o reconhecedor só abre depois do "void" | próximo da linha do silêncio |

Em 16 horas por dia com a escuta ligada, a conta fica entre **25% e 50% da bateria**. Daí o interruptor desligado por padrão, as proteções abaixo e a sugestão de usar a escuta contínua em casa ou no carregador. O que mais pesa não é o modelo, e sim o processador acordado. A Fase C mede as duas coisas separadas.

### 5.1 Proteções automáticas da escuta contínua

A escuta contínua se desliga sozinha em três casos, e cada um tem ajuste na tela do app:

| Proteção | Padrão | Como funciona |
|---|---|---|
| Bateria baixa | desliga abaixo de **25%** (ajustável) | O serviço ouve o aviso de bateria do sistema (`ACTION_BATTERY_CHANGED`), sem consultar de tempos em tempos. Ligado no carregador, não desliga. |
| Horário | **desligado** (opcional, ex.: 00h–06h) | Um alarme inexato do sistema (`setAndAllowWhileIdle`) desliga a escuta no início do intervalo. Dentro do intervalo, o interruptor avisa e não liga. No fim, ela **não volta sozinha**, porque o Android não deixa abrir o microfone em segundo plano; a notificação oferece religar. |
| Sem "void" | desliga depois de **30 min** sem nenhuma frase com "void" (ajustável; 0 = nunca) | O tempo conta a partir da última frase com "void" ou do momento em que a escuta foi ligada. |

- Quando uma proteção desliga a escuta, ela diz o motivo na notificação ("Escuta desligada: bateria em 24%"). Essa notificação tem o botão "Ligar de novo", que funciona porque o toque numa notificação dá o acesso ao microfone.
- **A notificação fixa mostra há quanto tempo a escuta está ligada.** É o cronômetro da própria notificação (`setUsesChronometer`), que o sistema atualiza sem acordar o app.
- As proteções têm testes JUnit com relógio e bateria falsos.

### 5.2 Escuta em etapas (desenho da Fase C, com a pesquisa do dono)

| Etapa | Quando roda | Observação |
|---|---|---|
| 1. Volume | sempre, em lotes de ~200 ms | É a peça trocável: atrás de uma interface, para o DSP entrar quando o Android abrir |
| 2. Silero VAD | só com som acima do ambiente | O mesmo modelo da web |
| 3. microWakeWord "void" (TFLite int8, streaming) | só com fala | Fase E; o modelo foi pedido à sessão de voz. Até lá, a palavra "void" no texto do reconhecedor |
| 4. Voz do dono e reconhecedor | só depois do "void" | Fases D e B |

- Captura com AAudio em `POWER_SAVING` e sem wake lock próprio, se a medição confirmar que ajuda. "Sem restrições" de bateria na Samsung é instrução para você.
- **Modos:** bolinha sempre visível, só ao ouvir "void", ou desligado. **Ligar sozinha:** carregando e/ou no Wi-Fi de casa, somado às proteções da seção 5.1. Reconhecer o Wi-Fi de casa pelo nome pede a permissão de localização; a Fase C mostra isso antes de pedir.
- **Confirmação pela escuta contínua** só com o filtro da voz do dono, ou com toque.
- **Medição obrigatória** no seu aparelho, em cada modo, com `dumpsys batterystats` e Perfetto. A estimativa da pesquisa do dono é de 0,5–1,5%/h em silêncio e 2–4%/h com fala; a da seção 5 é mais alta. Vale a medida.
- **Android 18:** segundo a mesma pesquisa, uma decisão da UE de 16/07/2026 deve abrir o DSP a apps instalados pelo usuário até 01/08/2027, talvez só na UE. Não conferi a fonte. O desenho só deixa a etapa 1 trocável.
- **"Hi Bixby" + Comando Rápido** abrindo o ícone "Falar com o VOID": sem custo de bateria para o VOID, mas a palavra é "Hi Bixby". Opção a avaliar no aparelho, fora do caminho principal.

### 5.3 O que a Fase C construiu

- **Etapas:** volume em lotes de 200 ms, sempre; Silero (o mesmo arquivo da web, conferido por SHA-256 no build) só com som acima do ambiente; o reconhecedor do aparelho só com fala de verdade. O áudio de cada trecho vai ao reconhecedor por `EXTRA_AUDIO_SOURCE`, então há uma captura só. A etapa do microWakeWord entra entre o Silero e o reconhecedor quando houver modelo (Fase E).
- **Primeira etapa trocável:** `Sound` (`Ears.kt`) é a única porta do som. Um DSP futuro entra por ela.
- **`AudioRecord` no lugar do AAudio:** no Android, pedir `POWER_SAVING` em uma entrada do AAudio dá o mesmo pedido que não pedir nada (`AudioStreamRecord.cpp`, no AOSP). O que economiza é o lote maior e a prioridade baixa da thread.
- **Dois interruptores no lugar dos três modos** (pedido do dono, 24/12): "Mostrar bolinha flutuante", ligado por padrão, e "Ouvir void", desligado por padrão. Só o segundo ligado é o modo sem bolinha.
- **`EXTRA_AUDIO_SOURCE` funciona no aparelho do dono**, com o serviço iniciado em segundo plano pelo papel de assistente. O reconhecedor divide a frase na pausa e às vezes termina vazio; `Transcript` junta os pedaços.
- **O reconhecedor escreve "void" de vários jeitos** (com voz sintética: "void", "vó", "voz de"), e `EXTRA_BIASING_STRINGS` não mudou nada. A tela "Testar e ensinar o void" mostra o que ele entendeu e guarda, só no celular, o jeito que ele escreve a voz do dono. A solução de verdade é o modelo da Fase E.
- **A palavra vale só no começo da frase** (ou depois de "ei", "oi"…). A web também aceita no meio; aqui o microfone fica aberto para a sala inteira. Com quatro palavras sem "void", o reconhecimento daquele trecho é cancelado.
- **"Sim" não confirma por aqui.** O turno vai marcado como `handsFree` e o servidor recusa a confirmação, deixando a pergunta aberta para um toque. O filtro da voz do dono é da Fase D.
- **Celular bloqueado:** o VOID pede o desbloqueio e só depois responde. O Android não desenha janela sobre o bloqueio.
- **Uma dona do microfone:** com a tela do VOID ou a de falar aberta, a escuta fecha o microfone e volta depois.
- **Modo automático:** só com o VOID como assistente padrão. O Android mantém o processo dele vivo e só a ele dá o microfone por trás. O nome do Wi-Fi exige a permissão de localização, pedida só ao escolher essa opção; o nome fica no celular.
- **Depois de reiniciar o celular**, a escuta ligada à mão fica desligada e avisa; a do modo automático volta com a condição dela.
- **Medição:** o app soma a carga gasta em cada modo, fora do carregador, separando tela ligada e apagada (tela do app → Gasto de bateria).

**Processador, medido no aparelho em 24/12/2026** (14 s por estado, tela ligada, som vindo de uma gravação, então sem o custo da captura do microfone; parte do tempo de um núcleo):

| Estado | App do VOID | Reconhecedor do Android |
|---|---|---|
| Escuta desligada | 0% | 0% |
| Silêncio (20 s, APK final) | 0,6% | 0% |
| Fala contínua sem "void" | 11% | 35% |

Uma TV ou conversa por perto é, portanto, o caso caro: sem um modelo próprio da palavra, o reconhecedor precisa ler o começo de cada trecho. É o que a Fase E resolve. A bateria se mede fora do cabo, em "Gasto de bateria".

**Bateria, medida pelo dono na 0.4.49** (uso normal no meio, tempos curtos; média do celular inteiro, bateria de cerca de 5.000 mAh):

| Modo | Tela apagada | Tela ligada |
|---|---|---|
| Sem ouvir, sem bolinha | 42 mA em 0,2 h | 309 mA em 0,1 h |
| Ouvindo, sem bolinha | 173 mA em 0,4 h | 363 mA em 1 h |
| Ouvindo, com bolinha | 186 mA em 0,2 h | 357 mA em 0,3 h |

A bolinha quase não pesa (13 mA, dentro da margem de tempos tão curtos). A escuta com a tela apagada, sim: cerca de 130 mA a mais, perto de 2,6% da bateria por hora. Falta repetir com 1 h ou mais por modo.

### 5.4 "Hi Bixby" + Quick Command (avaliado, não testado no aparelho)

É a única detecção por DSP que a Samsung deixa ao alcance do dono sem ser o app do sistema. Um comando rápido da Bixby pode abrir o app **Falar com o VOID**, que tem ícone próprio. Custo de bateria do VOID: zero. Limites: a palavra continua sendo "Hi Bixby", são dois passos (chamar e dizer o comando), e a Bixby precisa estar ativa e ouvindo. Serve de alternativa para quem quiser bateria máxima; não substitui o "void".

## 6. Plano em fases pequenas

Cada fase tem uma branch, uma PR, CI e preview verdes, `/api/health` ok, a próxima versão livre na hora do merge, tag e Release. Também tem testes sem aparelho real no CI (JUnit com fixtures WAV e reconhecedor falso) e um roteiro curto de reteste no seu celular.

| Fase | Entrega | Critério de saída |
|---|---|---|
| **A. O VOID dentro do app** (0.4.24) | `VoidActivity` com WebView, sem ponte do Capacitor, na mesma origem de produção; o login dentro do app; o Void Link sem mudança; um atalho "Abrir o VOID" | A interface completa funciona no app, e os testes do Link passam iguais |
| **B. Bolinha com toque para falar** (0.4.27) | Serviço da bolinha (`specialUse`, com notificação discreta), arrastável, com lixeira; ícone próprio "Falar com o VOID" para o Painel Edge; toque abre a `ListenActivity` transparente, que confere e baixa o pt-BR e usa o reconhecedor on-device; o texto vai ao turno; a resposta é falada com a ElevenLabs; segurar abre o VOID | Pergunta e resposta por voz sobre outro app; nenhum áudio na rede (conferido no trace e no tráfego do app) |
| **C. Escuta contínua com interruptor** | `ListenService` (`microphone`) ligado pela tela ou pela notificação, nunca no boot; `AudioRecord` próprio, Silero por ONNX Runtime e um trecho por vez no reconhecedor com `EXTRA_AUDIO_SOURCE`; só texto com "void" sai; pausa em chamadas; as proteções da seção 5.1 e o tempo ligado na notificação; medição de bateria | 8 horas ligada sem o sistema matar o serviço; números de bateria registrados |
| **D. Voz do dono no aparelho** | CAM++ e fbank em Kotlin (paridade com a Fase 4), cadastro de 8 frases no app com a mesma tela de consentimento, guardado cifrado no Keystore, "Apagar minha voz"; primeiro só observando | O filtro só liga depois das suas notas, como na web |
| **E. Wake word acústica** | O modelo da Fase 5 da missão de voz (treinado no Colab grátis, com negativos em pt-BR), antes do reconhecedor; o sherpa-onnx KWS roda junto só observando, para comparar | Acerto e falso alarme dos dois medidos com a sua voz e o seu sotaque; bateria perto da linha do silêncio |
| **F. Assistente padrão** (antes da C) | `VoiceInteractionService` e o papel de assistente: segurar o botão lateral abre a escuta, e a escuta contínua pode começar em segundo plano | O VOID abre pelo botão, e o Gemini pode voltar a ser o assistente quando você quiser |

A ordem é **A → B → F → C → D → E**. Depois da B, a bolinha já é um assistente de toque. A F vem antes da C porque dá o microfone em segundo plano. A D e a E dependem das notas e do modelo da missão de voz.

## 7. Riscos e o que não foi verificado

| Ponto | Risco | Como a fase trata |
|---|---|---|
| Reconhecimento de fala do navegador na WebView | `SpeechRecognition.available()` mata a página (visto na 0.4.24, WebView 159) | A página nunca o usa numa WebView; o reconhecimento vem do código nativo (0.4.25) |
| Pacote pt-BR on-device no seu aparelho | Sem pacote não há reconhecimento local | A Fase B confere e baixa; sem pacote, o VOID diz o motivo e nada vai à nuvem |
| `EXTRA_AUDIO_SOURCE` aceito pelo reconhecedor | Ele pode abrir o microfone por conta própria | Teste na Fase C; se falhar, o VAD solta o microfone para o reconhecedor durante o trecho (perde-se o pré-roll de ~300 ms) |
| Fabricante matando o serviço (Samsung, Xiaomi) | A escuta some sem aviso | A Fase C mede; a isenção de bateria é instrução para você, não um pedido do app |
| Doze profundo com a tela apagada | A captura pode pausar | Medido na Fase C |
| A janela sobre outros apps mantém o processo vivo | A bolinha pode sumir | O serviço `specialUse` segura o processo |
| Wake word "void" sem treino | Falso alarme com TV ou sotaque | Só como experimento, depois da sua aprovação |
| Consumo de bateria | As estimativas podem errar para mais ou para menos | Os números da Fase C substituem a tabela da seção 5 |

## 8. Ajustes da aprovação (24/12/2026)

1. **Bateria:** as três proteções automáticas da seção 5.1 e o tempo ligado na notificação, na Fase C.
2. **Wake word:** é o modelo da Fase 5 da missão de voz, treinado no Colab grátis com negativos em pt-BR. O sherpa-onnx KWS entra só observando, para comparar com o seu sotaque.
3. **Assistente padrão:** a Fase F entra. Era a última; no mesmo dia, depois da investigação da seção 2.7, passou para antes da C.
4. **Coordenação com a sessão de voz:** ela é dona dos modelos (Silero, CAM++, wake word). O app usa os mesmos arquivos e versões de `web/public/models/`, conferidos pelo SHA-256 da tabela de licenças, e o build do APK copia esses arquivos sem guardar outra cópia no Git. Mudança de modelo é pedida à sessão de voz, nunca feita aqui.
5. **Versão:** cada fase usa a próxima versão livre na hora do merge.
