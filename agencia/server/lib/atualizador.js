'use strict';

// Atualização pelo portal (só a administração), também pelo celular: recebe o .zip de atualização, testa, faz backup e
// aplica SÓ "server/" e "public/". Nunca toca em .env, data/ (banco), entregas/ nem node_modules.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { ErroNegocio } = require('./erros');

// Pasta da instalação (agencia/). Nos testes aponta para uma cópia, para não mexer no código de verdade.
const RAIZ = process.env.AGENCIA_RAIZ_ATUALIZACAO || path.join(__dirname, '..', '..');
const DIR_BACKUP = path.join(RAIZ, 'data', 'atualizacoes');
const MANTER_BACKUPS = 3;
const guarda = () => require('./guardaAtualizacao');

function versaoAtual() {
  try { return JSON.parse(fs.readFileSync(path.join(RAIZ, 'server', 'versao.json'), 'utf8')).versao; } catch { return null; }
}
// Do mais novo para o mais antigo, pela hora no fim do nome (backup-<versão>-<timestamp>).
const horaDoBackup = (nome) => Number(nome.slice(nome.lastIndexOf('-') + 1)) || 0;
function backupsExistentes() {
  try { return fs.readdirSync(DIR_BACKUP).filter((n) => n.startsWith('backup-')).sort((a, b) => horaDoBackup(b) - horaDoBackup(a)); } catch { return []; }
}
function estado() {
  return { versao: versaoAtual(), node: process.versions.node, backups: backupsExistentes().length, ultima_falha: guarda().ultimaFalha() };
}

/** Erro de um processo filho, resumido na linha que importa. */
function resumoErro(err) {
  const txt = `${err.stderr ?? ''}${err.stdout ?? ''}`.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('at ') && !/^node:|^\^+$|^Node\.js/.test(l));
  const linha = txt.find((l) => /^\w*Error\b|^Erro\b/.test(l)) ?? txt.find((l) => /\[Agência\]/.test(l)) ?? txt[0] ?? err.message;
  return String(linha).replace(/^\w*Error:\s*/, '').slice(0, 300);
}

/**
 * Teste antes de instalar: sintaxe de cada arquivo do servidor e da tela, e a versão nova carregada num processo à parte
 * com a configuração real deste servidor. Se não passar, não é instalada e o portal continua como está.
 */
function testarAntes(base) {
  const juntar = (dir, fim, out = []) => {
    if (!fs.existsSync(dir)) return out;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) juntar(path.join(dir, e.name), fim, out); else if (e.name.endsWith(fim)) out.push(path.join(dir, e.name));
    }
    return out;
  };
  const rodar = (args, opcoes = {}) => {
    try { execFileSync(process.execPath, args, { stdio: 'pipe', timeout: 60_000, ...opcoes }); return null; } catch (err) { return resumoErro(err); }
  };
  // Sintaxe de CADA arquivo do servidor, num processo só ("node --check a b c" conferiria só o primeiro).
  const doServidor = juntar(path.join(base, 'server'), '.js');
  const conferir = `const fs=require('fs'),vm=require('vm');for(const f of JSON.parse(process.env.ARQS)){try{new vm.Script('(function(exports,require,module,__filename,__dirname){'+fs.readFileSync(f,'utf8')+'\\n})',{filename:f})}catch(e){console.error('Error: '+require('path').basename(f)+': '+e.message);process.exit(1)}}`;
  const erroSintaxe = rodar(['-e', conferir], { env: { ...process.env, ARQS: JSON.stringify(doServidor) } });
  if (erroSintaxe) throw new ErroNegocio(`Atualização recusada: o pacote tem um arquivo com erro (${erroSintaxe}). Nada foi alterado.`, 400);
  // A tela (módulos do navegador): um erro aqui deixaria o portal em branco.
  for (const arq of juntar(path.join(base, 'public', 'js'), '.js')) {
    const erro = rodar(['--input-type=module', '--check'], { input: fs.readFileSync(arq) });
    if (erro) throw new ErroNegocio(`Atualização recusada: a tela tem um arquivo com erro (${path.basename(arq)}: ${erro}). Nada foi alterado.`, 400);
  }
  // Carrega a configuração e o portal da versão nova com as bibliotecas instaladas NESTE servidor.
  fs.rmSync(path.join(base, 'node_modules'), { recursive: true, force: true });
  const teste = "require('./server/config');require('./server/db');require('./server/app');process.exit(0)";
  const erro = rodar(['--disable-warning=ExperimentalWarning', '-e', teste], { cwd: base, env: { ...process.env, NODE_PATH: path.join(RAIZ, 'node_modules') } });
  if (erro) throw new ErroNegocio(`Atualização recusada: a versão nova não inicia neste servidor (${erro}). Nada foi alterado; o portal continua na versão atual.`, 400);
}

function limparBackupsAntigos() {
  for (const antigo of backupsExistentes().slice(MANTER_BACKUPS)) {
    try { fs.rmSync(path.join(DIR_BACKUP, antigo), { recursive: true, force: true }); } catch { /* ignora */ }
  }
}

/** Troca server/ e public/ pelos da pasta indicada (apaga o que sobrou da versão antiga). */
function trocarCodigo(origem) {
  for (const p of ['server', 'public']) {
    fs.rmSync(path.join(RAIZ, p), { recursive: true, force: true });
    fs.cpSync(path.join(origem, p), path.join(RAIZ, p), { recursive: true });
  }
}

/**
 * Pacote dos robôs (robos-konquiste-....zip): copia as instruções e scripts novos para a pasta dos robôs deste servidor
 * (a do AGENCIA_EXPEDIENTE). Mantém .robos.env (chave), o log e o atalho das entregas; entregas novas do pacote só entram
 * se ainda não existirem (nunca desfazem uma aprovação). O agendamento e o login continuam como estão.
 */
function aplicarRobos(base) {
  const cmd = process.env.AGENCIA_EXPEDIENTE || '';
  const destino = cmd ? path.dirname(cmd) : '';
  if (!destino || !fs.existsSync(path.join(destino, 'expediente.sh'))) {
    throw new ErroNegocio('Os robôs ainda não foram instalados neste servidor (pelo terminal, uma vez). Depois disso, dá para atualizar por aqui.', 400);
  }
  for (const sh of ['instalar.sh', 'expediente.sh', 'sala.sh']) {
    try { execFileSync('bash', ['-n', path.join(base, sh)], { stdio: 'pipe' }); }
    catch (err) { throw new ErroNegocio(`Pacote dos robôs recusado: ${sh} tem erro (${resumoErro(err)}). Nada foi alterado.`, 400); }
  }
  const novaVersao = fs.readFileSync(path.join(base, 'VERSAO.txt'), 'utf8').trim().slice(0, 60);
  let anterior = null;
  try { anterior = fs.readFileSync(path.join(destino, 'VERSAO.txt'), 'utf8').trim(); } catch { /* primeira vez */ }
  const MANTER = new Set(['.robos.env', 'expediente.log', '.expediente.lock', '.ffmpeg-tentado', 'ffmpeg-instalacao.log', 'entregas', 'entregas-novas']);
  for (const nome of fs.readdirSync(base)) {
    if (MANTER.has(nome)) continue;
    const de = path.join(base, nome);
    const para = path.join(destino, nome);
    if (fs.statSync(de).isDirectory()) { fs.rmSync(para, { recursive: true, force: true }); fs.cpSync(de, para, { recursive: true }); }
    else fs.copyFileSync(de, para);
  }
  for (const sh of ['instalar.sh', 'expediente.sh', 'sala.sh']) fs.chmodSync(path.join(destino, sh), 0o755);
  // Entregas novas que vieram no pacote: só as que ainda não existem na pasta do portal.
  const entregasPortal = process.env.AGENCIA_ENTREGAS_DIR ? path.resolve(RAIZ, process.env.AGENCIA_ENTREGAS_DIR) : path.join(RAIZ, 'entregas');
  const novas = path.join(base, 'entregas-novas');
  if (fs.existsSync(novas)) fs.cpSync(novas, entregasPortal, { recursive: true, force: false, errorOnExist: false });
  return { tipo: 'robos', versao: novaVersao, anterior };
}

/** Aplica o pacote (zip com agencia/server e agencia/public). Faz backup antes. Devolve { versao, anterior }. */
function aplicar(bufferZip) {
  if (!Buffer.isBuffer(bufferZip) || bufferZip.length < 500) throw new ErroNegocio('Arquivo de atualização vazio ou inválido.', 400);
  if (!(bufferZip[0] === 0x50 && bufferZip[1] === 0x4B)) throw new ErroNegocio('O arquivo enviado não é um .zip de atualização.', 400);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agencia-atualiz-'));
  try {
    const zipPath = path.join(tmp, 'pacote.zip');
    fs.writeFileSync(zipPath, bufferZip);
    const destino = path.join(tmp, 'x');
    try { execFileSync('unzip', ['-q', '-o', zipPath, '-d', destino], { stdio: 'pipe' }); }
    catch { throw new ErroNegocio('Não consegui abrir o .zip (arquivo corrompido). Baixe de novo e tente outra vez.', 400); }

    // Pacote dos robôs?
    const robos = path.join(destino, 'robos');
    if (fs.existsSync(path.join(robos, 'expediente.sh')) && fs.existsSync(path.join(robos, 'VERSAO.txt'))) {
      const conferirLinks = (dir) => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
          const p = path.join(dir, e.name);
          if (fs.lstatSync(p).isSymbolicLink()) throw new ErroNegocio('Pacote recusado: contém atalhos (links simbólicos).', 400);
          if (e.isDirectory()) conferirLinks(p);
        }
      };
      conferirLinks(robos);
      return aplicarRobos(robos);
    }
    // O pacote traz uma pasta "agencia/" dentro; se vier sem ela, usa a raiz.
    const base = fs.existsSync(path.join(destino, 'agencia', 'server')) ? path.join(destino, 'agencia') : destino;
    for (const req of ['server/index.js', 'server/versao.json', 'public/index.html']) {
      if (!fs.existsSync(path.join(base, req))) {
        throw new ErroNegocio('Este .zip não é um pacote de atualização (nem do portal nem dos robôs). Envie o "atualizacao-agencia-....zip" ou o "robos-konquiste-....zip".', 400);
      }
    }
    // Nada de atalhos (links simbólicos) nem pacote gigante: um arquivo assim não saiu do empacotador.
    let bytes = 0;
    const conferir = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        const st = fs.lstatSync(p);
        if (st.isSymbolicLink()) throw new ErroNegocio('Pacote recusado: contém atalhos (links simbólicos).', 400);
        if (st.isDirectory()) conferir(p); else bytes += st.size;
        if (bytes > 100 * 1024 * 1024) throw new ErroNegocio('Pacote recusado: grande demais.', 400);
      }
    };
    conferir(path.join(base, 'server')); conferir(path.join(base, 'public'));
    let novaVersao;
    try { novaVersao = JSON.parse(fs.readFileSync(path.join(base, 'server', 'versao.json'), 'utf8')).versao; }
    catch { throw new ErroNegocio('O pacote não tem a versão (versao.json). Envie o arquivo de atualização correto.', 400); }
    testarAntes(base);

    const anterior = versaoAtual();
    // Backup do código atual (só server/ e public/), para poder voltar.
    fs.mkdirSync(DIR_BACKUP, { recursive: true });
    const bkp = path.join(DIR_BACKUP, `backup-${String(anterior || 'inicial').replace(/[^\w.-]/g, '')}-${Date.now()}`);
    fs.mkdirSync(bkp, { recursive: true });
    fs.cpSync(path.join(RAIZ, 'server'), path.join(bkp, 'server'), { recursive: true });
    fs.cpSync(path.join(RAIZ, 'public'), path.join(bkp, 'public'), { recursive: true });

    trocarCodigo(base);
    // Se a versão nova não ficar de pé, a guarda volta sozinha para este backup.
    guarda().marcar({ backup: path.basename(bkp), de: anterior, para: novaVersao });
    limparBackupsAntigos();
    return { tipo: 'portal', versao: novaVersao, anterior };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Volta para o backup mais recente (server/ e public/). Devolve { de, versao }. */
function reverter() {
  const lista = backupsExistentes();
  if (!lista.length) throw new ErroNegocio('Não há versão anterior guardada para voltar.', 400);
  const de = versaoAtual();
  fs.rmSync(guarda().PENDENTE, { force: true });
  trocarCodigo(path.join(DIR_BACKUP, lista[0]));
  fs.rmSync(path.join(DIR_BACKUP, lista[0]), { recursive: true, force: true }); // usado: a próxima volta vai para o anterior a ele
  return { de, versao: versaoAtual() };
}

module.exports = { estado, versaoAtual, aplicar, reverter, RAIZ };
