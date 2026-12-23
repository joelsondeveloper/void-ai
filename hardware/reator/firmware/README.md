# Firmware do reator

A arquitetura e o plano das etapas estão em [ARQUITETURA.md](ARQUITETURA.md).

## Estado (22/12/2026)

| Etapa | Onde | Situação |
|---|---|---|
| F0 rotas `/api/reator` | backend, PR #60 | em produção desde a **0.4.22**; sem reator pareado, responde 401 |
| F1 simulador | `npm run reator:sim` (PR #60) | feito, rodou de ponta a ponta com STT e voz falsos |
| F2 medição do STT | `npm run reator:stt` (PR #60) | script pronto; falta rodar com as suas gravações e as chaves (Groq com ZDR, Cloudflare) no `.env` local |
| F3 wake word | [../wakeword/](../wakeword/README.md) | roteiro e gravador prontos; falta gravar e treinar (precisa de você e de GPU) |
| F4 esqueleto IDF e testes no PC | esta pasta | testes no PC compilam sem avisos (`-Werror`) e passam (Zig 0.17.1, 22/12/2026); o build para a placa espera o ESP-IDF |

## Ainda dá para fazer sem a placa

- Tela do Painel para o reator: parear e ligar o modo privado. Hoje só existem as rotas.
- Whisper local no Void Link do PC, que o modo privado usa.
- Partes puras do firmware, testáveis no PC: cliente do protocolo, árbitro do barge-in, política de energia e as partículas da tela.
- Rota de firmware e OTA assinado, testados com uma chave de teste.

O resto (bring-up, eco real, wake word no aparelho, consumo e temperatura) precisa da placa.

## Testes no PC (sem placa)

A máquina de estados e os padrões do anel são C puro:

```powershell
cd hardware/reator/firmware/test/host
# qualquer compilador C; sem um instalado: pip install ziglang e troque "cc" por "python -m ziglang cc"
cc -std=c11 -Wall -Wextra -Werror -I../../components/estado/include -I../../components/anel/include test_host.c ../../components/estado/estado.c ../../components/anel/anel_padroes.c -o test_host
./test_host
```

## Compilar para a placa (F5 em diante)

Instale o ESP-IDF 5.x (instalador oficial da Espressif para Windows) e rode:

```powershell
idf.py set-target esp32s3
idf.py build
```

- `sdkconfig.defaults` já liga as opções da seção 6: rollback, assinatura sem Secure Boot e NVS cifrada. Os nomes dessas opções ainda não foram conferidos num IDF instalado.
- A chave de assinatura fica fora do repositório (`*.pem` no `.gitignore`).
