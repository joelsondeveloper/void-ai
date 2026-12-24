"""Monta void_wakeword_colab.ipynb com o treinar_void.py dentro, para o notebook não depender de nada do repositório.

Uso: python scripts/wakeword/montar_notebook.py   (o teste tests/voice-wake-notebook.test.ts confere que estão iguais)
"""
import json
import pathlib

AQUI = pathlib.Path(__file__).resolve().parent
SCRIPT = (AQUI / "treinar_void.py").read_text(encoding="utf-8")


def md(texto: str) -> dict:
    return {"cell_type": "markdown", "metadata": {}, "source": texto.strip("\n").splitlines(keepends=True)}


def code(texto: str) -> dict:
    return {"cell_type": "code", "metadata": {}, "execution_count": None, "outputs": [],
            "source": texto.strip("\n").splitlines(keepends=True)}


CELULAS = [
    md("""
# Wake word "void" do VOID: treino no Colab grátis

Treina o detector de "void" do navegador (Hey Buddy, Apache-2.0) **só com falas sintéticas**: nenhuma gravação sua
entra. As falas em português são de três vozes pt-BR do Piper (dados CC0), e as em inglês são da voz do próprio Hey
Buddy. Os ruídos, músicas e ecos de sala vêm de conjuntos com licença comercial.

**Passo a passo**
1. Menu **Ambiente de execução → Alterar o tipo de ambiente de execução → GPU T4** → Salvar.
2. Menu **Ambiente de execução → Executar tudo**. Quando pedir, autorize o Google Drive. As falas e o resultado ficam
   em `Meu Drive/void-wakeword/`, e é por isso que uma queda da sessão não perde tudo.
3. Espere. **Tempo estimado: 2 a 3 h** (instalar ~10 min, baixar ~35 GB de dados ~15 min, gerar falas e embeddings
   ~1 h, treinar ~1 h). Pode deixar a aba aberta e ir fazer outra coisa.
4. No fim, o navegador baixa `void.onnx` (~1 MB) e `relatorio.json`. Mande os dois para o Claude.

Se a sessão cair, abra de novo e **Executar tudo**: as falas pt-BR e os embeddings delas são reaproveitados do Drive.
O plano grátis do Colab pode limitar a GPU depois de algumas horas; se isso acontecer, tente de novo no dia seguinte.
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
!uv pip install -q --python /content/hb/bin/python "numpy<2" "heybuddy @ git+https://github.com/painebenjamin/hey-buddy@6e78d26205da8b4c7c5b05be91dde3304e12b837" "piper-phonemize-cross==1.2.1" "onnxruntime<1.21" "datasets<4" scipy
!/content/hb/bin/python -c "import heybuddy, piper_phonemize, torch; print('pronto, GPU:', torch.cuda.is_available())"
"""),
    code("%%writefile /content/treinar_void.py\n" + SCRIPT),
    code("""
# 4. Treina. Acompanhe as mensagens com horário; o relatório sai no fim.
!cd /content && /content/hb/bin/python treinar_void.py --saida "$SAIDA"
"""),
    code("""
# 5. Baixa o modelo e o relatório (também ficam no Drive, em Meu Drive/void-wakeword/).
from google.colab import files
files.download(f"{SAIDA}/void.onnx")
files.download(f"{SAIDA}/relatorio.json")
"""),
    md("""
## E o reator?

As falas pt-BR geradas aqui (`Meu Drive/void-wakeword/falas/`, WAV 16 kHz) servem também para o modelo do reator
(microWakeWord). O treino dele **fica separado**:
- ele usa outro formato de entrada (o micro_frontend do TensorFlow) e outra biblioteca (TensorFlow, não PyTorch);
- os negativos prontos do microWakeWord são **CC-BY-NC** (só uso não comercial);
- o plano do reator usa gravações da sua voz, que você não quer no Colab.

Veja `hardware/reator/wakeword/README.md`.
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
