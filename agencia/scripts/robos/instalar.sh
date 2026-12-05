#!/bin/bash
# Instala os funcionários-robôs da Konquiste neste servidor, ao lado do portal (~/agencia).
# Uso: cd ~/robos && bash instalar.sh
set -e
DIR="$(cd "$(dirname "$0")" && pwd)"
PORTAL="${PORTAL:-$HOME/agencia}"

[ -f "$PORTAL/.env" ] || { echo "Não achei o portal em $PORTAL (.env). Instale o portal primeiro ou rode: PORTAL=/caminho bash instalar.sh"; exit 1; }
mkdir -p "$PORTAL/entregas"

# 1. As entregas dos robôs vão direto para a pasta que a Sala de Operação lê.
#    Se já existe uma pasta comum (cópia), junta o que for novo na pasta do portal e troca por um atalho.
if [ -d "$DIR/entregas" ] && [ ! -L "$DIR/entregas" ]; then
  cp -rn "$DIR/entregas/." "$PORTAL/entregas/" || true   # -n: não sobrescreve o que já está no portal
  rm -rf "$DIR/entregas"
fi
ln -sfnT "$PORTAL/entregas" "$DIR/entregas"
# Entregas que vieram no pacote: só entram as que ainda não existem no portal (nunca sobrescreve).
if [ -d "$DIR/entregas-novas" ]; then cp -rn "$DIR/entregas-novas/." "$PORTAL/entregas/" || true; rm -rf "$DIR/entregas-novas"; fi
[ -L "$DIR/entregas" ] || { echo "Falhou ao ligar $DIR/entregas à pasta do portal"; exit 1; }

# 2. Endereço do portal e a chave da API (lida do .env do portal; fica só neste servidor).
PORTA="$(grep -E '^PORT=' "$PORTAL/.env" | cut -d= -f2)"; PORTA="${PORTA:-3500}"
BASE="$(grep -E '^AGENCIA_BASE_PATH=' "$PORTAL/.env" | cut -d= -f2)"
CHAVE="$(grep -E '^AGENCIA_API_KEY=' "$PORTAL/.env" | cut -d= -f2)"
[ -n "$CHAVE" ] || { echo "AGENCIA_API_KEY vazio no $PORTAL/.env"; exit 1; }
umask 077
printf 'export AGENCIA_URL=http://127.0.0.1:%s%s\nexport AGENCIA_API_KEY=%s\nexport AGENCIA_ENTREGAS=%s\n' "$PORTA" "$BASE" "$CHAVE" "$PORTAL/entregas" > "$DIR/.robos.env"
umask 022

# 3. Claude Code (o "cérebro" dos robôs).
if ! command -v claude >/dev/null && [ ! -x "$HOME/.local/bin/claude" ]; then
  echo "Instalando o Claude Code..."
  curl -fsSL https://claude.ai/install.sh | bash
fi

# Editor de vídeo (cortes, formato e legenda dos vídeos do menu Criação).
if ! command -v ffmpeg >/dev/null && command -v apt-get >/dev/null; then
  echo "Instalando o editor de vídeo (ffmpeg)..."
  (apt-get update -qq && apt-get install -y -qq ffmpeg) >/dev/null 2>&1 || echo "Aviso: não consegui instalar o ffmpeg (a edição de vídeo vira só plano de edição)."
fi

chmod +x "$DIR/expediente.sh" "$DIR/sala.sh"

# 4. O portal chama os robôs assim que chega um pedido (sem esperar o automático).
if grep -q '^AGENCIA_EXPEDIENTE=' "$PORTAL/.env"; then
  sed -i "s#^AGENCIA_EXPEDIENTE=.*#AGENCIA_EXPEDIENTE=$DIR/expediente.sh#" "$PORTAL/.env"
else
  printf '\n# Robôs: começam assim que chega um pedido\nAGENCIA_EXPEDIENTE=%s\n' "$DIR/expediente.sh" >> "$PORTAL/.env"
fi
command -v pm2 >/dev/null && pm2 restart agencia --update-env >/dev/null 2>&1 && echo "Portal reiniciado: os robôs começam assim que chega um pedido."

# 5. Automático a cada minuto, 24h, para ajustes e pedidos que chegam enquanto a equipe trabalha
#    (com a fila vazia, não chama ninguém e não gasta nada). Troca o agendamento antigo, se houver.
( crontab -l 2>/dev/null | grep -v 'robos/expediente.sh'; echo "* * * * * $DIR/expediente.sh" ) | crontab -
echo "Automático: confere a fila a cada minuto, 24 horas por dia."
echo
echo "Pronto. Falta:"
echo "  1) Entrar na sua conta do Claude (uma vez):   cd $DIR && claude"
echo "     (siga o link que aparecer, entre com a conta da agência e depois digite /exit)"
echo "  2) Testar um expediente:                        $DIR/expediente.sh"
echo "  3) Pronto: os robôs começam sozinhos quando chega um pedido (e conferem a fila a cada minuto, 24h)."
