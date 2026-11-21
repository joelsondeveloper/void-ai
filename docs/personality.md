# Personalidade do VOID (0.2)

A personalidade vale para a conversa no modo ferramentas, com a persona `void-v3`, que é o padrão do servidor LIVE. Ela é montada em seis camadas, e só a primeira é texto livre para ajustar à mão.

| Camada | Onde | O que faz |
| --- | --- | --- |
| 1. Ficha | `src/conversation/personality.md` | identidade, como fala, humor, temas, traços, o que nunca faz, intensidade. Comentários HTML não vão para o modelo. |
| 2. Exemplos | `src/conversation/dialogExamples.ts` | 12 situações com 5 exemplos cada, escritos no nível 2. O código escolhe 2 ou 3 por turno, pela situação da mensagem, e os injeta depois do histórico como "estilo, não texto". |
| 3. Lembrete | `reminderLine` em `src/conversation/styleGuard.ts` | uma linha específica no fim do prompt. A partir do turno 6, ou quando uma trava agiu no turno anterior, ela nomeia o desvio. |
| 4. Travas | `guardStyle` em `src/conversation/styleGuard.ts` | sem modelo: tira emoji, corta o nome repetido (no máximo uma vez por conversa), limita o tamanho (110 palavras no texto, 45 na voz), acalma exclamações. Também detecta cópia de exemplo e abertura ou fecho repetidos. |
| 5. Voz | `docs/voice.md` | sugestão de voz e de `voice_settings` da ElevenLabs para o personagem. A escolha da voz é do usuário. |
| 6. Eval | `npm run eval:personality` (`scripts/eval-personality.ts`) | conversa longa (20 turnos) e 11 cenários, com regras automáticas e um juiz free nos turnos 1, 10 e 20. |

O tom de cada resposta (neutro, calmo, animado, sério) vem num marcador que o modelo escreve junto com a resposta, `[tom:…]`. O servidor o remove antes de mostrar, gravar e falar (`src/conversation/tone.ts`) e o manda ao cliente com o turno.

## Configuração

- `VOID_PERSONA=void-v3` é o padrão no modo ferramentas. Com `void-v2`, `void-v1` ou `off`, as camadas 2 a 4 ficam desligadas.
- `VOID_PERSONA_INTENSITY`:
  - `1`: sóbrio;
  - `2`: perceptível, o padrão;
  - `3`: teatral.
  
  Em qualquer nível, a pergunta prática recebe resposta seca e o tema delicado fica no modo humano.

## Medições da 0.2 (GPT-6 Luna, 21/11/2026)

- Tokens extras por turno (exemplos e lembrete): de 110 a 165, medidos no próprio modelo.
- Tokens de entrada da conversa: cerca de 4,9 mil no turno 1, 5,4 mil no turno 10 e 5,4 mil por chamada no turno 20. O histórico continua limitado.
- Juiz free: notas 5, 5 e 5 nos turnos 1, 10 e 20, com o rubrico que conta o recuo em tema delicado como acerto. Nenhuma regra quebrada.

## Próximos passos

- Testar modelos mais sofisticados para a personalidade, com avaliação às cegas e roteamento híbrido: Luna nos turnos práticos e um modelo de personagem em opinião, conselho e conversa.
- Separar mais os níveis 1, 2 e 3, com exemplos próprios para o 1 e o 3.
- Deixar o ego ferido mais firme diante de comparação com outro assistente.
- Usar um juiz pago no eval de personalidade: o juiz free bate no limite diário de requisições.
