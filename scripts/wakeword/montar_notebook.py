"""Monta void_wakeword_colab.ipynb com o treinar_void.py e o treinar_micro.py dentro, para o notebook não depender de nada do repositório.

Uso: python scripts/wakeword/montar_notebook.py   (o teste tests/voice-wake-notebook.test.ts confere que estão iguais)
"""
import json
import pathlib

AQUI = pathlib.Path(__file__).resolve().parent
SCRIPT = (AQUI / "treinar_void.py").read_text(encoding="utf-8")
MICRO = (AQUI / "treinar_micro.py").read_text(encoding="utf-8")


def md(texto: str) -> dict:
    return {"cell_type": "markdown", "metadata": {}, "source": texto.strip("\n").splitlines(keepends=True)}


def code(texto: str) -> dict:
    return {"cell_type": "code", "metadata": {}, "execution_count": None, "outputs": [],
            "source": texto.strip("\n").splitlines(keepends=True)}


CELULAS = [
    md("""
# Wake word "void" do VOID: treino no Colab grátis

Treina **dois modelos** de uma vez, **só com falas sintéticas** (nenhuma gravação sua entra):
- `void.onnx`, para o navegador (Hey Buddy, Apache-2.0);
- `void.tflite`, para o celular e o reator (microWakeWord, Apache-2.0): int8, em fluxo, o mais econômico.

As falas em português são de três vozes pt-BR do Piper (dados CC0) e servem aos dois. Os ruídos, músicas e ecos de sala
são os mesmos nos dois.

**Passo a passo**
1. Menu **Ambiente de execução → Alterar o tipo de ambiente de execução → GPU T4** → Salvar.
2. Menu **Ambiente de execução → Executar tudo**. Quando pedir, autorize o Google Drive. As falas e os resultados ficam
   em `Meu Drive/void-wakeword/`.
3. Espere. **Estimativa, ainda não medida no Colab: 3 a 5 h** (navegador 2 a 3 h, celular e reator 1 a 2 h). Deixe a aba
   aberta.
4. No fim, o navegador baixa seis arquivos: `void.onnx`, `void.tflite`, `void.json`, `void-micro.zip` e os dois relatórios. Mande todos
   para o Claude.

**Se a sessão cair**, abra de novo e **Executar tudo**: o modelo que já terminou é pulado, e as falas pt-BR são
reaproveitadas do Drive. O plano grátis limita as horas de GPU por dia; se ele recusar a GPU, continue no dia seguinte.
"""),
    code("""
# 1. Confere a GPU e o espaço em disco (precisa de ~60 GB livres).
import shutil, subprocess
livre = shutil.disk_usage("/content").free / 1e9
print(f"Disco livre: {livre:.0f} GB")
try:
    print(subprocess.run(["nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader"], capture_output=True, text=True).stdout.strip())
except FileNotFoundError:
    raise SystemExit("Sem GPU: Ambiente de execução → Alterar o tipo de ambiente de execução → GPU T4")
assert livre > 55, "Pouco disco: use um ambiente com GPU T4 (ele tem mais disco) e reinicie."
"""),
    code("""
# 2. Liga o Google Drive (as falas e o resultado ficam em Meu Drive/void-wakeword/).
from google.colab import drive
drive.mount("/content/drive")
SAIDA = "/content/drive/MyDrive/void-wakeword"
"""),
    code("""
# 3. Instala o Hey Buddy num ambiente separado (Python 3.11 e numpy 1, que ele exige), sem mexer no Python do Colab.
!pip -q install uv
!uv venv -q -p 3.11 /content/hb
!uv pip install -q --python /content/hb/bin/python "numpy<2" "torch==2.5.1" "torchaudio==2.5.1" --index-url https://download.pytorch.org/whl/cu124 --extra-index-url https://pypi.org/simple --index-strategy unsafe-best-match
!uv pip install -q --python /content/hb/bin/python "numpy<2" "torch==2.5.1" "torchaudio==2.5.1" "pandas<2.3" "matplotlib<3.10" "datasets>=3.2,<4" "pyarrow<20" "onnxruntime<1.21" "piper-phonemize-cross==1.2.1" audiomentations torch_audiomentations torchmetrics speechbrain librosa soundfile av onnx pronouncing psutil requests safetensors tokenizers click tqdm scipy
!uv pip install -q --python /content/hb/bin/python --no-deps "heybuddy @ git+https://github.com/painebenjamin/hey-buddy@6e78d26205da8b4c7c5b05be91dde3304e12b837"
!/content/hb/bin/python -c "import heybuddy, piper_phonemize, torch; print('pronto, GPU:', torch.cuda.is_available())"
"""),
    code("%%writefile /content/treinar_void.py\n" + SCRIPT),
    code("""
# 4. Treina. Acompanhe as mensagens com horário; o relatório sai no fim.
!cd /content && /content/hb/bin/python treinar_void.py --saida "$SAIDA"
"""),
    code("""
# 5. Instala o microWakeWord em outro ambiente (ele exige TensorFlow e numpy 2).
!uv venv -q -p 3.11 /content/mww
!uv pip install -q --python /content/mww/bin/python "tensorflow[and-cuda]==2.19.1" "numpy>=2,<2.2" "datasets>=3.2,<4" "pyarrow<20" audiomentations mmap_ninja pymicro-features pyyaml webrtcvad-wheels ai-edge-litert soundfile librosa scipy "audio-metadata @ git+https://github.com/whatsnowplaying/audio-metadata@d4ebb238e6a401bb1a5aaaac60c9e2b3cb30929f"
!uv pip install -q --python /content/mww/bin/python --no-deps "microwakeword @ git+https://github.com/kahrendt/microWakeWord@4665173cd35f1cff9a61e06fc427f124766c488e"
!/content/mww/bin/python -c "import microwakeword.data, tensorflow as tf; print('pronto, GPU:', tf.config.list_physical_devices('GPU'))"
"""),
    code("%%writefile /content/treinar_micro.py\n" + MICRO),
    code("""
# 6. Treina o modelo do celular e do reator, com as mesmas falas. Os espectrogramas ficam no disco do Colab.
!cd /content && /content/mww/bin/python treinar_micro.py --saida "$SAIDA" --trabalho /content/micro
"""),
    code("""
# 7. Baixa os modelos e os relatórios (também ficam no Drive, em Meu Drive/void-wakeword/).
import os
from google.colab import files
for nome in ["void.onnx", "relatorio.json", "void.tflite", "void.json", "relatorio-micro.json", "void-micro.zip"]:
    if os.path.exists(f"{SAIDA}/{nome}"):
        files.download(f"{SAIDA}/{nome}")
    else:
        print("FALTOU", nome, "- veja o erro na célula do treino dele")
"""),
    md("""
## O que há em cada arquivo

- `void.onnx`: vai para `web/public/models/void-wakeword.onnx`.
- `void.tflite` e `void.json`: o modelo e o manifesto (formato do ESPHome, versão 2) para o Android e o reator. O
  `probability_cutoff` do manifesto sai da medição em `relatorio-micro.json`.
- `void-micro.zip`: o mesmo modelo com o contrato do front-end e WAVs sintéticos com a conta esperada em cada passo, para
  conferir o porte no Android e no firmware.
- Os dois relatórios medem falas **sintéticas** que ficaram fora do treino. Com a sua voz os números serão outros: o
  modelo do navegador entra só observando, e o do reator ainda precisa do teste com a placa.

Os negativos prontos do microWakeWord são CC-BY-NC (só uso não comercial) e não entram aqui.
"""),
]

NOTEBOOK = {
    "nbformat": 4, "nbformat_minor": 5,
    "metadata": {"accelerator": "GPU", "colab": {"provenance": [], "gpuType": "T4"},
                 "kernelspec": {"name": "python3", "display_name": "Python 3"}, "language_info": {"name": "python"}},
    "cells": CELULAS,
}

if __name__ == "__main__":
    destino = AQUI / "void_wakeword_colab.ipynb"
    destino.write_text(json.dumps(NOTEBOOK, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print("escrito:", destino)
