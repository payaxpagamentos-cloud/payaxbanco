'use strict';

/*
 * Ambiente demonstrativo do Manager Security: cria uma organização SEPARADA com clientes, alvos (já marcados como
 * verificados, para a demonstração) e uma autorização vigente — tudo FICTÍCIO. Não toca nas outras organizações.
 * Os scans em si dependem de acesso à internet ao alvo; aqui os dados ficam prontos para você disparar um scan.
 * Recusa rodar em produção sem SECURITY_PERMITIR_DEMO=1.
 *
 *   npm run demo   → acesso: demo@managersecurity.local / senha demo12345 (admin)
 *                    analista.demo@managersecurity.local e consulta.demo@managersecurity.local (mesma senha)
 */

const config = require('./config');
if (config.producao && process.env.SECURITY_PERMITIR_DEMO !== '1') {
  console.error('Recusado: NODE_ENV=production. Use um banco separado para demonstração (ou defina SECURITY_PERMITIR_DEMO=1 conscientemente).');
  process.exit(1);
}

const { abrir, agora, criarOrganizacao } = require('./db');
const { criarApp } = require('./app');
const { hashSenha } = require('./lib/senha');

const SENHA = 'demo12345';
const db = abrir();

if (db.prepare("SELECT 1 FROM usuarios WHERE email = 'demo@managersecurity.local'").get()) {
  console.log('A organização demonstrativa já existe (demo@managersecurity.local / demo12345).');
  process.exit(0);
}

const org = criarOrganizacao(db, { nome: 'Agência Demonstração' });
const PERFIS = { demo: 'admin', 'analista.demo': 'analista', 'consulta.demo': 'consulta' };
const NOMES = { demo: 'Ana (Admin)', 'analista.demo': 'Analista de Segurança', 'consulta.demo': 'Convidado (Consulta)' };
for (const [k, perfil] of Object.entries(PERFIS)) {
  db.prepare('INSERT INTO usuarios (organizacao_id, nome, email, senha_hash, perfil, criado_em) VALUES (?, ?, ?, ?, ?, ?)')
    .run(org, NOMES[k], `${k}@managersecurity.local`, hashSenha(SENHA), perfil, agora());
}

const servidor = criarApp(db).listen(0, async () => {
  const base = `http://127.0.0.1:${servidor.address().port}/api`;
  const login = async () => (await req('POST', '/auth/login', { email: 'demo@managersecurity.local', senha: SENHA })).token;
  async function req(m, c, b, tk) {
    const r = await fetch(base + c, { method: m, headers: { 'Content-Type': 'application/json', ...(tk ? { Authorization: `Bearer ${tk}` } : {}) }, body: b === undefined ? undefined : JSON.stringify(b) });
    const t = await r.text(); try { return JSON.parse(t); } catch { return t; }
  }
  try {
    const tk = await login();
    const clientes = [
      { nome: 'Loja Nuvem (feita no Lovable)', segmento: 'sistema_ia', alvos: [{ url: 'https://loja-nuvem.exemplo.com.br', tipo: 'site' }, { url: 'https://api.loja-nuvem.exemplo.com.br', tipo: 'api' }] },
      { nome: 'NetVale Provedor', segmento: 'provedor', alvos: [{ url: 'https://central.netvale.exemplo.com.br', tipo: 'painel_isp' }, { url: 'https://netvale.exemplo.com.br', tipo: 'site' }] },
    ];
    const ini = new Date(Date.now() - 2 * 86400000).toISOString();
    const fim = new Date(Date.now() + 180 * 86400000).toISOString();
    for (const c of clientes) {
      const cliente = await req('POST', '/clientes', { nome: c.nome, segmento: c.segmento }, tk);
      const ids = [];
      for (const a of c.alvos) {
        const alvo = await req('POST', '/alvos', { cliente_id: cliente.id, url: a.url, tipo: a.tipo }, tk);
        // Marca como verificado para a demonstração (fora da demo isso vem do registro DNS/arquivo do cliente).
        db.prepare("UPDATE alvos SET verificado_em = ?, verificado_metodo = 'dns' WHERE id = ?").run(agora(), alvo.id);
        ids.push(alvo.id);
      }
      await req('POST', '/autorizacoes', {
        cliente_id: cliente.id, tipo: 'contrato', nivel: 'passivo', signatario_nome: `Responsável · ${c.nome}`,
        assinado_em: ini, inicio: ini, fim, intensidade: 'baixa', documento_referencia: 'Contrato de demonstração', alvos: ids,
      }, tk);
    }
    console.log('\n  Ambiente demonstrativo criado.');
    console.log('  Acesse o painel e entre com:');
    console.log('    admin    → demo@managersecurity.local / demo12345');
    console.log('    analista → analista.demo@managersecurity.local / demo12345');
    console.log('    consulta → consulta.demo@managersecurity.local / demo12345');
    console.log('\n  Clientes, alvos (verificados) e autorizações já estão prontos.');
    console.log('  Em Alvos, clique em "Scan" para disparar uma verificação (precisa de acesso de rede ao alvo).\n');
  } catch (e) {
    console.error('Falha ao semear a demonstração:', e.message);
  } finally {
    servidor.close();
    process.exit(0);
  }
});
