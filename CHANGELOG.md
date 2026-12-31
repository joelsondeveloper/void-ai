# Changelog

## 0.4.64 — Lembretes no PC com a página fechada (2026-12-31)

Parte do PC da Fase 4A ([contrato](docs/secretary-devices.md)). Vale para o app instalado e **pareado** (ícone da bandeja › Ver status).

- **O lembrete chega com a página do VOID fechada:** uma notificação do Windows, que fica na tela até você responder, com "Feito" e "Adiar 10 min".
- **Com o VOID aberto ou na bandeja, ele continua falando.** Se em 30 segundos ninguém falar (voz desligada, som bloqueado), a notificação toca.
- **Link pausado não cala os lembretes.** A pausa é só para as ações.
- **PC bloqueado:** com um celular que toca, só ele avisa, e o PC mostra o que sobrar quando você desbloquear. Sem celular, aparece "Lembrete do VOID", sem o texto. Em Painel › Secretário, "Mostrar o texto na tela bloqueada" muda isso neste PC.
- **Sem internet,** a notificação aparece sem som. Quando a internet volta, o VOID fica sabendo do aviso e da sua resposta, e ninguém repete.
- O texto dos próximos lembretes fica guardado no PC junto do pareamento e sai com ele.

## 0.4.63 — Secretário: um "Feito" vale para todos os toques (2026-12-31)

- **Lembrete importante que se repete:** ele toca até quatro vezes enquanto você não responde. Um "Feito", "Adiar" ou "Dispensar" agora encerra todos os toques daquela vez; antes, os anteriores ficavam em "Sem resposta". Outros dias sem resposta continuam lá.

## 0.4.62 — Secretário: lembretes que se repetem, também sem internet (2026-12-30)

- **O celular e o PC pareados** passam a receber todas as repetições das próximas 48 h, não só a próxima. Sem internet por mais de uma, elas continuam tocando. Vale quando os apps com lembretes chegarem.
- **Nenhuma vez se perde:** se o aparelho só conta depois que tocou a de ontem, a de hoje, que ninguém deu, ainda é avisada.

## 0.4.61 — Secretário: o lembrete que ninguém conseguiu dar (2026-12-30)

- **Sem prazo:** um lembrete que nenhum aparelho conseguiu dar espera o primeiro que puder avisar, mesmo dias depois, e é dado uma vez só. Antes, passadas 24 h, ele só aparecia no Painel.
- **Frase clara:** "Não avisado na hora: pagar o boleto, sábado, às 15h. Já faz 2 dias." O cartão silencioso diz "Ainda não avisado".

## 0.4.60 — Secretário: o servidor pronto para os aparelhos (2026-12-26)

Parte do servidor da Fase 4A ([contrato](docs/secretary-devices.md)). **Nada muda ainda para você:** o lembrete com o VOID fechado chega com as próximas versões do app do Android e do PC.

- **O celular e o PC pareados** passam a poder saber dos próximos lembretes, reivindicar, avisar e responder, com o próprio token. Ele não lê tarefas nem horários e não cria nada.
- **Sinal sem conteúdo** quando a lista muda, urgente só se houver um horário novo.
- **Sem internet na hora:** o aparelho avisa e depois conta ao servidor, para o lembrete não se repetir.
- **PC com a tela bloqueada** cede a vez ao celular que toca.
- **"Eu aviso se o VOID estiver aberto"** some da resposta quando houver um celular pareado que toque sozinho.

## 0.4.59 — Secretário: o VOID avisa na hora, uma vez só (2026-12-26)

Fase 1B de [docs/research/secretary.md](docs/research/secretary.md). **Só toca com o VOID aberto em algum aparelho.** Com o celular bloqueado, o alarme chega na Fase 4A.

- **Um aparelho fala, os outros ficam quietos.** O que você está usando vai primeiro. Se o VOID estiver ouvindo, pensando ou falando, o aviso espera a vez.
- **Cartão na tela** com "Feito", "Adiar 10 min" e "Dispensar". Ele some se você responder por voz ou em outro aparelho.
- **Página sem som** (voz desligada, ou o navegador ainda sem um clique) não toma a vez de quem pode falar: mostra o cartão com "Ouvir".
- **No trabalho e no trajeto,** cartão e notificação do navegador, sem voz. O importante fala. Um aparelho que não pode notificar deixa o aviso para outro, e o Painel mostra o que ainda não foi avisado.
- **Sem internet,** o texto aparece e nada é falado: não há como saber se outro aparelho já avisou.
- **Painel › Secretário:** não perturbe, próximos lembretes, o que ficou sem resposta, tarefas e os seus horários.

## 0.4.58 — O Link abre apps sem esperar o Windows (2026-12-26)

- **"Abre o Spotify" responde na hora.** O Link pedia ao Windows a lista de apps no primeiro pedido, e outra vez a cada 10 minutos. Isso leva de 4 a 7 segundos num PC lento, e o VOID dizia que não deu certo enquanto o app abria. Agora a lista é lida em segundo plano assim que o Link conecta.
- **Lista antiga serve na hora** e é renovada por trás, só quando há um pedido. Parado, o Link não lê nada.
- **App instalado há pouco é encontrado:** antes de dizer que não achou, o Link lê a lista mais uma vez.

## 0.4.57 — "Voz do dono" e o diagnóstico da voz à vista (2026-12-26)

- **"Voz do dono" aparece sempre** em Configurações › Voz, na web e nos dois apps. Continua desligada: ver a seção não baixa, não grava e não envia nada antes do "Concordo". Ela liga quando você cadastra a voz.
- **No celular**, a seção explica por que não funciona nele e, se houver uma voz na sua conta, deixa apagá-la da conta e de todos os aparelhos.
- **Depois de apagar**, a seção continua no lugar, com a confirmação.
- **Diagnóstico da voz por um botão**, em Avançado › Diagnóstico da escuta. Abre e fecha sem recarregar a página nem perder a conversa.
- **Sair no meio do cadastro da voz fecha o microfone.** Antes, sair enquanto o modelo baixava, ou uma falha nesse download, deixava o microfone aberto e a escuta parada até recarregar a página.

## 0.4.56 — Secretário: lembretes, tarefas e horários, no servidor (2026-12-26)

Fase 1A de [docs/research/secretary.md](docs/research/secretary.md). **O aviso na hora ainda não toca:** ele chega com a página (1B) e com os aparelhos (4A), e o VOID diz isso ao guardar.

- **Lembretes por texto ou voz,** sem modelo: "me lembra de tomar o remédio às 15h", "daqui a 2 horas", "toda terça e quinta à noite", "de 8 em 8 horas". A data é repetida na resposta; hora em dúvida vira pergunta. Dá para listar, mudar, adiar e cancelar (com "sim").
- **Uma vez só:** quem vai falar reivindica o aviso no banco, e um só ganha. Atrasados saem juntos, dizendo a hora; importante insiste a cada 10 min, até 3 vezes.
- **Seus horários por voz:** "meu turno mudou para 14h às 22h", "sexta entro às 6", "amanhã eu folgo", trajeto e sono. No trabalho e no trajeto, só notificação; o importante fala. "Não perturbe até as 18h" e "pode falar".
- **Tarefas:** "anota na lista: …", "o que falta?", "a prioridade de hoje é …", "terminei …".
- **"Sim" sem aparelho pareado:** a pergunta aberta é uma só por conversa, comum ao Void Link e ao secretário. Vale a última.
- **O "sim" é seu:** ouvido sem toque, não confirma; e o modelo não responde por você.
- **Prévias não gravam nem avisam:** o banco delas é uma cópia do de produção.

## 0.4.55 — Voz: interromper funciona, e o VOID pode ignorar outras vozes (2026-12-26)

- **Interromper o VOID falando:** o reconhecimento já fica ligado enquanto ele fala, em vez de começar quando você fala (o que levava de 0,7 a 0,9 s e perdia a palavra). A espera por palavras passa de 1,5 para 3 s.
- **Palavras de parada:** "para", "espera", "chega", "silêncio" e "void", sozinhas, param a fala na hora e não viram mensagem. A voz do próprio VOID não interrompe, nem quando o reconhecedor a entende errado.
- **Ignorar outras vozes** (desligado; em Configurações › Voz › Voz do dono, para quem cadastrou a voz): acordado, cada trecho de até 2 s recebe uma nota. O que é de outra pessoa sai da mensagem e não segura a frase aberta; na dúvida, fica.
- **Ações no PC:** a resposta não espera mais o aviso ao PC sair, nem a frase caprichada depois de 4 s de espera. O tempo de cada etapa aparece no log (`tts.pedido` e `tts.audio`).

## 0.4.54 — Android: "void" sem tocar, e a bolinha opcional (2026-12-26)

- **"Ouvir void":** diga "void" com qualquer app aberto; o núcleo aparece por cima, responde e some. Vem desligado. O áudio não sai do celular, e o que não começa com "void" é descartado nele.
- **"Mostrar bolinha flutuante":** ligada por padrão. Desligada, some na hora e não volta ao reabrir o app. Sem ela, o "void" continua funcionando.
- **Em etapas, para gastar pouco:** volume sempre, detector de fala só com som, reconhecedor só com fala. Medido no celular do dono: 0,6% do tempo de um núcleo em silêncio.
- **Desliga sozinha** com menos de 25% de bateria, após 30 min sem "void" ou no horário que você escolher, e diz por quê. A notificação mostra o tempo ligada.
- **Liga sozinha**, se você quiser, carregando ou no Wi-Fi de casa. Precisa do VOID como assistente padrão.
- **"Testar e ensinar o void":** o reconhecedor do celular escreve a palavra de vários jeitos. O teste mostra o que ele entendeu e aprende o jeito da sua voz, só no aparelho.
- **Um "sim" ouvido sem toque não confirma nada**, porque pode ser de qualquer pessoa na sala. Com o celular bloqueado, o VOID pede o desbloqueio antes de responder.
- **"Gasto de bateria":** o app mede cada modo no próprio celular, fora do carregador.

## 0.4.53 — App de PC: o Link sobe junto com o app (2026-12-26)

- **O Link não cai mais na partida.** Antes de conectar, ele perguntava ao PowerShell se era administrador. Quando o PowerShell falhava, o Link fechava sem aviso e só voltava depois de novas tentativas; num PC, isso levou 31 segundos logo após uma atualização. Agora o próprio app responde, na hora. Rodar como administrador continua recusado.
- **"Ver status" diz por que o Link caiu**, se isso acontecer.
- **"Ver status" diz a espera certa** no modo consulta: 3 segundos, ou até 30 com o PC parado.

## 0.4.51 — VOID mais leve: partículas e modelos de voz (2026-12-24)

- **Ninguém vendo, nada desenha.** No app de PC, com a janela minimizada, atrás de outra ou em outra área de trabalho, as partículas param e voltam quando ela aparece. Antes, minimizado, o app gastava mais de um núcleo. Precisa do app desta versão.
- **Em repouso, 20 quadros por segundo.** Dormindo ou desligado, o núcleo anda menos de meio pixel por quadro. Conversando, com o mouse por perto ou com janelas se formando, segue o ritmo da tela.
- **Cada partícula custa menos**, com a mesma aparência. Na bancada (tela cheia, i5-1235U), o repouso foi de 97% para 27% de um núcleo, e a escuta, de 99% para 63%.
- **Modelos de voz saem da memória** depois de 2 minutos sem uso: o de fim de frase devolve cerca de 100 MB, e o da voz do dono, 150 MB. Voltam em cerca de meio segundo, quando alguém começa a falar.

## 0.4.50 — Voz: o log do ?debug=voz cabe um teste inteiro (2026-12-24)

- **Uma linha por frase:** os resultados parciais de uma frase agora dividem uma linha só, com o último texto, quantos foram (`parciais`) e por quanto tempo (`duranteMs`). Antes, cada parcial era uma linha, e os 400 eventos acabavam em poucas frases.
- O resultado final continua em linha própria, e os contadores e as métricas não mudam.

## 0.4.49 — App de PC: instalador, início com o Windows e atualização automática (2026-12-24)

Fase 4 de [docs/research/desktop-app.md](docs/research/desktop-app.md).

- **Instalador** em português, só para o seu usuário e sem administrador, com o Void Link junto. Remover pelo Windows apaga tudo; marcando "apagar os dados", também o pareamento.
- **Inicia com o Windows**, na bandeja e já ouvindo. Se a internet ainda não voltou, espera por ela. Desliga em "Iniciar com o Windows", no menu da bandeja.
- **Atualiza sozinho** pelas Releases do GitHub, só com pacote assinado pela chave do projeto. Espera as janelas fechadas, o VOID em silêncio e o Link terminar a ação, e volta na bandeja. "Atualizar agora", no menu, não espera.
- **O Link se despede:** antes de atualizar, termina o que está rodando, responde ao VOID e deixa o próximo pedido para a versão nova.

## 0.4.48 — Opção "Mostrar bolinha flutuante" no app de PC (2026-12-24)

- **Configurações → Aparência**, só dentro do app. Ligada por padrão: o mini-VOID aparece ao abrir o app. Desligada, some na hora e não volta, nem ao reabrir; o clique no ícone da bandeja passa a abrir o VOID. Esconder pelo X ou pelo clique direito vale só até abrir o app de novo.
- A escolha fica salva neste PC.

## 0.4.47 — Voz do dono entre os seus aparelhos (2026-12-24)

- **Sincronizar a impressão da voz**, opcional e desligada: só começa depois de um consentimento próprio (dado biométrico, sensível pela LGPD), em **Voz do dono**.
- **Cifrada no aparelho:** o servidor guarda um pacote que não consegue abrir, com a versão do modelo. Vai só a média da impressão, nunca o áudio.
- **Aparelho novo:** entre na conta e digite, uma vez, o código mostrado no aparelho que já tem a voz. Vale 10 minutos.
- **Apagar minha voz** vale para o servidor na hora e para cada aparelho quando ele abrir o VOID com internet. A tela mostra quem ainda não confirmou.
- **Continua só observando:** nada é bloqueado pela voz, e ela não serve de senha.

## 0.4.46 — Login: o site pronto para a digital no app do Android (2026-12-24)

Fase 3 de [docs/research/passkeys.md](docs/research/passkeys.md), a parte do site. Nada muda no celular até o app novo.

- **`/.well-known/assetlinks.json`:** liga o domínio do VOID ao app pelo certificado que assina o APK. Sem ele, o Android não deixa o app usar as passkeys do site.
- **Servidor:** aceita a assinatura feita dentro do app, só a deste APK. A mesma passkey serve no Chrome do celular e no app.
- **Tela de login:** dentro do app, o botão só aparece quando o app avisa que ligou as passkeys. Os apps já instalados continuam com a senha.

## 0.4.45 — App de PC: mini-VOID flutuante (2026-12-24)

- **Mini-VOID.** Um VOID pequeno e redondo, sempre por cima das outras janelas e fora da barra de tarefas, que mostra o estado: dormindo respira devagar, ouvindo e falando acompanham a voz, desligado fica parado. Funciona com a janela fechada e não rouba o foco.
- **Uso:** clique no ícone da bandeja mostra ou esconde (também no menu; **Abrir VOID** continua lá). Clique no mini-VOID abre a janela inteira. Arrastar muda de lugar, e ele lembra. O X ou o clique direito escondem. Some com vídeo ou jogo em tela cheia e volta depois.
- **Leve:** desenhado pelo próprio app, sem uma segunda página. Da página só chegam o estado e um número de volume, no máximo 15 vezes por segundo e só enquanto ele está à vista.

## 0.4.44 — App de PC: na bandeja, o mesmo som da janela aberta (2026-12-24)

- **Voz da ElevenLabs na bandeja.** Enquanto a página está escondida e nunca tocou nada, a WebView2 não carrega o áudio: a resposta ficava muda e, quando a janela voltava, a voz do sistema a lia. Agora o app libera o som a cada carregamento da página, com um instante de silêncio, sem mostrar a janela.
- **Sons de acordar e dormir na bandeja.** Eles dependiam do desenho das partículas, que para com a janela fechada. Agora seguem o estado da voz, também na web com a aba escondida.
- **Teste no app real:** uma conversa inteira com a janela fechada, depois de recarregar escondida, com a janela aberta e de volta à bandeja. Os sons têm de ser os mesmos, e a voz do sistema não pode falar.

## 0.4.43 — Login com o Windows Hello e aba Segurança (2026-12-24)

Fase 2 de [docs/research/passkeys.md](docs/research/passkeys.md). Aparece quando `VOID_PASSKEY_HOST` está definida; sem ela, o login é o de sempre.

- **Tela de login:** o botão "Entrar com o Windows Hello" no Windows, "com a digital" no Android e "com passkey" no resto. A senha continua sempre à vista, e o sistema só pergunta depois do clique.
- **Painel → Segurança:** os aparelhos com passkey, com "Remover"; "Cadastrar este aparelho", que pede a senha; as sessões abertas, com "Encerrar todas as outras"; e os acessos recentes.
- **App do Android:** ainda sem passkey (fase 3). O botão não aparece lá.

## 0.4.42 — Voz: tudo ligado por padrão e calibração passiva (2026-12-24)

- **Ligados por padrão** na web, no app de PC e no Android: VAD neural, cancelar eco de todo o áudio, barge-in estrito, fim de frase pelo Smart Turn e reconhecimento na trilha do VOID. Para desligar: Configurações › Voz › **Ajustes da escuta**, ou `?debug=voz`.
- **Se um modelo falhar, a escuta volta sozinha ao jeito antigo**, inclusive se ele quebrar ou parar de responder no meio do uso.
- **Trilha do VOID em 16 kHz:** com a de 48 kHz, o Chrome e o Edge aceitavam o som e não devolviam texto.
- **Calibração passiva:** ao abrir, o VOID mede o ruído do ambiente; nas suas primeiras frases, mede a sua voz contra ele. Se o ruído mudar, mede de novo. Aparece um **Calibrando** discreto.
- **Limite de segurança:** a calibração só deixa a escuta mais exigente que o padrão, nunca menos. Guarda só números, por aparelho, e nunca cria nem muda a sua impressão de voz.
- **Painel `?debug=voz`:** o que foi calibrado, quando e por quê.
- **No celular** os ajustes existem, mas não têm efeito: o reconhecedor precisa do microfone só para ele, e o VOID não recebe o som.
- Detalhes e medidas em [docs/voice.md](docs/voice.md#calibração-passiva-e-padrões-ligados).

## 0.4.41 — Android: o VOID como assistente padrão (2026-12-24)

- **O VOID pode ser o assistente digital do celular**, no lugar do Gemini. Segurar o botão lateral abre o mesmo "Falar com o VOID" da bolinha, sobre qualquer app, com ou sem a bolinha na tela.
- **A escolha é sua e volta atrás:** a nova linha "Assistente padrão do celular" abre a tela do Android onde se escolhe. O Android não deixa um app se escolher sozinho.
- **O conteúdo da tela não é lido.** O Android oferece ao assistente o texto e uma imagem do app aberto; o VOID recusa os dois, sempre.
- **Com o celular bloqueado, o VOID pede o desbloqueio antes de ouvir.**
- **O microfone continua fechado** até o painel aparecer. A escuta contínua é a próxima fase.
- O ditado do teclado e de outros apps fica com o reconhecedor de antes.

## 0.4.38 — Android: bolinha mais leve, medida no aparelho (2026-12-24)

- **Medida no celular do dono, a bolinha animada pesava demais:** 49% do tempo de um núcleo. Agora são 160 partículas (eram 240), cerca de 30 quadros por segundo (eram 60), seno por tabela e pontos sem suavização. Os números estão em [docs/parity.md](docs/parity.md).
- **Parada, ela não custa quase nada**, como esperado: nenhum quadro desenhado.
- **O ícone na barra de status deixou de ser um microfone.** Ele aparecia com o microfone fechado e confundia. Agora é o anel do VOID.
- **`measure-bubble.sh` conta ciclos do processador**, e não só tempo: com pouco trabalho o processador fica mais lento, e a porcentagem de tempo engana.
## 0.4.37 — Conversa de verdade e cotas por janela e semana (2026-12-24)

- **Cotas em duas janelas:** 5 horas (US$ 0,60, começa no primeiro pedido pago) e semana (US$ 2,25, vira na segunda à 00h de Recife). Substituem a divisão antiga do crédito mensal (`VOID_SESSION_SHARE`).
- **Modo econômico:** bateu um teto, o VOID inteiro passa para os modelos grátis até renovar, e volta sozinho. Ele avisa aos 80% e na troca, na tela e na voz ("modo econômico até 18:40").
- **Exceção:** criar componente interativo não tem modelo grátis à altura. No modo econômico, o VOID abre um display do catálogo no lugar.
- **Painel → Uso:** barras da janela e da semana, modelo em uso, custo por modelo e por tipo de turno, tetos editáveis e a chave que desliga os pagos.
- **Saldo do OpenRouter:** abaixo de US$ 2, avisa e corta os tetos pela metade.
- **Modo conversa:** quando você está conversando, e não pedindo algo, as respostas ficam mais elaboradas, com opinião, humor seco e perguntas de volta. Ações continuam curtas.
- **Claude Haiku 5.5 na conversa livre**, sem raciocínio: no eval, a primeira palavra saiu em 2,8 s, contra 5,1 s com ele ligado, com a mesma nota geral. Ações e os outros papéis seguem nos modelos de antes.
- **Conversa com o Sonnet 5.5:** chave em Painel → Avançado, desligada por padrão, para testar dentro das mesmas cotas.
- **Prompt mais barato:** a parte que não muda fica no cache. O relógio saiu do meio dele, e a memória mantém a mesma ordem entre os turnos.
- **Correção:** "não tenho isso guardado" era lido como promessa de ter gravado, e a resposta saía trocada.
- **Eval da conversa:** cinco modelos comparados às cegas em [docs/conversation-model-eval.md](docs/conversation-model-eval.md).

## 0.4.36 — App de PC: Void Link embutido (2026-12-24)

Fase 2 de [docs/research/desktop-app.md](docs/research/desktop-app.md).

- **O Link roda dentro do app, sem terminal.** É o mesmo programa do `npm run link`, com as mesmas regras de segurança. Se cair, volta sozinho; quando o app sai, ele sai junto, e os programas que ele abriu continuam abertos.
- **Token no Gerenciador de Credenciais do Windows.** O pareamento que você já tem é importado: depois que o VOID aceita o token e o Windows o guarda, o arquivo em texto puro é apagado.
- **Ícone com o estado:** sem ponto (conectado), amarelo (pausado, em consulta ou aberto no terminal), vermelho (sem conexão, reiniciando ou sem parear).
- **Menu:** **Pausar Link**, que continua pausado depois de reabrir, e **Ver status**, com a conexão, as últimas ações e o pareamento por código.
- **Um Link só por PC:** o app e o terminal dividem uma trava.
- **Depois que o PC dorme**, o Link refaz a conexão na hora.

## 0.4.35 — App de PC igual à web: dormir, acordar e teste de paridade (2026-12-24)

- **App de PC sempre abria com o microfone desligado.** Desligar o microfone na página gravava a escolha no app para sempre; no navegador ela só vale até recarregar. Agora também é assim no app: a próxima janela abre dormindo, à espera de "void". Só a **Escuta** da bandeja fica gravada. Quem ficou preso no estado desligado volta sozinho.
- **"Dorme" é resolvido na página, sem ir ao modelo.** Antes, no app e no navegador, dependia de o modelo chamar uma ferramenta, e às vezes ele só respondia sobre dormir. Vale para a frase que pede só isso ("dorme", "pode dormir", "vai descansar", "modo dormir"). Despedidas e frases maiores continuam com o modelo.
- **Paridade com a web:** um roteiro único (`web/browser/parity.mjs`) roda no Edge e dentro do app real, no CI, e compara capacidades, controles, telas, preferências e voz. Um controle novo na web entra sozinho na comparação.
- **Spotify no app:** conectar usa a sua sessão do app, e só a página do Spotify abre no navegador. Antes, o navegador podia não ter a sessão e recusava. Ao voltar, o app mostra o novo estado.
- **Diagnóstico da voz** no menu da bandeja abre e fecha o que na web se abre com `?debug=voz`.
- **No app:** F11 alterna a tela cheia, e Ctrl com +, - ou a roda do mouse muda o zoom, como no navegador.
- **Teste novo** com a ponte real do app e sem pacote de fala local, como na WebView2: abre dormindo, acorda com "void", dorme com "pode dormir" e volta à vigília depois de recarregar.

## 0.4.34 — Login: o servidor das passkeys e a lista de sessões (2026-12-24)

Fase 1 de [docs/research/passkeys.md](docs/research/passkeys.md), só no servidor. A tela não muda, e as passkeys ficam desligadas até existir `VOID_PASSKEY_HOST`.

- **Passkeys (WebAuthn):** cadastro e entrada com a digital ou o Windows Hello, pela biblioteca SimpleWebAuthn (MIT). Só a assinatura chega ao servidor. Cadastrar pede a senha de novo, e trocar a senha desliga todas as passkeys.
- **Sessões no banco:** cada entrada aparece em uma lista e pode ser encerrada sozinha ou com "todas as outras". Remover uma passkey encerra as sessões que ela abriu. Quem já está logado continua.
- **Registro de acessos:** entradas, recusas e bloqueios por 90 dias, sem senha, assinatura nem endereço legível.
- **Limite de tentativas:** a passkey tem contagem própria, separada da senha.

## 0.4.33 — Android: a bolinha viva e telas mais simples (2026-12-24)

- **A bolinha virou um mini núcleo de partículas**, com os mesmos movimentos do núcleo da web. Ao tocar, ela mesma mostra que está ouvindo, pensando, falando ou que algo falhou. Se o VOID abrir outro app no meio da resposta, ela continua animada por cima dele.
- **Nada mais abre embaixo.** Aparece só uma legenda curta ao lado da bolinha, que dá para desligar; avisos aparecem sempre. O painel completo abre ao tocar de novo ou deslizar a bolinha. Tocar fora encerra. Se faltar uma permissão, o painel abre sozinho, porque precisa de um botão.
- **Some mais rápido:** 1,5 s depois de uma resposta ouvida até o fim, em vez de 8 s.
- **Leve:** parada, a bolinha é uma imagem e não desenha nada. Em uso são 240 partículas, no máximo 60 quadros por segundo, e nada fora da vista. Com as animações do Android desligadas, cada estado é uma imagem parada.
- **Telas do Void Link:** Falar e Abrir o VOID lado a lado no topo; bolinha, legenda, abrir direto no VOID e receber ações viraram interruptores; permissões só aparecem quando faltam; histórico, aparelho e diagnóstico ficam recolhidos.
- **Abrir direto no VOID** (opcional): o ícone do app abre a interface sem passar pela tela do Link. Voltar traz a tela do Link.
- **Medição:** `android-link/measure-bubble.sh` mede CPU e quadros da bolinha em cada estado, com o celular no cabo.

## 0.4.32 — Android: o app faz tudo o que a web faz (2026-12-24)

A auditoria, item por item, e as diferenças que ficam estão em [docs/parity.md](docs/parity.md).

- **Voz dentro do app:** falar, ver o texto enquanto fala, os estados desligado, acordado, pensando e falando, e tocar para interromper. Usa o reconhecimento do próprio celular: o áudio não sai dele, e a opção de usar o serviço do navegador fica bloqueada no app.
- **Voz do sistema**, com volume e velocidade, pelas vozes do Android que funcionam sem internet. A voz da nuvem começa sem precisar de um toque.
- **Tela cheia, copiar o diagnóstico e Spotify** funcionam. O login do Spotify abre no navegador, e o app se atualiza quando você volta.
- **Diagnóstico da voz:** um botão no Void Link abre a página que na web se abre pelo endereço.
- **Voltar** fecha o painel aberto antes de sair da tela.
- **Teste de paridade:** compara todos os controles da web e do app, tela por tela, e falha se um sumir. Outro falha se a página passar a usar um recurso do navegador que o app não oferece.

## 0.4.29 — Escuta: a wake word "void" pelo som, só observando (2026-12-24)

Fase 5 da missão "ouvir só o dono", só com soluções gratuitas. Fica atrás de uma flag desligada, e o comportamento padrão não muda. Detalhes em [docs/voice.md](docs/voice.md#fase-5-wake-word-void-acústica-só-observando-0429).

- **Detector no aparelho** (flag "Wake word acústica"): Hey Buddy (Apache-2.0), três modelos ONNX (~3,5 MB) num worker. Ele roda só em volta de cada frase e dá a chance de ter sido "void", sem nunca acordar o VOID: quem decide continua sendo o texto.
- **Telemetria:** o pico de cada frase no `?debug=voz` e a linha "Wake acústica", que mostra como o som e o texto concordam.
- **Treino do "void" no Colab grátis:** um notebook pronto (`scripts/wakeword/`) treina dois modelos com as mesmas falas: `void.onnx`, para o navegador, e `void.tflite` (microWakeWord, int8, em fluxo), para o celular e o reator. Só falas sintéticas: três vozes pt-BR do Piper (dados CC0), positivas e negativas parecidas ("vou", "voz", "boi", "evita"), e nenhuma gravação sua. Até o modelo treinado chegar, a flag mostra "ainda não foi treinado".

## 0.4.27 — Android: bolinha e "Falar com o VOID" (2026-12-24)

Fase B de [docs/research/android-assistant.md](docs/research/android-assistant.md).

- **Bolinha:** um botão sobre qualquer app. Tocar fala com o VOID, segurar abre a interface, arrastar gruda na borda. Ao arrastar aparece uma lixeira: soltar nela tira a bolinha da tela, sem desligar o app nem o Link. Ela volta ao abrir o app, pelo atalho "Mostrar a bolinha" e pelo botão na tela do app. Vem desligada.
- **Falar com o VOID:** um painel sobre o app aberto. O reconhecimento é só o do próprio aparelho: sem ele, o painel diz o motivo e nada vai à nuvem. Só o texto sai do celular, como um turno seu, e a resposta é lida com a voz de sempre.
- **Atalhos:** um ícone próprio "Falar com o VOID" (cabe no Painel Edge da Samsung) e o mesmo atalho ao segurar o ícone do app.
- **Sem voz em dobro:** a página do VOID aberta por trás do painel mostra o turno e não o lê de novo.
- **Especificação:** a Fase F (assistente padrão) vem antes da C, e a escuta contínua passa a ser em etapas (volume, Silero, microWakeWord), com a primeira pronta para o DSP.

## 0.4.26 — App de PC: janela, bandeja e escuta com a janela fechada (2026-12-24)

Fase 1 de [docs/research/desktop-app.md](docs/research/desktop-app.md). O app fica em `desktop-app/` e ainda não tem instalador (fase 3) nem o Void Link embutido (fase 2). No navegador nada muda.

- **Janela e bandeja:** o VOID de produção numa janela própria, com ícone na bandeja (abrir, escuta liga/desliga, sair). Abrir o app de novo só mostra a janela que já existe.
- **Modo bandeja:** fechar a janela com a escuta ligada mantém o VOID ouvindo e respondendo, sem partículas. Com a escuta desligada, a janela é destruída e a memória volta para o PC.
- **Reserva automática no Edge:** se o reconhecimento de fala do app falhar (serviço recusado, ou várias falas com som e sem texto), o VOID abre numa janela do Edge e o app avisa. Sem internet, ele só espera e volta a ouvir.
- **Fechada para o resto:** a janela só mostra o VOID; outros links abrem no navegador. A página recebe microfone e som, e só pode avisar o app de duas coisas: a escuta mudou ou o reconhecimento falhou.

## 0.4.25 — Android: o login dentro do app (2026-12-24)

- **O login voltava ao começo dentro do app.** O login dava certo, mas o console, ao abrir, perguntava à WebView do Android se havia reconhecimento de fala local (`SpeechRecognition.available()`). A WebView declara essa função sem ter nada por trás e mata a página que a chama. A tela do Void Link, que divide o mesmo processo, não tratava a queda, e o Android fechava o app inteiro antes de gravar o cookie.
- **Na página:** o reconhecimento do navegador não é mais tocado dentro de uma WebView do Android, no app do VOID ou no navegador embutido de outro app.
- **No app:** as duas telas tratam a queda da página sem fechar o app; a do VOID reabre uma vez e, se cair de novo em um minuto, avisa em vez de repetir. O cookie da sessão é gravado logo depois do login.

## 0.4.24 — Android: o VOID inteiro dentro do app (2026-12-24)

Fase A de [docs/research/android-assistant.md](docs/research/android-assistant.md): o app Android passa a abrir a interface completa do VOID, não só o Void Link.

- **Abrir o VOID:** o botão "Abrir o VOID" na tela do app, ou segurar o ícone e escolher "Abrir o VOID", abre a interface do VOID pareado numa tela do próprio app. O login é o de sempre, e o cookie fica no app.
- **Fechada para o resto:** a página não tem ponte para o código nativo, não abre arquivos, e o microfone e a localização são recusados nesta fase. Links para outros sites abrem fora do app. A tela não pode ser aberta por outros apps.
- **Voz nesta fase:** a resposta falada funciona como no navegador. Falar com o VOID dentro do app chega na Fase B, com o reconhecimento do próprio aparelho. Até lá, a interface diz "sem reconhecimento" e não sugere abrir no navegador, porque reconhece o app (`VoidApp/` no user agent).
- O Void Link de ações não mudou.

## 0.4.23 — Escuta: a voz do dono, só observando (2026-12-22)

Fase 4 da missão "ouvir só o dono", só com soluções gratuitas. Tudo novo fica atrás de uma flag desligada; o comportamento padrão não muda. Detalhes em [docs/voice.md](docs/voice.md#fase-4-voz-do-dono-só-observando-0423).

- **Consentimento e cadastro** (flag "Voz do dono"): a tela aprovada diz o que fica guardado, onde e para quê ("não é senha nem autenticação"). Nada é baixado antes de "Concordo". Depois vêm 8 frases lidas em voz alta, uma delas mais baixinho e duas de longe, conferidas uma a uma e entre si.
- **Só no aparelho:** 192 números por voz, cifrados (AES-GCM, chave que não sai do navegador) no IndexedDB. Nenhum áudio fica guardado, e nada vai para o servidor.
- **Apagar minha voz** apaga tudo, desliga a flag e confirma.
- **Só observando:** cada frase ganha uma nota de "quanto soa como você" no `?debug=voz`, sem bloquear nada. Essas notas vão escolher o limiar do filtro.
- **Modelo:** CAM++ do 3D-Speaker (Apache-2.0, 28 MB, num worker). Em português, o EER foi de 1,0% com 1 s de fala e 0,5% com 2 s. No celular (modo turno), indisponível.

## 0.4.22 — Reator: o servidor pronto para o aparelho do peito (2026-12-22)

Etapas F0–F2 do reator (arquitetura em `hardware/reator/firmware/ARQUITETURA.md`, PR #56). Nada muda para quem não tem um reator pareado: as rotas novas só respondem ao token de um reator.

- **Pareamento:** o reator pareia com os 6 dígitos, como o PC, e é um aparelho que não roda nenhuma ação. Ele nunca é o destino de "abre…", das rotinas nem do Spotify, e o token dele não serve nas rotas do Void Link (nem o de um Link nas dele).
- **Rotas `/api/reator`:** a frase falada (PCM 16 kHz, de 0,3 a 30 s, só depois do wake word) vira texto e abre um turno numa sessão só do reator. A resposta volta como texto e como voz em PCM 16 kHz, que o reator toca sem decodificar MP3. Há também a parada para o barge-in.
- **Transcrição grátis:** Whisper da Groq primeiro e da Cloudflare quando a Groq bate no limite ou fica fora do ar. Com as duas esgotadas, o reator ouve que a cota acabou, e nunca entra um motor pago. Sem as chaves, a rota responde "não configurado" e nada mais muda.
- **Áudio nunca guardado:** o áudio fica só na memória durante a transcrição, fora do banco e dos logs. Um teste procura o áudio nos arquivos do banco e no console.
- **Modo privado** (`POST /api/desktop/reactor`): ligado, o servidor recusa áudio do reator e não chama nenhum motor de nuvem. O reator transcreve no Whisper do seu PC e manda só o texto.
- **Para testar sem placa:** `npm run reator:sim` é o reator simulado no PC, e `npm run reator:stt` mede a latência e o acerto de cada motor com as suas gravações.
- A regra de áudio da missão de voz ganhou a exceção do reator, com as condições do Joelson ([docs/research/voice-owner.md](docs/research/voice-owner.md), adendo de 22/12/2026).

## 0.4.21 — Void Link no Android: o que falhou no celular de verdade (2026-12-22)

Correções do teste da 0.4.19 num celular real ([docs/research/android-link.md](docs/research/android-link.md#11-o-que-falhou-no-celular-de-verdade-0421)). Instale o APK novo e abra o app uma vez.

- **Pareamento:** parear de novo o mesmo celular substitui o registro antigo (mesma instalação, pelo token do Firebase; ou o mesmo nome com o app antigo já desinstalado). Os duplicados que já existem somem quando o app novo abre. "Esquecer este pareamento" no app também revoga o celular no servidor. Em Painel de controle → Avançado → Parear celular, a lista dos aparelhos pareados tem o botão **Remover**, que pede confirmação.
- **Achar o celular:** "toca meu celular" tocava música no Spotify, e "faz meu celular tocar" não era aceito. Agora "toca/acha/procura/perdi/onde eu deixei/faz … tocar/meu celular sumiu" tocam o celular, pelo atalho e pela ferramenta do modelo.
- **Spotify fechado:** o VOID abre o Spotify no aparelho de onde você fala (no celular, pelo Void Link), espera ele aparecer para o Spotify e toca. Antes, só o PC era aberto, e só sem outro aparelho.
- **"Próxima música" fechava o Spotify:** a música pedida tocava sozinha, sem nada na fila, e pular encerrava a reprodução. Agora ela toca dentro do álbum, ou seguida de outras músicas do artista.
- **Volume, estado e cópia no celular:** "volume do celular em 30", "estado do celular" e "copia no celular …" agora são atalhos (o aparelho no meio da frase não era reconhecido), números por extenso valem ("trinta e cinco") e "estado" deixou de ser recusado. No app, o volume é conferido depois de mudar: o Android 17 ignora em silêncio a mudança vinda de um app fechado, e o app repete a mudança com a tela dele aberta por um instante (com "Exibir sobre outros apps"). A cópia faz o mesmo quando o aparelho recusa. Uma falha de cópia agora diz o motivo, nunca o texto.
- **Espera pelo celular:** o servidor espera até 15 s pela resposta do celular (antes, 8 s), porque o app precisa acordar pelo Firebase.

## 0.4.20 — Escuta: o fim da frase pelo som da fala (2026-12-21)

Fase 3 da missão "ouvir só o dono", só com soluções gratuitas. Tudo novo fica atrás de duas flags desligadas; o comportamento padrão não muda. Detalhes em [docs/voice.md](docs/voice.md#fase-3-fim-de-turno-grátis-0420).

- **Fim de frase pelo modelo Smart Turn** (flag): o Smart Turn v3.2 (BSD-2-Clause, 8,7 MB) roda no aparelho, num worker, e ouve se você terminou ou só parou para pensar. Com o VOID acordado, a frase fecha quando ele diz "terminou" ou depois de 3 s de silêncio; uma pausa para pensar só fecha a frase se o modelo ouvir que você terminou. Dormindo, vale a regra antiga. Se o modelo falhar, também.
- **Reconhecimento do navegador na trilha do VOID** (flag): `start(track)` também no serviço do navegador, com volta automática ao `start()` onde não for aceito.
- **Números:** 95,0% de acerto em 300 amostras em português do conjunto oficial, com o código do VOID (o benchmark oficial dá 94,5%).
- **Telemetria:** cargas, cada consulta ao modelo (probabilidade e ms), o que fechou a frase e se a trilha foi aceita.
- **Download só com a flag e cache:** com as flags de voz desligadas a página não baixa modelo, onnxruntime nem worker (teste de navegador confere). Depois do primeiro download, os modelos ficam 30 dias no navegador e os arquivos do onnxruntime, um dia.

## 0.4.19 — Void Link no Android: o catálogo inteiro e as rotinas (2026-12-21)

Etapa 4, a última, do Void Link para Android ([docs/research/android-link.md](docs/research/android-link.md#10-o-catálogo-inteiro-e-as-rotinas-etapa-4-0419)). Instale o APK novo: o app antigo continua funcionando, mas só com o que já fazia.

- **No celular, além de abrir apps e páginas:** tocar/pausar, próxima e anterior; volume (valor, mais, menos, mudo); estado da bateria e da rede; copiar um texto.
- **Ações só do celular:** lanterna, alarme e timer pelo relógio do sistema, "cadê meu celular?" (toca alto por até 30 s, mesmo no silencioso, com botão Parar) e notificação com o texto que você ditar. Elas nunca vão para o PC: "cadê meu celular" dito no PC toca o celular.
- **Comandos diretos:** "liga a lanterna", "alarme às 7 e meia", "alarme às 9 da noite", "timer de 5 minutos", "cadê meu celular", "como está o celular".
- **Rotinas por aparelho:** a rotina roda num aparelho só, o de onde você fala ou o que você nomear. Os passos que ele não faz são pulados e ditos, com a oferta de rodar no outro. Uma rotina só de passos do PC, pedida do celular, vai para o PC como antes.
- **Com a voz do VOID:** as ações novas registram o fato para o modelo dizer o resultado, como as da 0.4.17 (mesmas regras e mesma frase fixa de reserva). O texto da notificação, o rótulo do alarme e o que foi copiado nunca vão ao modelo. O estado do celular (bateria e rede) também é dito pelo modelo; o do PC continua com a frase fixa.
- **App mais antigo:** o app avisa o servidor do que faz toda vez que abre. Enquanto o celular não tiver o app novo, o VOID diz "Atualize o app Void Link no celular".

## 0.4.18 — A área de transferência só para você (2026-12-21)

- **Nenhum modelo vê o que você copiou.** "O que eu copiei?" mostra o conteúdo direto na tela, embaixo do turno; a conversa guarda só uma frase fixa. A ferramenta de leitura que o modelo usa também deixou de receber o conteúdo: ela mostra na tela e devolve a frase fixa.
- **Respostas antigas** que tinham o conteúdo são cortadas antes de voltar a um modelo (histórico, resumo da sessão).
- **Teste estável:** o teste do painel de uso procurava "999" no texto e falhava quando o horário da execução tinha esses dígitos; agora confere o valor.

## 0.4.17 — As ações respondem com a voz do VOID (2026-12-21)

O resultado das ações do Void Link (PC e celular), das rotinas e do Spotify agora é dito pelo VOID, com a personalidade dele, em uma ou duas frases próprias para voz ([docs/desktop-link.md](docs/desktop-link.md#a-resposta-falada)).

- **A ação vem primeiro:** os atalhos ("abre o bloco de notas", "pausa o spotify", "roda a rotina modo foco") executam sem esperar o modelo; só depois o resultado vai ao modelo da conversa, que responde.
- **O modelo recebe só o essencial:** ação, tipo de aparelho (PC ou celular), status e o motivo da falha em palavras simples. Área de transferência, títulos, artistas e aparelhos do Spotify, caminhos de arquivo, links e tokens nunca chegam a ele; um filtro limpa o fato antes de sair e confere a resposta na volta.
- **Confirmações redigidas pelo modelo, conferidas pelo servidor:** a pergunta tem que citar a ação e o aparelho, senão vale a fixa. O "sim" continua sendo só do usuário.
- **Frase fixa como reserva:** se o modelo falhar, demorar mais de 2,5 s ou a cota paga acabar, o VOID diz a frase de antes. A ação nunca é desfeita nem repetida.
- **Custo nas cotas de sempre:** papel pago próprio ("Fala das ações" no painel Uso, com o custo médio por resposta), no modelo do orquestrador. Estimativa: perto de US$ 0,0001 por resposta.
- **As ferramentas da conversa** também passam a devolver ao modelo esse fato estruturado, no lugar da frase do servidor.

## 0.4.16 — Escuta: VAD neural, eco e barge-in estrito (2026-12-21)

Fase 2 da missão "ouvir só o dono", só com soluções gratuitas. Tudo novo fica atrás de três flags desligadas; o comportamento padrão não muda. Detalhes em [docs/voice.md](docs/voice.md#fase-2-vad-eco-e-barge-in-0416).

- **VAD neural Silero no aparelho** (flag): o modelo Silero VAD v6 (MIT, 1,25 MB) roda em WebAssembly sobre a captura PCM do mesmo microfone. Fala passa a exigir o modelo e o volume; um ventilador alto não abre mais uma frase. Sobre a voz do VOID, abaixa em 80 ms quando o modelo ouve fala, devolve o volume na hora num disparo falso (tosse, porta) e só para quando a fala passa de 300 ms com palavras reais.
- **Barge-in estrito** (flag): duas palavras que não sejam "tá", "ok", "uhum"…; piso de ruído congelado enquanto o VOID fala; sem barge-in por voz sobre a voz do sistema.
- **Cancelar eco de todo o áudio do sistema** (flag): `echoCancellation: "all"` (Chrome 141+).
- **Telemetria:** carga do modelo, ms por quadro, trechos de fala reais e curtos demais.
- **CSP:** `'wasm-unsafe-eval'` (só compilar WebAssembly) e `worker-src 'self' blob:` (mais restrito que antes). Motivo e impacto em [docs/deploy.md](docs/deploy.md#política-de-conteúdo-csp).
- **Licenças:** Silero VAD (MIT) e onnxruntime-web (MIT), conferidas nos repositórios oficiais; tabela em `web/public/models/LICENSES.md`.
- **Testes do navegador:** 81 de 81 de novo (texto em tons de cinza no Edge e o teste do pacote de voz após a ação única), na PR #51.

## 0.4.15 — Void Link no Android: o app (2026-12-21)

Etapa 3 do Void Link para Android ([docs/research/android-link.md](docs/research/android-link.md#9-como-ficou-o-app-etapa-3-0415)). O app fica em [android-link/](android-link/README.md) e é instalado pelo cabo; a Play Store está fora de escopo.

- **Pareamento por QR, uma vez só:** o app lê o QR do Painel de controle e guarda o token do aparelho cifrado com uma chave do Android Keystore. O QR só é aceito se levar ao VOID na internet (https). Revogar o celular no VOID faz o app voltar à tela do QR.
- **Funciona com o app fechado:** o aviso do Firebase acorda o app, que busca a ação no VOID, confere no próprio catálogo, executa e responde. Não fica nenhum serviço rodando.
- **Primeiras ações:** abrir app pelo nome, abrir página e buscar (google, youtube, maps, imagens). O resto do catálogo vem na etapa 4.
- **Abrir em segundo plano:** com "Exibir sobre outros apps" ligada, abre direto; sem ela, vira uma notificação "Toque para abrir…" e o VOID diz isso.
- **Tela de status:** estado, aparelho, Pausar/Retomar, permissões que faltam, últimas ações e Esquecer pareamento.
- **Testes sem aparelho:** o QR na suíte do CI e o catálogo do celular em JUnit.

## 0.4.14 — Escuta: a fundação para ouvir só o dono (2026-12-20)

Fase 1 da missão "ouvir só o dono", só com soluções gratuitas ([docs/research/voice-owner.md](docs/research/voice-owner.md), adendo). Tudo novo fica atrás de flags desligadas; o comportamento padrão não muda. Detalhes em [docs/voice.md](docs/voice.md#fase-1-fundação-0414).

- **Telemetria no `?debug=voz`:** cortes prematuros (fala até 2 s depois do envio), barge-in falso (provisório desfeito, com o motivo), tempo até o primeiro som da resposta (p50/p95), piso de ruído a cada 5 s (separado enquanto o VOID fala), o que encerrou cada frase e o que o navegador concedeu no microfone (eco, supressão, ganho, taxa). Só números.
- **Flags da voz no painel, por aparelho:** captura PCM 16 kHz, microfone aberto entre turnos e guardar as métricas neste aparelho (contagens e milissegundos, nunca texto ou áudio).
- **Captura PCM em AudioWorklet** (`web/public/worklets/pcm-tap.js`) sobre o mesmo microfone do medidor: quadros de 512 amostras a 16 kHz e 2 s de pre-roll, prontos para o VAD, o fim de turno e a voz do dono. Um único `getUserMedia` por sessão, conferido em navegador real com microfone falso.
- **Microfone aberto entre turnos** (flag): enquanto o VOID trabalha, só o volume é medido, sem reconhecimento e sem reabrir o microfone.
- **Fixtures WAV sintéticas** (fala, silêncio, ventilador, TV, eco, hesitação), geradas por script e sem voz de ninguém.
- **`web/public/`** passa a existir: `worklets/` e `models/` (com a tabela de licenças, vazia por enquanto).
- **CSP sem mudança nesta versão:** a captura PCM funciona com a política atual; WebAssembly continua recusado até a aprovação.

## 0.4.13 — Void Link no Android: o servidor (2026-12-20)

Etapa 2 do Void Link para Android ([docs/research/android-link.md](docs/research/android-link.md#8-como-ficou-o-servidor-etapa-2-0413)). O app vem na próxima etapa; esta versão prepara o servidor.

- **O celular entra no contrato de aparelhos:** plataforma `android`, mesma fila, confirmação, registro, pausa e expiração de 30 s do PC. Ele só recebe as ações que o app Android faz.
- **Pareamento por QR:** Painel de controle → Avançado → Parear celular mostra um QR de uso único, válido por 5 minutos. O app lê uma vez e fica pareado até você revogar. O PC continua com o código de seis dígitos.
- **Aviso pelo Firebase:** o servidor acorda o app com uma mensagem do FCM só de dados, sem conteúdo; o app busca a ação na API com o token dele. O token do Firebase é registrado e renovado pelo app, nunca vai ao log e some ao revogar.
- **Qual aparelho age:** o aparelho de onde você fala, a não ser que a frase diga "no PC", "no celular" ou o nome do aparelho. Se o alvo está pausado ou não pode ser acordado, o VOID diz isso e oferece o outro, sem executar sozinho. Com dois celulares, ele pergunta qual.
- **"pareia o celular"** por voz diz onde fica o QR.
- **Configuração:** `FIREBASE_SERVICE_ACCOUNT` (Vercel, Sensitive) e migração 009.

## 0.4.12 — Acabamento: o que aparece nasce das partículas (2026-12-20)

Fase 5 da interface Stark ([docs/research/stark-ui.md](docs/research/stark-ui.md), adendo B). Regras em [docs/design/linguagem-visual.md](docs/design/linguagem-visual.md#acabamento-0412).

- **Materialização por partículas.** Um display novo (ou uma revisão dele) surge do núcleo: até 40% das partículas saem do orbe, voam até a silhueta da peça (moldura, linhas de texto, barras, trilho do medidor), seguram a forma, e a peça real aparece por baixo enquanto elas voltam. O voo usa a curva da casa, cubic-bezier(.2,.8,.2,1), de 400 a 700 ms, numa cascata de no máximo 8 elementos. A silhueta vem do layout (`getBoundingClientRect`, caixas de linha), nunca de uma captura de tela. A janela de um componente gerado (iframe) materializa o próprio retângulo, porque nada atravessa o sandbox.
- **O conteúdo está no DOM desde o primeiro quadro**, com `aria-busy` enquanto a forma se monta; as partículas são decoração. Com Efeitos Reduzido, só um fade curto. Com Parado ou `prefers-reduced-motion`, a peça aparece direto. Se a forma não fechar em 1,6 s (aba escondida, quadro travado), a peça aparece mesmo assim.
- **Efeitos Parado de verdade:** o núcleo desenha uma forma por estado e para; nada se move. Reduzido desacelera o núcleo para 0,35× e vira o padrão quando o sistema pede menos movimento e nada foi salvo.
- **Contagem adaptativa de partículas:** três segundos abaixo de 45 fps tiram 30% das partículas (nunca abaixo de 400); dez segundos a 57 fps ou mais devolvem, um passo por vez. A materialização pega emprestado da contagem atual. Com um painel cobrindo a tela no celular, o núcleo para de desenhar.
- **Boot:** ao abrir e ao acordar, o núcleo começa como poeira dormindo e se condensa no estado atual, o wordmark "VOID" se decodifica (`DecipherText`) e os controles entram numa cascata curta. Desligado com Efeitos Reduzido, Parado e movimento reduzido.
- **Sons de interface, desligados por padrão** (Aparência → "Sons de interface"): um tique ao abrir um painel, uma batida dupla quando uma decisão é necessária e um semitom descendo numa falha. Nunca no hover e nunca dois seguidos (900 ms de intervalo). Sintetizados com Web Audio, sem arquivos.
- **Área sob o compositor enxuta:** saem "Enter para enviar" (vira descrição do campo para leitores de tela) e "Chat em simulação local". Em repouso fica só o estado da voz e no máximo uma ação: "Permitir microfone" (ou "Retomar escuta"/"Tocar para falar") ganha de "Detalhes de áudio". Numa falha de voz as duas aparecem, porque o erro precisa de um caminho para investigar e outro para tentar de novo.
- **Orbe encaixado com o microfone desligado:** no canto do Workspace (92 px) e na faixa do celular (40 px), o desligado vira um anel fino girando devagar, discreto mas claramente visível. Antes era um ponto apagado de 16 px no meio do orbe. No orbe encaixado o boot não passa pela poeira, que ali ficava como uma mancha apagada por um ou dois segundos. O teste de pixels acesos ganhou esse caso, em desktop e 390 px.
- **Correção:** as primitivas do kit registram a silhueta num efeito de layout. Antes o registro chegava depois do quadro em que a materialização lia a forma, e só as linhas de texto apareciam.
- **Testes:** cenários de navegador com semente e relógio congelado (forma no meio do voo, peça visível no fim, partículas de volta), Parado sem nenhum pixel mudando, boot, sons (nada no hover), compositor em desktop e 390 px e desempenho com a CPU 4× mais lenta e um painel aberto. Testes de unidade para a curva, a cascata, o orçamento de 40%, a contagem adaptativa e o intervalo dos sons.
- **Fica para depois:** imagens com pontilhado por luminância (o catálogo de displays ainda não tem peça de imagem).

## 0.4.11 — Spotify por voz, uso pessoal (2026-12-20)

Recurso pessoal, por decisão do dono do projeto: a política da Spotify proíbe assistentes de voz. Numa versão comercial ele fica desligado por padrão ou é removido ([docs/research/desktop-agent.md](docs/research/desktop-agent.md#3-spotify)).

- **Comandos:** "toca Djavan", "toca o álbum Clube da Esquina", "pausa o spotify", "próxima", "volume do spotify em 30", "toca no PC", "passa pro celular". Sem aparelho aberto, o Void Link abre o Spotify no PC e o VOID tenta de novo.
- **Ativação:** liga sozinho com `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET` e `VOID_SPOTIFY_TOKEN_KEY`. Em Painel de controle → Avançado, a chave "Spotify (uso pessoal)" desliga e religa, e o botão Conectar liga a conta.
- **Nenhum conteúdo da Spotify chega ao modelo:** ele só manda a intenção (o que buscar, o tipo, o aparelho). O servidor toca o primeiro resultado e responde "Tocando agora no PC", sem título ou artista na conversa, na memória ou no log.
- **Permissões mínimas:** controlar a reprodução e ler os aparelhos. Nada de biblioteca ou histórico; por isso "minhas curtidas" não toca.
- **Token cifrado** no banco; "desconecta o spotify" apaga. Acesso cortado ou vencido desliga só o Spotify, com aviso. "Toca foco", pelo link salvo, continua pelo Link.
- **Banco:** migração 008 (configurações do Spotify).

## 0.4.10 — As reservas grátis voltam a responder (2026-12-19)

Quando o modelo pago falhava ou a cota acabava, quase nada respondia no lugar dele.

- **Causa:** a NVIDIA derrubou o Nemotron 3 Ultra grátis (http 400 para qualquer pedido), e o Particle e o Dots saíram do catálogo grátis. Conversa, memória, código e juiz dependiam deles.
- **Reservas novas, medidas hoje:** Super VL em todos os papéis e, fora a memória e a criação de componentes, Lightning em seguida. O Ultra fica por último, para quando voltar.
- **Memória sem Lightning:** na medição ele gravou como fato que o usuário é administrador, lido num e-mail colado. A memória usa pago → Super VL → Ultra; se nenhum responde, o turno não grava nada e segue normal.
- **Criar componente sem reserva grátis:** se o modelo pago falha, o VOID abre uma visualização do catálogo (desenhada pelo Super VL) e avisa que a versão interativa não saiu.
- **Um modelo recusado pelo provedor não encerra mais a tentativa:** o VOID passa para a próxima reserva.
- **Memória, resumo de sessão e o desenho das telas ganham reserva.** Antes, por terem teto de saída, ficavam sem nenhuma.
- **O que continua fraco sem o modelo pago:** componentes interativos (viram visualização simples) e, quando só o Lightning responde, o resumo (60 de 100).
- **Risco:** as três reservas são da NVIDIA ([docs/deploy.md](docs/deploy.md)).
- **Testes:** com o modelo pago falhando e a primeira reserva recusada, a conversa e a memória ainda respondem; com todas as da memória fora, o Lightning não é chamado e nada é gravado; o autor indisponível cai para o display.

Medição e limites em [docs/model-roles-eval.md](docs/model-roles-eval.md#reservas-gratuitas-19-de-dezembro-de-2026).

## 0.4.9 — Rotinas por voz e Spotify pelo PC (2026-12-19)

Etapa 4 do DesktopAgent ([docs/desktop-link.md](docs/desktop-link.md)). Atualize e reinicie o Void Link no PC: o antigo recusa as ações do Spotify.

- **Rotinas.** "Cria a rotina modo trabalho: abre o VS Code, abre o chrome no github e toca foco." O VOID lê de volta e só salva com o seu "sim". Dá para rodar, ver, editar, apelidar, renomear e apagar falando.
- **Só o que você disse.** Cada passo é uma ação do catálogo, presente na sua mensagem; texto de página, nota ou área de transferência não cria nem roda rotina. Passos que confirmam perguntam de novo a cada vez.
- **Spotify sem Web API.** A política da Spotify proíbe assistentes por voz e o envio do conteúdo dela a modelos de IA. O VOID só abre o aplicativo, uma busca ou um link que você salvou com um nome ("salva a playlist foco com o link …", "toca foco"). Abrir não dá o play: um play automático retomaria a música pausada antes, não a playlist aberta.
- **Links do Spotify não chegam a nenhum modelo:** são trocados por "(link do Spotify)" antes de cada chamada.
- "Abre o chrome no github" agora abre a página; antes procurava um aplicativo com esse nome.
- **Banco:** migração 007 (links salvos e perguntas pendentes).
- **Teste de cookie** (`tests/WebAuth.test.ts`): falhava 1 vez em 64, quando a alteração simulada não mudava nada.

## 0.4.7 — Correção: o chat volta a responder com um PC pareado (2026-12-19)

Na 0.4.5, com um PC pareado, toda mensagem terminava em "O servidor não conseguiu concluir a solicitação".

- **Causa:** a lista de apelidos e pastas do PC era ordenada por `rowid`, coluna que o SQLite tem em toda tabela, mas que faltava nas duas tabelas novas do Postgres. A consulta roda em todo turno com PC pareado. Agora a ordem usa a data de criação; não há migração.
- **O PC não derruba mais a conversa.** Se os dados do PC não puderem ser lidos, o turno segue sem as ações dele e o log diz por quê.
- **O log mostra a causa.** Uma falha de turno registra nome, mensagem e código do erro; quando é do provedor do modelo, também o status e a explicação dele. Chaves, tokens, senhas e e-mails são apagados da linha. A tela continua com a mensagem genérica.
- **Testes:** os do serviço do PC passam a rodar também no Postgres, onde o erro aparecia, e um teste confere o esquema de cada ferramenta.

## 0.4.6 — Renderer v2: peças, não estilo (2026-12-19)

Fase 4 da interface Stark ([docs/research/stark-ui.md](docs/research/stark-ui.md)): o renderer deixa de escrever estilo e passa a montar peças do kit HUD. Regras em [docs/design/linguagem-visual.md](docs/design/linguagem-visual.md#renderer-v2-046).

- **DisplaySchema v2** ([`src/web/display-catalog.ts`](src/web/display-catalog.ts)): um mapa plano `{ version: 2, title, root, elements }`, o formato do json-render e do A2UI, sobre um catálogo de 21 peças (Stack, Grid, Frame, Text, Stat, Meter, Chart, Table, List, Timeline, Chip, Alert, Disclosure, Tabs, Button, Form e campos). As props são dados e enums; não existe prop de cor, fonte, CSS ou pixel.
- **O host desenha com o kit HUD.** Cada peça vira uma primitiva de `web/app/hud`, então uma visualização gerada tem as linhas, a tipografia e os cinzas do app. Os três blocos antigos (cartão, tabela, gráfico) continuam aceitos e são convertidos, inclusive em visualizações salvas. O gráfico agora desenha valores negativos abaixo da linha do zero.
- **Validação por peça e reparo.** Uma peça inválida vira um marcador "Peça indisponível" em vez de derrubar a tela. Os problemas têm códigos (`UNKNOWN_TYPE`, `UNALLOWED_CHILD`, `MISSING_PROP`…) e voltam ao modelo numa rodada de reparo. Se nada se aproveita, aparece um cartão de texto.
- **Prompt escrito a partir do catálogo**, com 6 exemplos no estilo do VOID: o modelo lê exatamente as peças que o validador aceita. `display` passa a ser o padrão; o componente React livre fica para estado local que o catálogo não cobre (timer, jogo, editor).
- **Revisões enxergam o painel que mudam.** Antes, ao revisar uma visualização, o renderer recebia só a chave e o título, sem os dados; agora recebe o display atual.
- **Ações nomeadas, só com gesto.** Um botão pode enviar uma mensagem ao VOID ou abrir um painel; um formulário envia os campos preenchidos como mensagem sua. Nada roda sozinho: o host só age num clique ou envio de verdade, e o botão diz o que vai enviar.
- **Nível aberto (React no iframe) tokenizado.** O Worker ganha as primitivas (Stack, Frame, Stat, Meter, Chart, Table, Alert, Button…), desenhadas com os tokens. O prompt do autor proíbe cor, fonte, sombra, filtro, gradiente e animação; o compilador recusa hex, `rgb()`/`hsl()`, `font-family`, sombras, `filter`, gradientes e `@keyframes`, e o frame filtra `style` para layout, com pintura só por `var(--v-*)`. `<style>` e `<font>` não chegam à página.
- **Dinheiro em pt-BR:** um Stat com moeda em `unit` (R$, US$, €) e uma coluna "Preço (R$)" saem como "US$ 12,40" e "R$ 19,00", com o símbolo na frente e duas casas, no host e no nível aberto.
- **Um título só:** quando a primeira peça já traz o título do display ("Planos" sobre a tabela "Comparação de planos", "Deploy" sobre "Deploy em andamento"), o host não repete o cabeçalho.
- **Cor recusada fica transparente:** no nível aberto, um `fill`/`stroke` ou fundo recusado vira `none`/`transparent` e deixa ver o painel, em vez de cair no preto padrão do SVG ou num bloco sólido.
- **Eval com modelos (US$ 0,17):** schema válido depois do reparo em todos os casos dos três pagos. As falhas comuns a todos viraram correções de prompt e de caso: exemplo do reuso no prompt, dado fictício com rótulo "(ilustrativo)", derivados (total, resto, percentual) recalculados a cada revisão, e checagens do autor que aceitam as primitivas do kit. Detalhes em [docs/model-roles-eval.md](docs/model-roles-eval.md).
- **Fontes no iframe:** a CSP do iframe não carrega fonte nenhuma; ele usa as fontes do sistema (sans e mono) no lugar das duas do app.
- **Correções:** a janela de um componente gerado não recarrega mais ao voltar para a frente (perdia o que estava digitado), e a lista de tags bloqueadas tinha `buttonlink`, duas palavras coladas por engano.
- **Eval que enxerga pixels:** `npm run eval:render` desenha cada display na bancada `/dev/display` (só em desenvolvimento), fotografa em desktop e 390 px e audita cores computadas, pixels, axe e rolagem lateral. `eval:roles` mede o renderer na v2 (16 casos) e em episódios de cinco turnos de "revise este painel", e grava os displays dos modelos para o `eval:render`.

## 0.4.5 — Void Link: o catálogo completo de ações no PC (2026-12-19)

Etapa 2 do DesktopAgent ([docs/desktop-link.md](docs/desktop-link.md)): de duas ações para o catálogo v1 inteiro, menos Spotify, descrição de tela e avisos, que vêm nas próximas etapas. Sem mudanças na interface.

- **Novas ações:** mostrar, listar e fechar apps; minimizar tudo e encaixar janela; buscar no Google, YouTube, Maps e Imagens; abrir e cadastrar pastas; achar e abrir arquivos; últimos downloads; teclas de mídia e volume; estado do PC; bloquear, suspender, reiniciar e desligar; área de transferência; ditado na janela em foco.
- **Confirmação.** Fechar app, cadastrar pasta, suspender, reiniciar, desligar e digitar mais de 200 caracteres esperam o seu "sim" por 60 s, na mesma sessão. O modelo só pergunta; quem confirma é você, por voz ou texto. Suspender, reiniciar e desligar ainda têm 30 s de contagem, com "cancela o desligamento".
- **Apelidos.** "Salva o apelido editor para o Visual Studio Code", "quais são os apelidos", "esquece o apelido editor". Descrições comuns já funcionam ("aquele editor de código", "o navegador", "o zap"), e um erro de uma letra é tolerado.
- **Regra de origem por ação.** Cada ação diz quais palavras suas a justificam. Aceita apelidos e frases naturais (30 frases comuns testadas) e recusa pedidos vindos de textos (16 injeções testadas). `file.open` só aceita um arquivo que o Link listou na sessão, e nunca programas, scripts ou atalhos.
- **Área de transferência protegida.** O conteúdo não vai para o registro nem para o terminal do Link, e sai da fila depois de lido. Depois que ele entra no turno, o modelo não executa outra ação. A resposta do VOID com o texto fica na conversa, como qualquer outra.
- **Link:** busca a fila uma vez ao conectar ou reconectar no push, e mostra "Modo: push" ou "Modo: consulta" ao conectar e quando muda.
- **Banco:** migração `006_desktop_aliases.sql` (apelidos, nomes de pastas, prazo da confirmação).

## 0.4.4 — Workspace no campo preto (2026-12-19)

Fase 3 da interface Stark ([docs/research/stark-ui.md](docs/research/stark-ui.md)): o Workspace deixa o "Singularity OS" navy/ciano e passa a usar o campo preto da tela limpa. Regras em [docs/design/linguagem-visual.md](docs/design/linguagem-visual.md#workspace-044).

- **Um só indicador de estado: o orbe de partículas.** Saem o anel em SVG da 0.1 (`SingularityRing`, da boas-vindas e do cabeçalho da conversa), o círculo da marca e o título "VOID · Singularity OS". A aba do navegador diz só "VOID".
- **Faixa de 48 px** no topo, com o wordmark "VOID", o estado em palavras (mono) e o seletor Foco/Workspace. Entre o celular e o notebook ela vira duas faixas.
- **Estado combinado do núcleo**, com prioridade: erro > falando > ouvindo > execução (pensando ou pesquisando) > dormindo ou desligado. Um pedido digitado com o microfone desligado agora também faz o núcleo pensar. "Pesquisando" só aparece quando uma etapa de pesquisa está de fato rodando; acabou o palpite pelas palavras do rascunho.
- **Conversa sem balões:** o rótulo mono "VOCÊ" / "VOID", uma linha fina à esquerda das suas mensagens e, na resposta sendo escrita, uma linha branca que pulsa. O compositor é a mesma pílula da barra de texto do Foco.
- **Operações vira painel de instrumentos** com as peças do kit: estado em etiqueta, etapas em cartões (só a etapa em andamento ganha colchetes), linha do tempo com marcas em vez de cor, "Modelos" em tabela mono e a aprovação como alerta de decisão.
- **No celular, folhas em vez de abas.** Sessões (botão de menu) e Operações abrem em tela cheia. O orbe fica na faixa do topo, ao lado do estado, longe do compositor.
- **O orbe nunca cobre nada.** Janelas ficam acima dele; no desktop, a coluna de Operações termina acima do canto do orbe, então nenhum texto ou botão passa por baixo, e um controle que recebe o foco sob ele rola para fora. Um teste procura texto, controles e foco sob o orbe em quatro larguras, com Operações rolada no topo, no meio e no fim.
- **Acentos inteiros.** O til de "AGUARDANDO SUA DECISÃO" era cortado pela altura de linha do rótulo; corrigido, com teste de pixels e um teste que procura palavras sem acento nos rótulos de estado e nas frases da interface.
- **Links do topo roláveis** no celular e no tablet, com a borda esmaecida quando há mais links para aquele lado (como as abas do painel).
- **Grade de pontos** estática no fundo, desligada em Efeitos Reduzido e Parado.
- **Cor só pelos tokens:** zero cores literais fora de `tokens.css` (eram 113). O canvas do núcleo pinta com `ink()` e `shade()` de `design-tokens.ts`, e a folha do iframe de componentes usa os tokens. A barra de texto do Foco perde o `backdrop-filter` que borrava o canvas.
- **Correção:** no celular, as janelas que não são folha lateral (Sessões, Operações) não chegavam até o rodapé da tela.

## 0.4.3 — Painel de controle (2026-12-19)

Fase 2 da interface Stark ([docs/research/stark-ui.md](docs/research/stark-ui.md)): Configurações, Uso, Memória e Pesquisas viram um só **Painel de controle**, com sete abas e em linguagem simples. Regras em [docs/design/linguagem-visual.md](docs/design/linguagem-visual.md#painel-de-controle-043).

- **Sete abas:** Voz, Aparência, Respostas, Uso, Memória, Pesquisas e Avançado. "Abre a memória", "abre o painel de uso" e os outros comandos abrem a aba certa, como antes.
- **Linguagem simples.** "Esforço" virou "Profundidade das respostas", com uma linha explicando cada opção; "Pausa entre falas" virou "Silêncio que encerra a frase"; "Inatividade", "Dormir depois de"; "toque no anel", "toque no núcleo". Nenhum nome de variável de ambiente fora de Avançado, e um teste lê o texto de cada aba para garantir isso.
- **Avançado recolhido:** diagnóstico da escuta e do navegador, perfil do aparelho e os nomes das variáveis, tudo fechado por padrão. O diagnóstico não repete mais cada rótulo duas vezes.
- **Sobre o Foco e a tela limpa o painel é uma folha lateral** de altura inteira, e o núcleo vai para o meio do lado livre, aceso e inteiro. Encostado à esquerda, o núcleo vai para a direita. No celular o painel cobre a tela.
- **Janelas acessíveis.** Todas as janelas passam a ser a `HudWindow` do kit: modais, com o foco preso dentro, Esc fechando e devolvendo o foco a quem abriu, e movimento sem arrastar (botões de encaixe e setas). Saem o minimizar e o redimensionar pela borda, junto com a `FloatingWindow` antiga.
- **Volume com leitura** (em %), como a velocidade e o silêncio. O seletor Foco/Workspace virou um controle segmentado de verdade.
- **Efeitos** (Completo / Reduzido / Parado) em Aparência: Reduzido tira brilhos e cascatas; Parado para a interface. O núcleo continua vivo.
- **Apagar tudo** (Memória e Pesquisas) confirma no próprio painel, com "Apagar de vez" e "Cancelar", em vez da caixa do navegador.
- **Uso, Memória e Pesquisas em preto e branco.** O estado da cota é palavra e peso: normal em cinza, perto do limite em branco, esgotado invertido.
- **Janelas opacas.** O fundo das janelas e da folha (`--v-sheet`) passa a ser preto sólido, sem transparência: o texto de trás ("Operações", os textos do Foco) aparecia levemente através do painel. Um teste de navegador amostra os pixels atrás de cada linha de texto do painel, no Workspace, sobre a tela limpa e no celular.
- **O Foco cabe ao lado da folha.** Com o painel aberto, a barra do topo encolhe até a borda da folha (e quebra linha no que não cabe), e a legenda, "Clique para falar" e a barra de texto acompanham o núcleo para o meio do lado livre.
- **Correção:** a órbita do núcleo no Workspace ficava por cima das janelas abertas; agora fica embaixo.

## 0.4.2 — Void Link: pareamento e primeiras ações no PC (2026-12-18)

Etapa 1 do DesktopAgent ([docs/research/desktop-agent.md](docs/research/desktop-agent.md), [docs/desktop-link.md](docs/desktop-link.md)): o VOID passa a alcançar o seu PC com Windows.

- **Void Link** (`npm run link`): programa no PC que faz a ponte, sempre por conexão de saída. Pareamento por código de 6 dígitos ("void, pareia o PC"), de uso único e válido por 5 min. O token do dispositivo fica guardado só como hash e pode ser revogado.
- **Primeiras ações:** `web.open` (só http/https) e `app.open`, que resolve pelo Menu Iniciar (`Get-StartApps`) com alguns apelidos ("bloco de notas", "vs code"). Comandos diretos ("abre o bloco de notas", "abre o youtube", "pausar Link", "retomar Link") rodam sem modelo. Com um PC pareado, o modelo também recebe as ações como ferramentas.
- **Transporte que cabe no plano grátis.** O Link escuta um sinal sem conteúdo pelo Ably, com token temporário (6 h) que só assina o próprio canal; a chave fica só no servidor (`ABLY_API_KEY`). A ação vem da API do VOID. Sem push, o Link consulta a cada 3 s, mais devagar com o PC ocioso e nada com o Windows bloqueado. A conta (SSE e long-poll estourariam a memória do Hobby em 400%) está em [docs/deploy.md](docs/deploy.md#void-link-conta-de-uso).
- **Segurança desde já:** catálogo validado na API e no Link; execução sem shell; ação do modelo só quando o alvo está nas palavras do usuário e nenhum texto de pesquisa entrou no turno; fila que expira em 30 s; pausa por voz e no Link; limites por dispositivo; registro de tudo.
- **Banco:** migração `005_desktop.sql` (dispositivos, códigos, fila, rotinas, registro). A limpeza diária também passa por aqui.
- **Testes:** 21 novos (`tests/Desktop.test.ts`), com executor simulado; nada toca o sistema, o Ably ou um modelo pago.

## 0.4.1 — Kit HUD (2026-12-17)

Fase 1 da interface Stark ([docs/research/stark-ui.md](docs/research/stark-ui.md)): as peças com que as próximas fases vão montar as telas. Nada muda ainda nas telas que você usa.

- **20 primitivas HUD** em `web/app/hud/`, só com tokens e em preto, branco e cinzas: estrutura (pilha, grade, moldura com cortes, janela, abas, detalhes, alerta), controles (botão, segmentado, chave, controle deslizante, seleção, campo), dados (número, medidor, gráfico, tabela, lista, linha do tempo, etiqueta) e o título que decifra. Regras em [docs/design/linguagem-visual.md](docs/design/linguagem-visual.md#kit-hud-041).
- **Teclado de ponta a ponta.** Anel branco de 2 px em tudo; abas e segmentados com setas e Home/End; a janela prende o foco, fecha com Esc e se move sem arrastar; uma lista de 240 memórias é um só Tab, percorrida com as setas.
- **Silhuetas para a materialização por partículas.** Cada primitiva descreve o próprio desenho a partir do layout, sem copiar a tela. Texto escondido e linhas fora da área de rolagem não contam.
- **Hierarquia de botões.** Primária branca cheia; secundária em contorno; destrutiva em contorno com ícone de alerta, que abre uma confirmação cujo botão de confirmar é o único invertido.
- **Janela que esconde o que está atrás.** Fundo próprio (`--v-sheet`, 98,5% opaco): texto branco atrás dela fica a ~1,03:1, ilegível. A barra tem ícones distintos para encostar à esquerda e à direita, e todo ícone tem nome e dica, também no foco do teclado.
- **Gráficos e abas.** Rótulos de eixo na escala de rótulo (mono 12 px); no celular, a borda da lista de abas esmaece quando há abas escondidas para aquele lado.
- **Galeria só de desenvolvimento** em `/dev/hud` (nunca em produção, sempre atrás do login), com a sobreposição das silhuetas.
- **Testes de navegador do kit:** axe sem violações sérias ou críticas, alvos de 44 px, texto ≥ 12 px, sem rolagem lateral em 390 px, teclado, silhuetas das 20 primitivas, só cinzas pixel a pixel e nada se movendo com movimento reduzido. Dependência nova só de desenvolvimento: `axe-core`.

## 0.4.0 — Fundação da interface Stark (2026-12-15)

Primeira fase da unificação da interface na linguagem da tela limpa ([docs/research/stark-ui.md](docs/research/stark-ui.md); regras em [docs/design/linguagem-visual.md](docs/design/linguagem-visual.md)). Quase nada muda na tela ainda: esta versão põe a base no lugar.

- **Tokens de design.** `web/app/tokens.css` passa a ser o único lugar com cores, fontes, tamanhos, durações e camadas escritos à mão, espelhado em `src/web/design-tokens.ts` (para o iframe de componentes e o catálogo do renderer). Paleta 100% monocromática: só preto, branco e cinzas.
- **Fontes do protótipo, finalmente carregadas.** Space Grotesk e JetBrains Mono, auto-hospedadas (subset latin, licença SIL OFL) via `next/font/local`, sob a política `font-src 'self'`. Até a 0.3.4 nenhuma fonte carregava e o Foco caía na fonte do sistema.
- **Foco branco de 2 px em todo o app.** O anel do núcleo na tela limpa era quase invisível (cerca de 2:1).
- **Testes:** os dois arquivos de tokens não podem divergir; toda cor de token é cinza; contraste de textos (≥ 4,5:1), bordas de controle e foco (≥ 3:1) sobre o campo, o painel e uma linha selecionada; **ratchet** de cores literais fora dos tokens (128, das quais 93 não cinzas; só pode cair); fontes carregando no navegador; foco branco.
- **Núcleo determinístico para screenshots.** Um gancho só de teste (`window.__VOID_CORE_TEST__`) desenha o núcleo com semente fixa e relógio parado: a mesma semente dá os mesmos pixels.
## 0.3.5 — O microfone desligado fica desligado (2026-12-15)

- **Correção de privacidade: o microfone reabria sozinho depois de "Desligar microfone".** A retomada automática da escuta rodava sempre que suas condições mudavam (o áudio da resposta terminando, a página voltando ao primeiro plano, as Configurações fechando, a troca de sessão) e não sabia que o usuário tinha desligado o microfone. Se o clique vinha logo antes de a resposta terminar de tocar, ou se a página voltava depois, o microfone abria de novo, em "dormindo". Agora os controles de desligar ("Desligar microfone", "Encerrar escuta", "Cancelar gravação") marcam o desligamento como do usuário, e nada reabre o microfone até um novo clique. Abrir o site de novo continua retomando a escuta como antes.
- Teste de navegador novo: depois de "Desligar microfone", a volta da página não reabre o microfone nem pede acesso de novo; um clique reabre. Ele falha na 0.3.4. O teste "voice state · opens asleep…", que falhava às vezes por esse mesmo motivo, ficou estável.

## 0.3.4 — Núcleo visível na tela limpa (2026-12-14)

- **Correção: a tela limpa ficava toda preta.** A camada da tela limpa tinha fundo preto opaco por cima do canvas das partículas (que fica embaixo, em `z-index: 0`) e escondia o núcleo. Agora ela é transparente; o escuro vem do próprio canvas.
- **Microfone desligado visível:** o núcleo desligado continua menor e mais discreto que os outros estados, mas agora claramente visível no fundo preto e girando devagar, em vez de quase apagado e parado.
- **Teste de navegador por pixels:** com a tela limpa ligada, o canvas tem tamanho, está visível, tem pixels acesos ao redor do núcleo e se move, em desligado, acordado e dormindo, depois de recarregar e em tela de celular. Rodado contra a 0.3.3, ele falha com 0 pixel aceso.

## 0.3.3 — Tela limpa (2026-12-14)

- **Tela limpa (só o núcleo).** Em Configurações → Aparência, desligada por padrão e salva por aparelho. No Focus fica só o núcleo de partículas, centralizado, no escuro: sem barra do topo, status, transcrição, botões nem avisos comuns. Atalho no computador: `Ctrl+.` (`⌘+.` no Mac). Detalhes em [docs/clean-screen.md](docs/clean-screen.md).
- **Sem botões:** clicar ou tocar no núcleo é "Clique para falar" (e interrompe a resposta enquanto o VOID fala); espaço abre a barra de texto, que some depois de enviar ou ao perder o foco; o mouse no topo, `Esc` ou um toque longo revelam os controles por cerca de 4 s.
- **Retorno pelas partículas:** "Dormindo — diga void" vira um tremor curto da poeira. Só erros que pedem ação (microfone negado, sem conexão, limite do provedor) aparecem numa linha discreta que some sozinha. Com a voz de saída desligada ou falhando, a resposta aparece como legenda curta sob o núcleo e some sozinha.
- **Tela cheia** nas Configurações e nos controles revelados.
- `docs/deploy.md`: preview que falha com "Resource provisioning failed" em cerca de 1 s é o limite de branches da Neon; apague os branches `preview/` antigos.
- Teste de navegador da sugestão do motor do navegador estabilizado (abre o microfone por clique, como antes da 0.3.2).

## 0.3.2 — Estados da voz (2026-12-13)

Correção da voz (a reformulação continua pausada). A tela tinha dois visuais para três situações: com o microfone aberto esperando "void", o núcleo mostrava o anel de escuta e a frase sem "void" era descartada sem aviso. Tabela completa em [docs/voice.md](docs/voice.md#máquina-de-estados-da-voz-srcwebvoice-statets-032).

- **Máquina de estados da voz.** Um módulo puro (`src/web/voice-state.ts`) decide entre DESLIGADO, DORMINDO, ACORDADO, PENSANDO e FALANDO; as partículas e o texto de status vêm só dele. Testes de todas as transições com relógio falso.
- **Três visuais.** Desligado é um núcleo pequeno e apagado, diferente do sono; dormindo é a poeira, com reação sutil ao volume; o anel só aparece acordado. Abrir a barra de texto não acende mais o anel.
- **Nunca um descarte silencioso.** Dormindo, uma frase sem "void" mostra "Dormindo — diga “void” ou clique no microfone".
- **O clique no microfone acorda.** De desligado ou dormindo, o clique leva a ACORDADO (no Focus do computador há agora um botão); "Desligar microfone" é a única saída para DESLIGADO. O fim da janela ou "pode dormir" volta a DORMINDO com o microfone aberto. No celular, o fim da janela é DESLIGADO com "Toque para falar".
- **Ao abrir o site:** DORMINDO se a escuta abre sozinha (permissão já concedida, computador); senão DESLIGADO.
- Mudança: uma mensagem digitada não acorda o VOID; depois da resposta ele volta ao estado em que estava.
- `?debug=voz` mostra o estado atual e cada transição com o motivo.

## 0.3.1 — Voz no celular (2026-12-13)

Reformulação da escuta, fases 0 a 3 do roteiro em [docs/research/voice-any-device.md](docs/research/voice-any-device.md). Aprovada em aparelho real: PC (partículas, interrupção por voz, dormir e acordar) e Android (modo turno pelo toque). Estado e próximas fases em [docs/voice.md](docs/voice.md).

- **Voz no celular: modo turno.** No Android, o reconhecedor do navegador ficava mudo quando o VOID abria o microfone junto (confirmado pelo teste A/B). Agora o microfone é só dele: o toque já acorda o VOID, cada frase é uma sessão, a conversa segue sem novo toque durante a janela acordada, três sessões sem texto mostram aviso com "Tocar para tentar de novo", e um toque na tela interrompe a fala. O computador não muda.
- **Painel de diagnóstico.** `?debug=voz` mostra os eventos do microfone e do reconhecedor, roda o teste A/B no próprio aparelho, pergunta sobre o bipe, mostra o perfil do aparelho e copia tudo em texto. Só existe com o parâmetro, fica na memória da página e nada é enviado. Configurações → Microfone mostra as formas de reconhecer a fala em ordem e por que cada uma foi pulada.
- **Áudio compartilhado.** Um só `AudioContext` por página para o microfone, o medidor da resposta e os sons do núcleo, desbloqueado pelo toque; a captura saiu do `VoiceInput` para `MicSession`.
- **Palavra "void" no PC.** Onde o Chrome aceita dicas de frases, "Void" vai com reforço próprio (6 de 10); o painel mostra se foram aplicadas. As grafias faladas (vóide, voide, vói) acordam só no começo da frase; "vou" e "vô" nunca. O painel lista o que foi ouvido e recusado como wake.
- Mudança: "voide" e "vóide" no meio de uma frase deixam de acordar o VOID (só "void" acorda no meio).

## 0.3.0 — Primeira versão em produção (2026-12-11)

O VOID passa a rodar na Vercel (plano Hobby) com Postgres da Neon, sem perder nada do modo local (SQLite). Visão geral em [docs/deploy.md](docs/deploy.md).

- **Em produção.** Smoke automatizado contra o endereço real (`npm run smoke:production`): health, login, turno de texto, pesquisa com fontes, memória gravar, lembrar e esquecer, workspace, voz, painel Uso e cron. Apaga no fim tudo o que criou e confere, pela API, que sobrou zero de cada. Voz limitada (créditos, taxa ou teto diário) conta como aviso.
- **Voz: o microfone abre sem o pacote local pt-BR (hotfix).** Celulares e Chrome sem o pacote deixavam o reconhecimento sem motor e o microfone nunca abria; agora o reconhecimento do navegador assume (com aviso e opção de desligar), a consulta ao pacote tem tempo limite e, no celular, a fala começa por um toque. Configurações ganha um bloco de diagnóstico da voz, e a `Permissions-Policy` libera `on-device-speech-recognition` para a própria origem. Detalhes em [docs/voice.md](docs/voice.md).
- **Limitações conhecidas da 0.3.0.**
  - **Voz (fica para a reformulação da voz, não esta versão):** no celular, a fala aparece na tela mas não é enviada, e a palavra de ativação "void" não aciona. Login, texto e interface funcionam no celular. A síntese da ElevenLabs depende de créditos: sem eles a rota responde `voice_quota` e o VOID usa a voz do sistema.
  - Com o modelo pago, "esqueça isso" às vezes não apaga a memória (falhou em 1 de 3 rodadas de produção); no local e com modelo free passa.
  - O `pg` avisa que `sslmode` será mais estrito nas próximas versões: o comportamento atual já é o estrito.

- **Pronto para a Vercel com Neon.** `vercel.json` (região `gru1`, cron diário), migrações no build antes de a versão nova servir pedidos, preview sem modelos pagos nem ElevenLabs e impedido de usar o banco de produção, `npm run smoke:production`, e um job de CI que constrói com o construtor da Vercel. Nova rota `DELETE /api/sessions/:id`. Guia em [docs/deploy.md](docs/deploy.md).
- **Login.** Um único usuário, senha guardada só como hash `scrypt` (`npm run auth:hash`), sessão de 30 dias em cookie assinado, botão Sair, espera crescente para senhas erradas, todas as rotas protegidas e cabeçalhos de segurança com `Content-Security-Policy` por nonce. Obrigatório na hospedagem; no local fica desligado salvo `VOID_AUTH=on`. Detalhes em [docs/auth.md](docs/auth.md).
- **API pronta para serverless.** As rotas passaram para um Route Handler do Next, o mesmo no computador e na hospedagem. Turno em andamento, pedidos de parada, avisos, ações de interface e emendas da voz ficam no banco; o canal de eventos reconecta sozinho; na hospedagem cada turno tem um limite de 240 s com resposta parcial honesta; a captura de memória roda com `after()`; a limpeza vira cron protegido por `CRON_SECRET`. Novo `/api/health`. Detalhes em [docs/serverless.md](docs/serverless.md).
- Diferença no modo local: os avisos de uma sessão agora sobrevivem a um reinício do servidor.
- Correção nas partículas: um quadro com horário anterior ao último podia deixar um raio negativo e gerar erro no desenho (visto com a máquina carregada).
- O papel do resumo de sessão passa a vir do próprio trace, e o painel Uso dá nome aos papéis pagos novos.
- **Armazenamento com dois bancos.** Interface assíncrona com SQLite (local) e Postgres (quando há `DATABASE_URL`), migrações em `migrations/postgres/` (`npm run db:migrate`), cotas, reservas e posse de execuções com locks do banco, e a mesma suíte de contrato nos dois, também no CI. Detalhes em `docs/storage.md`.
- **Mais papéis pagos, com o free de reserva.** Memória, resumo de sessão, dev, desenho do renderer e autor de componente usam o GPT-6 Luna quando há cota; sem cota ou em falha, o pedido volta ao modelo free de cada papel. `VOID_PAID_<PAPEL>_MODEL=off` mantém o papel no free. Só a conversa e a pesquisa avisam que a cota acabou. O juiz continua free. Números e método em [docs/model-roles-eval.md](docs/model-roles-eval.md); `npm run eval:roles` repete a medição.
- O free padrão do dev passa a ser o Particle: `cohere/north-mini-code:free` saiu do catálogo grátis, e a autoria de componentes falhava por isso.

## 0.2.0 — VOID 0.2 (2026-12-04)

### Base

- **Banco no lugar certo.** O servidor web grava em `.data/void-live.sqlite` (ou `void-mock.sqlite`) na raiz do projeto, calculado a partir do próprio código, não da pasta de onde foi iniciado. Na 0.1 o padrão era `web/.data`, relativo à pasta atual: copiar só a `.data` da raiz (que guarda os caches dos evals) deixava o banco para trás, e o servidor criava um novo, vazio. Um banco antigo em `web/.data` é avisado no terminal e nunca migrado. `VOID_WEB_DB` relativo é lido a partir da raiz.
- **Turno misto aparece e é falado** (item 10 da 0.1). "abre o workspace e me diz que horas são" abre o workspace e responde a hora. Só fica como turno "de interface" (fora da conversa e da fala) a resposta que apenas confirma a ação.
- O teste de barge-in roda com relógio falso e deixou de ser `todo`.
- CI no GitHub Actions: `npm ci`, testes, typecheck, typecheck:web, lint e build:web em cada PR e push na main, Node 22.

### Modelos pagos, econômicos

- No servidor web LIVE, **GPT-6 Luna** responde a conversa e **DeepSeek V4.1 Flash** faz a pesquisa inteira. Os dois estão na allowlist (`src/models/paidModels.ts`), e nenhum fallback troca para outro modelo pago. O agente de memória, os resumos de sessão e os outros especialistas continuam nos modelos free.
- **Cotas em dólar**, com o custo real de cada chamada gravado no banco:
  - semana móvel de 7 dias, com o saldo da chave dividido pelas semanas até a renovação;
  - sessão de 5 horas, com 1/6 do que resta da semana (`VOID_SESSION_SHARE`).
- Saldo e renovação vêm de `GET /api/v1/key`, consultado no máximo a cada 5 minutos. Sem limite na chave, vale o teto `VOID_MONTHLY_CREDIT_USD` (padrão 10). Uma recarga recalcula as cotas na hora.
- Ao estourar a sessão, a semana ou o crédito, o VOID volta para os modelos free e avisa uma vez, embaixo da resposta. Uma chamada paga que falha é respondida pela rota free.
- O painel **Uso** mostra a sessão (% usada e quando renova), a semana, o saldo do mês, o custo médio por turno e por papel e os tokens de entrada.
- Cache de prompt: o system prompt é o prefixo estável de cada turno. Nos modelos Anthropic, ele recebe um marcador explícito de cache.
- `VOID_PAID=off` desliga tudo. `VOID_PAID_ORCHESTRATOR_MODEL`, `VOID_PAID_RESEARCH_MODEL` e `VOID_PAID_MODELS` escolhem modelos e restringem a allowlist, mas nunca a ampliam.
- `eval:orchestrator` e `eval:research` ganharam o modo `VOID_EVAL_PAID=1`, que mede custo real, latência até a primeira palavra e tokens de entrada, e para em `VOID_EVAL_MAX_USD`. Os números da escolha estão em `docs/orchestrator-model-eval.md` e `docs/research-model-eval.md`; a comparação custou US$ 0,25.

### Personalidade

A personalidade é montada em camadas, descritas em `docs/personality.md`.

- **Ficha de personagem** em `src/conversation/personality.md`, separada das regras técnicas: calmo, frio e preciso, leal ao usuário, com ironia seca contra o problema e nunca contra a pessoa. Em temas delicados, o teatro some.
- **Intensidade** com `VOID_PERSONA_INTENSITY`: 1 sóbrio, 2 perceptível (padrão) ou 3 teatral. Só o nível ativo vai para o prompt.
- **Tom por resposta** (neutro, calmo, animado, sério): o modelo escolhe junto com a resposta, sem chamada extra. O servidor remove o marcador antes de mostrar, gravar e falar, e manda o tom com o turno.
- **Exemplos por situação:** 12 situações com 5 exemplos cada. O código escolhe 2 ou 3 por turno e os injeta depois do histórico, o que custa de 110 a 165 tokens a mais por turno.
- **Lembrete** perto do fim do prompt. A partir do turno 6, ou quando uma trava age, ele nomeia o desvio.
- **Travas sem modelo:**
  - remove emoji;
  - usa o nome do usuário no máximo uma vez por conversa;
  - limita o tamanho a 110 palavras no texto e 45 na voz;
  - corta exclamações em série;
  - detecta cópia de exemplo e abertura repetida.
- **Erro do VOID:** quando dizem que ele errou, ele pergunta qual foi a informação e confere antes de concordar. Na 0.2 em desenvolvimento, ele chegou a inventar um erro.
- **Delegação:** pedidos de revisão de código chamam o especialista. No eval com o Luna, `code_review` e `research` passaram de 1/2 para 2/2.
- **Voz:** a sugestão de configuração da ElevenLabs para o personagem está em `docs/voice.md`. A voz não foi trocada.
- **`npm run eval:personality`:** conversa longa de 20 turnos e 11 cenários, com regras e um juiz free.

### Interface de partículas

- **Modo foco** é uma tela preta com o núcleo de partículas. Ele é a reimplementação em React e canvas 2D do protótipo aprovado (`docs/design/void-particles-prototype.html`), com os mesmos estados, parâmetros e tons.
- **Os estados seguem o VOID de verdade:** dormindo, ouvindo, pensando, pesquisando, falando e sem conexão. Ao acordar, a poeira se junta no círculo; ao dormir, se desfaz. Os sons curtos de acordar e dormir usam Web Audio e podem ser desligados.
- **Reação real, sem simulação:**
  - ouvindo: o nível do microfone, lido do analisador da captura;
  - falando: o áudio da ElevenLabs, lido do stream do elemento, ou as palavras da voz do sistema.
  
  O tom da resposta muda o ritmo e a intensidade. As partículas desviam do mouse.
- **Configurações:** 2D ou 3D (padrão 2D, com a transição suave do protótipo) e "Sons de acordar e dormir".
- **Falando sem estourar:** uma voz real fica perto do topo do medidor, e o círculo crescia até a borda. O nível agora é comprimido para a faixa do protótipo, os anéis ficam junto do círculo e o centro tem só um halo fraco.
- **Foco minimalista:** só a frase atual e uma dica discreta enquanto dorme.
  - Digitar com a aba em foco ou apertar espaço abre a barra de texto embaixo do círculo. Enter envia, Esc fecha.
  - O painel de comando (microfone, parar, última resposta) continua a um atalho (Ctrl+K) ou a um botão discreto.
- **Workspace:** ao abrir, o núcleo encolhe para um orbe no canto, que continua mostrando o estado. Clicar no orbe volta ao foco.
- **Desempenho e acessibilidade:** a animação pausa com a aba oculta, respeita `prefers-reduced-motion` e limita a densidade de pixels. Os controles são botões reais, com foco visível. No celular, o círculo é menor e a barra fica embaixo.
- **Prints** dos estados, do workspace, da barra e do celular estão em `docs/design/v0.2/`.

### Próximos passos

- Testar modelos mais sofisticados para a personalidade, com avaliação às cegas e roteamento híbrido: Luna nos turnos práticos e um modelo de personagem em opinião, conselho e conversa.
- Separar mais os níveis 1, 2 e 3, com exemplos próprios para o 1 e o 3 (hoje o banco é todo do nível 2).
- Deixar o ego ferido mais firme diante de comparação com outro assistente.
- Usar um juiz pago no eval de personalidade: o juiz free bate no limite diário.
- Cenários mais difíceis no `eval:orchestrator`, que saturou entre 95 e 97:
  - fidelidade de números vindos da pesquisa;
  - pedido misto de interface e pergunta;
  - duas pesquisas na mesma conversa;
  - personalidade.

## 0.1.0 — VOID protótipo

Primeira versão fechada do VOID: um assistente pessoal em português, com conversa por texto e por voz, memória e pesquisa na web. Roda só com modelos gratuitos do OpenRouter.

### Memória

- O VOID guarda o que você pede para lembrar ("lembra que meu projeto prioritário é o Meiva"). Também guarda o que é durável, se você concordar.
- Lembra entre sessões e responde sem anunciar que lembrou.
- Recusa senhas, chaves e números de documento, sem repetir o dado.
- "esquece …" apaga o registro. O painel **Memória** mostra o que está guardado.

### Orquestrador com ferramentas

- A conversa usa chamadas de ferramenta, com modelos gratuitos e fallback entre eles: memória, pesquisa, especialistas e interface.
- A trava de honestidade impede que o VOID diga que mexeu na interface sem que a ferramenta tenha funcionado.
- O VOID sabe a data e a hora pelo relógio do computador.

### Pesquisa com cofre e fontes

- Agente de pesquisa com busca real na web, leitura de páginas e citações conferidas contra as fontes.
- Bloqueia endereços privados e resiste a instruções escondidas nas páginas.
- Cada pesquisa vira uma nota no cofre, com resumo, detalhes, fontes e data. "quais as fontes?" responde do cofre, sem pesquisar de novo.
- O painel **Pesquisas** lista as notas guardadas.

### Voz v2

- Wake word "Void" no começo ou no meio da frase (`VOID_WAKE_MODE`), tolerante a erros de reconhecimento.
- Janela acordada: depois de chamado, o VOID ouve sem repetir o nome até 5 minutos sem fala.
- Fim de fala adaptativo. Interrupção por palavras durante a resposta (barge-in); um som sozinho só abaixa a voz.
- Fala em streaming, com a voz da ElevenLabs. Se a ElevenLabs falhar, fica sem cota ou é desligada, a resposta sai na voz do sistema e o motivo aparece na tela.
- "valeu void, pode descansar" desliga a escuta contínua pelo sentido da frase, não por palavras fixas.

### Workspace e painéis

- Modo Focus (o anel) e modo Workspace, com painéis de sessões, configurações, uso e limites, operações, memória e pesquisas.
- Pedidos de interface em linguagem natural, por texto ou por voz: "abre o workspace", "workspace", "muda pro workspace", "abre ai o worksapce pfv", "me mostra as sessões", "fecha isso", "volta pro modo foco".
- Atalho rápido no host para comandos curtos, tolerante a erros de digitação, como "worksapce" ou "work space".
- Rede de segurança: se o modelo responde um pedido claro de interface sem chamar a ferramenta, o host pede uma vez mais, agora exigindo a chamada. Se ainda assim não der, diz que não conseguiu.

### Qualidade

- 712 testes automáticos: 698 passam, 13 são pulados (sem FTS5 no Node 22.14) e 1 está marcado como `todo` (o barge-in, abaixo). Mais 32 cenários de navegador.
- Avaliações com modelos reais, em 20/11/2026: orquestrador (Ultra) com nota 96 e pesquisa (Super VL) com nota 93.
- Roteiro manual com microfone e alto-falante (`docs/manual-test-v0.1.md`): 19 de 20 itens ok.

### Limitações conhecidas

- **Pedido misto (interface + pergunta) às vezes só executa a interface.** Em "abre o workspace e me diz que horas são", o workspace abre, mas a hora não aparece nem é falada. A interface perde a resposta quando o modo muda no meio do turno; o modelo respondeu certo, e a resposta com a hora está gravada no banco. Causa: no modo ferramentas, o turno com uma ação de layout é gravado inteiro como "de interface" (`src/agents/MainAgent.ts:792`), e o cliente esconde esses turnos da conversa (`chatTurns`, em `web/app/console.tsx`) e da fala (`finalReply`, em `src/web/voice-text.ts`). A frase tem 9 palavras, então não passou pelo atalho rápido, que aceita até 8. A correção fica para a 0.2.
- **Teste de barge-in sensível a carga (timers reais); será migrado para relógio falso na 0.2.** Ele passa sozinho e com a suíte inteira num worktree fora do OneDrive. Na pasta de trabalho, com a suíte inteira, estoura o prazo em "second duck", em série ou em paralelo. Até lá, ele está marcado como `todo` em `tests/voice-barge.test.ts`: continua rodando, mas não derruba a suíte.
- **ElevenLabs não verificada com áudio real nesta versão**, por falta de créditos na conta. O fallback para a voz do sistema, com o motivo na tela, foi verificado.
- **Pesquisa quando não precisa** (`no_research`): o pesquisador às vezes busca na web uma pergunta que ele já sabia responder.
- **O orquestrador às vezes responde sem chamar a ferramenta** (`code_review`, `research`, `voice_noise`): responde sozinho onde deveria chamar o especialista ou a pesquisa.
- **Fidelidade de números nas respostas resumidas:** o resumo da pesquisa pode arredondar ou omitir um número que está nos detalhes. Os detalhes e as fontes ficam no cofre.
- **Ruído de fundo na voz:** conversa alta perto do microfone pode atrasar o fim de fala ou gerar uma transcrição errada.
- **Só modelos gratuitos:** sujeito ao limite diário do OpenRouter (1000 pedidos) e à disponibilidade dos modelos free. Com o limite atingido, o VOID avisa e o painel **Uso** mostra até quando.
