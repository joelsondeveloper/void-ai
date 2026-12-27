# Documentação

| Documento | O que é | Situação |
| --- | --- | --- |
| [core.md](core.md) | planos, governança, terminal, persona, memória e pesquisa | atual (em parte em inglês) |
| [web.md](web.md) | interface web, voz, microfone, uso, API local e diagnóstico | atual para o modo local |
| [storage.md](storage.md) | SQLite e Postgres, migrações, locks e diferenças | atual |
| [deploy.md](deploy.md) | Vercel e Neon: variáveis, primeiro deploy, smoke, rollback, limites e o que fazer se cair | atual |
| [auth.md](auth.md) | login do usuário único, sessão, força bruta e cabeçalhos de segurança | atual |
| [serverless.md](serverless.md) | API em Route Handlers, estado no banco, limites e diferenças entre local e hospedado | atual |
| [desktop-link.md](desktop-link.md) | Void Link no Windows: pareamento, push/consulta, comandos, segurança e API | atual |
| [research/desktop-agent.md](research/desktop-agent.md) | especificação do DesktopAgent e do Void Link, com a conta de uso do transporte | referência |
| [research/android-link.md](research/android-link.md) | Void Link no Android: especificação, regra de aparelho-alvo, o servidor e o app | atual |
| [research/desktop-app.md](research/desktop-app.md) | app de PC em Tauri: voz na WebView2 (testada), Link embutido, instalador e fases | aprovada; em andamento |
| [research/passkeys.md](research/passkeys.md) | login com passkeys (digital no Android, Windows Hello no PC), a senha como reserva, recuperação e fases | aprovada; em andamento |
| [research/secretary.md](research/secretary.md) | agente secretário: lembretes que falam uma vez só, plano do dia, agenda, fontes plugáveis e fases | aprovada; Fases 1A e 1B feitas, e o servidor da 4A |
| [secretary-devices.md](secretary-devices.md) | contrato dos apps do PC e do Android com o secretário (Fase 4A) | servidor feito; apps, não |
| [personality.md](personality.md) | camadas da personalidade | atual |
| [voice.md](voice.md) | desenho, variáveis e limites da escuta e da fala | atual |
| [clean-screen.md](clean-screen.md) | tela limpa: só o núcleo, gestos, atalho `Ctrl+.` e tela cheia | atual |
| [research-agent.md](research-agent.md) | pesquisador, guarda de rede e fontes | atual |
| [research-vault.md](research-vault.md) | cofre de pesquisas | atual |
| [tool-calling-mode.md](tool-calling-mode.md) | modo de conversa com ferramentas e memória | atual |
| [orchestrator-model-eval.md](orchestrator-model-eval.md) | medições do modelo do orquestrador | registro de medições |
| [research-model-eval.md](research-model-eval.md) | medições do modelo do pesquisador | registro de medições |
| [model-roles-eval.md](model-roles-eval.md) | modelo pago e gratuito de cada papel | atual |
| [model-routing.md](model-routing.md) | rotas gratuitas e benchmarks | parcialmente desatualizado: anterior aos modelos pagos da 0.2 |
| [ui-runtime.md](ui-runtime.md) | comandos de interface, componentes e janelas | parcialmente desatualizado: anterior ao núcleo de partículas |
| [manual-test-voice.md](manual-test-voice.md) | roteiro com microfone | atual |
| [manual-test-research.md](manual-test-research.md) | roteiro do pesquisador ([página de teste](manual/research-injection.html)) | atual |
| [design/linguagem-visual.md](design/linguagem-visual.md) | linguagem visual (tokens, cor, tipo, movimento, cláusulas pétreas) | atual |
| [research/stark-ui.md](research/stark-ui.md) | pesquisa da interface "Stark" (o adendo vale acima do corpo) | referência |
| [design/](design/) | protótipo aprovado das partículas e prints da 0.2 | referência |
| [manual-test-v0.1.md](manual-test-v0.1.md) | roteiro da 0.1 | histórico |
| [manual-test-v2.md](manual-test-v2.md) | roteiro da v2 | histórico |
| [audit-v2.md](audit-v2.md) | auditoria antes da v2 | histórico |
| [integration-audit.md](integration-audit.md) | auditoria de integração | histórico |
| [research-agent-audit.md](research-agent-audit.md) | auditoria antes do pesquisador | histórico |
| [research-vault-audit.md](research-vault-audit.md) | auditoria antes do cofre | histórico |
| [voice-audit.md](voice-audit.md) | auditoria antes da voz v2 | histórico |
