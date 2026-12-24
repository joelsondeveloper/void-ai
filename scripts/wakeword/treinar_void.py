"""Treina a wake word "void" do navegador (Hey Buddy) só com falas sintéticas.

Roda no Google Colab grátis (GPU T4) pelo notebook void_wakeword_colab.ipynb, ou em qualquer Linux com
`python treinar_void.py --saida PASTA`. Nenhum áudio de pessoa entra: as falas são do Piper.

Etapas (cada uma pula o que já existe na pasta de saída, então dá para retomar depois de uma queda):
  1. Falas pt-BR (uma vez só, ficam em PASTA/falas/): três vozes pt_BR do Piper (cadu, faber, jeff; dados CC0)
     dizem "void" do jeito brasileiro (positivas) e palavras parecidas, como "vou", "voz", "boi" e "evita"
     (negativas). O mesmo conjunto treina também o modelo do celular e do reator (treinar_micro.py).
  2. O Hey Buddy gera as falas em inglês ("void" e palavras parecidas) e usa o conjunto de negativos reduzido
     (training-medium, 21,7 GB).
  3. As falas pt-BR passam pelo mesmo aumento (ruído, música, eco de sala) e viram embeddings do Hey Buddy:
     as positivas reforçam o "void" brasileiro e as negativas entram como negativas difíceis.
  4. Treino, conversão para ONNX e medição em falas pt-BR que ficaram de fora (acerto e falsos disparos).

Saída: PASTA/void.onnx e PASTA/relatorio.json.
"""
from __future__ import annotations

import argparse
import json
import os
import random
import shutil
import sys
import time
import wave
from pathlib import Path

import numpy as np

TAXA = 16_000

# Vozes pt-BR do Piper com dados CC0 (MODEL_CARD de cada uma em rhasspy/piper-voices). A "edresson" ficou de fora:
# o cartão dela não diz a licença dos dados.
VOZES = ["cadu", "faber", "jeff"]
VOZES_URL = "https://huggingface.co/rhasspy/piper-voices/resolve/main/pt/pt_BR/{voz}/medium/pt_BR-{voz}-medium.onnx"

# "void" do jeito que se fala no Brasil. O espeak lê a grafia, então vão também as grafias aportuguesadas.
POSITIVAS = [
    "void", "Void!", "Void?", "vóide", "vóidi", "vóid", "void, void",
    "ei, void", "oi void", "ô void", "void, abre o YouTube", "void, toca Djavan", "void, que horas são",
]
# Sons parecidos (pedidos do dono e a lista do reator) e frases comuns de casa, sem "void".
NEGATIVAS = [
    "vou", "eu vou", "vou ali", "a voz", "a voz dele", "boi", "o boi", "vó", "vó, tudo bem?", "vôo", "voa",
    "vôlei", "o vídeo", "o vídeo travou", "evita", "evita isso", "evite", "vê se evita", "void-se", "voilà",
    "boy", "avoid", "você viu?", "volta aqui", "devolve", "devolve isso", "o vinho", "é a vez dele", "vai",
    "foi", "boa", "boia", "voltei", "a avó", "vozes", "voando", "bode", "noite", "foi isso", "oi", "ei",
    "abre o YouTube no celular", "toca Djavan no Spotify", "que horas são", "me lembra de comprar pão",
    "como vai ficar o tempo amanhã", "desliga a luz", "o jogo começou", "vamos jantar", "tá bom",
]

# Palavras parecidas em inglês, ditas pela voz do Hey Buddy (as dele já incluem as geradas automaticamente).
ADVERSARIAS_EN = ["avoid", "voice", "boy", "voyage", "voila", "devoid", "vote", "boyd", "floyd"]

# Fundos de aumento com licença comercial (os mesmos do Hey Buddy, em versões menores para caber no Colab grátis).
FUNDOS = [
    "benjamin-paine/freesound-laion-640k-commercial-16khz-tiny",  # 1,8 GB, CC0/CC-BY/CC-Sampling
    "benjamin-paine/free-music-archive-commercial-16khz-full",    # 10,5 GB, só licenças comerciais
]
ECOS = ["benjamin-paine/mit-impulse-response-survey-16khz"]        # respostas de impulso de salas, CC-BY


def log(texto: str) -> None:
    print(f"[{time.strftime('%H:%M:%S')}] {texto}", flush=True)


def salvar_wav(caminho: Path, audio: np.ndarray) -> None:
    with wave.open(str(caminho), "wb") as arquivo:
        arquivo.setnchannels(1)
        arquivo.setsampwidth(2)
        arquivo.setframerate(TAXA)
        arquivo.writeframes((np.clip(audio, -1, 1) * 32767).astype(np.int16).tobytes())


def ler_wav(caminho: Path) -> np.ndarray:
    with wave.open(str(caminho), "rb") as arquivo:
        dados = np.frombuffer(arquivo.readframes(arquivo.getnframes()), dtype=np.int16)
    return dados.astype(np.float32) / 32768


# ---------- 1. falas pt-BR com o Piper ----------

class VozPiper:
    """Uma voz Piper em ONNX, com fonemas do espeak (piper-phonemize). Sem o pacote piper-tts, que hoje é GPL."""

    def __init__(self, modelo: Path):
        import onnxruntime
        self.config = json.loads(Path(str(modelo) + ".json").read_text(encoding="utf-8"))
        self.sessao = onnxruntime.InferenceSession(str(modelo), providers=["CPUExecutionProvider"])
        self.mapa = self.config["phoneme_id_map"]
        self.taxa = self.config["audio"]["sample_rate"]
        self.espeak = self.config["espeak"]["voice"]

    def falar(self, texto: str, comprimento: float, ruido: float, ruido_w: float) -> np.ndarray:
        from piper_phonemize import phonemize_espeak
        ids = [self.mapa["^"][0]]
        for frase in phonemize_espeak(texto, self.espeak):
            for fonema in frase:
                if fonema in self.mapa:
                    ids.extend(self.mapa[fonema])
                    ids.extend(self.mapa["_"])
        ids.extend(self.mapa["$"])
        entrada = {
            "input": np.array([ids], dtype=np.int64),
            "input_lengths": np.array([len(ids)], dtype=np.int64),
            "scales": np.array([ruido, comprimento, ruido_w], dtype=np.float32),
        }
        audio = self.sessao.run(None, entrada)[0].squeeze().astype(np.float32)
        audio = reamostrar(audio, self.taxa, TAXA)
        return aparar(audio)


def reamostrar(audio: np.ndarray, de: int, para: int) -> np.ndarray:
    if de == para:
        return audio
    from scipy.signal import resample_poly
    from math import gcd
    g = gcd(de, para)
    return resample_poly(audio, para // g, de // g).astype(np.float32)


def aparar(audio: np.ndarray, limiar: float = 0.01) -> np.ndarray:
    voz = np.flatnonzero(np.abs(audio) > limiar * max(1e-6, float(np.abs(audio).max())))
    if voz.size == 0:
        return audio
    margem = int(0.05 * TAXA)
    return audio[max(0, voz[0] - margem): voz[-1] + margem]


def baixar_vozes(pasta: Path) -> list[Path]:
    import urllib.request
    pasta.mkdir(parents=True, exist_ok=True)
    modelos = []
    for voz in VOZES:
        url = VOZES_URL.format(voz=voz)
        destino = pasta / url.rsplit("/", 1)[1]
        for arquivo, origem in [(destino, url), (Path(str(destino) + ".json"), url + ".json")]:
            if not arquivo.exists():
                log(f"baixando {arquivo.name}")
                urllib.request.urlretrieve(origem, arquivo)
        modelos.append(destino)
    return modelos


def gerar_falas(saida: Path, por_texto: int, semente: int = 7) -> dict[str, list[Path]]:
    """Gera (ou reaproveita) as falas pt-BR. 10% de cada lista fica para a medição final."""
    rng = random.Random(semente)
    falas = saida / "falas"
    grupos = {"positivas": POSITIVAS, "negativas": NEGATIVAS}
    pronto = falas / "pronto.json"
    if pronto.exists() and json.loads(pronto.read_text()).get("por_texto") == por_texto:
        log("falas pt-BR já geradas: reaproveitando")
    else:
        vozes = [VozPiper(modelo) for modelo in baixar_vozes(saida / "vozes")]
        for grupo, textos in grupos.items():
            pasta = falas / grupo
            shutil.rmtree(pasta, ignore_errors=True)
            pasta.mkdir(parents=True)
            n = 0
            for texto in textos:
                for _ in range(por_texto):
                    voz = rng.choice(vozes)
                    audio = voz.falar(texto, comprimento=rng.uniform(0.75, 1.35), ruido=rng.uniform(0.35, 0.9),
                                      ruido_w=rng.uniform(0.5, 1.1))
                    audio *= rng.uniform(0.3, 0.95) / max(1e-6, float(np.abs(audio).max()))
                    salvar_wav(pasta / f"{grupo}-{n:05d}.wav", audio)
                    n += 1
            log(f"{n} falas {grupo}")
        pronto.write_text(json.dumps({"por_texto": por_texto, "vozes": VOZES}))
    # A separação usa um sorteio próprio: igual ao retomar a sessão e igual nos dois treinos (void.onnx e void.tflite),
    # para nenhuma fala de teste entrar em treino nenhum.
    separa = random.Random(semente + 1)
    resultado = {}
    for grupo in grupos:
        arquivos = sorted((falas / grupo).glob("*.wav"))
        separa.shuffle(arquivos)
        corte = max(1, len(arquivos) // 10)
        resultado[grupo + "_teste"] = arquivos[:corte]
        resultado[grupo] = arquivos[corte:]
    return resultado


# ---------- 3. falas pt-BR → embeddings do Hey Buddy, com o mesmo aumento ----------

def embeddings_aumentados(arquivos: list[Path], quantos: int, fundos: list[str], ecos: list[str]) -> np.ndarray:
    from datasets import Dataset
    from heybuddy.dataset.features import TrainingFeaturesGenerator
    gerador = TrainingFeaturesGenerator(augment_background_dataset=fundos, augment_impulse_dataset=ecos,
                                        use_autoconfigure=True)
    amostras = [{"array": ler_wav(arquivo), "sampling_rate": TAXA} for arquivo in arquivos]
    blocos = []
    feitos = 0
    while feitos < quantos:
        n = min(2_000, quantos - feitos)
        aumentado = gerador.get_augmented_generator(Dataset.from_dict({"audio": amostras}))(n)
        audios = [item["audio"]["array"] for item in aumentado]
        blocos.append(gerador.get_speech_embeddings_model()(audios))
        feitos += n
        log(f"  {feitos}/{quantos} embeddings")
    return np.concatenate(blocos).astype(np.float32)


def embeddings_limpos(arquivos: list[Path]) -> np.ndarray:
    """Sem aumento, centrado em 1,44 s, como a validação do Hey Buddy."""
    from heybuddy.embeddings import SpeechEmbeddings
    alvo = int(1.44 * TAXA)
    audios = []
    for arquivo in arquivos:
        audio = ler_wav(arquivo)[:alvo]
        falta = alvo - len(audio)
        audios.append(np.pad(audio, (falta // 2, falta - falta // 2)))
    return SpeechEmbeddings()(audios).astype(np.float32)


# ---------- 2 e 4. treino, conversão, medição ----------

def substitutos() -> None:
    """Módulos que o Hey Buddy importa sem precisar aqui (antes de qualquer import dele)."""
    # O Hey Buddy importa o wandb sempre, mas só o usa com uma conta (wandb_entity). Um módulo vazio no lugar:
    # nada é enviado a serviço nenhum, e não é preciso instalar.
    import types
    if "wandb" not in sys.modules:
        sys.modules["wandb"] = types.ModuleType("wandb")
    # O monotonic_align (Cython) só serve para treinar a voz inglesa do Piper, e aqui ela só gera falas.
    try:
        import monotonic_align  # noqa: F401
    except ImportError:
        alinhamento = types.ModuleType("monotonic_align")
        def maximum_path(*_args, **_kwargs):
            raise RuntimeError("monotonic_align só é usado para treinar a voz do Piper, o que este script não faz")
        alinhamento.maximum_path = maximum_path
        sys.modules["monotonic_align"] = alinhamento


def main() -> None:
    substitutos()
    os.environ["MPLBACKEND"] = "Agg"  # o do Colab não existe neste ambiente, e o Hey Buddy desenha gráficos
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--saida", required=True, type=Path)
    parser.add_argument("--teste-rapido", action="store_true", help="tudo em miniatura, para conferir que roda (CPU)")
    args = parser.parse_args()
    saida: Path = args.saida.resolve()
    saida.mkdir(parents=True, exist_ok=True)
    rapido = args.teste_rapido
    if not rapido and (saida / "void.onnx").exists() and (saida / "relatorio.json").exists():
        log("void.onnx já treinado: pulando (apague void.onnx e relatorio.json para treinar de novo)")
        return
    os.chdir(saida)  # o Hey Buddy grava checkpoints e caches na pasta atual

    por_texto = 3 if rapido else 120
    log(f"etapa 1: falas pt-BR ({por_texto} por texto)")
    falas = gerar_falas(saida, por_texto)

    fundos, ecos = FUNDOS, ECOS
    if rapido:
        # Fundos locais minúsculos: as próprias falas negativas viram "fundo" e um eco sintético faz o papel da sala.
        pasta_eco = saida / "eco-sintetico"
        pasta_eco.mkdir(exist_ok=True)
        t = np.arange(int(0.3 * TAXA)) / TAXA
        salvar_wav(pasta_eco / "eco.wav", (np.random.default_rng(1).standard_normal(t.size) * np.exp(-t * 18) * 0.5))
        fundos, ecos = [str(saida / "falas" / "negativas")], [str(pasta_eco)]

    from heybuddy.dataset.precalculated import PrecalculatedDatasetIterator
    from heybuddy.dataset.training import WakeWordTrainingDatasetIterator

    log("etapa 2: falas em inglês do Hey Buddy e negativos reduzidos (training-medium)")
    tamanhos = dict(positive_samples=48, adversarial_samples=48, validation_samples=16, testing=16) if rapido else \
        dict(positive_samples=60_000, adversarial_samples=60_000, validation_samples=5_000, testing=5_000)
    training, validation, testing = WakeWordTrainingDatasetIterator.all(
        wake_phrase="void",
        # Sem frases extras: "voyd" soa igual, e as parecidas geradas para ela incluiriam o próprio "void" como negativa.
        custom_adversarial_phrases=ADVERSARIAS_EN,
        # Tem de ser MAIOR que a lista acima: com zero por gerar, o gerador do Hey Buddy entra em laço infinito.
        num_adversarial_phrases=20 if rapido else 250,
        num_positive_samples=tamanhos["positive_samples"],
        num_adversarial_samples=tamanhos["adversarial_samples"],
        validation_num_positive_samples=tamanhos["validation_samples"],
        testing_num_positive_samples=tamanhos["testing"],
        testing_num_adversarial_samples=tamanhos["testing"],
        large_training=False,
        medium_training=not rapido,
        validation_include_precalculated=not rapido,
        augment_background_dataset=fundos,
        augment_impulse_dataset=ecos,
        # Na miniatura, os lotes têm de caber no que foi gerado.
        **(dict(positive_per_batch=10, adversarial_per_batch=10, validation_positive_batch_size=8) if rapido else {}),
    )

    log("etapa 3: falas pt-BR com aumento → embeddings")
    quantos = 64 if rapido else 40_000
    conjuntos = {}
    for grupo, nome in [("positivas", "ptbr_pos"), ("negativas", "ptbr_neg")]:
        guardado = saida / f"{nome}.npy"  # no Drive: sobrevive a uma queda da sessão
        if guardado.exists() and len(np.load(guardado, mmap_mode="r")) == quantos:
            log(f"  {nome}: reaproveitando {guardado.name}")
            conjuntos[nome] = np.load(guardado)
        else:
            conjuntos[nome] = embeddings_aumentados(falas[grupo], quantos, fundos, ecos)
            np.save(guardado, conjuntos[nome])
    training.stop()
    # from_array grava na pasta do próprio Hey Buddy, onde o iterador procura.
    training.positive.append((PrecalculatedDatasetIterator.from_array(conjuntos["ptbr_pos"], "ptbr_pos"), 10 if rapido else 30))
    training.negative.append((PrecalculatedDatasetIterator.from_array(conjuntos["ptbr_neg"], "ptbr_neg"), 40 if rapido else 200))
    training.start()

    log("etapa 4: treino")
    import torch
    from heybuddy.trainer import WakeWordTrainer
    trainer = WakeWordTrainer(checkpoint_dir=str(saida / "checkpoints"))
    if torch.cuda.is_available():
        trainer.to("cuda")
    else:
        torch.cuda.synchronize = lambda *_: None  # só no ensaio em CPU: o Hey Buddy chama sem conferir se há GPU
    passos = 200 if rapido else 12_500
    trainer(training=training, validation=validation, testing=testing, name="void",
            num_steps=passos, num_stages=1 if rapido else 3,
            validation_steps=100 if rapido else 500, checkpoint_steps=100 if rapido else 1_000)
    training.stop()

    from heybuddy.wakeword import WakeWordMLPModel
    checkpoints = sorted((saida / "checkpoints").glob("void*.pt"), key=lambda p: p.stat().st_mtime)
    checkpoints = [p for p in checkpoints if not p.name.endswith("_optimizer.pt")]
    modelo = WakeWordMLPModel.from_file(str(checkpoints[-1]))
    modelo.eval()
    modelo.save_onnx(str(saida / "void.onnx"), opset_version=17)
    log(f"modelo salvo: {saida / 'void.onnx'} ({(saida / 'void.onnx').stat().st_size // 1024} kB)")

    log("medição nas falas pt-BR que ficaram de fora do treino")
    import onnxruntime
    sessao = onnxruntime.InferenceSession(str(saida / "void.onnx"), providers=["CPUExecutionProvider"])
    nome = sessao.get_inputs()[0].name

    def notas(arquivos: list[Path]) -> np.ndarray:
        embeddings = embeddings_limpos(arquivos)
        return np.array([float(np.ravel(sessao.run(None, {nome: e[None]})[0])[0]) for e in embeddings])

    pos, neg = notas(falas["positivas_teste"]), notas(falas["negativas_teste"])
    relatorio = {
        "modelo": "void.onnx", "data": time.strftime("%Y-%m-%d %H:%M"), "teste_rapido": rapido,
        "falas_ptbr": {grupo: len(lista) for grupo, lista in falas.items()},
        "por_limiar": {
            str(limiar): {"acerto_void": round(float((pos >= limiar).mean()), 3),
                          "falsos_nas_parecidas": round(float((neg >= limiar).mean()), 3)}
            for limiar in (0.3, 0.5, 0.7, 0.9)
        },
        "notas_positivas": {"p10": round(float(np.percentile(pos, 10)), 3), "p50": round(float(np.median(pos)), 3)},
        "notas_negativas": {"p50": round(float(np.median(neg)), 3), "p90": round(float(np.percentile(neg, 90)), 3)},
    }
    (saida / "relatorio.json").write_text(json.dumps(relatorio, indent=2, ensure_ascii=False), encoding="utf-8")
    log("relatório:\n" + json.dumps(relatorio, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    sys.exit(main())
