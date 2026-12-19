# Tela limpa (0.3.3)

Modo "estilo Stark": no Focus, só o núcleo de partículas fica na tela, centralizado, sobre fundo escuro. Não aparecem barra do topo, textos de status, transcrição, botões, avisos comuns nem o orb do workspace. O núcleo mostra o estado da voz como já mostrava (`docs/voice.md`, máquina de estados): apagado, poeira, anel, pensando e falando. A máquina de estados da voz não muda. O núcleo fica sempre visível, em todos os estados; desligado ele é menor e mais discreto, mas gira devagar. A camada da tela limpa é transparente sobre o canvas: um fundo nela esconde o núcleo (o erro da 0.3.3), e o teste de navegador por pixels pega isso.

Regras puras e testadas em `src/web/clean-screen.ts` (`tests/clean-screen.test.ts`); a tela em `web/app/console.tsx`.

## Ligar e desligar

- **Painel de controle → Aparência → "Tela limpa (só o núcleo)"**. Começa desligada.
- **Atalho no computador: `Ctrl+.`** (`⌘+.` no Mac). Não é uma letra, porque qualquer letra abre a barra de texto no Focus; não é o espaço, que também abre a barra; `Ctrl+K` já é o comando.
- **Vale por aparelho:** fica em `localStorage` (`void:clean-screen`, `on` ou `off`). Dá para deixar o PC limpo e o celular normal. Com o armazenamento bloqueado, a troca vale só para a página aberta e a próxima visita começa desligada.
- Desligar volta exatamente à tela de antes.
- A tela limpa vale no Focus. Abrir o Workspace (pelo menu revelado ou por comando) mostra o Workspace normal; ao voltar ao Focus, a tela está limpa de novo.

## Interação sem botões

| Gesto | O que faz |
|---|---|
| Clique ou toque no núcleo | "Clique para falar": de desligado ou dormindo, acorda o VOID (o anel). Enquanto o VOID fala, interrompe a resposta |
| Espaço (ou começar a digitar) | abre a barra de texto sob o núcleo; ela some depois de enviar ou ao perder o foco |
| Mouse no topo da tela (48 px), `Esc` ou toque longo no núcleo (celular) | revela os controles por cerca de 4 s: estado, falar ou desligar o microfone, Configurações, Tela cheia, Sair da tela limpa, Abrir workspace e Sair |
| `Ctrl+K` | o comando de texto e voz continua funcionando |
| Configurações (nos controles revelados) | abre o Painel de controle como folha lateral; o núcleo vai para o meio do lado livre e continua aceso (0.4.3) |

## Retorno só pelas partículas

- **"Dormindo — diga void"** (uma frase sem "void" com o VOID dormindo) vira um tremor curto da poeira, sem texto.
- **Erros** usam o estado de erro do núcleo que já existe.
- **Exceção: erros que pedem uma ação** aparecem como uma linha discreta no pé da tela, que some em 6 s: microfone negado, sem conexão com o VOID e limite do provedor atingido (`rate_limited`, `budget_exceeded`).
- **Resposta em texto só quando ela não é ouvida:** com a voz de saída desligada no Painel de controle (Voz), ou se a leitura foi bloqueada, pulada ou falhou, a resposta aparece como uma legenda curta sob o núcleo (o fim da resposta, até 220 caracteres) e some em 8 s. Com a voz funcionando, nada de texto.

## Tela cheia

O botão "Tela cheia" (Fullscreen API) fica em Painel de controle → Aparência e nos controles revelados, onde o navegador permite. `Esc` sai da tela cheia como o navegador já faz; um segundo `Esc` revela os controles.

## Acessibilidade

O estado do VOID e do microfone continua anunciado para leitores de tela (texto oculto), e o núcleo é um botão com nome ("Clique para falar" ou "Interromper a resposta"). As animações de entrada e de sumiço respeitam `prefers-reduced-motion`.
