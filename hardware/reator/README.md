# Reator VOID: hardware v1 (só Wi-Fi)

Este é o dispositivo físico do VOID: um núcleo redondo que vai no peito (preso por ímã) ou na base de mesa (carregando por pogo).
Ele conversa com o backend que já existe. Esta pasta guarda só o hardware: ligação, peças, case e testes.

| Arquivo | O que é |
|---|---|
| [folha-tecnico.html](folha-tecnico.html) | Folha de 1 página para a loja de conserto de celular: as ilhas, os fios, a plaquinha e a base |
| [teste-anel/teste-anel.ino](teste-anel/teste-anel.ino) | Firmware de teste depois da solda: anel, MOSFET, bateria e carregamento |
| [case/](case/README.md) | Case impresso v2 (Ø85, anel de 72 mm, 12 bobinas): STL, 3MF e configurações |

## Placa e pinos

Placa: Waveshare **ESP32-S3-Touch-AMOLED-1.75C**. Os pinos foram conferidos no esquemático oficial da Waveshare.
Os GPIOs livres ficam só em ilhas de teste no verso (TP), sem barra de pinos.

| GPIO | Ilha | Uso |
|---|---|---|
| 17 | TP13 | Dado do anel, passando por R3 330 Ω |
| 18 | TP14 | Liga e desliga o anel: R4 → Q2 → Q1 |
| 39 / 40 | TP15 / TP16 | UART do 4G (Etapa 2). Já ficam soldados e isolados |
| 41 / 42 | TP9 / TP10 | Reserva |
| VBUS / GND | TP2 / TP17 | Entrada do pogo da base, passando pelo diodo D1 |
| GND | TP21 | GND da plaquinha |

**O anel fica desligado no boot e no reset.** Pelo datasheet do ESP32-S3 (tabela 2-1), o GPIO18 fica sem pull no reset. A tabela 2-2 mostra que ele dá um pulso alto de ~60 µs quando o chip liga.
Por isso o circuito tem três proteções:
- R2 (100 kΩ) segura o gate do Q2 no GND;
- R4 (10 kΩ) com C2 (100 nF) formam um filtro de ~1 ms que engole esse pulso;
- R1 (10 kΩ) mantém o Q1 desligado.

**Limite de corrente em hardware:** o F1 (PTC de 0,25–0,35 A) fica em série no BAT+ da plaquinha. Se um bug de firmware acender o anel inteiro em branco cheio (~1,4 A), ele corta antes que o núcleo esquente no peito. No uso normal o anel puxa ~120 mA, bem abaixo do disparo. Com o plano B (WS2812B), mantenha o brilho baixo, senão o PTC desarma.

## Lista de compras (Etapa 1)

"Comprar" já inclui as reservas das peças pequenas. Se só achar em pacote de 10 ou 20, compre o pacote mínimo.

| Usa | Comprar | Item | Especificação |
|---|---|---|---|
| 1 | 1 | Placa | ESP32-S3-Touch-AMOLED-1.75C. Pode ser **sem bateria**: a do kit não serve no case v2 |
| 1 | 1 | Bateria | LiPo **803450, 1500 mAh, 3,7 V, com proteção (PCM)**, ~8×34×50 mm, ~28 g, cabo de **pelo menos 100 mm** (se vier curto, emenda com 28 AWG). Conector **MX1.25 de 2 pinos (passo 1,25 mm), com a polaridade igual à da placa**. **Compre só depois de conferir a polaridade na placa real:** com a placa em mãos, veja o + e o − marcados ao lado do conector da bateria (ou meça a bateria do kit, se vier) e escolha um anúncio que mostre a mesma ordem dos fios. Muitas vêm com a ordem trocada; nesse caso dá para inverter os pinos no conector, mas é melhor já comprar certa. Confira de novo com multímetro antes da primeira ligação. Não aceite 2000 mAh (estoura o peso) nem célula sem proteção |
| 1 | 1 | Anel de LED | SK6812 **RGBW 6000K**, 24 LEDs, **72 mm externo / 54 mm interno**, 5 V, opção "5V 6000K RGBCW 72MM" [deste anúncio](https://pt.aliexpress.com/item/1005012383207323.html) (plano B abaixo). **Meça o diâmetro interno e a espessura da placa do anel antes de imprimir a frente** |
| 1 | 3 | Q1 | MOSFET P **AO3401A**, SOT-23 |
| 1 | 3 | Q2 | MOSFET N **AO3400A**, SOT-23 |
| 2 | 4 | R1, R4 | Resistor **10 kΩ** 1/4 W, filme metálico |
| 1 | 3 | R2 | Resistor **100 kΩ** 1/4 W |
| 1 | 3 | R3 | Resistor **330 Ω** 1/4 W |
| 1 | 2 | C1 | Capacitor eletrolítico **100 µF 10 V** (16 V serve), radial, o menor possível |
| 1 | 3 | C2 | Capacitor cerâmico **100 nF (104) 50 V** |
| 1 | 3 | D1 | Diodo Schottky **1N5819** (1 A / 40 V) |
| 1 | 3 | F1 | Fusível rearmável **PTC (polyfuse) SMD 1206 ou 1210, 0,25–0,35 A de retenção, ≤ 1,5 Ω, ≥ 6 V** (ex.: família MF-MSMF025/035). Vai em série no BAT+ da plaquinha |
| 1 | 1 | Placa perfurada | Ilhada, um pedaço de ~2×3 cm |
| 2 | 3 | Adaptador | SOT-23 → DIP (opcional) |
| 1 | 1 kit | Fio | Silicone **28 AWG**, 6 cores (vermelho, preto, branco, amarelo, azul, verde), ≥ 1 m de cada |
| 1 | 1 kit | Termorretrátil | Sortido, 1,5–5 mm |
| 1 | 1 rolo | Fita | Kapton, 10 mm (verso do anel, embaixo da plaquinha) |
| 1 | 1 pedaço | Espuma | Fita dupla face de espuma **1 mm**, ~30×45 mm (cola a bateria na tampa e dá folga para inchar) |
| 1 | 1 par | Pogo magnético | 2 pinos, macho + fêmea, ≥ 2 A |
| 1 | 1 | Módulo USB-C fêmea | Só alimentação, com resistores de 5,1 kΩ no CC |
| 1 | 1 | Carregador | 5 V 2 A + cabo (se não tiver) |
| 12 | 14 | Ímãs | Neodímio **N52, 10×2 mm** (disco, niquelado): 6 na tampa, 6 na placa de peito |
| 2 | 1 folha | Silicone antiderrapante | Folha de silicone adesiva **~0,6 mm** (no máximo 0,8), para os dois anéis das faces que encostam na camiseta. Mais grosso afasta os ímãs |
| 1 | 1 rolo | Fio prateado | Cobre prateado (ou arame de bijuteria prateado) **0,3 mm**, 3 m (usa ~2,3 m), para as 12 bobinas decorativas |
| 1 | 1 | Filamento | PLA **silk prateado** (aro intermediário, bobinas e sextavados), PETG preto (aro frontal, tampa, placa de peito, base) e PETG natural (difusor e halo) |
| 3 | 6 | Parafusos | **M2×4, cabeça abaulada ISO 7380 (cabeça de no máximo Ø3,5 mm), autoatarraxante para plástico**, inox. Fecham a tampa pela lateral |
| 1 | 1 | Abraçadeira | Abraçadeira de nylon fina (2,5 mm), para o alívio de tensão do cabo da bateria |

### Plano B do anel

1. **Comprar o SK6812 RGBW de 72 mm no AliExpress, no mesmo pedido da placa.** A placa já vem de lá, então o prazo não muda.
2. **WS2812B RGB, 24 LEDs, mesmas medidas de 72/54 mm** (o que você já cotou no Mercado Livre). A ligação e os pinos são os mesmos e o case não muda.
   No firmware é só comentar `#define ANEL_RGBW`. O que se perde:
   - o branco é feito de R+G+B, então fica azulado;
   - gasta ~3× mais corrente pelo mesmo brilho, e a autonomia no peito cai.
3. **Não aceitar:** anel de 96 mm ou maior, anel de 16 LEDs, anel de 12 V ou "RGB+W" de 4 fios sem chip (não é endereçável).

## Estado e próxima retomada

**Pausado em 24/12/2026 até as peças chegarem (~12/01/2027).** Prontos: ligação, lista de compras, case v2 aprovado ([case/](case/README.md)), arquitetura do firmware com a ordem de STT revista em 24/12, F3–F4 do firmware com testes no PC, e o backend do reator em produção (0.4.22).

### Quando as peças chegarem: medir e pesar

Use paquímetro e uma balança de cozinha de 0,1 g. Mande os números antes de imprimir as peças que esperam medida.

| Peça | Medir | Pesar | Para quê |
|---|---|---|---|
| Anel de LED | Ø externo, Ø interno, espessura da placa, posição das ilhas | sim | Frente, difusor e tampa (modelo usa 72 / 54 / 1,6 mm) |
| Placa 1.75C | Ø do vidro e da placa, altura total, **+ e − do conector da bateria** | sim (sem bateria) | Conferir o modelo e **escolher a bateria certa** |
| Bateria (depois de comprar) | Comprimento, largura, espessura, comprimento do cabo, ordem dos fios | sim | Tampa (até 34×50×8 mm) e peso (estimado 28 g) |
| Plaquinha soldada | Comprimento, largura, altura com os componentes | — | Tampa (até 16×26×8 mm) |
| Pogo magnético | Tamanho de cada metade, curso das molas | — | Tampa e base (12×6×4 mm) |
| Módulo USB-C | Tamanho da placa | — | Base (14×12 mm) |
| Ímãs N52 | Ø e espessura de 2 ou 3 | 1 ímã | Furos (10×2 mm) e peso (1,17 g) |
| Silicone | Espessura | — | No máximo 0,8 mm |

Depois de imprimir em PLA: pesar o núcleo montado e a placa de peito com os ímãs (meta de ~110 g no peito) e fazer o teste de encaixe do [case/README.md](case/README.md).

### Ainda em aberto
- APK de teste do STT no celular (pt-BR offline e áudio por fluxo com o app fechado), antes de implementar a ponte do celular.
- Chaves da Groq (com ZDR) e da Cloudflare, e as gravações do `reator:stt`: o passo a passo vem quando for a hora de testar.
- Item 5 do pedido original: plano v1 (Wi-Fi) → v2 (4G) e o prompt para escrever o firmware.
