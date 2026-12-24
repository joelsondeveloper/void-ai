# Modelo da conversa livre

Qual modelo pago conversa com você quando a mensagem não é um pedido. Medido em 24 de dezembro de 2026 com `npm run eval:conversation` (`scripts/eval-conversation.ts`). **O padrão ainda não mudou:** a escolha é do dono.

15 conversas (17 turnos: bate-papo, opinião, pedido com ação, técnico, emocional leve, honestidade) passam pelo runtime de produção, com a persona v3 e o modo conversa. Dois juízes de famílias que não concorrem (Grok 4.3 e DeepSeek V4 Pro) dão nota de 1 a 10 sem saber de quem é cada resposta.

## Resultado

Notas sobre as mesmas conversas e os mesmos juízes para os três modelos (13 avaliações: 11 do Grok e 2 do DeepSeek):

| Modelo | US$ por 1M (entrada / saída) | Nota | Naturalidade | Personalidade | Utilidade | Tamanho | Honestidade | Latência p50 / p90 | US$/turno |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Claude Haiku 5.5 | 0,10 / 0,50 | **8,48** | 8,5 | 8,3 | 8,1 | 7,9 | 9,5 | 6,0 s / 7,6 s | 0,00096 |
| Claude Sonnet 5.5 | 2,00 / 10,00 | **8,48** | 8,6 | 8,5 | 8,5 | 7,9 | 8,8 | 6,4 s / 8,7 s | 0,01685 |
| GPT-6 Luna (atual) | 0,10 / 0,50 | **8,17** | 8,2 | 7,6 | 7,2 | 8,1 | 9,7 | 5,2 s / 10,9 s | 0,00078 |

Os outros dois responderam menos conversas, então a nota não se compara direto com a tabela de cima:

| Modelo | US$ por 1M (entrada / saída) | Nota | Turnos | Latência p50 / p90 | US$/turno | Por que ficou de fora |
| --- | --- | --- | --- | --- | --- | --- |
| GLM 5.3 | 0,077 / 1,554 | 8,38 | 15 | 28,7 s / 40,9 s | 0,00218 | lento demais para conversar |
| Gemini 3.8 Flash | 0,825 / 4,125 | 7,92 | 5 | 10,3 s / 13,1 s | 0,00669 | mais lento, mais caro e com nota menor |

## Limites da medição

- Custou US$ 0,49 dos US$ 0,50 autorizados. O Sonnet consumiu quase metade, e por isso o Gemini respondeu só 5 conversas.
- O DeepSeek avaliou 3 conversas: nas outras a resposta veio vazia ou o teto já tinha acabado. A nota vem quase toda do Grok.
- Uma repetição por conversa. Diferenças de um ou dois décimos são ruído; a do Haiku para a Luna em personalidade (0,7) e utilidade (0,9) é a que pesa.
- O custo por turno inclui a criação do cache do prompt em sessões curtas. No Claude, numa conversa seguida, ele tende a cair.
