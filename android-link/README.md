# Void Link para Android

O app que deixa o VOID abrir coisas no celular, mesmo com o app fechado. Desenho e regras em
[docs/research/android-link.md](../docs/research/android-link.md); o contrato, a fila e a segurança são os mesmos do
Link do PC ([docs/research/desktop-agent.md](../docs/research/desktop-agent.md)).

| Parte | Onde | O que faz |
|---|---|---|
| Telas | `src/` (TypeScript), `www/` | Ler o QR, mostrar estado, pausa, permissões e últimas ações |
| VOID no app | `android/app/src/main/java/com/voidai/link/VoidActivity.kt` e `VoidPage.kt` | A interface do VOID pareado numa WebView sem ponte nativa; só a origem pareada fica dentro, o resto abre fora |
| Falar | `ListenActivity.kt`, `DeviceSpeech.kt`, `VoidApi.kt`, `Speaker.kt`, `Talk.kt` | O painel "Falar com o VOID": ouve no aparelho, manda só o texto pelo turno da sessão e lê a resposta |
| Bolinha | `BubbleService.kt`, `BubblePlace.kt` | O botão sobre outros apps: tocar fala, segurar abre o VOID, arrastar até a lixeira tira da tela até abrir o app. "Mostrar bolinha flutuante", na tela do app, vem ligada |
| Ponte | `android/app/src/main/java/com/voidai/link/VoidLinkPlugin.kt` | Liga as telas ao código nativo; o token do aparelho nunca passa por ela |
| Aviso | `VoidMessagingService.kt` | Recebe o `wake` do Firebase com o app fechado |
| Link | `Link.kt`, `LinkApi.kt`, `LinkState.kt` | Pareamento, fila, resultado, token do Firebase, token do aparelho no Keystore |
| Executor | `Catalog.kt`, `Executor.kt` | Confere a ação no catálogo local e abre o app ou a página |

## Montar o APK

Pré-requisitos: Node 24+, Android Studio (SDK 37 e o JDK que vem com ele) e o `google-services.json` do projeto do
Firebase em `android/app/` (fora do Git; nunca faça commit dele).

```powershell
cd android-link
npm ci
$env:JAVA_HOME = "C:\Program Files\Android\Android Studio\jbr"
npm run apk
```

O APK de depuração sai em `android/app/build/outputs/apk/debug/app-debug.apk`. Para instalar pelo cabo:

```powershell
& "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe" install -r android\app\build\outputs\apk\debug\app-debug.apk
```

## Testes

- `npm test` na raiz do repositório roda `tests/AndroidApp.test.ts` (leitura do QR, nome do aparelho).
- `npm run test:native` aqui roda os testes JUnit do catálogo do celular (ações, URLs, busca de apps), sem aparelho.
- `npm run typecheck` confere as telas.

O CI não compila o APK: precisaria do SDK do Android e do `google-services.json`.
