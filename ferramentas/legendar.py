#!/usr/bin/env python3
"""
Legendas e transcrição com o Whisper (faster-whisper), grátis e sem internet depois de baixar o modelo.

Uso:
  python ferramentas/legendar.py VIDEO_OU_AUDIO [--saida PASTA] [--modelo small] [--reels] [--queimar]

Gera, na pasta de saída (padrão: a pasta do arquivo):
  <nome>.txt   transcrição corrida
  <nome>.srt   legenda (Instagram, TikTok, YouTube, CapCut)
  <nome>.vtt   legenda para web
  <nome>-legendado.mp4   com --queimar: o vídeo com a legenda gravada na imagem (estilo Reels)

--reels  legenda curta, 3 a 4 palavras por vez, no ritmo da fala (bom para Reels e TikTok).
Modelos: tiny, base, small (padrão, bom em português), medium, large-v3 (melhor e mais lento).
"""
import argparse
import shutil
import subprocess
import sys
from pathlib import Path


def tempo_srt(s: float) -> str:
    ms = int(round(s * 1000))
    h, ms = divmod(ms, 3_600_000)
    m, ms = divmod(ms, 60_000)
    seg, ms = divmod(ms, 1000)
    return f"{h:02}:{m:02}:{seg:02},{ms:03}"


def blocos_reels(segmentos, max_palavras=4, max_caracteres=26):
    """Quebra a fala em blocos curtos usando o tempo de cada palavra."""
    blocos, atual = [], []
    for seg in segmentos:
        for p in seg.words or []:
            texto = " ".join(w.word.strip() for w in atual + [p])
            if atual and (len(atual) >= max_palavras or len(texto) > max_caracteres):
                blocos.append(atual)
                atual = []
            atual.append(p)
            if p.word.strip().endswith((".", "!", "?")):
                blocos.append(atual)
                atual = []
    if atual:
        blocos.append(atual)
    return [(b[0].start, b[-1].end, " ".join(w.word.strip() for w in b)) for b in blocos]


def blocos_normais(segmentos, max_caracteres=42):
    """Legenda padrão: uma frase por vez, em até duas linhas de ~42 caracteres."""
    out = []
    for seg in segmentos:
        texto = seg.text.strip()
        if len(texto) > max_caracteres:
            palavras, linhas, linha = texto.split(), [], ""
            for w in palavras:
                if len(linha) + len(w) + 1 > max_caracteres and linha:
                    linhas.append(linha)
                    linha = w
                else:
                    linha = f"{linha} {w}".strip()
            linhas.append(linha)
            texto = "\n".join(linhas)
        out.append((seg.start, seg.end, texto))
    return out


def main():
    ap = argparse.ArgumentParser(description="Legendas e transcrição com Whisper (português).")
    ap.add_argument("arquivo", type=Path)
    ap.add_argument("--saida", type=Path)
    ap.add_argument("--modelo", default="small")
    ap.add_argument("--idioma", default="pt")
    ap.add_argument("--reels", action="store_true", help="legenda curta, poucas palavras por vez")
    ap.add_argument("--queimar", action="store_true", help="grava a legenda no vídeo (precisa do ffmpeg)")
    a = ap.parse_args()

    if not a.arquivo.is_file():
        sys.exit(f"Arquivo não encontrado: {a.arquivo}")
    try:
        from faster_whisper import WhisperModel
    except ImportError:
        sys.exit("Falta instalar: pip install faster-whisper")

    saida = a.saida or a.arquivo.parent
    saida.mkdir(parents=True, exist_ok=True)
    nome = a.arquivo.stem

    print(f"Carregando o modelo '{a.modelo}' (a primeira vez baixa o modelo)…", file=sys.stderr)
    # Nome conhecido vira o id do repositório, para não confundir com uma pasta de mesmo nome.
    conhecidos = {"tiny", "base", "small", "medium", "large-v2", "large-v3", "turbo"}
    id_modelo = f"Systran/faster-whisper-{a.modelo}" if a.modelo in conhecidos and a.modelo != "turbo" else ("mobiuslabsgmbh/faster-whisper-large-v3-turbo" if a.modelo == "turbo" else a.modelo)
    modelo = WhisperModel(id_modelo, device="cpu", compute_type="int8")
    segmentos, info = modelo.transcribe(str(a.arquivo), language=a.idioma, word_timestamps=a.reels, vad_filter=True)
    segmentos = list(segmentos)
    print(f"Duração: {info.duration:.1f} s · idioma: {info.language}", file=sys.stderr)

    blocos = blocos_reels(segmentos) if a.reels else blocos_normais(segmentos)
    texto = " ".join(s.text.strip() for s in segmentos)

    (saida / f"{nome}.txt").write_text(texto + "\n", encoding="utf-8")
    srt = "\n".join(f"{i}\n{tempo_srt(ini)} --> {tempo_srt(fim)}\n{t}\n" for i, (ini, fim, t) in enumerate(blocos, 1))
    (saida / f"{nome}.srt").write_text(srt, encoding="utf-8")
    vtt = "WEBVTT\n\n" + "\n".join(f"{tempo_srt(ini).replace(',', '.')} --> {tempo_srt(fim).replace(',', '.')}\n{t}\n" for ini, fim, t in blocos)
    (saida / f"{nome}.vtt").write_text(vtt, encoding="utf-8")
    print(f"Pronto: {saida / (nome + '.srt')} ({len(blocos)} legendas)", file=sys.stderr)

    if a.queimar:
        if not shutil.which("ffmpeg"):
            sys.exit("Para --queimar é preciso o ffmpeg instalado.")
        destino = saida / f"{nome}-legendado.mp4"
        estilo = "FontName=DejaVu Sans,FontSize=13,Bold=1,PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,BorderStyle=1,Outline=2,Shadow=0,Alignment=2,MarginV=60"
        srt_ff = str(saida / f"{nome}.srt").replace("\\", "/").replace(":", "\\:").replace("'", "\\'")
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(a.arquivo), "-vf", f"subtitles='{srt_ff}':force_style='{estilo}'",
                        "-c:a", "copy", str(destino)], check=True)
        print(f"Vídeo legendado: {destino}", file=sys.stderr)


if __name__ == "__main__":
    main()
