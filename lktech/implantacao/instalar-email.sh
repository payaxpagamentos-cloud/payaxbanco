#!/usr/bin/env bash
# Servidor de e-mail da LK TECH no mesmo VPS do site.
#
# Uso (depois do site instalado, de dentro da pasta lktech):
#   sudo bash implantacao/instalar-email.sh
#
# Instala e configura:
#   - Postfix (envio e recebimento) e Dovecot (caixas, IMAP para celular/Outlook)
#   - OpenDKIM (assinatura dos e-mails, para não cair no spam)
#   - Roundcube (webmail em https://mail.DOMINIO, HTTPS pelo Caddy do site)
#   - Fail2ban (bloqueia quem tenta adivinhar senhas)
#   - Auditoria: o administrador abre qualquer caixa pelo painel (botão Ver), só leitura, com registro
# As contas são criadas no painel do site (menu "E-mails") ou com: lktech-email criar NOME
# Pode ser executado de novo para atualizar: as caixas e as mensagens são mantidas.
set -Eeuo pipefail

ROUNDCUBE_VERSAO=1.6.22
ROUNDCUBE_SHA256=09bb4c7f0cf24039e28c73f349d5eb99a1297a423c886230fd8d4e32b091b1c2
CONFIG=/etc/lktech.env
APP=/opt/lktech
DADOS=/var/lib/lktech
PASTA_EMAIL=$DADOS/email
CERTS=/etc/ssl/lktech-mail
CADDY_CERTS=/var/lib/caddy/.local/share/caddy/certificates
RC=/var/www/roundcube
RC_DADOS=/var/lib/roundcube

passo() { printf '\n\033[1;33m==> %s\033[0m\n' "$1"; }
erro() { printf '\n\033[1;31mERRO: %s\033[0m\n' "$1" >&2; exit 1; }
trap 'erro "A instalação parou na linha $LINENO. Veja a mensagem acima e rode o comando de novo."' ERR

[ "$(id -u)" -eq 0 ] || erro "Execute com sudo."
[ -f "$CONFIG" ] && [ -d "$APP" ] || erro "Instale o site primeiro (implantacao/instalar.sh)."
DOMINIO="$(sed -n 's#^PUBLIC_ORIGIN=https://\(www\.\)\{0,1\}##p' "$CONFIG" | head -1)"
[ -n "$DOMINIO" ] || erro "Não encontrei o domínio em $CONFIG (PUBLIC_ORIGIN)."
HOST="mail.$DOMINIO"
echo "Domínio: $DOMINIO    Servidor de e-mail: $HOST"

passo "Instalando os programas"
export DEBIAN_FRONTEND=noninteractive
echo "postfix postfix/main_mailer_type select Internet Site" | debconf-set-selections
echo "postfix postfix/mailname string $HOST" | debconf-set-selections
APT=(-y -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold --no-install-recommends)
apt-get update -y
apt-get install "${APT[@]}" postfix postfix-pcre dovecot-core dovecot-imapd dovecot-lmtpd opendkim opendkim-tools \
  fail2ban python3-systemd php-fpm php-sqlite3 php-mbstring php-intl php-xml php-zip php-gd php-curl ca-certificates curl
command -v apache2 >/dev/null && erro "O Apache foi instalado junto e conflita com o site. Avise o suporte."
PHPV="$(php -r 'echo PHP_MAJOR_VERSION.".".PHP_MINOR_VERSION;')"
echo "PHP $PHPV"

passo "Usuário e pastas das caixas de e-mail"
getent group vmail >/dev/null || groupadd --system --gid 5000 vmail
id vmail >/dev/null 2>&1 || useradd --system --uid 5000 --gid vmail --home /var/mail/vhosts --shell /usr/sbin/nologin vmail
install -d -o vmail -g vmail -m 770 /var/mail/vhosts
install -d -o lktech -g lktech -m 750 "$PASTA_EMAIL"
install -d -m 755 "$CERTS"
if [ ! -s "$CERTS/cert.pem" ] || ! openssl x509 -checkend 432000 -noout -in "$CERTS/cert.pem" >/dev/null 2>&1; then
  # certificado provisório até o Caddy emitir o oficial (troca automática)
  openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj "/CN=$HOST" -keyout "$CERTS/key.pem" -out "$CERTS/cert.pem" 2>/dev/null
  chmod 600 "$CERTS/key.pem"
fi

passo "Ligando o painel do site ao e-mail"
for par in "EMAIL_DOMAIN=$DOMINIO" "EMAIL_DIR=$PASTA_EMAIL"; do
  chave="${par%%=*}"
  if grep -q "^$chave=" "$CONFIG"; then sed -i "s#^$chave=.*#$par#" "$CONFIG"; else echo "$par" >> "$CONFIG"; fi
done
runuser -u lktech -- /usr/bin/node --env-file="$CONFIG" "$APP/scripts/email.mjs" exportar
for f in dovecot-users dovecot-master vmailbox virtual; do runuser -u lktech -- touch "$PASTA_EMAIL/$f"; done
systemctl restart lktech

cat > /usr/local/bin/lktech-email <<EOF
#!/usr/bin/env bash
# Contas de e-mail: lktech-email listar | criar NOME | senha EMAIL | remover EMAIL
exec runuser -u lktech -- /usr/bin/node --env-file=$CONFIG $APP/scripts/email.mjs "\$@"
EOF
chmod 755 /usr/local/bin/lktech-email

# Copia as contas do painel para o Postfix/Dovecot sempre que mudam
DOM_RE="${DOMINIO//./\\.}"
cat > /usr/local/sbin/lktech-email-sync <<EOF
#!/usr/bin/env bash
# Copia as contas exportadas pelo site, lendo como o usuário do site e aceitando só linhas válidas.
set -euo pipefail
ler() { runuser -u lktech -- cat "$PASTA_EMAIL/\$1" 2>/dev/null || true; }
gravar() { local destino="\$1" modo="\$2" grupo="\$3" tmp; tmp="\$(mktemp)"; cat > "\$tmp"; install -m "\$modo" -o root -g "\$grupo" "\$tmp" "\$destino"; rm -f "\$tmp"; }
ler dovecot-users  | { grep -E '^[a-z0-9._-]+@$DOM_RE:\{SHA512-CRYPT\}\\\$6\\\$[./0-9A-Za-z=\$]+\$' || true; } | gravar /etc/dovecot/users 640 dovecot
ler dovecot-master | { grep -E '^auditoria:\{SHA512-CRYPT\}\\\$6\\\$[./0-9A-Za-z=\$]+::::::allow_nets=127\.0\.0\.1/32\$' || true; } | gravar /etc/dovecot/master-users.imap 640 dovecot
ler vmailbox       | { grep -E '^[a-z0-9._-]+@$DOM_RE OK\$' || true; } | gravar /etc/postfix/vmailbox 644 root
ler virtual        | { grep -E '^(postmaster|abuse|dmarc|root)@$DOM_RE [a-z0-9._-]+@$DOM_RE\$' || true; } | gravar /etc/postfix/virtual 644 root
# Caixas removidas no painel: as mensagens vão para /var/mail/removidos (ninguém herda e-mails antigos)
if [ -d /var/mail/vhosts/$DOMINIO ]; then
  for d in /var/mail/vhosts/$DOMINIO/*/; do
    [ -d "\$d" ] || continue; nome="\$(basename "\$d")"
    if ! grep -qx "\$nome@$DOMINIO OK" /etc/postfix/vmailbox; then
      install -d -m 700 -o vmail -g vmail /var/mail/removidos
      mv "\$d" "/var/mail/removidos/\$nome-\$(date +%Y%m%d-%H%M%S)"
    fi
  done
fi
systemctl reload postfix 2>/dev/null || true
EOF
chmod 755 /usr/local/sbin/lktech-email-sync
cat > /etc/systemd/system/lktech-email-sync.service <<EOF
[Unit]
Description=Contas de e-mail da LK TECH: painel -> Postfix/Dovecot
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/lktech-email-sync
EOF
cat > /etc/systemd/system/lktech-email-sync.path <<EOF
[Unit]
Description=Observa as contas de e-mail criadas no painel
[Path]
PathChanged=$PASTA_EMAIL/sync
[Install]
WantedBy=multi-user.target
EOF

# Usa o certificado HTTPS que o Caddy emite para mail.DOMINIO
cat > /usr/local/sbin/lktech-email-certs <<EOF
#!/usr/bin/env bash
set -e
src="\$(find $CADDY_CERTS -name '$HOST.crt' -printf '%T@ %p\n' 2>/dev/null | sort -n | tail -1 | cut -d' ' -f2-)"
[ -n "\$src" ] || exit 0
if ! cmp -s "\$src" $CERTS/cert.pem; then
  install -m 644 "\$src" $CERTS/cert.pem
  install -m 600 "\${src%.crt}.key" $CERTS/key.pem
  systemctl reload postfix dovecot 2>/dev/null || true
  echo "Certificado do e-mail atualizado."
fi
EOF
chmod 755 /usr/local/sbin/lktech-email-certs
cat > /etc/systemd/system/lktech-email-certs.service <<EOF
[Unit]
Description=Certificado HTTPS do e-mail da LK TECH
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/lktech-email-certs
EOF
cat > /etc/systemd/system/lktech-email-certs.timer <<EOF
[Unit]
Description=Confere o certificado do e-mail a cada hora
[Timer]
OnBootSec=2min
OnUnitActiveSec=1h
[Install]
WantedBy=timers.target
EOF

passo "Postfix (envio e recebimento)"
echo "$HOST" > /etc/mailname
echo '/^(.+)$/ ${1}' > /etc/postfix/login_maps.pcre
postconf -e \
  "myhostname = $HOST" "mydomain = $DOMINIO" 'myorigin = $mydomain' "mydestination = localhost" \
  "inet_interfaces = all" "inet_protocols = ipv4" "mynetworks = 127.0.0.0/8" \
  "virtual_mailbox_domains = $DOMINIO" "virtual_mailbox_maps = texthash:/etc/postfix/vmailbox" \
  "virtual_alias_maps = texthash:/etc/postfix/virtual" "virtual_transport = lmtp:unix:private/dovecot-lmtp" \
  "smtpd_tls_cert_file = $CERTS/cert.pem" "smtpd_tls_key_file = $CERTS/key.pem" \
  "smtpd_tls_security_level = may" "smtpd_tls_auth_only = yes" \
  'smtpd_tls_protocols = !SSLv2, !SSLv3, !TLSv1, !TLSv1.1' 'smtpd_tls_mandatory_protocols = !SSLv2, !SSLv3, !TLSv1, !TLSv1.1' \
  "smtp_tls_security_level = may" "smtp_tls_CAfile = /etc/ssl/certs/ca-certificates.crt" \
  "smtpd_sasl_type = dovecot" "smtpd_sasl_path = private/auth" "smtpd_sasl_auth_enable = no" \
  "smtpd_sender_login_maps = pcre:/etc/postfix/login_maps.pcre" \
  "smtpd_helo_required = yes" "disable_vrfy_command = yes" \
  "smtpd_sender_restrictions = reject_non_fqdn_sender, reject_unknown_sender_domain" \
  "smtpd_recipient_restrictions = permit_mynetworks, permit_sasl_authenticated, reject_unauth_destination, reject_rbl_client zen.spamhaus.org=127.0.0.[2..11]" \
  "message_size_limit = 31457280" "mailbox_size_limit = 0" \
  "smtpd_milters = inet:127.0.0.1:8891" 'non_smtpd_milters = $smtpd_milters' "milter_default_action = accept"
SUB_OPCOES=(smtpd_sasl_auth_enable=yes "smtpd_client_restrictions=permit_sasl_authenticated,reject" \
  smtpd_sender_restrictions=reject_sender_login_mismatch "smtpd_recipient_restrictions=permit_sasl_authenticated,reject")
postconf -M "submission/inet=submission inet n - y - - smtpd"
postconf -M "smtps/inet=smtps inet n - y - - smtpd"
postconf -M "127.0.0.1:10587/inet=127.0.0.1:10587 inet n - y - - smtpd"
postconf -P submission/inet/syslog_name=postfix/submission submission/inet/smtpd_tls_security_level=encrypt
postconf -P smtps/inet/syslog_name=postfix/smtps smtps/inet/smtpd_tls_wrappermode=yes
postconf -P 127.0.0.1:10587/inet/syslog_name=postfix/webmail 127.0.0.1:10587/inet/smtpd_tls_security_level=none 127.0.0.1:10587/inet/smtpd_tls_auth_only=no
for s in submission/inet smtps/inet 127.0.0.1:10587/inet; do for o in "${SUB_OPCOES[@]}"; do postconf -P "$s/$o"; done; done
[ -s /etc/postfix/vmailbox ] || : > /etc/postfix/vmailbox
[ -s /etc/postfix/virtual ] || : > /etc/postfix/virtual

passo "Dovecot (caixas de e-mail)"
[ -f /etc/dovecot/dovecot.conf.original ] || cp -p /etc/dovecot/dovecot.conf /etc/dovecot/dovecot.conf.original
for f in users master-users.imap; do [ -f /etc/dovecot/$f ] || install -m 640 -o root -g dovecot /dev/null /etc/dovecot/$f; done
cat > /etc/dovecot/dovecot.conf <<EOF
# Dovecot da LK TECH (contas criadas no painel do site). Original guardado em dovecot.conf.original.
protocols = imap lmtp
listen = *
mail_location = maildir:/var/mail/vhosts/%d/%n/Maildir
mail_uid = vmail
mail_gid = vmail
first_valid_uid = 5000
last_valid_uid = 5000
mail_privileged_group = vmail
ssl = yes
ssl_cert = <$CERTS/cert.pem
ssl_key = <$CERTS/key.pem
ssl_min_protocol = TLSv1.2
ssl_prefer_server_ciphers = yes
disable_plaintext_auth = yes
auth_mechanisms = plain login
auth_verbose = yes
auth_username_format = %Lu
# Auditoria ("olho" no painel): login "caixa@dominio*auditoria" com a senha de auditoria
auth_master_user_separator = *
passdb {
  driver = passwd-file
  master = yes
  pass = yes
  # só IMAP (webmail) e só do próprio servidor: arquivo master-users.imap e linha com allow_nets=127.0.0.1
  args = scheme=SHA512-CRYPT /etc/dovecot/master-users.%{service}
}
passdb {
  driver = passwd-file
  args = scheme=SHA512-CRYPT username_format=%Lu /etc/dovecot/users
}
userdb {
  driver = static
  args = uid=vmail gid=vmail home=/var/mail/vhosts/%d/%n
}
service imap-login {
  inet_listener imap {
    address = 127.0.0.1
    port = 143
  }
  inet_listener imaps {
    port = 993
    ssl = yes
  }
}
service lmtp {
  unix_listener /var/spool/postfix/private/dovecot-lmtp {
    mode = 0600
    user = postfix
    group = postfix
  }
}
service auth {
  unix_listener /var/spool/postfix/private/auth {
    mode = 0660
    user = postfix
    group = postfix
  }
}
namespace inbox {
  inbox = yes
  separator = /
  mailbox Drafts {
    special_use = \Drafts
    auto = subscribe
  }
  mailbox Sent {
    special_use = \Sent
    auto = subscribe
  }
  mailbox Junk {
    special_use = \Junk
    auto = subscribe
  }
  mailbox Trash {
    special_use = \Trash
    auto = subscribe
  }
  mailbox Archive {
    special_use = \Archive
    auto = subscribe
  }
}
protocol lmtp {
  postmaster_address = postmaster@$DOMINIO
}
log_path = syslog
EOF
doveconf -n >/dev/null

passo "Assinatura DKIM (OpenDKIM)"
install -d -o opendkim -g opendkim -m 750 "/etc/opendkim/keys/$DOMINIO"
if [ ! -f "/etc/opendkim/keys/$DOMINIO/mail.private" ]; then
  opendkim-genkey -b "${DKIM_BITS:-2048}" -d "$DOMINIO" -s mail -D "/etc/opendkim/keys/$DOMINIO"
  chown opendkim:opendkim "/etc/opendkim/keys/$DOMINIO"/*
  chmod 600 "/etc/opendkim/keys/$DOMINIO/mail.private"
fi
cat > /etc/opendkim.conf <<EOF
Syslog yes
UMask 007
Mode sv
Canonicalization relaxed/simple
Domain $DOMINIO
Selector mail
KeyFile /etc/opendkim/keys/$DOMINIO/mail.private
Socket inet:8891@127.0.0.1
PidFile /run/opendkim/opendkim.pid
UserID opendkim
InternalHosts 127.0.0.1
OversignHeaders From
EOF
[ -f /etc/default/opendkim ] && sed -i 's#^SOCKET=.*#SOCKET=inet:8891@127.0.0.1#' /etc/default/opendkim
install -d /etc/systemd/system/opendkim.service.d
cat > /etc/systemd/system/opendkim.service.d/lktech.conf <<EOF
[Service]
RuntimeDirectory=opendkim
ExecStart=
ExecStart=/usr/sbin/opendkim -x /etc/opendkim.conf -p inet:8891@127.0.0.1 -P /run/opendkim/opendkim.pid
EOF

passo "Webmail Roundcube $ROUNDCUBE_VERSAO"
install -d -m 755 /var/www
if [ ! -f "$RC-$ROUNDCUBE_VERSAO/index.php" ]; then
  TMP="$(mktemp -d)"
  curl -fsSL -o "$TMP/rc.tgz" "https://github.com/roundcube/roundcubemail/releases/download/$ROUNDCUBE_VERSAO/roundcubemail-$ROUNDCUBE_VERSAO-complete.tar.gz"
  echo "$ROUNDCUBE_SHA256  $TMP/rc.tgz" | sha256sum -c - >/dev/null || erro "O arquivo do Roundcube não confere (download corrompido). Nada foi alterado no webmail."
  tar -xzf "$TMP/rc.tgz" -C "$TMP"
  rm -rf "$RC-$ROUNDCUBE_VERSAO"; mv "$TMP/roundcubemail-$ROUNDCUBE_VERSAO" "$RC-$ROUNDCUBE_VERSAO"
  rm -rf "$RC-$ROUNDCUBE_VERSAO/installer" "$TMP"
  chown -R root:root "$RC-$ROUNDCUBE_VERSAO"; chmod -R a+rX,go-w "$RC-$ROUNDCUBE_VERSAO"
fi
# Visual da LK TECH no webmail (logo, cores e fundo da tela de login)
rm -rf "$RC-$ROUNDCUBE_VERSAO/plugins/lktech_visual"
cp -r "$APP/implantacao/webmail/lktech_visual" "$RC-$ROUNDCUBE_VERSAO/plugins/lktech_visual"
chown -R root:root "$RC-$ROUNDCUBE_VERSAO/plugins/lktech_visual"; chmod -R a+rX,go-w "$RC-$ROUNDCUBE_VERSAO/plugins/lktech_visual"
install -d -o www-data -g www-data -m 750 "$RC_DADOS" "$RC_DADOS/temp" "$RC_DADOS/logs"
touch "$RC_DADOS/logs/errors.log"; chown www-data:www-data "$RC_DADOS/logs/errors.log"
DES_KEY="$(sed -n "s/^\$config\['des_key'\] = '\(.*\)';/\1/p" "$RC/config/config.inc.php" 2>/dev/null || true)"
[ -n "$DES_KEY" ] || DES_KEY="$(openssl rand -base64 18 | tr -d '\n')"
cat > "$RC-$ROUNDCUBE_VERSAO/config/config.inc.php" <<EOF
<?php
\$config = [];
\$config['db_dsnw'] = 'sqlite:///$RC_DADOS/roundcube.db?mode=0640';
\$config['imap_host'] = '127.0.0.1:143';
\$config['smtp_host'] = '127.0.0.1:10587';
\$config['smtp_user'] = '%u';
\$config['smtp_pass'] = '%p';
\$config['username_domain'] = '$DOMINIO';
\$config['mail_domain'] = '$DOMINIO';
\$config['product_name'] = 'Webmail LK TECH';
\$config['des_key'] = '$DES_KEY';
\$config['language'] = 'pt_BR';
\$config['skin'] = 'elastic';
\$config['plugins'] = ['archive', 'zipdownload', 'lktech_visual'];
\$config['skin_logo'] = ['elastic:login' => 'plugins/lktech_visual/logo.svg', 'elastic:*' => 'plugins/lktech_visual/logo-escuro.svg'];
\$config['temp_dir'] = '$RC_DADOS/temp/';
\$config['log_dir'] = '$RC_DADOS/logs/';
\$config['enable_installer'] = false;
\$config['login_rate_limit'] = 3;
\$config['use_https'] = true;
\$config['session_lifetime'] = 60;
\$config['ip_check'] = true;
\$config['max_message_size'] = '25M';
\$config['support_url'] = 'https://$DOMINIO';
EOF
chown root:www-data "$RC-$ROUNDCUBE_VERSAO/config/config.inc.php"; chmod 640 "$RC-$ROUNDCUBE_VERSAO/config/config.inc.php"
ln -sfn "$RC-$ROUNDCUBE_VERSAO" "$RC"
# o Roundcube cria as tabelas do SQLite sozinho na primeira conexão; o updatedb completa o que faltar
runuser -u www-data -- php "$RC/bin/updatedb.sh" --package=roundcube --dir="$RC/SQL" >/dev/null
# PHP só sob demanda (economiza memória)
POOL="/etc/php/$PHPV/fpm/pool.d/www.conf"
sed -i 's/^pm = .*/pm = ondemand/; s/^pm.max_children = .*/pm.max_children = 6/' "$POOL"
grep -q '^php_admin_value\[upload_max_filesize\]' "$POOL" || printf 'php_admin_value[upload_max_filesize] = 25M\nphp_admin_value[post_max_size] = 30M\nphp_admin_value[memory_limit] = 256M\n' >> "$POOL"

passo "HTTPS do webmail em https://$HOST"
install -d /etc/caddy/conf.d
cat > /etc/caddy/conf.d/email.caddy <<EOF
# Webmail da LK TECH (Roundcube)
$HOST {
	encode zstd gzip
	request_body {
		max_size 30MB
	}
	@negado path_regexp negado (^|/)\.|^/(plugins|skins|program|vendor|config|temp|logs|SQL|bin)/.*(\.(php|inc|sh|sql|log|md|json|lock|dist|py|pl|txt)$|/README[^/]*$|/LICENSE[^/]*$|/[^/.]+$)
	respond @negado 404
	header {
		Strict-Transport-Security "max-age=31536000"
		X-Content-Type-Options nosniff
		Referrer-Policy same-origin
		X-Frame-Options SAMEORIGIN
	}
	root * $RC/public_html
	php_fastcgi unix//run/php/php$PHPV-fpm.sock
	file_server
}
EOF
grep -q '^import /etc/caddy/conf.d/\*.caddy' /etc/caddy/Caddyfile || sed -i '1i import /etc/caddy/conf.d/*.caddy' /etc/caddy/Caddyfile
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null || erro "Configuração do webmail inválida no Caddy."
usermod -aG www-data caddy

cat > /etc/systemd/system/lktech-webmail-limpeza.service <<EOF
[Unit]
Description=Limpeza diária do webmail (sessões e temporários)
[Service]
Type=oneshot
User=www-data
ExecStart=/usr/bin/php $RC/bin/gc.sh
EOF
cat > /etc/systemd/system/lktech-webmail-limpeza.timer <<EOF
[Unit]
Description=Limpeza diária do webmail
[Timer]
OnCalendar=*-*-* 04:10:00
Persistent=true
[Install]
WantedBy=timers.target
EOF

passo "Proteção contra tentativas de senha (Fail2ban)"
cat > /etc/fail2ban/jail.d/lktech-email.conf <<EOF
[DEFAULT]
bantime = 1h
findtime = 10m
maxretry = 6

[postfix]
enabled = true
mode = aggressive
backend = systemd
journalmatch = _SYSTEMD_UNIT=postfix@-.service

[dovecot]
enabled = true
backend = systemd

[roundcube-auth]
enabled = true
backend = auto
port = http,https
logpath = $RC_DADOS/logs/errors.log
EOF

passo "Firewall: portas do e-mail (25, 465, 587, 993)"
if command -v netfilter-persistent >/dev/null; then
  for porta in 25 465 587 993; do
    iptables -C INPUT -p tcp --dport "$porta" -j ACCEPT 2>/dev/null || iptables -I INPUT 1 -p tcp --dport "$porta" -j ACCEPT
  done
  netfilter-persistent save >/dev/null 2>&1 || true
elif command -v ufw >/dev/null; then
  for porta in 25 465 587 993; do ufw allow "$porta/tcp" >/dev/null; done
fi

passo "Ligando tudo"
systemctl daemon-reload
/usr/local/sbin/lktech-email-sync
systemctl enable --now lktech-email-sync.path lktech-email-certs.timer lktech-webmail-limpeza.timer >/dev/null
systemctl enable "php$PHPV-fpm" opendkim dovecot postfix fail2ban >/dev/null
systemctl restart "php$PHPV-fpm" opendkim dovecot postfix
systemctl restart caddy
systemctl restart fail2ban || echo "Aviso: o Fail2ban não iniciou; o e-mail funciona assim mesmo (veja: journalctl -u fail2ban)."
for _ in $(seq 1 20); do ss -ltn | grep -q '127.0.0.1:8891 ' && break; sleep 1; done
ss -ltn | grep -q '127.0.0.1:8891 ' || erro "O OpenDKIM não ligou. Veja: journalctl -u opendkim -n 30"
postfix check

echo "Aguardando o certificado HTTPS de $HOST (até 2 minutos)..."
for _ in $(seq 1 24); do
  /usr/local/sbin/lktech-email-certs >/dev/null 2>&1 || true
  find "$CADDY_CERTS" -name "$HOST.crt" 2>/dev/null | grep -q . && break
  sleep 5
done
/usr/local/sbin/lktech-email-certs || true

PORTA25="LIBERADA"
timeout 8 bash -c '</dev/tcp/gmail-smtp-in.l.google.com/25' 2>/dev/null || PORTA25="BLOQUEADA"
IP="$(curl -fsS -4 https://api.ipify.org 2>/dev/null || hostname -I | awk '{print $1}')"
DKIM="$(grep -o '"[^"]*"' "/etc/opendkim/keys/$DOMINIO/mail.txt" | tr -d '"\n' | tr -s ' ')"
trap - ERR

passo "Pronto"
cat <<EOF
Servidor de e-mail instalado.

Webmail:   https://$HOST
Contas:    painel do site, menu "E-mails"  (ou: lktech-email criar contato)

=== Cadastre no DNS (registro.br > $DOMINIO > DNS > Editar zona) ===
  Tipo MX   Nome: (vazio)            Valor: $HOST   Prioridade: 10
  Tipo TXT  Nome: (vazio)            Valor: v=spf1 mx a:$HOST ~all
  Tipo TXT  Nome: _dmarc             Valor: v=DMARC1; p=none; rua=mailto:postmaster@$DOMINIO
  Tipo TXT  Nome: mail._domainkey    Valor: $DKIM
  (o registro A "mail" -> $IP já deve existir)

=== Peça ao suporte da HostGator ===
  DNS reverso (PTR) do IP $IP  ->  $HOST

Saída pela porta 25 (envio para outros servidores): $PORTA25
EOF
if [ "$PORTA25" = BLOQUEADA ]; then
  echo "  -> Peça também à HostGator para LIBERAR A SAÍDA PELA PORTA 25 deste VPS."
  echo "     Sem isso, vocês recebem e-mails, mas não conseguem enviar para fora."
fi
echo
echo "Se o celular/Outlook não conectar, confira no painel da HostGator se as portas 25, 465, 587 e 993 estão liberadas no firewall do VPS."
echo "Se o registro.br recusar a chave DKIM por ser longa, gere uma menor:"
echo "  sudo rm -r /etc/opendkim/keys/$DOMINIO && sudo DKIM_BITS=1024 bash implantacao/instalar-email.sh"
