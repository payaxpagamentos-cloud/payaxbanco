'use strict';

// O script implantacao/certificado.sh troca, no HestiaCP, o certificado comum (Let's Encrypt) pelo certificado
// próprio (OV) que o banco parceiro exige. Aqui ele roda de verdade contra um Hestia de mentira (comandos v-*
// que anotam o que foi pedido) e um servidor TLS que entrega o que o "Hestia" instalou.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tls = require('node:tls');
const { execFile, execFileSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'implantacao', 'certificado.sh');
const DOM = 'pagamentos.exemplo.com.br';
const temOpenssl = (() => { try { execFileSync('openssl', ['version']); return true; } catch { return false; } })();
const pular = process.platform !== 'linux' || process.getuid() !== 0 || !temOpenssl
  ? 'precisa de Linux, root e openssl (o script só roda como root)' : false;

const ossl = (args, cwd) => execFileSync('openssl', args, { cwd, stdio: ['ignore', 'pipe', 'ignore'] });

// Uma certificadora de mentira: raiz, intermediária e certificados de endereço.
function certificadora(dir) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'ca.ext'), 'basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\n');
  ossl(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'raiz.key', '-out', 'raiz.pem', '-days', '30',
    '-subj', '/O=Certificadora de Teste/CN=Raiz de Teste', '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign'], dir);
  ossl(['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'inter.key', '-out', 'inter.csr', '-subj', '/O=Certificadora de Teste/CN=Intermediaria OV de Teste'], dir);
  ossl(['x509', '-req', '-in', 'inter.csr', '-CA', 'raiz.pem', '-CAkey', 'raiz.key', '-CAcreateserial', '-out', 'inter.pem', '-days', '20', '-extfile', 'ca.ext'], dir);
  let n = 0;
  return {
    raiz: path.join(dir, 'raiz.pem'),
    inter: path.join(dir, 'inter.pem'),
    chave() { n += 1; ossl(['genrsa', '-out', `chave${n}.key`, '2048'], dir); return path.join(dir, `chave${n}.key`); },
    // Emite para a chave dada. sujeito: '/O=.../CN=...'; dominio: o do SAN; dias negativos = já vencido.
    emitir(chave, { sujeito = `/C=BR/O=Empresa de Teste Ltda/CN=${DOM}`, dominio = DOM, dias = 10 } = {}) {
      n += 1;
      const base = path.join(dir, `folha${n}`);
      fs.writeFileSync(`${base}.ext`, `subjectAltName=DNS:${dominio}\nbasicConstraints=CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n`);
      ossl(['req', '-new', '-key', chave, '-out', `${base}.csr`, '-subj', sujeito], dir);
      if (dias > 0) {
        ossl(['x509', '-req', '-in', `${base}.csr`, '-CA', 'inter.pem', '-CAkey', 'inter.key', '-CAcreateserial', '-out', `${base}.pem`, '-days', String(dias), '-extfile', `${base}.ext`], dir);
      } else {
        // Datas no passado: só o "openssl ca" aceita em todas as versões.
        fs.writeFileSync(path.join(dir, 'ca.cnf'), '[ca]\ndefault_ca=x\n[x]\ndatabase=indice.txt\nnew_certs_dir=.\nserial=serie\ndefault_md=sha256\npolicy=p\nunique_subject=no\n'
          + '[p]\ncountryName=optional\norganizationName=optional\ncommonName=supplied\n');
        fs.writeFileSync(path.join(dir, 'indice.txt'), '');
        fs.writeFileSync(path.join(dir, 'serie'), '1000\n');
        ossl(['ca', '-batch', '-notext', '-config', 'ca.cnf', '-cert', 'inter.pem', '-keyfile', 'inter.key', '-in', `${base}.csr`, '-out', `${base}.pem`,
          '-startdate', '20200101000000Z', '-enddate', '20200201000000Z', '-extfile', `${base}.ext`], dir);
      }
      return `${base}.pem`;
    },
  };
}

// Comandos v-* de mentira: anotam a chamada e mexem num "estado" em arquivos, como o Hestia faria.
const HESTIA_FALSO = `#!/usr/bin/env bash
E="$FALSO_ESTADO"; cmd="$(basename "$0")"; echo "$cmd $*" >> "$E/chamadas"
ler() { cat "$E/$1" 2>/dev/null; }
instalar() { # $1 = pasta com DOMINIO.crt, .key e (se houver) .ca; recusa como o Hestia recusaria
  local d="$1" dom="$2"
  [[ -s "$d/$dom.crt" && -s "$d/$dom.key" ]] || { echo "Error: $d/$dom.crt not found"; exit 3; }
  [[ -e "$E/recusar" ]] && { echo "Error: SSL Certificate is not valid"; exit 2; }
  [[ -e "$E/nao-recarregar" ]] && { echo yes > "$E/ssl"; return 0; } # aceita, mas o servidor continua entregando o antigo
  if [[ -e "$d/$dom.ca" ]]; then
    [[ "$(openssl x509 -noout -in "$d/$dom.crt" -issuer | cut -d= -f2-)" == "$(openssl x509 -noout -in "$d/$dom.ca" -subject | cut -d= -f2-)" ]] \\
      || { echo "Error: SSL intermediate chain is not valid"; exit 3; }
  fi
  [[ "$(grep -c 'BEGIN CERTIFICATE' "$d/$dom.crt")" -eq 1 ]] || { echo "Error: crt com mais de um certificado"; exit 2; }
  mkdir -p "$E/servido"; rm -f "$E/servido/"*
  cp "$d/$dom.crt" "$d/$dom.key" "$E/servido/"; cp "$d/$dom.crt" "$E/servido/$dom.pem"
  [[ -e "$d/$dom.ca" ]] && { cp "$d/$dom.ca" "$E/servido/"; cat "$d/$dom.ca" >> "$E/servido/$dom.pem"; }
  echo yes > "$E/ssl"
}
case "$cmd" in
  v-search-domain-owner) echo usuario ;;
  v-list-sys-ips) echo "127.0.0.1" ;;
  v-list-web-domain) printf '{ "%s": { "ALIAS": "", "SSL": "%s", "SSL_FORCE": "%s", "LETSENCRYPT_FAIL_COUNT": "0", "LETSENCRYPT": "%s" } }\\n' "$2" "$(ler ssl)" "$(ler forca)" "$(ler le)" ;;
  v-delete-letsencrypt-domain) [[ "$(ler le)" == yes ]] || exit 3; echo no > "$E/le"; echo no > "$E/ssl"; echo no > "$E/forca" ;;
  v-delete-web-domain-ssl) echo no > "$E/ssl"; echo no > "$E/forca" ;;
  v-add-web-domain-ssl) [[ "$(ler ssl)" == yes ]] && { echo "Error: SSL=yes already exists"; exit 4; }; instalar "$3" "$2" ;;
  v-change-web-domain-sslcert) [[ "$(ler ssl)" == yes ]] || { echo "Error: SSL doesn't exist"; exit 3; }; instalar "$3" "$2" ;;
  v-add-web-domain-ssl-force) echo yes > "$E/forca" ;;
  v-add-letsencrypt-domain) mkdir -p "$E/servido"; cp "$E/comum/"* "$E/servido/"; echo yes > "$E/le"; echo yes > "$E/ssl" ;;
esac
exit 0
`;

test('certificado próprio (OV) no lugar do Let\'s Encrypt', { skip: pular }, async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'payax-cert-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const ca = certificadora(path.join(base, 'ca'));
  const bin = path.join(base, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'hestia-falso'), HESTIA_FALSO, { mode: 0o755 });
  for (const c of ['v-search-domain-owner', 'v-list-sys-ips', 'v-list-web-domain', 'v-delete-letsencrypt-domain', 'v-delete-web-domain-ssl',
    'v-add-web-domain-ssl', 'v-change-web-domain-sslcert', 'v-add-web-domain-ssl-force', 'v-add-letsencrypt-domain']) fs.symlinkSync('hestia-falso', path.join(bin, c));
  const vazio = path.join(base, 'vazio');
  fs.mkdirSync(vazio);

  // O "nginx": entrega, a cada conexão, o que estiver instalado no estado do cenário em uso.
  let estadoAtual = null;
  const servidor = tls.createServer({
    SNICallback: (_nome, cb) => {
      try {
        cb(null, tls.createSecureContext({ cert: fs.readFileSync(path.join(estadoAtual, 'servido', `${DOM}.pem`)), key: fs.readFileSync(path.join(estadoAtual, 'servido', `${DOM}.key`)) }));
      } catch (e) { cb(e); }
    },
  }, (s) => s.end());
  servidor.on('tlsClientError', () => {});
  await new Promise((r) => servidor.listen(0, '127.0.0.1', r));
  t.after(() => servidor.close());
  const porta = servidor.address().port;

  let n = 0;
  // Um cenário: pasta do certificado (com a chave), estado do Hestia (começa com o certificado comum ou o que for dito).
  function cenario({ le = 'yes', ssl = 'yes' } = {}) {
    n += 1;
    const dir = path.join(base, `c${n}`);
    const pasta = path.join(dir, 'ssl-ov');
    const estado = path.join(dir, 'estado');
    fs.mkdirSync(pasta, { recursive: true });
    fs.mkdirSync(path.join(estado, 'comum'), { recursive: true });
    fs.mkdirSync(path.join(estado, 'servido'));
    const chave = ca.chave();
    fs.copyFileSync(chave, path.join(pasta, `${DOM}.key`));
    fs.chmodSync(path.join(pasta, `${DOM}.key`), 0o600);
    // O certificado "comum" que está no ar antes: outra chave, sem organização.
    const chaveComum = ca.chave();
    const comum = ca.emitir(chaveComum, { sujeito: `/CN=${DOM}` });
    fs.writeFileSync(path.join(estado, 'comum', `${DOM}.pem`), fs.readFileSync(comum, 'utf8') + fs.readFileSync(ca.inter, 'utf8'));
    fs.copyFileSync(chaveComum, path.join(estado, 'comum', `${DOM}.key`));
    for (const a of fs.readdirSync(path.join(estado, 'comum'))) fs.copyFileSync(path.join(estado, 'comum', a), path.join(estado, 'servido', a));
    fs.writeFileSync(path.join(estado, 'ssl'), ssl);
    fs.writeFileSync(path.join(estado, 'le'), le);
    fs.writeFileSync(path.join(estado, 'forca'), 'yes');
    fs.writeFileSync(path.join(estado, 'chamadas'), '');
    return {
      pasta, estado, chave,
      chamadas: () => fs.readFileSync(path.join(estado, 'chamadas'), 'utf8').trim().split('\n').filter(Boolean).map((l) => l.split(' ')[0]).filter((c) => !/^v-(list|search)/.test(c)),
      le: () => fs.readFileSync(path.join(estado, 'le'), 'utf8').trim(),
      servido: () => ossl(['x509', '-in', path.join(estado, 'servido', `${DOM}.pem`), '-noout', '-fingerprint', '-sha256']).toString().trim(),
      rodar(...extras) {
        estadoAtual = estado;
        const env = { PATH: `${bin}:${process.env.PATH}`, FALSO_ESTADO: estado, SSL_CERT_FILE: ca.raiz, SSL_CERT_DIR: vazio, PAYAX_ENV: path.join(dir, 'nao-existe.env'), HOME: dir };
        return new Promise((resolve) => {
          execFile('bash', [SCRIPT, '--dominio', DOM, '--pasta', pasta, '--conferir-em', `127.0.0.1:${porta}`, ...extras], { env, timeout: 60_000 },
            (erro, saida, erros) => resolve({ codigo: erro ? erro.code : 0, saida: `${saida}\n${erros}` }));
        });
      },
    };
  }
  const digital = (arq) => ossl(['x509', '-in', arq, '-noout', '-fingerprint', '-sha256']).toString().trim();

  await t.test('instala o certificado, desliga o Let\'s Encrypt só do endereço e confere pelo servidor', async () => {
    const c = cenario();
    const folha = ca.emitir(c.chave);
    // Como a certificadora entrega: o certificado (com quebras de linha do Windows) e a cadeia com intermediária e raiz.
    fs.writeFileSync(path.join(c.pasta, 'pagamentos_exemplo_com_br.crt'), fs.readFileSync(folha, 'utf8').replace(/\n/g, '\r\n'));
    fs.writeFileSync(path.join(c.pasta, 'pagamentos_exemplo_com_br.ca-bundle'), fs.readFileSync(ca.inter, 'utf8') + fs.readFileSync(ca.raiz, 'utf8'));
    const antes = fs.readFileSync(path.join(c.pasta, `${DOM}.key`));
    const r = await c.rodar();
    assert.equal(r.codigo, 0, r.saida);
    assert.deepEqual(c.chamadas(), ['v-delete-letsencrypt-domain', 'v-add-web-domain-ssl', 'v-add-web-domain-ssl-force']);
    assert.equal(c.le(), 'no', 'a renovação automática do Hestia não pode trocar o certificado de volta');
    assert.equal(c.servido(), digital(folha));
    // A cadeia entregue ao Hestia tem só a intermediária (a raiz fica de fora).
    const cadeia = fs.readFileSync(path.join(c.estado, 'servido', `${DOM}.ca`), 'utf8');
    assert.equal(cadeia.match(/BEGIN CERTIFICATE/g).length, 1);
    assert.match(r.saida, /Empresa de Teste Ltda/);
    assert.match(r.saida, /NÃO renova sozinho/);
    assert.deepEqual(fs.readFileSync(path.join(c.pasta, `${DOM}.key`)), antes, 'a chave do servidor não muda');
    assert.doesNotMatch(r.saida, /PRIVATE KEY/);
  });

  await t.test('aceita um arquivo só com tudo junto (certificado, intermediária e raiz, fora de ordem)', async () => {
    const c = cenario();
    const folha = ca.emitir(c.chave);
    fs.writeFileSync(path.join(c.pasta, 'tudo.pem'), fs.readFileSync(ca.raiz, 'utf8') + fs.readFileSync(folha, 'utf8') + fs.readFileSync(ca.inter, 'utf8'));
    const r = await c.rodar();
    assert.equal(r.codigo, 0, r.saida);
    assert.equal(c.servido(), digital(folha));
    assert.equal(fs.readFileSync(path.join(c.estado, 'servido', `${DOM}.crt`), 'utf8').match(/BEGIN CERTIFICATE/g).length, 1);
  });

  await t.test('certificado reemitido: troca no lugar e o Let\'s Encrypt continua desligado', async () => {
    const c = cenario();
    const folha = ca.emitir(c.chave);
    fs.copyFileSync(folha, path.join(c.pasta, 'cert.crt'));
    fs.copyFileSync(ca.inter, path.join(c.pasta, 'cadeia.ca-bundle'));
    assert.equal((await c.rodar()).codigo, 0);
    fs.writeFileSync(path.join(c.estado, 'chamadas'), '');
    // Reemissão: mesmo pedido, validade maior. O script fica com o mais novo.
    const novo = ca.emitir(c.chave, { dias: 15 });
    fs.copyFileSync(novo, path.join(c.pasta, 'reemitido.crt'));
    const r = await c.rodar();
    assert.equal(r.codigo, 0, r.saida);
    assert.deepEqual(c.chamadas(), ['v-change-web-domain-sslcert', 'v-add-web-domain-ssl-force']);
    assert.equal(c.servido(), digital(novo));
    assert.equal(c.le(), 'no');
  });

  await t.test('recusa, sem tocar no Hestia, o que não serve', async (tt) => {
    const casos = [
      ['certificado de outra chave', (c) => fs.copyFileSync(ca.emitir(ca.chave()), path.join(c.pasta, 'cert.crt')), /casa com a chave/],
      ['certificado comum, sem organização (DV)', (c) => fs.copyFileSync(ca.emitir(c.chave, { sujeito: `/CN=${DOM}` }), path.join(c.pasta, 'cert.crt')), /organização/],
      ['certificado de outro endereço', (c) => fs.copyFileSync(ca.emitir(c.chave, { dominio: 'outro.exemplo.com.br' }), path.join(c.pasta, 'cert.crt')), /não cobre o endereço/],
      ['certificado vencido', (c) => fs.copyFileSync(ca.emitir(c.chave, { dias: -1 }), path.join(c.pasta, 'cert.crt')), /VENCIDO/],
      ['pasta sem certificado (só a chave e o pedido)', (c) => fs.writeFileSync(path.join(c.pasta, `${DOM}.csr`), 'pedido'), /não há certificado/],
    ];
    for (const [nome, preparar, mensagem] of casos) {
      await tt.test(nome, async () => {
        const c = cenario();
        fs.copyFileSync(ca.inter, path.join(c.pasta, 'cadeia.ca-bundle'));
        if (nome.startsWith('pasta sem')) fs.rmSync(path.join(c.pasta, 'cadeia.ca-bundle'));
        preparar(c);
        const antes = c.servido();
        const r = await c.rodar();
        assert.equal(r.codigo, 1, r.saida);
        assert.match(r.saida, mensagem);
        assert.deepEqual(c.chamadas(), []);
        assert.equal(c.servido(), antes);
        assert.equal(c.le(), 'yes');
      });
    }
    await tt.test('cadeia da certificadora faltando', async () => {
      const c = cenario();
      fs.copyFileSync(ca.emitir(c.chave), path.join(c.pasta, 'cert.crt'));
      const r = await c.rodar();
      assert.equal(r.codigo, 1, r.saida);
      assert.match(r.saida, /cadeia da certificadora não fecha/);
      assert.deepEqual(c.chamadas(), []);
    });
  });

  await t.test('abre o .zip que a certificadora manda', { skip: (() => { try { execFileSync('python3', ['--version']); return false; } catch { return 'sem python3 para montar o zip'; } })() }, async () => {
    const c = cenario();
    const folha = ca.emitir(c.chave);
    const fora = path.join(c.pasta, '..', 'zip');
    fs.mkdirSync(fora);
    fs.copyFileSync(folha, path.join(fora, 'pagamentos_exemplo_com_br.crt'));
    fs.copyFileSync(ca.inter, path.join(fora, 'Intermediaria.crt'));
    fs.copyFileSync(ca.raiz, path.join(fora, 'Raiz.crt'));
    execFileSync('python3', ['-m', 'zipfile', '-c', path.join(c.pasta, 'pedido.zip'), 'pagamentos_exemplo_com_br.crt', 'Intermediaria.crt', 'Raiz.crt'], { cwd: fora });
    const r = await c.rodar();
    assert.equal(r.codigo, 0, r.saida);
    assert.equal(c.servido(), digital(folha));
  });

  await t.test('se o servidor não passar a entregar o certificado novo, volta ao anterior', async () => {
    const c = cenario();
    fs.copyFileSync(ca.emitir(c.chave), path.join(c.pasta, 'cert.crt'));
    fs.copyFileSync(ca.inter, path.join(c.pasta, 'cadeia.ca-bundle'));
    fs.writeFileSync(path.join(c.estado, 'nao-recarregar'), '1');
    const antes = c.servido();
    const r = await c.rodar();
    assert.equal(r.codigo, 1, r.saida);
    assert.match(r.saida, /não passou a entregar o certificado novo/);
    assert.match(r.saida, /certificado anterior de volta/);
    assert.deepEqual(c.chamadas().slice(-3), ['v-delete-web-domain-ssl', 'v-add-letsencrypt-domain', 'v-add-web-domain-ssl-force']);
    assert.equal(c.le(), 'yes');
    assert.equal(c.servido(), antes);
  });

  await t.test('--so-conferir confere os arquivos e não instala', async () => {
    const c = cenario();
    fs.copyFileSync(ca.emitir(c.chave), path.join(c.pasta, 'cert.crt'));
    fs.copyFileSync(ca.inter, path.join(c.pasta, 'cadeia.ca-bundle'));
    const r = await c.rodar('--so-conferir');
    assert.equal(r.codigo, 0, r.saida);
    assert.match(r.saida, /Nada foi instalado/);
    assert.deepEqual(c.chamadas(), []);
  });

  await t.test('se o Hestia recusar, volta ao certificado anterior: o endereço não fica sem cadeado', async () => {
    const c = cenario();
    fs.copyFileSync(ca.emitir(c.chave), path.join(c.pasta, 'cert.crt'));
    fs.copyFileSync(ca.inter, path.join(c.pasta, 'cadeia.ca-bundle'));
    fs.writeFileSync(path.join(c.estado, 'recusar'), '1');
    const antes = c.servido();
    const r = await c.rodar();
    assert.equal(r.codigo, 1, r.saida);
    assert.match(r.saida, /o Hestia recusou o certificado/);
    assert.deepEqual(c.chamadas(), ['v-delete-letsencrypt-domain', 'v-add-web-domain-ssl', 'v-delete-web-domain-ssl', 'v-add-letsencrypt-domain', 'v-add-web-domain-ssl-force']);
    assert.equal(c.le(), 'yes');
    assert.equal(c.servido(), antes);
  });
});
