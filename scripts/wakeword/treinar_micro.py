"""Treina a wake word "void" para o celular e o reator (microWakeWord, streaming, TFLite int8).

Usa as MESMAS falas sintéticas pt-BR do treinar_void.py (PASTA/falas/), com a mesma separação de teste, e os mesmos
ruídos, músicas e ecos. Roda depois dele, no mesmo Colab, num ambiente à parte: o microWakeWord pede TensorFlow e
numpy 2, e o Hey Buddy pede numpy 1.

O que muda em relação ao modelo do navegador:
  - A entrada são 40 faixas do micro_frontend a cada 10 ms (o que o ESP32 e o ESPHome calculam), não embeddings.
  - O modelo ouve em fluxo e dispara no FIM da palavra. As positivas têm de terminar em "void", então frases como
    "void, abre o YouTube" ficam de fora daqui.
  - Os negativos prontos do microWakeWord são CC-BY-NC e não entram. No lugar deles vão as negativas pt-BR, o ruído e a
    música, e trechos longos com as três coisas misturadas, que também medem os falsos disparos por hora.

Saída: PASTA/void.tflite, PASTA/void.json (manifesto do ESPHome, versão 2), PASTA/relatorio-micro.json e
PASTA/void-micro.zip: o modelo, o manifesto, o contrato do front-end e WAVs com a conta esperada em cada passo, para
conferir um porte (Kotlin/C++, firmware) sem o aparelho.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import multiprocessing
import os
import random
import shutil
import subprocess
import sys
import time
import wave
import zipfile
from pathlib import Path

import numpy as np

from treinar_void import ECOS, FUNDOS, POSITIVAS, TAXA, gerar_falas, ler_wav, log, salvar_wav

PASSO_MS = 10
JANELA_MEDIA = 5       # o ESPHome tira a média das últimas 5 notas
FALSOS_POR_HORA = 0.5  # o corte escolhido tem de ficar abaixo disto nos trechos longos de teste

# A arquitetura do notebook oficial do microWakeWord (MixedNet, a dos modelos v2 do ESPHome).
MODELO = [
    "mixednet", "--pointwise_filters", "64,64,64,64", "--repeat_in_block", "1,1,1,1",
    "--mixconv_kernel_sizes", "[5],[7,11],[9,15],[23]", "--residual_connection", "0,0,0,0",
    "--first_conv_filters", "32", "--first_conv_kernel_size", "5", "--stride", "3",
]


def termina_em_void(texto: str) -> bool:
    return texto.lower().strip(" !?.,").split()[-1] in {"void", "vóide", "vóidi", "vóid"}


def texto_de(arquivo: Path, textos: list[str], por_texto: int) -> str:
    """gerar_falas numera as falas na ordem dos textos, `por_texto` de cada."""
    return textos[int(arquivo.stem.rsplit("-", 1)[1]) // por_texto]


# ---------- ruído, música e eco em WAV (o aumento do microWakeWord lê pastas) ----------

def baixar_audios(conjunto: str, destino: Path, quantos: int, max_s: float) -> list[Path]:
    """Os primeiros `quantos` áudios do conjunto, em fluxo, sem baixar tudo."""
    pronto = destino / "pronto"
    if not pronto.exists():
        from datasets import load_dataset
        shutil.rmtree(destino, ignore_errors=True)
        destino.mkdir(parents=True)
        n = 0
        for linha in load_dataset(conjunto, split="train", streaming=True):
            audio = np.asarray(linha["audio"]["array"], dtype=np.float32)[: int(max_s * TAXA)]
            assert linha["audio"]["sampling_rate"] == TAXA, conjunto
            if audio.size < TAXA // 20 or float(np.abs(audio).max()) < 1e-3:
                continue
            salvar_wav(destino / f"{n:05d}.wav", audio)
            n += 1
            if n == quantos:
                break
        pronto.touch()
        log(f"  {conjunto}: {n} áudios")
    return sorted(destino.glob("*.wav"))


def separar(arquivos: list[Path], destino: Path) -> dict[str, Path]:
    """80% treino, 10% validação, 10% teste, em pastas: um ruído de teste nunca aparece no treino."""
    pastas = {}
    for i, arquivo in enumerate(arquivos):
        parte = {8: "validation", 9: "testing"}.get(i % 10, "training")
        pasta = destino / parte
        pasta.mkdir(parents=True, exist_ok=True)
        pastas[parte] = pasta
        if not (pasta / arquivo.name).exists():
            os.link(arquivo, pasta / arquivo.name)
    return pastas


# ---------- áudio → espectrogramas ----------

_aumento = None


def _preparar(fundos: list[str], ecos: list[str], semente: int) -> None:
    global _aumento
    from microwakeword.audio.augmentation import Augmentation
    n = semente + os.getpid()
    random.seed(n)
    np.random.seed(n % 2**32)
    _aumento = Augmentation(
        augmentation_duration_s=3.2,
        augmentation_probabilities={"SevenBandParametricEQ": 0.2, "TanhDistortion": 0.1, "PitchShift": 0.3,
                                    "BandStopFilter": 0.1, "AddColorNoise": 0.1, "AddBackgroundNoise": 0.75,
                                    "Gain": 1.0, "RIR": 0.5},
        impulse_paths=ecos, background_paths=fundos, background_min_snr_db=-5, background_max_snr_db=10,
        min_jitter_s=0.15, max_jitter_s=0.25)


def _fala(arquivo: Path) -> np.ndarray:
    from microwakeword.audio.audio_utils import generate_features_for_clip
    return generate_features_for_clip(_aumento.augment_clip(ler_wav(arquivo)), PASSO_MS)


def _trecho_longo(tarefa: tuple[list[Path], list[Path], int, int]) -> np.ndarray:
    """Falas negativas com pausas, por cima de ruído ou música: um pedaço de "casa com gente falando"."""
    from microwakeword.audio.audio_utils import generate_features_for_clip
    falas, fundos, segundos, semente = tarefa
    rng = random.Random(semente)
    total = segundos * TAXA
    fundo = np.zeros(total, dtype=np.float32)
    i = 0
    while i < total:
        audio = ler_wav(rng.choice(fundos))[: total - i]
        fundo[i: i + audio.size] = audio * rng.uniform(0.05, 0.5) / max(1e-3, float(np.abs(audio).max()))
        i += max(1, audio.size)
    i = rng.randrange(TAXA)
    while falas and i < total:
        audio = ler_wav(rng.choice(falas))[: total - i]
        fundo[i: i + audio.size] += audio * rng.uniform(0.2, 1.0)
        i += audio.size + int(rng.uniform(0.1, 3.0) * TAXA)
    return generate_features_for_clip(np.clip(fundo, -1, 1), PASSO_MS)


def gravar(destino: Path, funcao, tarefas: list, processos: int, fundos: list[str], ecos: list[str], semente: int) -> None:
    """Espectrogramas em RaggedMmap (…_mmap), o formato que o treino lê."""
    from mmap_ninja.ragged import RaggedMmap
    pronto = destino / "pronto"
    if pronto.exists():
        return
    shutil.rmtree(destino, ignore_errors=True)
    destino.mkdir(parents=True)
    contexto = multiprocessing.get_context("spawn")  # o TensorFlow não sobrevive a um fork
    with contexto.Pool(processos, initializer=_preparar, initargs=(fundos, ecos, semente)) as pool:
        RaggedMmap.from_generator(out_dir=str(destino / "void_mmap"), batch_size=100, verbose=False,
                                  sample_generator=pool.imap_unordered(funcao, tarefas, chunksize=8))
    pronto.touch()
    log(f"  {destino.parent.name}/{destino.name}: {len(tarefas)}")


# ---------- medição e manifesto ----------

def medir(modelo: Path, positivas: list[Path], parecidas: list[Path], longos: Path) -> dict:
    """O void.tflite final, em fluxo, como no aparelho: média de 5 notas, com 1 s de silêncio antes de cada fala."""
    from mmap_ninja.ragged import RaggedMmap
    from microwakeword.audio.audio_utils import generate_features_for_clip
    from microwakeword.inference import Model

    def notas(espectrograma: np.ndarray) -> np.ndarray:
        # Um interpretador novo por áudio: o estado do fluxo não passa de uma fala para a outra.
        saida = np.array(Model(str(modelo), stride=3).predict_spectrogram(espectrograma))
        return np.convolve(saida, np.ones(JANELA_MEDIA) / JANELA_MEDIA, "valid")

    def picos(arquivos: list[Path]) -> np.ndarray:
        resultado = []
        for arquivo in arquivos:
            audio = np.concatenate([np.zeros(TAXA, np.float32), ler_wav(arquivo), np.zeros(TAXA // 2, np.float32)])
            resultado.append(float(notas(generate_features_for_clip(audio, PASSO_MS)).max()))
        return np.array(resultado)

    pos, neg = picos(positivas), picos(parecidas)
    trechos = [np.array(trecho) for trecho in RaggedMmap(str(longos / "void_mmap"))]
    horas = sum(len(trecho) for trecho in trechos) * PASSO_MS / 3_600_000
    saidas = [notas(trecho) for trecho in trechos]

    def disparos(limiar: float) -> int:
        total = 0
        for saida in saidas:
            livre = 0
            for i in np.flatnonzero(saida >= limiar):
                if i >= livre:
                    total += 1
                    livre = i + 34  # ~1 s sem disparar de novo
        return total

    limiares = [round(x, 2) for x in np.arange(0.5, 1.0, 0.01)]
    tabela = {limiar: {"acerto_void": round(float((pos >= limiar).mean()), 3),
                       "falsos_nas_parecidas": round(float((neg >= limiar).mean()), 3),
                       "falsos_por_hora": round(disparos(limiar) / horas, 2)} for limiar in limiares}
    # Entre os cortes com poucos falsos por hora, o que melhor separa "void" das parecidas; no empate, o mais alto.
    bons = [x for x in limiares if tabela[x]["falsos_por_hora"] <= FALSOS_POR_HORA]
    corte = max(bons, key=lambda x: (tabela[x]["acerto_void"] - tabela[x]["falsos_nas_parecidas"], x)) if bons else limiares[-1]
    return {"horas_longas": round(horas, 2), "falas": {"void": len(pos), "parecidas": len(neg)}, "corte": corte,
            "falsos_por_hora_na_meta": bool(bons), "no_corte": tabela[corte],
            "por_limiar": {str(x): tabela[x] for x in (0.5, 0.7, 0.9, 0.97)}}


def conferir_tflite(modelo: Path) -> dict:
    """O formato que o ESPHome e o celular esperam: entrada int8 [1, 3, 40] e saída uint8 [1, 1]."""
    from ai_edge_litert.interpreter import Interpreter
    interprete = Interpreter(model_path=str(modelo))
    entrada, saida = interprete.get_input_details()[0], interprete.get_output_details()[0]
    formato = {"entrada": [entrada["dtype"].__name__, *map(int, entrada["shape"])],
               "saida": [saida["dtype"].__name__, *map(int, saida["shape"])]}
    assert formato == {"entrada": ["int8", 1, 3, 40], "saida": ["uint8", 1, 1]}, formato
    return formato


def contrato(modelo: Path, corte: float) -> dict:
    """Tudo o que um porte precisa para chegar às mesmas notas."""
    from ai_edge_litert.interpreter import Interpreter
    interprete = Interpreter(model_path=str(modelo))
    entrada, saida = interprete.get_input_details()[0], interprete.get_output_details()[0]
    escala, zero = entrada["quantization"]
    escala_saida, zero_saida = saida["quantization"]
    return {
        "modelo": {"arquivo": "void.tflite", "sha256": hashlib.sha256(modelo.read_bytes()).hexdigest(),
                   "bytes": modelo.stat().st_size, "licenca": "do VOID; treinado com microWakeWord (Apache-2.0)"},
        "audio": {"taxa_hz": TAXA, "canais": 1, "formato": "PCM int16"},
        # Os valores de rhasspy/pymicro-features 2.0.2 (src/micro_features.cpp), que é o front-end usado no treino.
        "front_end": {
            "codigo": "tensorflow/lite/experimental/microfrontend (Apache-2.0), como em rhasspy/pymicro-features 2.0.2",
            "janela_ms": 30, "passo_ms": PASSO_MS, "amostras_por_passo": TAXA * PASSO_MS // 1000,
            "canais_mel": 40, "limite_inferior_hz": 125.0, "limite_superior_hz": 7500.0,
            "reducao_de_ruido": {"smoothing_bits": 10, "even_smoothing": 0.025, "odd_smoothing": 0.06, "min_signal_remaining": 0.05},
            "pcan": {"enable_pcan": True, "strength": 0.95, "offset": 80.0, "gain_bits": 21},
            "log": {"enable_log": True, "scale_shift": 6},
            "saida": "uint16; valor = uint16 * 0.0390625",
        },
        "entrada": {"tipo": "int8", "formato": [1, 3, 40], "escala": float(escala), "zero": int(zero),
                    "conta": "q = truncar(valor / escala + zero), limitado a -128..127", "quadros_por_inferencia": 3,
                    "intervalo_ms": 3 * PASSO_MS, "ordem": "quadros sem sobreposição, do mais antigo para o mais novo"},
        "saida": {"tipo": "uint8", "formato": [1, 1], "escala": float(escala_saida), "zero": int(zero_saida), "nota": "uint8 / 255"},
        "estado": "fica dentro do modelo (variáveis do TFLite): um interpretador por fluxo; zere-o recriando o interpretador",
        "disparo": {"corte": corte, "janela_de_media": JANELA_MEDIA, "conta": "média das últimas 5 notas >= corte",
                    "descanso_ms": 1000},
        "estado_do_front_end": "a redução de ruído também guarda estado: comece cada WAV de referência com um front-end novo",
    }


def passos(modelo: Path, audio: np.ndarray) -> dict:
    """A conta inteira de um áudio, etapa por etapa, com o front-end e o modelo começando do zero."""
    from ai_edge_litert.interpreter import Interpreter
    from microwakeword.audio.audio_utils import generate_features_for_clip
    from microwakeword.inference import Model
    quadros = generate_features_for_clip(audio, PASSO_MS)
    interprete = Interpreter(model_path=str(modelo))
    interprete.allocate_tensors()
    entrada, saida = interprete.get_input_details()[0], interprete.get_output_details()[0]
    escala, zero = entrada["quantization"]
    q = np.clip(np.trunc(quadros / np.float32(escala) + zero), -128, 127).astype(np.int8)
    brutas = []
    for i in range(0, len(q) - 2, 3):
        interprete.set_tensor(entrada["index"], q[i: i + 3][None])
        interprete.invoke()
        brutas.append(int(interprete.get_tensor(saida["index"])[0][0]))
    oficiais = np.array(Model(str(modelo), stride=3).predict_spectrogram(quadros))
    assert np.abs(oficiais - np.array(brutas) / 255).max() < 0.02, "a conta do contrato não bate com a do microWakeWord"
    medias = np.convolve(np.array(brutas) / 255, np.ones(JANELA_MEDIA) / JANELA_MEDIA, "valid")
    return {"quadros_uint16": np.rint(quadros / 0.0390625).astype(int).tolist(), "entrada_int8": q.tolist(),
            "saida_uint8": brutas, "media_de_5": [round(float(x), 5) for x in medias]}


def empacotar(modelo: Path, manifesto: dict, falas: dict[str, list[Path]], corte: float, destino: Path) -> None:
    """void-micro.zip. Os WAVs são falas sintéticas de teste e ruído calculado: nenhum áudio de terceiros vai junto."""
    rng = np.random.default_rng(5)
    referencia = {}
    with zipfile.ZipFile(destino, "w", zipfile.ZIP_DEFLATED) as pacote:
        pacote.write(modelo, "void.tflite")
        pacote.writestr("void.json", json.dumps(manifesto, indent=2, ensure_ascii=False))
        pacote.writestr("contrato.json", json.dumps(contrato(modelo, corte), indent=2, ensure_ascii=False))
        for nome, arquivo, ruido in [("void-1", falas["void"][0], 0), ("void-2", falas["void"][-1], 0),
                                     ("void-ruido", falas["void"][0], 0.02), ("parecida-1", falas["parecidas"][0], 0),
                                     ("parecida-2", falas["parecidas"][-1], 0)]:
            audio = np.concatenate([np.zeros(TAXA, np.float32), ler_wav(arquivo), np.zeros(TAXA // 2, np.float32)])
            audio = audio + (rng.standard_normal(audio.size) * ruido).astype(np.float32)
            temporario = destino.parent / "referencia.wav"
            salvar_wav(temporario, audio)
            # A conta sai do WAV já gravado: são exatamente as amostras que o porte vai ler.
            with wave.open(str(temporario), "rb") as wav:
                pcm = np.frombuffer(wav.readframes(wav.getnframes()), dtype=np.int16)
            referencia[nome + ".wav"] = passos(modelo, pcm)
            pacote.write(temporario, f"referencia/{nome}.wav")
            temporario.unlink()
        pacote.writestr("referencia/passos.json", json.dumps(referencia))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--saida", required=True, type=Path, help="a mesma pasta do treinar_void.py")
    parser.add_argument("--trabalho", type=Path, help="espectrogramas e ruídos (disco local, não o Drive)")
    parser.add_argument("--teste-rapido", action="store_true", help="tudo em miniatura, para conferir que roda (CPU)")
    args = parser.parse_args()
    saida: Path = args.saida.resolve()
    rapido = args.teste_rapido
    trabalho: Path = (args.trabalho or saida / "micro").resolve()
    trabalho.mkdir(parents=True, exist_ok=True)
    if not rapido and (saida / "void.tflite").exists() and (saida / "relatorio-micro.json").exists():
        log("void.tflite já treinado: pulando (apague void.tflite e relatorio-micro.json para treinar de novo)")
        return

    por_texto = 3 if rapido else 120
    log("etapa 1: as falas pt-BR do treinar_void.py")
    if not (saida / "falas" / "pronto.json").exists():
        raise SystemExit("Rode antes o treinar_void.py: ele gera as falas em " + str(saida / "falas"))
    falas = gerar_falas(saida, por_texto)
    so_void = lambda lista: [a for a in lista if termina_em_void(texto_de(a, POSITIVAS, por_texto))]
    positivas, positivas_teste = so_void(falas["positivas"]), so_void(falas["positivas_teste"])
    negativas, negativas_teste = falas["negativas"], falas["negativas_teste"]
    # Do treino sai ainda um pedaço para escolher os melhores pesos; o teste fica intocado até a medição.
    corte_pos, corte_neg = max(1, len(positivas) // 10), max(1, len(negativas) // 10)
    grupos = {"training": (positivas[corte_pos:], negativas[corte_neg:]),
              "validation": (positivas[:corte_pos], negativas[:corte_neg]),
              "testing": (positivas_teste, negativas_teste)}
    log(f"  terminam em void: {len(positivas)} + {len(positivas_teste)} de teste; negativas: {len(negativas)} + {len(negativas_teste)}")

    log("etapa 2: ruído, música e eco")
    if rapido:
        rng = np.random.default_rng(1)
        for pasta, n, s in [("ruido", 20, 5.0), ("eco", 2, 0.3)]:
            (trabalho / pasta).mkdir(exist_ok=True)
            for i in range(n):
                t = np.arange(int(s * TAXA)) / TAXA
                onda = rng.standard_normal(t.size) * (np.exp(-t * 18) if pasta == "eco" else 0.2)
                salvar_wav(trabalho / pasta / f"{i:05d}.wav", onda)
        ruidos, ecos = sorted((trabalho / "ruido").glob("*.wav")), trabalho / "eco"
    else:
        ruidos = baixar_audios(FUNDOS[0], trabalho / "ruido", 6_000, 30) + baixar_audios(FUNDOS[1], trabalho / "musica", 1_200, 60)
        baixar_audios(ECOS[0], trabalho / "eco", 1_000, 5)
        ecos = trabalho / "eco"
    # Nomes únicos: ruído e música têm a mesma numeração.
    unicos = []
    (trabalho / "fundos").mkdir(exist_ok=True)
    for arquivo in ruidos:
        nome = trabalho / "fundos" / f"{arquivo.parent.name}-{arquivo.name}"
        if not nome.exists():
            os.link(arquivo, nome)
        unicos.append(nome)
    fundos = separar(unicos, trabalho / "separados")

    log("etapa 3: falas e trechos longos → espectrogramas")
    processos = 1 if rapido else max(2, os.cpu_count() or 2)
    esp = trabalho / "espectrogramas"
    copias = {"training": (40, 200) if rapido else (12_000, 16_000), "validation": (8, 20) if rapido else (600, 1_200),
              "testing": (4, 8) if rapido else (200, 400)}
    longos = {"training": 6 if rapido else 480, "validation": 2 if rapido else 60, "testing": 2 if rapido else 120}  # de 1 min
    for n, (parte, (pos, neg)) in enumerate(grupos.items()):
        rng = random.Random(100 + n)
        com = dict(processos=processos, fundos=[str(fundos[parte])], ecos=[str(ecos)], semente=1_000 * n)
        gravar(esp / "positivas" / parte, _fala, rng.choices(pos, k=copias[parte][0]), **com)
        gravar(esp / "parecidas" / parte, _fala, rng.choices(neg, k=copias[parte][1]), **com)
        sons = sorted(fundos[parte].glob("*.wav"))
        ambiente = parte if parte == "training" else parte + "_ambient"
        gravar(esp / "longos" / ambiente, _trecho_longo, [(neg, sons, 60, 10_000 * n + i) for i in range(longos[parte])], **com)
        if parte == "training":
            gravar(esp / "sem-fala" / parte, _trecho_longo, [([], sons, 60, 50_000 + i) for i in range(longos[parte] // 2)], **com)

    log("etapa 4: treino, conversão para TFLite int8 em fluxo")
    treino = saida / ("micro-treino-rapido" if rapido else "micro-treino")
    conjunto = lambda pasta, amostra, verdade, corte, **mais: {
        "features_dir": str(esp / pasta), "sampling_weight": amostra, "penalty_weight": 1.0, "truth": verdade,
        "truncation_strategy": corte, "type": "mmap", **mais}
    config = {
        "window_step_ms": PASSO_MS, "train_dir": str(treino), "batch_size": 128, "clip_duration_ms": 1500,
        "features": [
            conjunto("positivas", 5.0, True, "truncate_start"),
            conjunto("parecidas", 8.0, False, "truncate_start"),
            conjunto("longos", 8.0, False, "random"),
            conjunto("sem-fala", 4.0, False, "random"),
        ],
        "training_steps": [60] if rapido else [15_000, 5_000], "learning_rates": [0.001] if rapido else [0.001, 0.0001],
        "positive_class_weight": [1], "negative_class_weight": [20],
        "time_mask_max_size": [5], "time_mask_count": [1], "freq_mask_max_size": [5], "freq_mask_count": [1],
        "eval_step_interval": 30 if rapido else 500,
        "target_minimization": 0.9, "minimization_metric": None, "maximization_metric": "average_viable_recall",
    }
    treino.mkdir(parents=True, exist_ok=True)
    parametros = trabalho / "parametros.json"
    parametros.write_text(json.dumps(config, indent=2))  # JSON é YAML válido
    # A saída vai para um arquivo: o microWakeWord reescreve uma linha a cada passo.
    with open(trabalho / "treino.log", "w") as registro:
        codigo = subprocess.run(
            [sys.executable, "-m", "microwakeword.model_train_eval", "--training_config", str(parametros), "--train", "1",
             "--restore_checkpoint", "1", "--test_tflite_streaming_quantized", "1", "--use_weights", "best_weights", *MODELO],
            stdout=registro, stderr=subprocess.STDOUT).returncode
    if codigo:
        print((trabalho / "treino.log").read_text(errors="replace")[-6_000:])
        raise SystemExit(f"o treino do microWakeWord parou (código {codigo})")
    gerado = treino / "tflite_stream_state_internal_quant" / "stream_state_internal_quant.tflite"
    formato = conferir_tflite(gerado)

    log("medição nas falas pt-BR que ficaram de fora do treino")
    relatorio = {"modelo": "void.tflite", "data": time.strftime("%Y-%m-%d %H:%M"), "teste_rapido": rapido,
                 "bytes": gerado.stat().st_size, "formato": formato,
                 **medir(gerado, positivas_teste, negativas_teste, esp / "longos" / "testing_ambient")}
    manifesto = {
        "type": "micro", "wake_word": "void", "author": "VOID", "website": "https://github.com/joelsondeveloper/void-ai",
        "model": "void.tflite", "trained_languages": ["pt"], "version": 2,
        # O tamanho da arena é um chute folgado: o ESP32 diz o valor real ao carregar o modelo.
        "micro": {"probability_cutoff": relatorio["corte"], "sliding_window_size": JANELA_MEDIA,
                  "feature_step_size": PASSO_MS, "tensor_arena_size": 40_000, "minimum_esphome_version": "2024.7.0"},
    }
    empacotar(gerado, manifesto, {"void": positivas_teste, "parecidas": negativas_teste}, relatorio["corte"], saida / "void-micro.zip")
    shutil.copy(gerado, saida / "void.tflite")
    (saida / "void.json").write_text(json.dumps(manifesto, indent=2, ensure_ascii=False), encoding="utf-8")
    (saida / "relatorio-micro.json").write_text(json.dumps(relatorio, indent=2, ensure_ascii=False), encoding="utf-8")
    log("relatório:\n" + json.dumps(relatorio, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    sys.exit(main())
