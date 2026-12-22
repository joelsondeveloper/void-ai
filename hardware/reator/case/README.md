# Case do reator v1: arquivos de impressão

Modelo editável e passo a passo de montagem: [3D Builds](https://claude.ai/artifact/76YpQetub8afCQCCkLgfCo), abas Build it e Try it.

| Arquivo | Peça | Material |
|---|---|---|
| `reator-void.3mf` | Todas as peças, já com as configurações por peça | — |
| `nucleo.frente.stl` | Frente do núcleo: 24 janelas e a seta do LED 0 às 12 h | PETG preto |
| `nucleo.traseira.stl` | Tampa traseira: 4 ímãs, pogo, grade do alto-falante e "VOID" gravado | PETG preto |
| `nucleo.difusor.stl` | Difusor dos segmentos | PETG translúcido/natural |
| `placa_peito.stl` | Placa interna do peito: 4 ímãs e seta para cima | PETG preto |
| `base.stl` | Base de mesa a 60°: berço do pogo e espaço para o módulo USB-C | PETG preto |

## Configurações (FDM genérico, bico 0,4 mm, mesa de 180 mm ou mais)

| Peças | Camada | Paredes | Preenchimento | Bico / mesa | Observações |
|---|---|---|---|---|---|
| Frente, tampa, placa de peito | 0,2 mm | 4 | 100% | 235–245 °C / 75–80 °C, ventoinha 30–50% | Sem suporte. A frente vai com a face da tela na mesa, a tampa com o fundo na mesa e a placa com o lado da camisa na mesa |
| Difusor | 0,16 mm | 2 | 100% | 230–240 °C / 75 °C, ventoinha 20–30% | Encaixes para cima, 40 mm/s. Natural sem pigmento espalha a luz melhor que o transparente |
| Base | 0,2 mm | 3 | 20% giroide | 235–245 °C / 75–80 °C | Imprimir com o pé na mesa. A aba em arco sai sem suporte |

O 3MF já carrega as paredes, o preenchimento e a camada de cada peça. No Bambu Studio e no OrcaSlicer, confira em Process > Objects.
O STL não traz configuração: use a tabela acima.
PETG gruda demais em PEI liso, então use cola bastão ou spray na mesa.

## Antes de imprimir a tampa e a base

As medidas de quatro peças ainda são palpites. Meça as peças reais e compare com o máximo que o case aceita:

| Peça | Máximo |
|---|---|
| Bateria | 28 × 19 × 5 mm |
| Plaquinha do MOSFET | 25 × 16 × 6 mm |
| Pogo | 12 × 6 mm |
| Módulo USB-C | 14 × 12 mm |

Se alguma passar disso, peça o ajuste antes de imprimir.
A frente e o difusor podem ser impressos já.
