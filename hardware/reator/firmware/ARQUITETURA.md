# Firmware do reator: arquitetura (item 4)

Estado: proposta de 22/12/2026. Nada foi implementado ainda.
O STT foi decidido em 22/12/2026 e revisto em 24/12/2026: o celular transcreve no aparelho quando está por perto, depois Groq e Cloudflare. No modo privado, só o PC e o celular, nunca a nuvem. As condições estão na seção 2.

## 1. Visão geral

O reator é um **terminal de voz do VOID**: ouve, mostra e fala. Quem pensa continua sendo o backend que já existe na Vercel.
O aparelho nunca executa ações. Ele só manda a sua fala e recebe de volta a resposta, o estado e o áudio.

```mermaid
flowchart LR
  subgraph R["Reator (ESP32-S3, ESP-IDF)"]
    MIC["2 microfones ES7210<br/>+ referência do alto-falante"] --> AFE["ESP-SR AFE<br/>AEC + NS + VAD"]
    AFE --> WW["microWakeWord<br/>'void' (TFLite Micro)"]
    AFE --> CAP["Captura da frase<br/>(pre-roll 1 s, fim por VAD)"]
    WW --> SM["Máquina de estados<br/>dormindo, ouvindo, pensando, falando"]
    CAP --> NET["Cliente HTTPS<br/>token do aparelho na NVS cifrada"]
    NET --> PLAY["Fila PCM 16 kHz → ES8311 → alto-falante"]
    PLAY -. referência do eco .-> AFE
    SM --> UI["LVGL: núcleo de partículas<br/>466×466 AMOLED"]
    SM --> RING["Anel SK6812 RGBW<br/>ritmo por estado, brilho travado"]
    SM --> PWR["Energia: tela/anel off,<br/>modem-sleep, acordar por toque"]
    OTA["OTA A/B assinado<br/>+ rollback"] --- NET
  end
  subgraph B["Backend VOID atual (Vercel + Neon)"]
    API["/api/reator/* (rotas novas<br/>no mesmo api.ts, token do aparelho)"]
    STT["STT: celular on-device → Groq → Cloudflare<br/>privado: PC → celular, nunca nuvem"]
    TURN["Turno normal do VOID<br/>(MainAgent, regras de origem)"]
    TTS["ElevenLabs<br/>(rota de voz atual, saída PCM 16 kHz)"]
    API --> STT --> TURN --> TTS
    ABLY["Ably: sinal 'wake'<br/>(mesmo do Void Link)"]
  end
  NET <-->|"TLS 1.2+, bundle de certificados"| API
  ABLY -. push opcional .-> NET
```

Um turno de voz, do começo ao fim:
1. O reator ouve "void" (ou um toque na tela) e acende o estado **ouvindo**.
2. Ele grava a frase com 1 s de pre-roll até a VAD ver ~700 ms de silêncio (o mesmo limiar da Fase 2 da voz).
3. Manda `POST /api/reator/turn` com o áudio (PCM 16 kHz/16 bit; ~32 KB por segundo, uma frase de 10 s dá ~320 KB). O estado vai para **pensando**.
4. O backend transcreve e roda o **turno normal** na sessão do reator, como se fosse uma mensagem sua. O texto transcrito é a sua fala, e a regra "ações só a partir do meu turno" continua valendo como hoje.
5. O backend devolve o texto da resposta e um link de voz. O reator busca o áudio em PCM 16 kHz e toca enquanto chega. O estado vai para **falando**, e o anel segue a intensidade da voz.

## 2. STT: transcrever a sua fala sem a Web Speech API

O ESP32 não roda reconhecimento de fala em português. Ele não tem memória para um Whisper (mesmo o tiny precisa de dezenas de MB), e o MultiNet da Espressif só entende comandos fixos em inglês e chinês. Então a transcrição tem que acontecer fora do aparelho.

| Opção | Custo | Limites | Latência estimada por frase de ~5 s | Qualidade pt-BR | O que muda no backend |
|---|---|---|---|---|---|
| **A. Groq, Whisper large-v3-turbo** | Camada grátis | ~20 pedidos/min, ~2.000/dia, ~7.200 s de áudio/hora (as fontes divergem; conferir no console) | ~0,3–1 s | Boa (Whisper grande) | Rota chama a API; precisa de `GROQ_API_KEY` na Vercel |
| **B. Cloudflare Workers AI, whisper-large-v3-turbo** | Grátis até 10.000 neurons/dia | Pela conta da tabela oficial (46,6 neurons/min), ~3,5 h de áudio/dia | ~1–2 s | Boa | Rota chama a API; precisa de conta e token da Cloudflare |
| **C. Whisper local no PC** (whisper.cpp ou faster-whisper, servido pelo Void Link na rede local) | Zero | PC ligado, logado e com o Link rodando, na mesma rede | ~1–3 s na CPU, < 1 s com GPU | Boa com os modelos small/medium | Nenhuma no servidor: o reator manda o áudio direto ao PC pela rede local e envia ao VOID só o texto (`POST /api/reator/turn` com `{id, text}`). No modo privado, o servidor recusa áudio (409 `private_mode`) |
| **D. Celular como ponte** (Void Link Android) | Zero | O reconhecedor do Android só aceita um áudio de fora (`EXTRA_AUDIO_SOURCE`) a partir do **Android 13**, e o seu celular é Android 10. Um app em segundo plano também sofre restrições do sistema | ~1–2 s | Média (Vosk offline) a boa (Google) | App novo no Android, mais um caminho de rede |
| Deepgram, Google STT e afins | Crédito inicial ou poucos minutos grátis por mês | — | — | — | Só como último recurso, e só com a sua autorização |

**Choque com uma regra que já existe:** a missão "ouvir só o dono" diz que nenhum áudio vai para um serviço externo além do reconhecimento do navegador. Na prática, a Web Speech API do Chrome também manda o áudio pra fora, então A e B não são piores que hoje. Mesmo assim, mudam a regra, e é você quem decide.

**Decisão do Joelson (22/12/2026):** Groq por padrão, Cloudflare como reserva automática e Whisper no PC como modo privado. As condições e as políticas conferidas estão no adendo de 22/12 de [`docs/research/voice-owner.md`](../../../docs/research/voice-owner.md). Em resumo:
- O áudio só sai depois do wake word ou durante a sessão acordada.
- O servidor não guarda áudio, nem em log.
- **ZDR ligado na Groq.**
- Na Cloudflare, API REST direta, sem AI Gateway.
- Com o modo privado ligado, nunca cai para a nuvem.
- A voz do dono fica só no aparelho.
- Ao estourar a cota, cai para a reserva, nunca para algo pago.

Limites conferidos em 22/12/2026:
- **Groq:** a tabela pública mostra **100 pedidos por dia** e 10 por minuto, e cobra no mínimo 10 s por pedido. Os números do plano grátis podem ser outros; conferir no console.
- **Cloudflare:** ~214 min/dia.

Com 100 frases por dia, a Groq pode estourar num dia de muito uso. Quando isso acontecer, a Cloudflare entra.

A recomendação original era:
- **A (Groq) como padrão.** O seu uso real cabe com folga: 200 frases de 5 s por dia são ~1.000 s, contra dezenas de milhares de segundos permitidos.
- **B (Cloudflare) como reserva automática** quando o A falhar ou bater no limite.
- **C (PC) como modo privado**, que você liga quando quiser e que pode virar o padrão se a privacidade pesar mais.
- **D fica de fora** enquanto o celular for Android 10. (Corrigido em 24/12: o celular é Android 17, e o D entrou; ver abaixo.)

**Revisão do Joelson (24/12/2026): celular como ponte on-device.**
- **Normal:** celular on-device (se estiver por perto) → Whisper do PC (só em casa, se rápido) → Groq → Cloudflare. Se o celular devolver vazio ou com confiança baixa, a mesma frase vai à Groq.
- **Privado:** Whisper do PC → celular on-device → se nenhum responder, o reator avisa. **Nunca cai para a nuvem.**
- Só `createOnDeviceSpeechRecognizer` com o pt-BR baixado; o reconhecedor comum do Android é proibido porque pode mandar o áudio ao Google.
- Na rua, o reator usa o roteador do celular, então o celular está por perto justo quando o PC não está.
- O reator descobre as pontes locais (celular e PC) em vez de ter um endereço fixo, e anuncia por Bluetooth para o Android acordar o app pelo pareamento de dispositivo companheiro.
- Falta: um APK de teste no celular real (pt-BR offline e áudio por fluxo com o app fechado) antes de implementar. Detalhes no adendo de 24/12 de `docs/research/voice-owner.md`.

O backend esconde tudo atrás de uma interface `SpeechToText`, que já está prevista na Fase 5 do roteiro de voz. O reator nem sabe qual motor foi usado.

## 3. Wake word "void" no próprio reator

**Escolha: microWakeWord** (código e treino abertos, roda no ESP32-S3 com TFLite Micro; é o motor do ESPHome).
O ESP-SR WakeNet da Espressif foi descartado porque palavras personalizadas exigem treino pago com a própria Espressif.

Como treinar:
1. Usar o notebook de treino do microWakeWord, ou um dos notebooks da comunidade que embrulham o mesmo processo. Um deles diz que o notebook oficial está desatualizado desde 2023, o que não está confirmado. Ele roda no Colab ou no PC com WSL e GPU.
2. **Positivos:**
   - milhares de "void" sintéticos gerados pelo Piper com várias vozes, variando velocidade e entonação;
   - **mais umas 100–200 gravações da sua voz**: a pronúncia de "void" em português ("vóid") não é a do inglês, e a voz real pesa muito.
3. **Negativos:**
   - os conjuntos de ruído e fala do próprio treino;
   - **frases parecidas em português**: "vou", "voa", "o vídeo", "avoid", "boi", "vó".
4. **Avaliação no PC antes da placa chegar:**
   - medir a taxa de acerto em gravações suas;
   - medir os falsos disparos por hora em horas de áudio comum (TV, conversa, podcast em português);
   - escolher o limiar a partir desses números.

**Precisão esperada:** não achei números publicados de falsos disparos para modelos rodando no ESP32-S3. Então vou definir as metas e medir:
- **≥ 95% de acerto** falando a 1–2 m;
- **≤ 1 falso disparo a cada 2 horas** com TV ligada.

Uma palavra de uma sílaba só como "void" é mais difícil que "ok google". Se as metas não forem atingidas, as alternativas são "ei void" ou "void, ..." com a confirmação do backend: ele descarta o turno se o texto transcrito não começar com "void". Essa confirmação já existe no fluxo de hoje.

Licença: o microWakeWord é Apache 2.0. O código de inferência que roda dentro do ESPHome tem licença própria, e eu confiro antes de copiar qualquer parte. Se não servir, escrevo a inferência direto sobre o TFLite Micro.

## 4. Integração com o backend atual (sem backend novo)

Rotas novas dentro do mesmo `src/web/api.ts`, no mesmo molde das rotas do Void Link:

| Rota | Autenticação | Para quê |
|---|---|---|
| `POST /api/desktop/pairing {"device":"reator"}` | sessão (Painel) | gera o código de pareamento (6 dígitos ou QR) |
| `POST /api/reator/pair` | código | troca o código pelo **token do aparelho** (o servidor guarda só o SHA-256) |
| `POST /api/reator/hello` | `Bearer <token>` | versão do firmware, bateria e estado |
| `POST /api/reator/turn` | `Bearer` | áudio da frase → STT → turno; devolve o id do turno. O áudio fica só na memória e nunca vai para log nem banco |
| `GET /api/reator/turn/:id` | `Bearer` | espera longa (até ~25 s por chamada) pelo texto da resposta |
| `GET /api/reator/voice/:turn` | `Bearer` | voz da resposta em PCM 16 kHz (ElevenLabs `pcm_16000`), em stream |
| `POST /api/reator/stop` | `Bearer` | barge-in: para o turno e a voz (usa o `web_turns.control` atual) |
| `GET /api/reator/firmware` | `Bearer` | manifesto e binário assinado do OTA |
| `GET /api/desktop/devices`, `DELETE …/:id` | sessão | o reator aparece e é revogado como os outros aparelhos |

- **Pareamento:**
  - Você diz "Void, pareia o reator", ou abre Painel → Parear.
  - No reator, um portal de configuração (SoftAP "VOID-Reator", aberto pelo celular) pede o Wi-Fi e o código de 6 dígitos. Ou dá pra digitar o código direto na tela redonda.
  - O token fica na **NVS cifrada pelo periférico HMAC do S3**, com a chave num eFuse. Esse esquema não exige ligar a criptografia da flash, o que deixa a placa regravável.
- **TLS:** usa o `esp-tls` com o bundle de certificados do ESP-IDF, e o relógio é acertado por SNTP antes da primeira chamada. Sem TLS nada sai, e não existe modo inseguro.
- **Push:** é opcional, só para o VOID falar primeiro (lembrete, aviso). Usa o mesmo sinal `wake` sem conteúdo do Void Link, pelo adaptador MQTT do Ably (ainda a confirmar) com token temporário. Sem push, o reator consulta ao acordar e quando a tela acende.
- **Origem das ações:** o reator não tem rota que execute nada. Só a sua frase transcrita vira turno, e ela passa pelas mesmas regras de hoje (palavras do turno, "sim" só do usuário, catálogo).
- **Na v1, o reator não tem verificação da voz do dono** (decisão do Joelson, 22/12/2026). O modelo da Fase 4 tem 28 MB e não roda no ESP32-S3.
  - A proteção é o **wake word treinado com a voz do Joelson** (seção 3), mais a confirmação de "void" no texto transcrito.
  - **Nunca** se manda impressão de voz nem áudio ao servidor, ou a qualquer serviço, para fazer essa verificação.
  - O áudio que sobe para o STT serve só para virar texto, e o servidor não roda verificação de locutor sobre ele.
- **Limites** iguais aos do Link: frases por minuto por aparelho, áudio de no máximo 30 s por frase, espera crescente no pareamento.

## 5. Áudio: eco e barge-in

**Correção sobre o "cancelamento de eco em hardware":** a 1.75C tem um **circuito de referência**, que devolve o sinal do alto-falante para um canal do ES7210. Quem cancela o eco de fato é o software: o **AFE do ESP-SR**, grátis e da Espressif, usa essa referência. Na prática o resultado é o mesmo, só muda quem faz o trabalho.

- **Cadeia:** microfones + referência → AFE (AEC, supressão de ruído, VAD) → wake word e captura. É o mesmo princípio do `echoCancellation: "all"` da Fase 2: o VOID não ouve a própria voz.
- **Barge-in em dois estágios**, como na Fase 2:
  1. **Abaixar:** a VAD vê fala por ≥ 80 ms com o VOID falando, e o volume cai na hora.
  2. **Parar:** "void" detectado, ou fala contínua por ≥ 300 ms. A reprodução local para na hora, o reator chama `POST /api/reator/stop` e começa a gravar a nova frase. Fala que não passa disso desfaz o abaixar.
  3. **Filtro do barge-in estrito:** é feito no backend, depois da transcrição. Se a frase for só concordância ("tá", "ok", "sim", "uhum", a mesma lista do `voice-listening.ts`), ela é descartada e o VOID não perde o fio.
- **Fim da frase:** o reator usa a VAD do AFE com 700 ms de silêncio, os números iniciais da Fase 2, a calibrar. O Smart Turn (Fase 3) não cabe no ESP32. Se valer a pena, ele roda no backend depois que o áudio sobe.
- **Volume** com limitador, e a reprodução usa o mesmo relógio da referência do AEC.

## 6. OTA com rollback e assinatura

- **Partições** (flash de 16 MB): `nvs` (cifrada), `otadata`, `phy_init`, **`ota_0` 4 MB**, **`ota_1` 4 MB**, `model` 2 MB (wake word e sons), `storage` 1 MB e `coredump`.
- **Rollback** ligado (`CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE`), **com a confirmação automática desligada**:
  1. A versão nova sobe marcada como "em teste".
  2. Ela só chama `esp_ota_mark_app_valid_cancel_rollback()` depois de passar no **autoteste**: tela, áudio, Wi-Fi, um `hello` no backend com TLS e o anel.
  3. Se travar, reiniciar antes disso ou falhar, o bootloader volta sozinho para a versão anterior. Também tem um vigia de 60 s.
  4. Isso cobre exatamente o problema dos botões inacessíveis.
- **Assinatura:** o ESP-IDF tem a opção "Signed App Verification Without Hardware Secure Boot", que confere uma assinatura ECDSA ou RSA de cada imagem OTA antes de gravar.
  - A chave privada fica só no seu PC (fora do repositório), e o binário é assinado no build.
  - **Secure Boot V2 e criptografia da flash ficam desligados na v1:** eles queimam eFuses de forma irreversível, e um erro sem acesso aos botões vira um tijolo. Dá pra reavaliar na v2.
  - Os detalhes de configuração dessa opção ainda não foram conferidos na versão do ESP-IDF que vamos usar.
- **De onde baixa:** `GET /api/reator/firmware` com o token do aparelho.
  - O binário (~2–3 MB) fica numa tabela do próprio Neon e é servido em stream, sem serviço novo.
  - O manifesto traz versão, SHA-256 e assinatura.
  - Só aceita versão maior que a atual (anti-downgrade por software).

## 7. Estados visuais

| Estado | Tela (LVGL, fundo preto: no AMOLED o preto não gasta) | Anel SK6812, só branco (canal W) |
|---|---|---|
| Desligado | apagada | apagado, MOSFET cortado |
| Dormindo | núcleo pequeno e lento, ~40 partículas, tela no mínimo ou apagada | respiração de 4 s entre 2% e 10% |
| Ouvindo | núcleo abre, partículas reagem ao volume do microfone | cometa girando (1 volta/s) |
| Pensando | partículas orbitam e se juntam | pulso de 1 Hz entre 10% e 25% |
| Falando | partículas pulsam com a voz | brilho segue o envelope do áudio que toca (RMS a cada 20 ms) |
| Erro ou offline | núcleo cinza, um ícone | 2 piscadas curtas e apaga |

- **Partículas:** são uma versão simplificada do núcleo da web, com 150–300 partículas em ponto fixo a ~30 fps, desenhadas num canvas LVGL na PSRAM com atualização parcial da tela. A simulação é uma função pura (testável no PC).
- **Brilho travado:** a camada que fala com o anel limita cada canal a `BRILHO_MAX` (25%) **em código**, abaixo da API das animações. Nenhuma animação consegue passar disso. O **PTC F1** é a segunda proteção, em hardware.
- **LED 0:** a constante `LED0_OFFSET` compensa a montagem com as ilhas às 6 horas, com o valor medido no teste pós-solda.

## 8. Bateria e economia

| Modo | Quando | O que fica ligado | Consumo estimado |
|---|---|---|---|
| Conversa | durante um turno | tudo | 250–400 mA |
| Escuta | parado, esperando "void" | AFE e wake word; tela e anel apagados ou na respiração mínima; Wi-Fi em **modem-sleep** (`WIFI_PS_MIN_MODEM`); CPU com DFS (`esp_pm`) | ~80–130 mA (a medir) |
| Repouso | sem uso há N min, ou bateria < 15% | wake word desligado; **light-sleep**; acorda pelo **toque** (INT do touch, GPIO11) e, se o esquemático confirmar a ligação, pelo **movimento** (interrupção do QMI8658) | poucos mA (a medir) |
| Desligado | bateria < 3,4 V | nada; avisa antes pela voz e pelo anel | — |

- Com a bateria de 1000 mAh, o palpite continua: ~2–4 h de conversa contínua ou ~8 h em escuta. A medição real fica para a etapa F10.
- Na base, com VBUS presente (lido no AXP2101), o reator fica em escuta com a tela no modo relógio e carrega.
- **Temperatura:** o AXP2101 lê a bateria. Acima de ~45 °C, o anel apaga e a carga é reduzida.

## 9. Framework: ESP-IDF

| | ESP-IDF 5.x | Arduino (core 3.x) | ESPHome |
|---|---|---|---|
| AFE do ESP-SR (AEC com a referência da placa) | nativo | parcial ou indireto | só o que o componente expõe |
| OTA A/B com rollback controlado e assinatura | completo | possível, com menos controle | OTA próprio, ligado ao Home Assistant |
| microWakeWord | portar a inferência (TFLite Micro + esp-nn) | idem | **pronto** |
| Falar com o backend do VOID | livre (HTTP, TLS, NVS cifrada) | livre | pensado para o protocolo do Home Assistant: teria que imitar esse protocolo ou pôr um HA no meio, um "backend novo" disfarçado |
| Exemplos da Waveshare para a 1.75C | sim (LVGL, codec) | sim | parciais |

**Recomendação: ESP-IDF.**
- O áudio com AEC, o rollback de verdade e a assinatura são o coração do reator, e só o IDF dá controle total sobre os três.
- O ESPHome resolveria o wake word de graça, mas obrigaria o reator a falar o protocolo do Home Assistant, e você pediu para não criar outro backend.
- O Arduino serviu para o teste pós-solda e continua útil para testes rápidos, mas não para o firmware final.

Estrutura (componentes):
- `audio`: codec, AFE, captura e reprodução
- `wake`: microWakeWord
- `link`: HTTPS, pareamento, token e push
- `ui`: LVGL e partículas
- `ring`: SK6812 e padrões
- `power`: AXP2101 e modos
- `ota`
- `app`: máquina de estados

As partes puras (máquina de estados, padrões do anel, partículas, protocolo) compilam também no PC (alvo `linux` do IDF) para testes sem placa.

## 10. Plano em etapas pequenas

"Sem placa" quer dizer que dá para fazer e testar antes de a 1.75C chegar.

| # | Etapa | Sem placa? | Pronto quando |
|---|---|---|---|
| F0 | **Contrato das rotas** `/api/reator/*` no backend, atrás de uma flag, com testes como os do Link | sim | testes passando em SQLite e Postgres |
| F1 | **Simulador do reator no PC** (Node): manda um WAV, recebe texto e PCM e toca | sim | turno completo pelo simulador |
| F2 | **Medição do STT** (decidido: A → B, C privado): um script mede latência e acerto da Groq, da Cloudflare e do Whisper local com gravações suas | sim | números anotados |
| F3 | **Wake word "void"**: treino e avaliação no PC | sim | metas da seção 3 atingidas, ou alternativa escolhida |
| F4 | **Esqueleto IDF + testes no PC**: máquina de estados, padrões do anel e partículas | sim | `idf.py --preview set-target linux` roda os testes |
| F5 | **Bring-up da placa**: tela, toque, codec, eco de áudio (loopback) e anel | não | tudo responde; o teste pós-solda passa |
| F6 | **AEC**: o AFE com a referência, gravando com o VOID falando | não | o eco cai o bastante para o wake word não disparar com a própria voz |
| F7 | **Wi-Fi, pareamento e TLS** | não | aparece em Aparelhos; revogar derruba |
| F8 | **Turno por toque** (sem wake word) | não | pergunta e resposta de ponta a ponta, com a latência medida |
| F9 | **Wake word no aparelho** | não | metas repetidas no reator |
| F10 | **Barge-in** | não | interrompe o VOID sem falsos cortes nas métricas |
| F11 | **OTA assinado + rollback** | não | uma versão de propósito quebrada volta sozinha à anterior |
| F12 | **Energia**: modos e medição de consumo e temperatura | não | autonomia medida; superfície ≤ 43 °C no peito |

Paradas para você aprovar: depois do F2 (STT), do F3 (wake word), do F8 (primeira conversa) e do F11 (OTA). No item 5 isso vira o roteiro do prompt para o Claude Code.
