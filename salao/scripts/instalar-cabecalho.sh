#!/usr/bin/env bash
# Ficou Marcado — instalação do site e do sistema num servidor Ubuntu/Debian.
# Uso (como root):  bash instalar-ficoumarcado.sh [dominio]      (padrão: ficoumarcado.com.br)
#   Site:    https://DOMINIO  e  https://www.DOMINIO
#   Sistema: https://app.DOMINIO
# Pode rodar de novo para atualizar: o banco de dados e o .env são mantidos.
set -euo pipefail
DOMINIO="${1:-ficoumarcado.com.br}"
BASE=/opt/ficoumarcado
SITE=/var/www/ficoumarcado
ok()  { printf '\033[1;32m✔ %s\033[0m\n' "$*"; }
etapa() { printf '\n\033[1;36m▶ %s\033[0m\n' "$*"; }
erro() { printf '\033[1;31m✖ %s\033[0m\n' "$*"; exit 1; }

[ "$(id -u)" = 0 ] || erro "Rode como root:  sudo bash $0 $DOMINIO"
. /etc/os-release
case "${ID:-}${ID_LIKE:-}" in *debian*|*ubuntu*) ;; *) erro "Este instalador é para Ubuntu ou Debian (encontrado: ${PRETTY_NAME:-?})." ;; esac
export DEBIAN_FRONTEND=noninteractive

etapa "Conferindo as portas 80 e 443"
if command -v ss >/dev/null; then
  OCUPA=$(ss -ltnpH '( sport = :80 or sport = :443 )' 2>/dev/null | grep -v caddy || true)
  [ -z "$OCUPA" ] || erro "Outro programa já usa a porta 80/443 (veja abaixo). Pare-o (ex.: systemctl disable --now nginx apache2) e rode de novo.
$OCUPA"
fi
ok "Portas livres"

etapa "Instalando pacotes do sistema"
apt-get update -qq
apt-get install -y -qq curl ca-certificates gnupg debian-keyring debian-archive-keyring apt-transport-https openssl tar unzip >/dev/null
if ! command -v node >/dev/null || ! node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)'; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
fi
ok "Node.js $(node -v)"
if ! command -v caddy >/dev/null; then
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -qq && apt-get install -y -qq caddy >/dev/null
fi
ok "Caddy $(caddy version | cut -d' ' -f1) (HTTPS automático)"

etapa "Copiando o site e o sistema"
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
LINHA=$(awk '/^__PACOTE__$/{print NR+1; exit}' "$0")
tail -n +"$LINHA" "$0" | base64 -d | tar -xz -C "$TMP"
id ficoumarcado >/dev/null 2>&1 || useradd --system --home "$BASE" --shell /usr/sbin/nologin ficoumarcado
mkdir -p "$BASE/sistema/data"
rm -rf "$BASE/sistema/server" "$BASE/sistema/public" "$BASE/sistema/node_modules"
cp -a "$TMP/sistema/." "$BASE/sistema/"
mkdir -p "$(dirname "$SITE")"; rm -rf "$SITE"; cp -a "$TMP/site" "$SITE"
sed -i "s#app\.ficoumarcado\.com\.br#app.$DOMINIO#g" "$SITE/index.html"
ok "Arquivos em $BASE/sistema e $SITE"

ENV="$BASE/sistema/.env"
if [ ! -f "$ENV" ]; then
  SENHA=$(openssl rand -base64 24 | tr -dc 'A-Za-z0-9' | head -c 16)
  cat > "$ENV" <<CFG
NODE_ENV=production
PORT=3400
SALAO_BASE_PATH=
SALAO_SECRET=$(openssl rand -hex 32)
SALAO_MULTI=1
SALAO_MASTER_EMAIL=master@$DOMINIO
SALAO_MASTER_SENHA=$SENHA
SALAO_MASTER_NOME=Master Ficou Marcado
SALAO_SUPORTE=WhatsApp (11) 94335-5979
SALAO_TRUST_PROXY=1
SALAO_FUSO=America/Sao_Paulo
SALAO_SITE_DIR=$SITE
SALAO_DOMINIO=$DOMINIO
CFG
  printf 'Ficou Marcado — acesso inicial\n\nSistema: https://app.%s\nPainel master: master@%s\nSenha: %s\n' "$DOMINIO" "$DOMINIO" "$SENHA" > /root/ficoumarcado-acesso.txt
  chmod 600 /root/ficoumarcado-acesso.txt
  NOVO=1
else
  NOVO=0
  # Atualização pelo painel (Configuração > Segurança > Atualizar o sistema) precisa saber onde fica o site.
  grep -q '^SALAO_SITE_DIR=' "$ENV" || echo "SALAO_SITE_DIR=$SITE" >> "$ENV"
  grep -q '^SALAO_DOMINIO=' "$ENV" || echo "SALAO_DOMINIO=$DOMINIO" >> "$ENV"
fi
chown -R ficoumarcado:ficoumarcado "$BASE" "$SITE"; chmod 600 "$ENV"

etapa "Serviço do sistema (reinicia sozinho)"
cat > /etc/systemd/system/ficoumarcado.service <<UNIT
[Unit]
Description=Ficou Marcado (sistema)
After=network-online.target
Wants=network-online.target

[Service]
User=ficoumarcado
WorkingDirectory=$BASE/sistema
EnvironmentFile=$ENV
ExecStart=$(command -v node) --disable-warning=ExperimentalWarning server/index.js
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=full
ReadWritePaths=$BASE/sistema/data

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable -q ficoumarcado
systemctl restart ficoumarcado
for i in $(seq 1 20); do curl -fs http://127.0.0.1:3400/api/saude >/dev/null && break; sleep 1; done
curl -fs http://127.0.0.1:3400/api/saude >/dev/null || { journalctl -u ficoumarcado -n 30 --no-pager; erro "O sistema não respondeu."; }
ok "Sistema rodando na porta 3400"

etapa "Site e HTTPS"
IP=$(curl -fs4 -m 8 https://api.ipify.org 2>/dev/null || hostname -I | cut -d' ' -f1)
[ -f /etc/caddy/Caddyfile ] && cp /etc/caddy/Caddyfile "/etc/caddy/Caddyfile.antes-ficoumarcado.$(date +%s)"
cat > /etc/caddy/Caddyfile <<CADDY
$DOMINIO {
	root * $SITE
	encode zstd gzip
	file_server
	@estaticos path *.css *.js *.webp *.png *.jpg *.woff2 *.svg
	header @estaticos Cache-Control "public, max-age=604800"
}

www.$DOMINIO {
	redir https://$DOMINIO{uri} permanent
}

app.$DOMINIO {
	encode zstd gzip
	reverse_proxy 127.0.0.1:3400
}

# Acesso pelo IP, sem cadeado (útil enquanto o DNS não aponta): sistema na porta 80, site na 8080.
http://$IP {
	encode zstd gzip
	reverse_proxy 127.0.0.1:3400
}

http://$IP:8080 {
	root * $SITE
	encode zstd gzip
	file_server
}
CADDY
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1 || erro "Configuração do Caddy inválida."
systemctl enable -q caddy
systemctl reload caddy 2>/dev/null || systemctl restart caddy
ok "Caddy configurado"

if command -v ufw >/dev/null && ufw status | grep -q "Status: active"; then
  ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null; ufw allow 8080/tcp >/dev/null; ok "Firewall: portas 80 e 443 liberadas"
fi

printf '\n\033[1;32m══════════ PRONTO ══════════\033[0m\n'
echo "Site:     https://$DOMINIO"
echo "Sistema:  https://app.$DOMINIO"
echo "Pelo IP (sem cadeado): sistema http://$IP  ·  site http://$IP:8080"
if [ "$NOVO" = 1 ]; then
  echo "Painel master: master@$DOMINIO"
  echo "Senha:         $SENHA      (guardada também em /root/ficoumarcado-acesso.txt)"
else
  echo "Atualização feita: banco de dados e senhas mantidos (veja /root/ficoumarcado-acesso.txt)."
fi
echo
echo "No registro.br, o domínio $DOMINIO precisa apontar para este servidor ($IP):"
echo "   @ (vazio)  A  $IP"
echo "   www        A  $IP"
echo "   app        A  $IP"
echo "O cadeado (HTTPS) é emitido sozinho assim que o DNS propagar (de minutos até algumas horas)."
exit 0
__PACOTE__
