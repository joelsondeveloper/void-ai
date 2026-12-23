"""Grava amostras para o wake word "void" (etapa F3). Clipes WAV 16 kHz mono 16 bits em ~/.void/wakeword/<tipo>/.

Uso: python gravar.py positivos|negativos|teste --quantas N [--segundos 1.5]
Nada é enviado a lugar nenhum, e a pasta fica fora do repositório.
"""
import argparse
import pathlib
import sys
import time
import wave

import numpy as np
import sounddevice as sd

TAXA = 16_000


def bipe():
    t = np.arange(int(TAXA * 0.12)) / TAXA
    sd.play((0.2 * np.sin(2 * np.pi * 880 * t)).astype(np.float32), TAXA)
    sd.wait()


def salvar(caminho: pathlib.Path, amostras: np.ndarray):
    with wave.open(str(caminho), "wb") as arquivo:
        arquivo.setnchannels(1)
        arquivo.setsampwidth(2)
        arquivo.setframerate(TAXA)
        arquivo.writeframes(amostras.astype(np.int16).tobytes())


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("tipo", choices=["positivos", "negativos", "teste"])
    parser.add_argument("--quantas", type=int, default=50)
    parser.add_argument("--segundos", type=float)
    args = parser.parse_args()
    pasta = pathlib.Path.home() / ".void" / "wakeword" / args.tipo
    pasta.mkdir(parents=True, exist_ok=True)
    frases = []
    if args.tipo == "negativos":
        arquivo = pathlib.Path(__file__).with_name("negativos.txt")
        frases = [linha.strip() for linha in arquivo.read_text(encoding="utf-8").splitlines() if linha.strip() and not linha.startswith("#")]
    segundos = args.segundos or (3.0 if args.tipo == "negativos" else 1.5)
    inicio = len(list(pasta.glob("*.wav")))
    print(f"Gravando {args.quantas} clipes de {segundos} s em {pasta}. Ctrl+C para parar.")
    for i in range(args.quantas):
        dica = frases[i % len(frases)] if frases else 'diga "void" (varie o jeito)'
        input(f"[{i + 1}/{args.quantas}] {dica}: Enter e fale depois do bipe...")
        bipe()
        audio = sd.rec(int(TAXA * segundos), samplerate=TAXA, channels=1, dtype="int16")
        sd.wait()
        pico = int(np.abs(audio).max())
        if pico < 500:
            print("  quase silêncio: descartada.")
            continue
        if pico > 32000:
            print("  estourou (muito alto): afaste um pouco o microfone.")
        salvar(pasta / f"{args.tipo}-{inicio + i:04d}-{int(time.time())}.wav", audio[:, 0])
    print("Pronto.")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        sys.exit(0)
