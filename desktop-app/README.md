# VOID no PC

App do Windows em Tauri: a página de produção numa janela, um ícone na bandeja e a escuta que continua com a janela fechada. Decisões e medições: [docs/research/desktop-app.md](../docs/research/desktop-app.md).

| Arquivo | O que faz |
|---|---|
| `src-tauri/src/main.rs` | Janela, bandeja, modo bandeja, troca para o Edge |
| `src-tauri/src/rules.rs` | O que pode carregar, o que a página pode usar e o estado da voz. Com testes |
| `src-tauri/src/bridge.js` | `window.voidDesktop`, a ponte com `web/app/desktop-shell.ts` |
| `src-tauri/capabilities/void-page.json` | O único comando que a página pode chamar: `report` |

**Fechar a janela.** Com a escuta ligada, o VOID vai para a bandeja e continua ouvindo, sem partículas. Com a escuta desligada, a janela é destruída e devolve a memória.

**Voz que falha.** Se o reconhecimento desta WebView quebrar, o app abre o VOID numa janela do Edge e avisa. "Tentar a voz no app de novo", na bandeja, volta para o app.

## Build

Sai do GitHub Actions (workflow **App de PC**, artefato `void-desktop`), porque o build de release do Rust pede mais memória do que o PC tem livre. Para compilar em outro lugar: `npm ci` e `npm run build -- --no-bundle`.

## Testar com um servidor local

`VOID_DESKTOP_URL=http://127.0.0.1:<porta>/` troca a produção por um servidor deste PC. Qualquer outro endereço é ignorado.
