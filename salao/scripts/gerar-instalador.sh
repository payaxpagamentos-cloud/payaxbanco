#!/usr/bin/env bash
# Gera dist/instalar-ficoumarcado.sh: instalador de um arquivo só (site + sistema + dependências).
# No servidor (Ubuntu/Debian, como root):  bash instalar-ficoumarcado.sh ficoumarcado.com.br
set -euo pipefail
cd "$(dirname "$0")/.."
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
mkdir -p "$T/sistema" dist
cp -a server public package.json package-lock.json "$T/sistema/"
VER="$(date +%Y.%m.%d-%H%M)-$(git rev-parse --short HEAD 2>/dev/null || echo local)"
printf '{"versao":"%s","gerado_em":"%s"}\n' "$VER" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$T/sistema/versao.json"
cp -a site "$T/site"; rm -f "$T/site/README.md"
(cd "$T/sistema" && npm ci --omit=dev --no-audit --no-fund >/dev/null)
tar -czf "$T/pacote.tgz" -C "$T" sistema site
{ cat scripts/instalar-cabecalho.sh; base64 -w 76 "$T/pacote.tgz"; } > dist/instalar-ficoumarcado.sh
chmod +x dist/instalar-ficoumarcado.sh
echo "Instalador: dist/instalar-ficoumarcado.sh"
