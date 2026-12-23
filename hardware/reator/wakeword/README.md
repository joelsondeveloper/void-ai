# Wake word "void" (etapa F3)

O detector roda **no próprio reator** (microWakeWord, TFLite Micro). Enquanto ele não dispara, nenhum áudio sai do aparelho. Na v1 ele é **a única proteção contra outras vozes**, porque o reator não tem verificação de dono (ARQUITETURA.md, seção 4). Por isso o treino usa a sua voz.

Nada disto roda sem você: as gravações são suas, e o treino precisa de GPU (Colab grátis ou o seu PC com WSL). **Gravações da sua voz nunca entram no repositório.** Elas ficam em `~/.void/wakeword/`.

## 1. Gravar (uns 30 min, no PC)

```powershell
pip install sounddevice numpy
python hardware/reator/wakeword/gravar.py positivos --quantas 150
python hardware/reator/wakeword/gravar.py negativos --quantas 100
python hardware/reator/wakeword/gravar.py teste --quantas 40
```

- **positivos:** diga só "void" a cada bipe, cada vez de um jeito: normal, baixo, rápido, cansado, perto, a 1 m e a 2 m, com o ventilador ligado. São clipes de 1,5 s em WAV 16 kHz mono.
- **negativos:** o script mostra frases parecidas para você ler ([negativos.txt](negativos.txt): "vou", "voz", "boi", "o vídeo", "avoid"…), mais fala solta.
- **teste:** um conjunto à parte, que **não** entra no treino. Serve só para medir o acerto.
- Grave com o microfone mais parecido possível com o do reator. Quando a placa chegar, refaça uns 50 positivos pelos microfones dela (etapa F9).

## 2. Treinar (Colab ou WSL com GPU, 1–3 h)

1. Abra o notebook de treino do [microWakeWord](https://github.com/kahrendt/microWakeWord) (`notebooks/basic_training_notebook.ipynb`).
   - Se ele estiver quebrado (dependências velhas), use um dos notebooks da comunidade que embrulham o mesmo processo.
   - Antes de copiar qualquer código, confira a licença: o microWakeWord é Apache 2.0.
2. Em `target_word`, ponha `void`.
   - O notebook gera milhares de amostras sintéticas com o Piper. A maioria das vozes dele é em inglês, que pronuncia "vóid" parecido com o português.
   - Se a versão do notebook aceitar, acrescente vozes pt_BR do Piper.
3. **Junte as suas gravações:** os `positivos` entram como amostras positivas, com peso maior que as sintéticas, e os `negativos` como negativas difíceis (hard negatives).
4. Mantenha os negativos e ruídos padrão do notebook: fala geral, música e respostas de impulso de sala.
5. Saída: `void.tflite` mais um manifesto JSON (`probability_cutoff`, `sliding_window_size`). Os dois vão para a partição `model` do reator.

## 3. Medir antes da placa

Rode o modelo no PC sobre:
- o seu conjunto `teste`: taxa de acerto;
- horas de áudio comum em português, como TV, podcast e conversa: falsos disparos por hora.

Escolha o `probability_cutoff` a partir dessas duas medidas.

**Metas (não há números publicados para o ESP32-S3, então quem decide são as suas medições):**
- **≥ 95 %** de acerto falando de 1 a 2 m;
- **≤ 1 falso disparo a cada 2 h** com a TV ligada.

**Se não bater:**
1. Mais gravações suas, positivas e negativas difíceis.
2. Trocar para "ei void". Duas sílabas erram bem menos.
3. A confirmação pelo texto continua valendo: o turno é descartado se a transcrição não trouxer "void".

## Limites conhecidos

- "void" tem uma sílaba só, o pior caso para wake word.
- A detecção cai a 2 m ou mais e com o VOID falando. O eco é cancelado antes, pelo AFE (seção 5).
- Replay de um áudio seu passa. O wake word decide se o VOID presta atenção, nunca se uma ação perigosa acontece. As ações de risco continuam pedindo confirmação.
