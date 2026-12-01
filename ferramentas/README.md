# Ferramentas da agência

Ferramentas gratuitas que os robôs usam. Rodam no computador ou servidor onde o Claude trabalha.

## Legendas e transcrição — Whisper (`legendar.py`)

Transforma a fala de um vídeo ou áudio em texto e legenda, em português, sem custo e sem mandar o arquivo para fora.

```bash
# uma vez: instalar (precisa de Python 3.10+ e do ffmpeg)
python3 -m venv ~/.venv-agencia && ~/.venv-agencia/bin/pip install -r ferramentas/requirements.txt

# legenda normal (.srt, .vtt e .txt ao lado do arquivo)
~/.venv-agencia/bin/python ferramentas/legendar.py video.mp4

# Reels/TikTok: legenda curta no ritmo da fala, gravada no vídeo
~/.venv-agencia/bin/python ferramentas/legendar.py video.mp4 --reels --queimar --modelo medium
```

| Modelo | Quando usar | Tempo (CPU, vídeo de 25 s) |
|---|---|---|
| `small` (padrão) | rascunho rápido | ~7 s |
| `medium` | legenda que vai para o post | ~20 s |
| `large-v3` | áudio difícil (barulho, sotaque forte) | mais lento |

A primeira execução de cada modelo baixa o modelo (small ~0,5 GB, medium ~1,5 GB).

Usos na agência:
- **Sol / Caio**: legenda dos Reels gravados pela dona (`--reels --queimar`), e o `.srt` para subir no Instagram/TikTok/CapCut.
- **Caio / Tati**: transcrever vídeos de concorrentes para estudar ganchos e ângulos (só estudar; nunca copiar).
- **Gil**: transcrever áudios da dona (briefings, ideias) para virar pedido na Sala de Operação.

Regras: revisar a legenda antes de publicar (nomes de produto e números podem sair errados);
a publicação continua pedindo aprovação (CLAUDE.md).
