#!/usr/bin/env bash
# Instala a Evolution API (WhatsApp) no MESMO servidor do Ficou Marcado e já liga no painel master.
# Uso (como root, depois do instalar-ficoumarcado.sh):  bash instalar-evolution.sh
# Pode rodar de novo: a chave e as conexões dos salões são mantidas.
set -euo pipefail

DIR=/opt/evolution
PORTA=8081                      # só no próprio servidor (127.0.0.1); não fica aberta na internet
REPO=evoapicloud/evolution-api
# Versões estáveis, da mais nova para a mais antiga (versões -rc são de teste e ficam de fora).
VERSOES="2.3.7 v2.3.7 2.3.6 v2.3.6 2.3.5 v2.3.5 latest"
MASTER_DB=/opt/ficoumarcado/sistema/data/master.db

etapa() { printf '\n\033[1;36m▶ %s\033[0m\n' "$1"; }
ok() { printf '  \033[32m✓\033[0m %s\n' "$1"; }
erro() { printf '\n\033[31m✗ %s\033[0m\n' "$1"; exit 1; }

[ "$(id -u)" = 0 ] || erro "Rode como root (sudo bash instalar-evolution.sh)."
[ -f "$MASTER_DB" ] || erro "Ficou Marcado não encontrado em /opt/ficoumarcado. Rode antes o instalar-ficoumarcado.sh."

etapa "Docker"
if ! command -v docker >/dev/null || ! docker compose version >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | sh >/dev/null
fi
systemctl enable -q --now docker
ok "$(docker --version)"

etapa "Escolhendo a versão estável da Evolution"
mkdir -p "$DIR"
IMAGEM=$(grep -s '^IMAGEM=' "$DIR/versao" | cut -d= -f2 || true)
if [ -z "$IMAGEM" ]; then
  for t in $VERSOES; do
    if docker pull -q "$REPO:$t" >/dev/null 2>&1; then IMAGEM="$REPO:$t"; break; fi
  done
  [ -n "$IMAGEM" ] || erro "Não consegui baixar a Evolution do Docker Hub. Confira a internet do servidor."
  echo "IMAGEM=$IMAGEM" > "$DIR/versao"
fi
ok "$IMAGEM"

etapa "Configuração da Evolution"
if [ ! -f "$DIR/.env" ]; then
  cat > "$DIR/.env" <<CFG
CHAVE=$(openssl rand -hex 24)
PG_SENHA=$(openssl rand -hex 16)
CFG
  chmod 600 "$DIR/.env"
fi
# shellcheck disable=SC1091
. "$DIR/.env"

cat > "$DIR/docker-compose.yml" <<YML
services:
  postgres:
    image: postgres:15
    restart: always
    environment:
      POSTGRES_USER: evolution
      POSTGRES_PASSWORD: \${PG_SENHA}
      POSTGRES_DB: evolution
    ports:
      - "127.0.0.1:5433:5432"
    volumes:
      - pg:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U evolution"]
      interval: 5s
      retries: 20

  evolution:
    image: $IMAGEM
    restart: always
    network_mode: host          # fala com o sistema em 127.0.0.1:3400 sem expor nada
    depends_on:
      postgres:
        condition: service_healthy
    environment:
      SERVER_TYPE: http
      SERVER_PORT: "$PORTA"
      SERVER_URL: http://127.0.0.1:$PORTA
      AUTHENTICATION_API_KEY: \${CHAVE}
      AUTHENTICATION_EXPOSE_IN_FETCH_INSTANCES: "true"
      DATABASE_ENABLED: "true"
      DATABASE_PROVIDER: postgresql
      DATABASE_CONNECTION_URI: postgresql://evolution:\${PG_SENHA}@127.0.0.1:5433/evolution?schema=public
      DATABASE_CONNECTION_CLIENT_NAME: ficoumarcado
      DATABASE_SAVE_DATA_INSTANCE: "true"
      DATABASE_SAVE_DATA_NEW_MESSAGE: "false"
      DATABASE_SAVE_MESSAGE_UPDATE: "false"
      DATABASE_SAVE_DATA_CONTACTS: "false"
      DATABASE_SAVE_DATA_CHATS: "false"
      CACHE_REDIS_ENABLED: "false"
      CACHE_LOCAL_ENABLED: "true"
      DEL_INSTANCE: "false"
      QRCODE_LIMIT: "30"
      LANGUAGE: pt-BR
      LOG_LEVEL: ERROR,WARN
    volumes:
      - instancias:/evolution/instances

volumes:
  pg:
  instancias:
YML
ok "Arquivos em $DIR"

etapa "Subindo a Evolution (a primeira vez baixa as imagens, leva alguns minutos)"
cd "$DIR"
docker compose pull -q
docker compose up -d
for i in $(seq 1 90); do curl -fs "http://127.0.0.1:$PORTA/" >/dev/null 2>&1 && break; sleep 2; done
curl -fs "http://127.0.0.1:$PORTA/" >/dev/null 2>&1 || { docker compose logs --tail 40 evolution; erro "A Evolution não respondeu."; }
ok "Evolution rodando em 127.0.0.1:$PORTA"

etapa "Ligando no painel master"
cd /opt/ficoumarcado/sistema
sudo -u ficoumarcado env URL="http://127.0.0.1:$PORTA" CHAVE="$CHAVE" node --disable-warning=ExperimentalWarning -e '
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.argv[1]);
const s = db.prepare("INSERT INTO master_config (chave, valor) VALUES (?, ?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor");
s.run("evolution_url", process.env.URL);
s.run("evolution_apikey", process.env.CHAVE);
s.run("publico_url", "http://127.0.0.1:3400");
' "$MASTER_DB"
systemctl restart ficoumarcado
ok "Configuração → WhatsApp já preenchida"

printf '\n\033[1;32mPRONTO!\033[0m A Evolution está ligada.\n'
printf 'Agora cada salão entra em WhatsApp no sistema e lê o QR Code com o celular do salão.\n'
printf 'A chave fica guardada em %s/.env (não precisa digitar em lugar nenhum).\n\n' "$DIR"
