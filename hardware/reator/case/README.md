# Case do reator v1: arquivos de impressão

Modelo editável e passo a passo de montagem: [3D Builds](https://claude.ai/artifact/76YpQetub8afCQCCkLgfCo), abas Build it e Try it.

## O que imprimir já e o que espera

| Arquivo | Peça | Situação |
|---|---|---|
| `placa_peito.stl` | Placa interna do peito: 4 ímãs embutidos e seta para cima | **Já**. Pausa na camada de 3,0 mm |
| `nucleo.frente.stl` | Frente: 24 janelas, seta do LED 0 às 12 h e 2 furos de microfone na lateral | **Já** |
| `nucleo.difusor.stl` | Difusor dos segmentos | **Já** |
| `nucleo.traseira.stl` | Tampa traseira: 4 ímãs embutidos, pogo, canaleta do colar, grade do alto-falante e "VOID" | **Espera**: bateria, plaquinha e pogo reais. Pausa na camada de 3,0 mm |
| `base.stl` | Base de mesa a 60°: pogo com colar de proteção e espaço para o módulo USB-C | **Espera**: pogo e módulo USB-C reais |
| `reator-void.3mf` | Todas as peças, já com as configurações por peça | — |

A frente e o difusor dependem só da placa (medida no arquivo 3D oficial da Waveshare) e do anel.
Quando o anel chegar, confira duas coisas:
- o diâmetro externo é **no máximo 66,5 mm**;
- os LEDs ficam num círculo de **~59 mm**, alinhados com as janelas.

Medidas máximas que a tampa e a base aceitam hoje:

| Peça | Máximo |
|---|---|
| Bateria (vai em pé, no centro) | 28 × 19 × 5 mm |
| Plaquinha do MOSFET | 25 × 16 × 6 mm |
| Pogo | 12 × 6 × 4 mm |
| Módulo USB-C | 14 × 12 mm |

Se alguma peça real passar disso, peça o ajuste antes de imprimir.

## Etapa 1: teste em PLA (antes do PETG)

Imprima **tudo em PLA** comum: camada 0,2 mm, 2 paredes, 15% de preenchimento, sem pausa e sem ímãs.
O objetivo é conferir o encaixe, não a resistência.

1. A placa entra na frente, com a tela assentada no poço e sem forçar.
2. O anel e o difusor entram por trás. As janelas ficam alinhadas com os LEDs, e as ilhas de solda do anel ficam **às 6 horas**.
3. A bateria, a plaquinha e os fios cabem com a tampa fechada. A bateria precisa ficar com folga atrás, porque ela tem que ter espaço para inchar.
4. Os 3 parafusos M2×5 laterais apertam sem rachar.
5. O núcleo assenta na base a 60°. O colar do pogo entra na canaleta da tampa e as molas ficam **abaixo da borda do colar**.
6. **Escuta:** com o firmware de teste de áudio, grave falando de frente e de lado e compare com a placa fora do case. Os microfones ouvem por 2 furos de Ø1,6 na lateral da frente, como no case original. Se o som sair abafado, me avise antes do PETG.

Se tudo encaixar, passe para o PETG. O PLA não serve pro uso no peito: amolece com calor e é mais frágil.

## Etapa 2: versão final em PETG

| Peças | Camada | Paredes | Preenchimento | Bico / mesa | Observações |
|---|---|---|---|---|---|
| Frente, tampa, placa de peito | 0,2 mm | 4 | 100% | 235–245 °C / 75–80 °C, ventoinha 30–50% | Sem suporte. A frente vai com a face da tela na mesa, a tampa com o fundo na mesa e a placa com o lado da camisa na mesa |
| Difusor | 0,16 mm | 2 | 100% | 230–240 °C / 75 °C, ventoinha 20–30% | Encaixes para cima, 40 mm/s. Natural sem pigmento espalha a luz melhor que o transparente |
| Base | 0,2 mm | 3 | 20% giroide | 235–245 °C / 75–80 °C | Imprimir com o pé na mesa. A aba em arco sai sem suporte |

### Ímãs embutidos (pausa na impressão)
Os ímãs são **N52, disco 10×2 mm** (niquelados). A placa de peito tem 3,6 mm de espessura e só 0,6 mm de plástico do lado da camisa. É essa parede fina que mantém a força dos antigos N35 10×3: pela conta, 94–98% (uns 18 N com camisa de 1,5 mm), nada medido. Ímã vendido como N52 às vezes é mais fraco, então teste com uma camiseta antes de usar.

1. Empilhe os 8 ímãs e faça um ponto de caneta na face de cima de cada um. Isso marca o mesmo polo em todos.
2. No fatiador, ponha uma pausa (Bambu/Orca: "Add pause" na camada; Prusa: "Pause print"):
   - **Tampa traseira:** na camada de **3,0 mm**. Ímãs com o **ponto para baixo**.
   - **Placa de peito:** na camada de **3,0 mm**. Ímãs com o **ponto para cima**. Nas duas peças o furo vai de 0,6 a 2,8 mm de altura.
3. Na pausa, encaixe os 4 ímãs nos furos (pode usar uma gota de cola) e retome. A impressora fecha os furos por cima e os ímãs ficam presos dentro do plástico.
4. Antes de continuar, confira se a tampa e a placa se atraem. Se elas se repelirem, algum ímã está invertido.

O 3MF já carrega as paredes, o preenchimento e a camada de cada peça. No Bambu Studio e no OrcaSlicer, confira em Process > Objects.
A pausa não vem no arquivo: ponha à mão.
PETG gruda demais em PEI liso, então use cola bastão ou spray na mesa.

## Cuidados
- Ímãs de neodímio: longe de quem usa marca-passo e longe de crianças (engolir dois é grave). Os 2 ímãs de reserva também ficam guardados longe delas.
- A bateria de lítio vai no corpo. O case foi pensado para protegê-la e deixar folga para ela inchar, mas isso não a torna segura. Se ela inchar, esquentar ou cheirar estranho, pare de usar.
- Peça para alguém com experiência revisar o projeto antes do uso no peito.
