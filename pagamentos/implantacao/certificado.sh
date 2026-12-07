#!/usr/bin/env bash
# PAY AX — instala no HestiaCP um certificado próprio (OV ou EV, comprado de uma certificadora) no lugar do
# certificado comum (Let's Encrypt). É o certificado que o banco parceiro exige no endereço do webhook.
#
# Como usar (como root):
#   1. Ponha na pasta /root/ssl-ov o que a certificadora entregou (o .zip, ou o .crt e o .ca-bundle).
#      A chave (.key) já está lá desde o pedido do certificado e NUNCA sai do servidor.
#   2. Rode:  bash /opt/payax/pagamentos/implantacao/certificado.sh
#
# O que o script faz, em ordem:
#   - acha, entre os arquivos da pasta, o certificado que casa com a chave e monta a cadeia da certificadora
#     (se a cadeia não veio, busca no endereço que o próprio certificado indica);
#   - confere: casa com a chave, cobre o endereço, está no prazo, tem a organização (OV/EV), a cadeia fecha;
#   - guarda uma cópia do certificado atual, desliga a renovação do Let's Encrypt só deste endereço e instala;
#   - confere pelo servidor que o endereço passou a entregar o certificado novo;
#   - se a instalação falhar, volta ao certificado anterior: o endereço não fica sem cadeado.
# Os outros endereços (site, ativação) continuam com o certificado comum, renovado pelo Hestia.
# Este certificado NÃO renova sozinho: perto do vencimento, peça a reemissão e rode este script de novo.
#
# Opções:
#   --dominio ENDEREÇO   endereço do certificado (padrão: o do sistema, lido da instalação)
#   --pasta PASTA        onde estão os arquivos da certificadora (padrão: /root/ssl-ov)
#   --chave ARQUIVO      a chave privada (padrão: PASTA/ENDEREÇO.key)
#   --so-conferir        só confere os arquivos; não instala nada
#   --conferir-em IP:PORTA  onde conferir o que o servidor entrega (padrão: o nginx do Hestia, porta 443)
set -uo pipefail
ENV="${PAYAX_ENV:-/etc/payax/pagamentos.env}"
export HESTIA="${HESTIA:-/usr/local/hestia}" PATH="$PATH:/usr/local/hestia/bin"
DOMINIO="" PASTA="/root/ssl-ov" CHAVE="" SO_CONFERIR=0 CONFERIR_EM=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dominio) DOMINIO="${2:-}"; shift 2 ;;
    --pasta) PASTA="${2:-}"; shift 2 ;;
    --chave) CHAVE="${2:-}"; shift 2 ;;
    --so-conferir) SO_CONFERIR=1; shift ;;
    --conferir-em) CONFERIR_EM="${2:-}"; shift 2 ;;
    -h|--help|--ajuda) sed -n '2,/^set -uo/p' "$0" | sed '$d; s/^# \{0,1\}//'; exit 0 ;;
    *) echo "Opção desconhecida: $1 (veja --ajuda)" >&2; exit 2 ;;
  esac
done

passo() { printf '\n\033[1;34m== %s\033[0m\n' "$*"; }
ok()    { printf '  \033[1;32mOK\033[0m     %s\n' "$*"; }
aviso() { printf '  \033[1;33mAVISO\033[0m  %s\n' "$*"; }
erro()  { printf '  \033[1;31mERRO\033[0m   %s\n' "$*" >&2; exit 1; }

[[ $EUID -eq 0 ]] || erro "rode como root."
command -v openssl >/dev/null || erro "o openssl não está instalado."
if [[ -z "$DOMINIO" && -r "$ENV" ]]; then
  DOMINIO="$(grep -E '^PAYAX_URL_PUBLICA=' "$ENV" | cut -d= -f2- | sed 's#^https\?://##; s#/.*##')"
fi
[[ "$DOMINIO" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]] || erro "informe o endereço: --dominio pagamentos.exemplo.com.br"
[[ -d "$PASTA" ]] || erro "a pasta $PASTA não existe."
CHAVE="${CHAVE:-$PASTA/$DOMINIO.key}"
[[ -r "$CHAVE" ]] || erro "não achei a chave em $CHAVE (é a que foi gerada junto com o pedido do certificado)."
grep -q 'ENCRYPTED' "$CHAVE" && erro "a chave tem senha; o Hestia só aceita chave sem senha."
[[ "$(grep -c 'PRIVATE KEY' "$CHAVE")" -eq 2 ]] || erro "o arquivo $CHAVE não é uma chave privada."
PUB="$(openssl pkey -in "$CHAVE" -pubout 2>/dev/null | openssl sha256 | awk '{print $NF}')"
[[ -n "$PUB" ]] || erro "não consegui ler a chave $CHAVE."

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/bruto" "$TMP/monte" "$TMP/zip" "$TMP/instalar"

impressao()    { openssl x509 -in "$1" -noout -fingerprint -sha256 2>/dev/null | cut -d= -f2; }
campo_cert()   { openssl x509 -in "$1" -noout "-$2" -nameopt multiline 2>/dev/null | sed -n "s/^ *$3 *= //p" | head -1; }
autoassinado() { [[ "$(openssl x509 -in "$1" -noout -subject_hash)" == "$(openssl x509 -in "$1" -noout -issuer_hash)" ]]; }
# $1 emitiu $2? (mesmo nome e a assinatura confere; não olha prazo aqui)
emitiu() {
  [[ "$(openssl x509 -in "$1" -noout -subject_hash 2>/dev/null)" == "$(openssl x509 -in "$2" -noout -issuer_hash 2>/dev/null)" ]] || return 1
  openssl verify -no-CAfile -no-CApath -partial_chain -no_check_time -trusted "$1" "$2" >/dev/null 2>&1
}

# Põe no monte todos os certificados de um arquivo: texto (um ou vários), binário (DER) ou pacote PKCS#7.
# Só os blocos de certificado são copiados; chave privada, se houver no arquivo, fica de fora.
N=0
receber() {
  local arq="$1" pem="" c imp
  if grep -q -- '-----BEGIN CERTIFICATE-----' "$arq" 2>/dev/null; then pem="$(tr -d '\r' < "$arq")"
  elif grep -q -- '-----BEGIN PKCS7-----' "$arq" 2>/dev/null; then pem="$(openssl pkcs7 -print_certs -in "$arq" 2>/dev/null)"
  else pem="$(openssl x509 -inform DER -in "$arq" 2>/dev/null || openssl pkcs7 -inform DER -print_certs -in "$arq" 2>/dev/null)"; fi
  [[ -n "$pem" ]] || return 0
  N=$((N + 1))
  awk -v p="$TMP/bruto/$N" '/-----BEGIN CERTIFICATE-----/{n++; f=sprintf("%s-%02d.pem", p, n)} f{print > f} /-----END CERTIFICATE-----/{if (f) close(f); f=""}' <<<"$pem"
  for c in "$TMP/bruto/$N"-*.pem; do
    [[ -e "$c" ]] || continue
    imp="$(impressao "$c" | tr -d ':')"; [[ -n "$imp" ]] || continue
    openssl x509 -in "$c" -out "$TMP/monte/$imp.pem" 2>/dev/null
  done
}

passo "Lendo os arquivos de $PASTA"
z=0
while IFS= read -r -d '' arq; do
  z=$((z + 1)); mkdir -p "$TMP/zip/$z"
  if command -v unzip >/dev/null; then unzip -o -q "$arq" -d "$TMP/zip/$z" 2>/dev/null
  elif command -v python3 >/dev/null; then python3 -I -m zipfile -e "$arq" "$TMP/zip/$z" 2>/dev/null
  else aviso "sem unzip para abrir $(basename "$arq"): instale (apt-get install -y unzip) ou extraia os arquivos na pasta"; fi
done < <(find "$PASTA" -maxdepth 1 -type f -iname '*.zip' -size -5120k -print0)
while IFS= read -r -d '' arq; do receber "$arq"; done \
  < <(find "$PASTA" -maxdepth 1 -type f ! -iname '*.key' ! -iname '*.csr' ! -iname '*.zip' -size -1024k -print0; \
      find "$TMP/zip" -type f ! -iname '*.key' -size -1024k -print0)

# O certificado do endereço é o que tem a mesma chave pública da chave do servidor (o mais novo, se houver mais de um).
FOLHA="" fim_folha=0
for c in "$TMP/monte"/*.pem; do
  [[ -e "$c" ]] || continue
  [[ "$(openssl x509 -in "$c" -noout -pubkey 2>/dev/null | openssl sha256 | awk '{print $NF}')" == "$PUB" ]] || continue
  fim="$(date -d "$(openssl x509 -in "$c" -noout -enddate | cut -d= -f2)" +%s 2>/dev/null || echo 0)"
  if (( fim > fim_folha )); then FOLHA="$c"; fim_folha="$fim"; fi
done
if [[ -z "$FOLHA" ]]; then
  achados="$(find "$TMP/monte" -name '*.pem' | wc -l)"
  if (( achados == 0 )); then erro "não há certificado em $PASTA: ponha lá o arquivo que a certificadora entregou (.zip ou .crt) e rode de novo."
  else erro "nenhum dos $achados certificados de $PASTA casa com a chave $CHAVE: o certificado emitido precisa ser o do pedido (CSR) feito neste servidor."; fi
fi
ok "certificado encontrado: $(campo_cert "$FOLHA" subject commonName)"

passo "Conferindo o certificado"
autoassinado "$FOLHA" && erro "o certificado é autoassinado (não foi emitido por uma certificadora)."
openssl x509 -in "$FOLHA" -noout -checkhost "$DOMINIO" 2>/dev/null | grep -q 'does match' \
  || erro "o certificado não cobre o endereço $DOMINIO."
ok "cobre o endereço $DOMINIO"
inicio="$(date -d "$(openssl x509 -in "$FOLHA" -noout -startdate | cut -d= -f2)" +%s)"
(( inicio <= $(date +%s) )) || erro "o certificado só vale a partir de $(date -d "@$inicio" '+%d/%m/%Y %H:%M') (confira o relógio do servidor)."
openssl x509 -in "$FOLHA" -noout -checkend 0 >/dev/null 2>&1 || erro "o certificado está VENCIDO desde $(date -d "@$fim_folha" +%d/%m/%Y): peça a reemissão."
dias=$(( (fim_folha - $(date +%s)) / 86400 ))
ok "no prazo: vale até $(date -d "@$fim_folha" +%d/%m/%Y) ($dias dias)"
ORGANIZACAO="$(campo_cert "$FOLHA" subject organizationName)"
[[ -n "$ORGANIZACAO" ]] || erro "o certificado não traz o nome da organização: é um certificado comum (DV). O banco pede OV ou EV."
ok "organização validada: $ORGANIZACAO"
EMISSOR="$(campo_cert "$FOLHA" issuer organizationName)"; EMISSOR="${EMISSOR:-$(campo_cert "$FOLHA" issuer commonName)}"

# Cadeia: os certificados da certificadora entre o do endereço e a raiz, na ordem. A raiz fica de fora.
busca_emissor() {
  local url; url="$(openssl x509 -in "$1" -noout -ext authorityInfoAccess 2>/dev/null | sed -n 's/.*CA Issuers - URI://p' | head -1)"
  [[ "$url" == http://* || "$url" == https://* ]] || return 1
  curl -fsSL --max-time 20 -o "$TMP/emissor.bin" "$url" 2>/dev/null || return 1
  receber "$TMP/emissor.bin"
}
CADEIA="$TMP/cadeia.pem"; : > "$CADEIA"; usados=" $FOLHA "; atual="$FOLHA"; BUSCOU=0
fecha() { openssl verify -purpose sslserver ${1:+-untrusted "$1"} "$FOLHA" >/dev/null 2>&1; }
for _ in 1 2 3 4 5 6; do
  proximo="" raiz_no_monte=0
  for tentativa in 1 2; do
    for c in "$TMP/monte"/*.pem; do
      [[ "$usados" == *" $c "* ]] && continue
      emitiu "$c" "$atual" || continue
      if autoassinado "$c"; then raiz_no_monte=1; else proximo="$c"; break; fi
    done
    [[ -n "$proximo" || $raiz_no_monte -eq 1 || $tentativa -eq 2 ]] && break
    # Nada na pasta: se a cadeia já fecha com as raízes do servidor, acabou; senão busca o emissor indicado no certificado.
    if [[ -s "$CADEIA" ]]; then fecha "$CADEIA" && break; else fecha "" && break; fi
    busca_emissor "$atual" && BUSCOU=1 || break
  done
  [[ -n "$proximo" ]] || break
  cat "$proximo" >> "$CADEIA"; usados+="$proximo "; atual="$proximo"
done
if [[ -s "$CADEIA" ]]; then resultado="$(openssl verify -purpose sslserver -untrusted "$CADEIA" "$FOLHA" 2>&1)"
else resultado="$(openssl verify -purpose sslserver "$FOLHA" 2>&1)"; fi
if [[ $? -ne 0 ]]; then
  printf '%s\n' "$resultado" | sed 's/^/         /' >&2
  erro "a cadeia da certificadora não fecha: ponha em $PASTA também o arquivo de cadeia (.ca-bundle) que veio com o certificado."
fi
elos="$(grep -c 'BEGIN CERTIFICATE' "$CADEIA" || true)"
ok "cadeia da certificadora confere ($EMISSOR; $elos certificado(s) intermediário(s))"
[[ $BUSCOU -eq 1 ]] && aviso "parte da cadeia não estava na pasta e foi buscada no endereço indicado pelo certificado"

cp "$FOLHA" "$TMP/instalar/$DOMINIO.crt"
install -m 600 "$CHAVE" "$TMP/instalar/$DOMINIO.key"
[[ -s "$CADEIA" ]] && cp "$CADEIA" "$TMP/instalar/$DOMINIO.ca"
IMPRESSAO="$(impressao "$FOLHA")"

if [[ $SO_CONFERIR -eq 1 ]]; then
  printf '\n\033[1;32mArquivos conferidos.\033[0m Nada foi instalado (--so-conferir).\n'; exit 0
fi

# ------------------------------------------------------------------ Instalação no Hestia
command -v v-add-web-domain-ssl >/dev/null || erro "este servidor não tem o HestiaCP (o script instala o certificado pelo Hestia)."
U="$(v-search-domain-owner "$DOMINIO" web 2>/dev/null || true)"
[[ -n "$U" ]] || erro "o endereço $DOMINIO não existe no Hestia: instale o sistema antes (implantacao/instalar.sh)."
campo() { v-list-web-domain "$U" "$DOMINIO" json 2>/dev/null | sed -n "s/.*\"$1\": *\"\\([^\"]*\\)\".*/\\1/p" | head -1; }
TINHA_SSL="$(campo SSL)"; ERA_LE="$(campo LETSENCRYPT)"; APELIDOS="$(campo ALIAS)"
CASA="$(getent passwd "$U" | cut -d: -f6)"; CASA="${CASA:-/home/$U}"
INSTALADO="$CASA/conf/web/$DOMINIO/ssl"
if [[ -z "$CONFERIR_EM" ]]; then
  ip="$(v-list-sys-ips plain 2>/dev/null | awk '{print $1}' | head -1)"; CONFERIR_EM="${ip:-$(hostname -I | awk '{print $1}')}:443"
fi

# O que o servidor entrega agora no endereço: a impressão digital e se a cadeia confere para quem acessa.
servido() { echo | openssl s_client -servername "$DOMINIO" -connect "$CONFERIR_EM" 2>/dev/null | openssl x509 -noout -fingerprint -sha256 2>/dev/null | cut -d= -f2; }
confere_no_servidor() {
  local saida
  for _ in $(seq 1 15); do
    if [[ "$(servido)" == "$IMPRESSAO" ]]; then
      saida="$(echo | openssl s_client -servername "$DOMINIO" -verify_hostname "$DOMINIO" -connect "$CONFERIR_EM" 2>/dev/null)"
      grep -q 'Verify return code: 0 (ok)' <<<"$saida" && return 0
    fi
    sleep 1
  done
  return 1
}

passo "Instalando em $DOMINIO (Hestia, usuário $U)"
COPIA=""
if [[ -s "$INSTALADO/$DOMINIO.crt" && -s "$INSTALADO/$DOMINIO.key" ]]; then
  COPIA="$PASTA/anterior-$(date +%Y%m%d-%H%M%S)"
  mkdir -p "$COPIA" && chmod 700 "$COPIA" && cp -p "$INSTALADO/$DOMINIO".* "$COPIA/" && chmod 600 "$COPIA"/* \
    && ok "cópia do certificado atual em $COPIA" || { aviso "não consegui guardar a cópia do certificado atual"; COPIA=""; }
fi

# Volta ao que havia antes: o Let's Encrypt (emite de novo) ou os arquivos guardados na cópia.
voltar() {
  aviso "voltando ao certificado anterior"
  v-delete-web-domain-ssl "$U" "$DOMINIO" no >/dev/null 2>&1 || true
  if [[ "$ERA_LE" == yes ]] && v-add-letsencrypt-domain "$U" "$DOMINIO" "$APELIDOS" >/dev/null 2>&1; then :
  elif [[ -n "$COPIA" ]] && v-add-web-domain-ssl "$U" "$DOMINIO" "$COPIA" same yes >/dev/null 2>&1; then :
  else printf '  \033[1;31mERRO\033[0m   não consegui voltar sozinho. Rode: bash %s/verificar.sh\n' "$(dirname "$0")" >&2; return 1; fi
  v-add-web-domain-ssl-force "$U" "$DOMINIO" >/dev/null 2>&1 || true
  ok "certificado anterior de volta em $DOMINIO"
}

if [[ "$TINHA_SSL" == yes && "$ERA_LE" != yes && "$(impressao "$INSTALADO/$DOMINIO.crt" 2>/dev/null)" == "$IMPRESSAO" ]]; then
  ok "este certificado já está instalado no Hestia"
else
  if [[ "$TINHA_SSL" == yes && "$ERA_LE" == yes ]]; then
    # Tira o Let's Encrypt só deste endereço: sem isso, a renovação automática do Hestia trocaria o certificado de volta.
    saida="$(v-delete-letsencrypt-domain "$U" "$DOMINIO" no 2>&1)" || erro "o Hestia não desligou o Let's Encrypt de $DOMINIO: $saida"
    ok "renovação automática do Let's Encrypt desligada só em $DOMINIO"
    saida="$(v-add-web-domain-ssl "$U" "$DOMINIO" "$TMP/instalar" same yes 2>&1)"; rc=$?
  elif [[ "$TINHA_SSL" == yes ]]; then
    saida="$(v-change-web-domain-sslcert "$U" "$DOMINIO" "$TMP/instalar" yes 2>&1)"; rc=$?
  else
    saida="$(v-add-web-domain-ssl "$U" "$DOMINIO" "$TMP/instalar" same yes 2>&1)"; rc=$?
  fi
  if [[ $rc -ne 0 ]]; then
    printf '  \033[1;31mERRO\033[0m   o Hestia recusou o certificado: %s\n' "$saida" >&2
    voltar; exit 1
  fi
  ok "certificado entregue ao Hestia"
fi
v-add-web-domain-ssl-force "$U" "$DOMINIO" >/dev/null 2>&1 || true

passo "Conferindo o que o servidor entrega"
if confere_no_servidor; then
  ok "$DOMINIO já entrega o certificado novo, com a cadeia completa"
else
  printf '  \033[1;31mERRO\033[0m   o servidor não passou a entregar o certificado novo em %s (%s).\n' "$DOMINIO" "$CONFERIR_EM" >&2
  voltar; exit 1
fi

printf '\n\033[1;32mCertificado próprio no ar em https://%s\033[0m\n' "$DOMINIO"
cat <<FIM
  Organização: $ORGANIZACAO
  Emissor:     $EMISSOR
  Validade:    até $(date -d "@$fim_folha" +%d/%m/%Y) ($dias dias). NÃO renova sozinho.

Próximos passos:
  1. Enviar ao banco o certificado (o arquivo público, .crt, que a certificadora entregou) com o endereço
     do webhook, para o cadastro. A chave (.key) nunca é enviada a ninguém.
  2. Uns 45 dias antes do vencimento: pedir a reemissão à certificadora, pôr o arquivo novo em $PASTA,
     rodar este script de novo e avisar o banco. O verificar.sh lembra quando chegar a hora.
FIM
exit 0
