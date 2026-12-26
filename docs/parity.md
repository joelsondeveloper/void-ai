# Paridade entre a web e os apps

A web é a referência: um app mostra **todas** as funções dela e só acrescenta o que é nativo. Uma diferença só vale com o motivo escrito aqui e no teste.

O app do Android abre a mesma página da web, então a tela já é a mesma. O que faltava era o que a página pede ao navegador e a WebView não tem. `web/app/app-shell.ts` devolve isso à página com os nomes de sempre, e `PageBridge.kt` faz a parte do celular, por uma porta que só a origem do VOID pareado recebe (`addWebMessageListener`, quadro principal). Por ela passa só texto, nunca áudio.

## Inventário (26/12/2026)

Tudo o que a web faz e como cada app está. A lista mora em `src/web/inventory.ts`; a tabela sai dela com `node --import tsx scripts/parity-doc.ts`. No Android, a referência é a web **no celular**.

- **tem**: igual, com uma comparação automática entre a web e o app. **¹**: é a mesma página, mas nenhum teste compara dentro do app.
- **falta**: ainda não dá para usar, com o motivo.
- **diferente**: funciona de outro jeito, com o motivo.

Os testes não usam microfone nem conta de verdade: "tem" não quer dizer que foi conferido no aparelho.

<!-- inventário: gerado por scripts/parity-doc.ts -->

### Entrada

| Função da web | PC | Android |
|---|---|---|
| Entrar com a senha e continuar conectado | tem ¹ | tem ¹ |
| Entrar com o Windows Hello ou a digital | tem | **falta**: pronto na PR 88, esperando o teste do dono |
| Sair | tem ¹ | tem ¹ |

### Telas

| Função da web | PC | Android |
|---|---|---|
| Foco: núcleo de partículas, estado, legenda e botão de falar | tem | tem |
| Escrever no Foco: qualquer letra ou espaço abre a barra | tem | diferente: igual à web no celular: sem teclado físico, o texto entra pelo Comando |
| Comando de texto e voz (Ctrl+K ou o ícone) | tem | tem |
| Só a animação (Tela limpa): sem textos nem botões, Ctrl+., toque longo ou Esc mostra os controles | tem | tem |
| Na Tela limpa: aviso que pede ação e legenda quando a voz não toca | tem ¹ | tem ¹ |
| Tela cheia | tem | tem |
| Workspace: conversa em fluxo, sugestões, histórico | tem | tem |
| Sessões: listar, trocar e criar | tem | tem |
| Reproduzir uma resposta e parar um pedido | tem | tem ¹ |
| Operações: agentes, linha do tempo, pausar, retomar, autorizar e encerrar | tem | tem |
| Componentes gerados e painéis montados pelo VOID | tem ¹ | tem ¹ |
| Abrir, fechar e trocar telas falando ou escrevendo | tem ¹ | tem ¹ |
| Aviso de conexão perdida e Reconectar | tem ¹ | tem ¹ |

### Voz: ouvir

| Função da web | PC | Android |
|---|---|---|
| Estados desligado, dormindo, acordado, pensando e falando | tem | diferente: igual à web no celular: não há dormindo, o microfone desliga e o toque acorda. A escuta contínua é do app |
| "void" acorda | tem | diferente: pela escuta contínua do próprio app; na página, o toque |
| "Dorme", sem o modelo, e dormir depois do silêncio | tem | tem |
| Mãos livres e o silêncio que encerra a frase | tem | tem |
| Interromper o VOID falando (barge-in) | tem | diferente: igual à web no celular: um toque interrompe, porque no celular, web ou app, o reconhecedor fica com o microfone e a página não recebe o som; a tela avisa |
| Ajustes da escuta: VAD, eco, Smart Turn, um microfone só e calibração passiva | tem | diferente: os interruptores são os mesmos, sem efeito: no celular, web ou app, o reconhecedor fica com o microfone e a página não recebe o som; a tela avisa |
| Escolher onde a fala é reconhecida, e a reserva no navegador | tem | diferente: fixo no próprio aparelho: no app, o áudio nunca sai do celular |
| Instalar o reconhecimento pt-BR | tem | tem |

### Voz do dono

| Função da web | PC | Android |
|---|---|---|
| Encontrar "Voz do dono" em Configurações › Voz | **falta**: só aparece depois de ligada em ?debug=voz, e a escolha é de cada aparelho. A web tem o mesmo problema | **falta**: o mesmo, e no celular deve mostrar o aviso e o que dá para fazer com a conta |
| Consentimento, cadastro de 8 frases, cadastrar de novo | tem | **falta**: Fase D do Android: no celular, web ou app, o reconhecedor fica com o microfone e a página não recebe o som; a tela avisa |
| Nota de cada frase (só observa, não bloqueia) | tem ¹ | **falta**: Fase D do Android |
| Ignorar outras vozes (desligado por padrão) | tem ¹ | **falta**: Fase D do Android |
| Sincronizar entre aparelhos por código, e parar | tem | **falta**: receber a voz só faz sentido com a Fase D |
| Apagar minha voz: deste aparelho, da conta e de todos | tem ¹ | tem ¹ |

### Voz: falar

| Função da web | PC | Android |
|---|---|---|
| Ativar a voz, volume, velocidade e ouvir exemplo | tem | tem |
| Voz na nuvem ou do sistema, e qual voz do sistema | tem | tem |
| Dizer por que uma resposta não tocou, e tocar de novo | tem ¹ | tem ¹ |

### Diagnóstico

| Função da web | PC | Android |
|---|---|---|
| Abrir o ?debug=voz | diferente: só pelo menu da bandeja → Diagnóstico da voz; falta um botão em Avançado | diferente: só pelo Void Link → Aparelho e diagnóstico; falta um botão em Avançado |
| Eventos, testes A, B e C, flags, métricas, calibração e Copiar tudo | tem | tem |
| Wake word acústica, só observando | tem | diferente: sem efeito na página; a do app chega na Fase E |
| Avançado: diagnóstico da escuta, uso e limites, voz de saída | tem | tem |

### Painel de controle

| Função da web | PC | Android |
|---|---|---|
| Aparência: núcleo 2D ou 3D e efeitos | tem | tem |
| Aparência: sons de acordar e dormir, e de interface | tem | tem |
| Respostas: profundidade | tem | tem |
| Uso: OpenRouter, ElevenLabs e limites da voz | tem | tem |
| Uso: modelos pagos, janela de 5 h, semana e tetos | tem | tem |
| Memória: ver, apagar uma e apagar tudo | tem | tem |
| Pesquisas: ler, abrir fontes, pesquisar de novo e apagar | tem | tem |
| Segurança: cadastrar este aparelho com passkey | tem ¹ | **falta**: pronto na PR 88, esperando o teste do dono |
| Segurança: remover passkey, sessões abertas, encerrar as outras e acessos recentes | tem | tem |
| Avançado: conectar e desconectar o Spotify | tem ¹ | tem ¹ |
| Avançado: conversa com o Sonnet | tem | tem |
| Avançado: parear celular e remover aparelhos do Link | tem | tem |

### Secretário

| Função da web | PC | Android |
|---|---|---|
| Lembretes, tarefas e horários por texto ou voz | tem ¹ | tem ¹ |
| Aviso na hora, falado por um aparelho só, com Feito, Adiar e Dispensar | diferente: com o app aberto ou na bandeja; notificação do Windows na Fase 4A | diferente: só com o app aberto; alarme e notificação na Fase 4A |
| Secretário: não perturbe, próximos lembretes, sem resposta, tarefas e horários | tem | tem |

### Só do app

| Função da web | PC | Android |
|---|---|---|
| Bolinha flutuante | tem ¹ | diferente: ligada na tela do Void Link, com a bolinha nativa |

<!-- fim do inventário -->

## O que falta, em ordem

1. **Voz.** A interrupção (barge-in) e o filtro do dono estão em correção na própria web. O app de PC abre a mesma página e recebe a correção junto; falta conferir com microfone real. No Android, a página não recebe o som: o equivalente é a escuta do app (Fases C e D).
2. **"Voz do dono" à vista.** Hoje só aparece depois de ligada no `?debug=voz`, e a escolha é de cada aparelho. Aceite:
   - Configurações › Voz mostra a seção sempre, na web e nos dois apps, sem passar pelo `?debug=voz`;
   - continua desligada, e nada é baixado, gravado ou enviado antes de "Concordo";
   - no celular, a seção mostra o aviso e, se houver voz na conta, "Apagar da conta e de todos";
   - depois de apagar, a seção continua à vista, com a confirmação do que foi apagado.
3. **`?debug=voz` à mão.** Aceite: um botão em Avançado › Diagnóstico da escuta abre e fecha o diagnóstico nos três. Os atalhos da bandeja e do Void Link continuam.
4. **Só a animação.** Já existe nos três: Configurações › Aparência › Tela limpa. A escolha é de cada aparelho. Falta conferir no PC e no celular do dono: ligar, falar com um toque, mostrar os controles, continuar ligada ao reabrir.
5. **Passkey no Android** (PR joelsondeveloper/void-ai#88), depois do teste do dono.
6. **Voz do dono de verdade no Android** (Fase D): cadastro, nota e sincronização dentro do app, primeiro só observando.

## Auditoria (24/12/2026)

| Função da web | No app, antes | No app, agora |
|---|---|---|
| Login e sessão, Foco, Workspace, sessões, Operações, aprovações, componentes gerados, memória, pesquisas, uso, pareamento | já funcionava | igual |
| Tela limpa (só o núcleo, sem títulos), 2D ou 3D, efeitos, sons | já funcionava, mas tocar no núcleo não falava | igual, e o toque no núcleo fala |
| Falar, texto parcial, estados desligado, acordado, pensando e falando, tocar para interromper | **não funcionava** (reconhecimento desligado na 0.4.25, porque derruba a WebView) | reconhecimento do próprio celular |
| Mãos livres, pausa, dormir depois de | sem efeito | igual à web no celular |
| Voz da nuvem | podia ser bloqueada até um toque | começa sozinha |
| Voz do sistema, volume e velocidade | **não existia** | vozes em português do Android que funcionam sem internet |
| Permissão do microfone no diagnóstico | errada | a do Android |
| Diagnóstico `?debug=voz` | **sem como abrir** | Void Link → Diagnóstico da voz |
| Microfone da página (teste A/B, flags de VAD) | recusado | permitido só para o VOID |
| Tela cheia | **não existia** | igual, sem as barras do sistema |
| Copiar o diagnóstico | dependia da WebView | pelo Android |
| Conectar o Spotify | abria o navegador e o app não sabia | abre o navegador; ao voltar, o app atualiza sozinho |
| Gesto de voltar | fechava o app com um painel aberto | fecha o painel antes (só do app) |

### App de PC

A página é a mesma e a WebView2 é o Edge por dentro, então quase tudo já era igual. A comparação roda no CI com o app de verdade (`desktop-app/parity.mjs`): capacidades, controles de cada tela, tela limpa, preferências, conversa, voz e o que continua depois de fechar o app.

| Função da web | No app, antes | No app, agora |
|---|---|---|
| Desligado, dormindo e acordado; "void" acorda | **preso em desligado** depois de um clique em "Desligar microfone" | igual |
| "Dorme" | dependia do modelo, também na web | resolvido na página, nos dois |
| Tela limpa, Painel de controle e configurações, Workspace, painéis, copiar, confirmações | já funcionava | igual |
| Tela cheia | só pelo botão | botão e F11 |
| Zoom com Ctrl | **não existia** | igual |
| Conectar o Spotify | **falhava** sem login no navegador, e o app não sabia do resultado | usa a sessão do app e atualiza ao voltar |
| Diagnóstico `?debug=voz` | **sem como abrir** | bandeja → Diagnóstico da voz |
| Voz da ElevenLabs e sons com a janela fechada | **mudos**; a voz do sistema falava depois | iguais aos da janela aberta (`desktop-app/tray-audio.mjs`) |

As preferências são de cada aparelho e de cada navegador: a tela limpa ligada na web precisa ser ligada uma vez no app.

## Diferenças que ficam, e por quê

- **No app do Android ainda não há passkey.** A WebView precisa de uma mudança no app (fase 3 de [research/passkeys.md](research/passkeys.md)). Até lá o botão não aparece e a senha funciona.
- **No Android, "Como o VOID te escuta" fica fixo em "No próprio aparelho".** Na web dá para escolher o serviço do navegador, que envia o áudio. No app o áudio nunca sai do celular.
- **"Verificar reconhecimento pt-BR" não aparece com o pacote instalado.** Sem o pacote, aparece "Instalar reconhecimento pt-BR".
- **"Dormindo", esperando o "void", não existe no celular** (no PC existe), nem na web: lá, depois da conversa, o microfone desliga e o toque acorda. O app tem a escuta contínua (tela do app → Ouvir "void"), que fica fora da página e responde por cima de qualquer app.
- **Ajustes da escuta** (VAD, eco, Smart Turn, trilha, calibração): os interruptores e os padrões são os mesmos nos três. No celular, web ou app, não têm efeito, pelo mesmo motivo da voz do dono, e a tela avisa.
- **Voz do dono**: a página não cadastra nem usa a voz em nenhum celular (web ou app), porque lá ela não recebe o áudio da fala. A voz sincronizada na conta pode ser apagada de lá.

## Como a paridade é cobrada

1. `src/web/parity.ts` lista o que a página usa do navegador e quem fornece no app. `tests/parity.test.ts` falha quando a página passa a usar algo fora da lista, quando a prova some do app, ou quando a página e o app deixam de falar as mesmas mensagens.
2. `web/browser/parity.test.mjs` abre a mesma página como navegador de celular e como app e compara todos os controles, tela por tela. Também conduz uma conversa de voz inteira pelo lado do app.
3. O app de PC segue o mesmo critério: `web/browser/parity.mjs` e `desktop-app/parity.mjs` (PR joelsondeveloper/void-ai#68) comparam os controles dele com os da web, e uma diferença só passa se estiver declarada com o motivo.

4. `tests/inventory.test.ts` falha quando a web ganha um controle, um painel ou um ajuste de voz que não está no inventário, quando a web perde algo que está nele, quando a comparação de uma linha some, e quando algo marcado como "falta" já chegou. Quem muda a função atualiza a linha no mesmo PR.

Os testes simulam o celular. Reconhecimento, voz do sistema, tela cheia e Spotify de verdade só o aparelho confirma.

## O que é só do app

A bolinha usa os números do núcleo da web (`MiniCore.kt`; um teste compara com `coreParams`), com menos partículas e sem rastro. O ritmo da fala é simulado: medir a saída de áudio exigiria mais uma captura. Ao ouvir, ela segue o volume real do reconhecedor. O custo em cada estado se mede com `android-link/measure-bubble.sh`.

Medido no SM-A566E, build de debug, em 24/12/2026:

| Estado | Ciclos por segundo | Tempo de um núcleo | Quadros/s |
|---|---|---|---|
| Parada | 1,4 milhão | 0,1% | 0 |
| Ouvindo | 212 milhões | 32% | 31 |
| Pensando | 215 milhões | 32% | 32 |
| Falando | 216 milhões | 31% | 32 |

O tempo parece alto porque o processador estava a 0,67 GHz, perto do mínimo. Na 0.4.33 eram 49% do tempo com um núcleo observado a cerca de 1,5 GHz; os ciclos daquela versão não foram contados. A animação só existe durante a conversa. O gasto de bateria não foi medido: com o cabo ligado o celular carrega.
