# Fase 4 · Voz do dono: consentimento e cadastro

Do plano de voz ([docs/research/voice-owner.md](research/voice-owner.md), Fase 4). O texto e o plano ("primeiro observar,
depois filtrar") foram aprovados em 22/12/2026, com dois ajustes nas frases: uma dita mais baixinho e comandos reais do
dono. Construído na 0.4.23, atrás da flag `vozDoDono`, desligada por padrão.

## Tela de consentimento

Aparece uma vez, quando a flag **Voz do dono** é ligada no `?debug=voz` (ou em Configurações › Voz). Nada é baixado
nem gravado antes de "Concordo".

> **Reconhecer a sua voz**
>
> O VOID pode aprender como a sua voz soa para ignorar as outras: a TV, outras pessoas na sala, o próprio VOID.
>
> - **O que fica guardado:** uma impressão da sua voz, 192 números calculados a partir de 8 frases que você vai ler.
>   Não é uma gravação: a partir dela não dá para ouvir nem refazer a sua voz.
> - **Onde:** só neste navegador, neste aparelho. Não vai para o servidor do VOID, para o banco de dados nem para
>   nenhum serviço. Em outro aparelho, você cadastra de novo.
> - **O áudio do cadastro** serve só para calcular a impressão e é descartado na hora.
> - **Para quê:** só para o VOID decidir se presta atenção numa frase. **Não é senha nem autenticação.** Uma gravação
>   da sua voz ou uma voz clonada pode passar, por isso ações sensíveis continuam pedindo confirmação na tela.
> - **Outras vozes** são comparadas com a sua e esquecidas na hora; nada delas é guardado.
> - **Você manda:** dá para desligar o filtro ou apagar tudo quando quiser, em Configurações › Voz › **Apagar minha voz**.
>
> O modelo de reconhecimento (28 MB) é baixado deste site uma vez e fica no navegador.
>
> [ **Concordo e quero cadastrar** ]  [ Agora não ]

## Cadastro guiado (~1 minuto)

Uma frase por vez na tela, com um medidor de nível. A gravação termina sozinha 1 s depois da fala. Cada frase precisa
de ao menos ~1 s de fala, nível bom (menor na frase baixinha) e nenhum estouro. Se faltar algo, o VOID diz o motivo e
pede para gravar de novo.

**Perto do microfone, no tom de sempre:**

1. "Void, abre o YouTube no celular."
2. "Toca Djavan no Spotify."
3. "Abre o calendário e me mostra o que eu tenho na semana que vem."
4. "É… tipo… me lembra de comprar pão e leite quando eu sair."
5. "Void, como vai ficar o tempo amanhã de manhã?"

**Agora mais baixinho, como se fosse tarde da noite:**

6. "Void, quero ver o uso de hoje."

**Agora de onde você costuma falar com o VOID (uns 2 m):**

7. "Void, que horas são?"
8. "Fecha tudo e volta para a tela inicial."

No fim, o VOID confere se as 8 frases combinam entre si. Uma frase que destoa (outra pessoa falou, muito ruído) é
pedida de novo. Depois mostra **"Pronto: sua voz está cadastrada"**.

## O que fica guardado e como apagar

- IndexedDB deste site (`void-voice-owner`): a média das 8 impressões, as 8 impressões, o nome do modelo e a data.
  Nenhum áudio, nenhum texto. Tudo cifrado com AES-GCM, numa chave do WebCrypto que não pode ser exportada.
  Isso impede que os números sejam lidos fora do VOID, mas não protege contra quem já controla este navegador.
- **Apagar minha voz** (Configurações › Voz e no `?debug=voz`): pede confirmação, apaga o banco e a chave, desliga a
  flag e mostra "Sua voz foi apagada deste aparelho". Se o modelo trocar de versão, a impressão antiga é apagada e o
  VOID pede um novo cadastro.

## Como entra em uso (proposta)

- **Primeiro, só observar.** A flag liga a medição: cada frase acordada recebe uma nota (0 a 1) no `?debug=voz`
  (`dono.nota`) e nada é bloqueado. Com o seu "Copiar tudo" eu escolho o limiar que quase nunca ignora você.
- **Depois, filtrar** (um segundo interruptor, desligado por padrão). Uma frase abaixo do limiar é ignorada em
  silêncio, com `dono.ignorado` no painel. Dormindo, o "void" só acorda se a voz for a sua. Depois de uma frase
  aceita com folga, o limiar fica um pouco mais brando por 5 minutos (confiança de sessão). Haverá um controle de
  sensibilidade.
- **Android:** no modo turno o VOID não recebe o áudio (o reconhecedor do Android abre o microfone sozinho). Lá a
  opção aparece como "indisponível neste aparelho".

## Números até agora

Medido com o código do VOID e o CAM++ escolhido (zh/en "advanced", Apache-2.0), em 20 falantes do Multilingual
LibriSpeech em português (CC-BY-4.0, usado só para medir, fora do Git). Cada falante tem 6 frases de 5 s de cadastro e
10 frases de teste cortadas em 1 a 3 s:

| Fala | Erro igual (EER) | Limiar para ignorar o dono só 2% das vezes | Outras vozes aceitas nesse limiar |
|---|---|---|---|
| 1 s | 1,0% | 0,37 | 0,7% |
| 1,5 s | 1,0% | 0,47 | 0,1% |
| 2 s | 0,5% | 0,54 | 0,0% |
| 3 s | 0,0% | 0,59 | 0,0% |

Os outros dois CAM++ testados ficaram piores em fala curta: o VoxCeleb do 3D-Speaker deu 4,0% em 1 s e o do
WeSpeaker, 2,9%. A versão int8 (8,6 MB) foi descartada: na CPU ficou muito mais lenta que a fp32.

**Cuidados:** são audiolivros, gravações limpas, quase sempre do mesmo capítulo. Microfone de PC, sala, TV e voz
cansada vão piorar esses números. É por isso que a Fase 4 começa só observando. Velocidade: ~550 ms por frase de
1–2 s no Node, com uma thread e a máquina carregada. Vai rodar num worker, em paralelo com o reconhecimento.
