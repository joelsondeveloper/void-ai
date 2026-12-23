# Reator VOID: hardware v1 (só Wi-Fi)

Este é o dispositivo físico do VOID: um núcleo redondo que vai no peito (preso por ímã) ou na base de mesa (carregando por pogo).
Ele conversa com o backend que já existe. Esta pasta guarda só o hardware: ligação, peças, case e testes.

| Arquivo | O que é |
|---|---|
| [folha-tecnico.html](folha-tecnico.html) | Folha de 1 página para a loja de conserto de celular: as ilhas, os fios, a plaquinha e a base |
| [teste-anel/teste-anel.ino](teste-anel/teste-anel.ino) | Firmware de teste depois da solda: anel, MOSFET, bateria e carregamento |
| [case/](case/README.md) | Case impresso (núcleo, placa de peito, base): STL, 3MF e configurações |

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
| 1 | 1 | Placa | ESP32-S3-Touch-AMOLED-1.75C **com bateria** (SKU 33691) |
| 1 | 1 | Anel de LED | SK6812 **RGBW**, 24 LEDs, ~66 mm externo / ~52 mm interno, 5 V, branco frio (plano B abaixo) |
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
| 1 | 1 pedaço | Espuma | EVA ou fita dupla face de espuma, **2 mm**, ~20×30 mm (entre a placa e a bateria) |
| 1 | 1 par | Pogo magnético | 2 pinos, macho + fêmea, ≥ 2 A |
| 1 | 1 | Módulo USB-C fêmea | Só alimentação, com resistores de 5,1 kΩ no CC |
| 1 | 1 | Carregador | 5 V 2 A + cabo (se não tiver) |
| 8 | 10 | Ímãs | Neodímio **N52, 10×2 mm** (disco, niquelado) |

### Plano B do anel

1. **Comprar o SK6812 RGBW de 66 mm no AliExpress, no mesmo pedido da placa.** A placa já vem de lá, então o prazo não muda.
2. **WS2812B RGB, 24 LEDs, mesmas medidas de 66/52 mm** (o que você já cotou no Mercado Livre). A ligação e os pinos são os mesmos e o case não muda.
   No firmware é só comentar `#define ANEL_RGBW`. O que se perde:
   - o branco é feito de R+G+B, então fica azulado;
   - gasta ~3× mais corrente pelo mesmo brilho, e a autonomia no peito cai.
3. **Não aceitar:** anel de 85 mm, anel de 16 LEDs, anel de 12 V ou "RGB+W" de 4 fios sem chip (não é endereçável).
