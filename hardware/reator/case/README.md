# Case do reator v2: arquivos de impressão

Modelo editável e passo a passo de montagem: [3D Builds](https://claude.ai/artifact/76YpQetub8afCQCCkLgfCo), abas Build it e Try it (versão 1798120647-045f). A v1 (Ø71, anel de 66 mm) continua no histórico do modelo (versão 1797990608-7c91) e no histórico do git.

![Frente acesa](../imagens/v2-frente-acesa.png)

**Medidas:** Ø85 mm, ~23 mm de profundidade (24,2 mm com os sextavados). Peso estimado no peito: **~112 g** com fios, fitas e silicone. Bateria, placa e anel são palpites: pese as peças reais.

Do centro para fora: tela, aro prateado, halo translúcido, difusor com 12 bobinas de fio prateado sobre o anel de LED (cada vão de luz mostra 2 LEDs), aro preto com 12 sextavados decorativos.

## Pré-requisito antes de imprimir a frente

O anúncio do anel diz 72 mm por fora e 54 mm por dentro, mas não diz a espessura da placa. **Quando o anel chegar, meça com paquímetro o diâmetro interno, o externo e a espessura da placa.** O modelo usa `ring_od 72`, `ring_id 54` e `pcb_t 1,6`. Se der diferente, peça o ajuste antes de imprimir a frente, o difusor e a tampa.

| Arquivo | Peça | Material | Situação |
|---|---|---|---|
| `placa_peito.stl` | Placa interna do peito: 6 ímãs embutidos e rebaixo do silicone | PETG | **Já**. Pausa na camada de 3,0 mm |
| `bobinas.stl` | 12 carretéis numa peça só | PLA silk prateado | **Já** |
| `halo.stl` | Halo da borda interna do anel | PETG natural | **Já** |
| `parafusos_deco.stl` | Anel com os 12 sextavados (opcional) | PLA silk prateado | **Já** |
| `aro_prateado.stl` | Aro intermediário entre a tela e o anel | PLA silk prateado | **Já** |
| `aro_frontal.stl` | Aro preto da frente, seta do LED 0 e furos dos microfones | PETG preto | **Espera**: medida do anel |
| `difusor.stl` | Difusor com 12 apoios no anel | PETG natural | **Espera**: medida do anel |
| `tampa_traseira.stl` | Tampa: 6 ímãs, pogo, grade lateral do alto-falante, ponte do cabo da bateria | PETG preto | **Espera**: anel, bateria (até 34×50×8), plaquinha (até 16×26×8) e pogo (12×6×4). Pausa na camada de 3,0 mm |
| `base_mesa.stl` | Base de mesa a 60° | PETG | **Espera**: pogo e módulo USB-C (14×12) |
| `reator-plate-1-petg.3mf`, `-2-petg`, `-3-pla` | Mesas de impressão já com as configurações por peça, separadas por plástico | — | — |

**Por que o aro é impresso:** o case de alumínio original da 1.75C tem Ø55 e é um copo fechado que envolve a placa. Ele não passa pelo furo de 54 mm do anel e taparia as ilhas de solda. O aro é em PLA silk prateado. Se quiser metal, um torneiro faz um anel fino de alumínio com as medidas do `aro_prateado.stl`.

## Etapa 1: teste em PLA (antes do PETG)

Imprima **tudo em PLA** comum: camada 0,2 mm, 2 paredes, 15% de preenchimento, sem pausa e sem ímãs.

1. A placa entra na frente sem forçar e o aro prateado segura o vidro.
2. O anel e o difusor entram por trás. Cada vão entre bobinas mostra 2 LEDs e as ilhas de solda do anel ficam embaixo. O LED 0 fica no vão logo à direita da bobina das 12 h, onde está a seta gravada.
3. A bateria, colada na tampa, a plaquinha e os fios cabem com a tampa fechada, com ~1 mm de folga entre a bateria e a placa.
4. Abra a tampa: a bateria sai junto e libera o USB-C e o BOOT **sem puxar os fios da célula**.
5. Os 3 parafusos M2×4 de cabeça abaulada (ISO 7380) apertam sem rachar e a cabeça assenta no rebaixo do aro.
6. O núcleo assenta na base a 60° e o pogo encosta.
7. **Escuta e som:** grave falando de frente e de lado e compare com a placa fora do case. Toque uma resposta do VOID: o alto-falante agora sai pela grade lateral. Se o som ou a escuta saírem abafados, me avise antes do PETG.

## Etapa 2: versão final

| Peças | Camada | Paredes | Preenchimento | Observações |
|---|---|---|---|---|
| Aro frontal, tampa, placa de peito (PETG) | 0,2 mm | 4 | 100% | 235–245 °C / 75–80 °C. Sem suporte. Frente com a face na mesa, tampa com o fundo na mesa, placa com o lado da camisa na mesa |
| Difusor, halo (PETG natural) | 0,16 mm | 2 | 100% | 230–240 °C / 75 °C, 40 mm/s. Natural sem pigmento espalha a luz melhor |
| Aro prateado, bobinas, sextavados (PLA silk) | 0,12–0,16 mm | 2 | 100% | Peças pequenas e só decorativas; não vão encostar no corpo |
| Base (PETG) | 0,2 mm | 3 | 20% giroide | Pé na mesa |

O fundo da tampa tem 1,0 mm e as paredes laterais 1,2 mm para caber no peso. Ressaltos dos parafusos, casulos dos ímãs e encaixes continuam cheios. Nenhuma peça precisa de suporte.

**Paredes finas e bico 0,4:** todas as paredes têm pelo menos **0,8 mm** (duas linhas de um bico de 0,4), menos a **pele de 0,6 mm sobre os ímãs** do lado da camisa, na tampa e na placa de peito. Essa é proposital: mais plástico ali afasta os ímãs e enfraquece a fixação. Mesmo com 0,8 mm, o aro prateado, as bobinas e o anel dos sextavados são **frágeis**: tire da mesa com espátula, sem dobrar, e não aperte na montagem. Use bico 0,4 ou menor, nunca 0,6. O anel dos sextavados é colado no canal do aro com cola gel (não tem pinos).

### Ímãs embutidos (pausa na impressão)

12 ímãs **N52, disco 10×2 mm**: 6 na tampa, 6 na placa de peito, a r 36 mm. Força estimada ~27–40 N com camiseta, contra ~1,1 N de peso. Nada medido: teste com uma camiseta antes de usar.

1. Empilhe os ímãs e faça um ponto de caneta na face de cima de cada um.
2. No fatiador, pause na camada que começa em **2,8 mm** (a de 3,0 mm, com camada de 0,2) nas duas peças. O furo vai de 0,6 a 2,8 mm.
   - **Tampa** (fundo na mesa): ímãs com o **ponto para baixo**.
   - **Placa de peito** (lado da camisa na mesa): ímãs com o **ponto para cima**.
3. Encaixe os 6 ímãs (pode usar uma gota de cola) e retome.
4. Confira se a tampa e a placa se atraem. Se repelirem, algum ímã está invertido.

### Anéis de silicone

Corte dois anéis de Ø46/52 mm em silicone adesivo de **~0,6 mm** e cole no fundo da tampa (direto, sem rebaixo) e no rebaixo da placa de peito. Mais grosso afasta os ímãs e enfraquece a fixação. O silicone é o que impede o reator de escorregar na camiseta.

### Bobinas

12 pedaços de 20 cm de fio prateado de 0,3 mm, 15 voltas em cada carretel (~2,3 m no total; compre 3 m). Prenda as pontas por baixo com uma gota de cola.

### Cabo da bateria

A bateria é colada na tampa com espuma dupla face de 1 mm, que também dá folga para ela inchar. O cabo precisa de **pelo menos 100 mm** da célula ao conector: os 2 fios passam pela ponte impressa no fundo da tampa (trave com cola quente), fazem um laço em S na faixa livre ao lado da bateria e vão ao conector da placa. Se o cabo vier curto, emende com fio 28 AWG e termorretrátil. **Confira a polaridade do conector com multímetro antes de ligar.**

## Cuidados
- Ímãs de neodímio: longe de quem usa marca-passo e longe de crianças (engolir dois é grave).
- A bateria de lítio vai no corpo. O case deixa folga para ela inchar e alivia o cabo, mas isso não a torna segura. Se inchar, esquentar ou cheirar estranho, pare de usar.
- Peça para alguém com experiência revisar o projeto antes do uso no peito, principalmente a bateria e os ímãs.
