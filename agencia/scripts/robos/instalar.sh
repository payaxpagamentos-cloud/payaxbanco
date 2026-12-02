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

chmod +x "$DIR/expediente.sh" "$DIR/sala.sh"
echo
echo "Pronto. Falta:"
echo "  1) Entrar na sua conta do Claude (uma vez):   cd $DIR && claude"
echo "     (siga o link que aparecer, entre com a conta da agência e depois digite /exit)"
echo "  2) Testar um expediente:                        $DIR/expediente.sh"
echo "  3) Deixar automático (de 2 em 2 horas, das 8h às 20h):"
echo "     (crontab -l 2>/dev/null; echo \"0 8-20/2 * * * $DIR/expediente.sh\") | crontab -"
