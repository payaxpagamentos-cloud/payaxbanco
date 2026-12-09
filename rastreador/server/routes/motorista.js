'use strict';
/*
 Rastreador de Veículos — © 2026 Adriano Almeida. Todos os direitos reservados.
 Software proprietário. Uso mediante licença. É proibida a reprodução, distribuição, engenharia reversa ou
 criação de obra derivada sem autorização expressa do titular (Leis 9.609/98 e 9.610/98 — Brasil).
*/

const { Router } = require('express');
const { agora } = require('../db');
const { emitirTokenMotorista, autenticarMotorista } = require('../auth');
const { verificarSenha, gastarTempo } = require('../lib/senha');
const { criarTrava } = require('../lib/tentativas');
const { registrar } = require('../lib/auditoria');
const { ErroNegocio } = require('../lib/erros');
const agenda = require('../lib/agenda');
const v = require('../lib/validacao');
const condutores = require('../lib/condutores');
const diario = require('../lib/diario');
const push = require('../lib/push');
const desempenho = require('../lib/desempenho');
const { hoje, somarDias } = require('../lib/datas');

/**
 * App do motorista: entrar com CPF e senha numérica, assumir o veículo pelo QR code, pedir a liberação fora do horário (código
 * para o gestor), SOS, checklist de saída, abastecimento, avaria, a própria nota e os avisos no celular.
 */
module.exports = (db) => {
  const r = Router();
  const autenticado = autenticarMotorista(db);

  // A senha do app é curta (4 a 6 números): 5 erros seguidos no mesmo CPF travam o acesso por 15 minutos.
  const trava = criarTrava({ maximo: 5, bloqueioMs: 15 * 60_000 });
  r.post('/login', (req, res) => {
    const cpf = v.digitos(req.body.cpf);
    const senha = String(req.body.senha ?? '');
    const chave = `m:${cpf || req.ip}`;
    trava.conferir(chave);
    const lista = cpf ? db.prepare(`SELECT m.*, e.status AS empresa_status FROM motoristas m JOIN empresas e ON e.id = m.empresa_id
      WHERE m.cpf = ? AND m.ativo = 1 AND m.senha_hash IS NOT NULL`).all(cpf) : [];
    const m = lista.find((x) => x.empresa_status === 'ativa' && verificarSenha(senha, x.senha_hash));
    if (!m) {
      if (!lista.length) gastarTempo(senha);
      trava.falhou(chave);
      registrar(db, req, 'login_motorista_falhou', { cpf: String(cpf ?? '').slice(0, 14) }, lista[0]?.empresa_id ?? null);
      throw new ErroNegocio('CPF ou senha incorretos. Peça ao gestor para conferir seu acesso.', 401);
    }
    trava.acertou(chave);
    db.prepare('UPDATE motoristas SET app_ultimo_acesso = ? WHERE id = ?').run(agora(), m.id);
    res.json({ token: emitirTokenMotorista(m), motorista: { nome: m.nome } });
  });

  const resumoVeiculo = (x, m) => {
    const ag = db.prepare('SELECT dias, inicio, fim, ativo FROM bloqueio_agendas WHERE veiculo_id = ?').get(x.id);
    const lib = db.prepare("SELECT libera_ate FROM liberacoes WHERE veiculo_id = ? AND status = 'ativa' AND libera_ate > ?").get(x.id, agora());
    const pedido = db.prepare("SELECT expira_em, horas_pedidas FROM liberacoes WHERE veiculo_id = ? AND motorista_id = ? AND status = 'aguardando' AND expira_em > ?").get(x.id, m.id, agora());
    return {
      id: x.id, placa: x.placa, descricao: x.descricao, tipo: x.tipo, bloqueado: x.bloqueado, assumido_em: x.assumido_em ?? null, hodometro_km: Math.floor((x.hodometro_m ?? 0) / 1000),
      agenda: ag && ag.ativo ? { ...ag, em_horario: Boolean(agenda.janela(ag)) } : null, liberado_ate: lib?.libera_ate ?? null, pedido_aberto: pedido ?? null,
    };
  };

  r.get('/eu', autenticado, (req, res) => {
    const m = req.motorista;
    const veiculos = condutores.veiculosDo(db, m).map((x) => resumoVeiculo(x, m));
    const pedidos = db.prepare(`SELECT l.status, l.horas_pedidas, l.horas, l.criado_em, l.libera_ate, v.placa, u.nome AS aplicada_por
      FROM liberacoes l JOIN veiculos v ON v.id = l.veiculo_id LEFT JOIN usuarios u ON u.id = l.aplicada_por WHERE l.motorista_id = ? ORDER BY l.id DESC LIMIT 20`).all(m.id);
    res.json({
      motorista: { nome: m.nome, empresa: m.empresa_nome }, veiculos, pedidos, checklist_itens: diario.ITENS_CHECKLIST,
      avisos: { chave: push.chavePublica(db), inscrito: push.inscrito(db, m.id) },
      // Gestão de Frota contratada: o app mostra a medição dos pneus.
      gestao_frota: Boolean(db.prepare('SELECT gestao_frota FROM empresas WHERE id = ?').get(m.empresa_id)?.gestao_frota),
      // Contratos em nome do motorista e quantos ainda esperam o aceite dele (o botão Contrato mostra o aviso).
      contratos: require('../lib/contratos').doMotorista(db, m).length,
      contratos_pendentes: require('../lib/contratos').doMotorista(db, m).filter((c) => !c.aceite_em).length,
    });
  });

  const multasPublico = (m) => ({ id: m.id, placa: m.placa, descricao: m.descricao, orgao: m.orgao, auto_infracao: m.auto_infracao, gravidade: m.gravidade,
    pontos: m.pontos, valor_centavos: m.valor_centavos, ocorrida_em: m.ocorrida_em, local_texto: m.local_texto, municipio: m.municipio, situacao: m.situacao,
    prazo_indicacao: m.prazo_indicacao, vencimento: m.vencimento, dias_indicacao: m.dias_indicacao, dias_vencimento: m.dias_vencimento, arquivos: m.arquivos });
  // Minhas multas: as multas em que ele é o condutor (indicado pela empresa ou no volante no horário).
  r.get('/multas', autenticado, (req, res) => {
    const multas = require('../lib/multas');
    res.json({ situacoes: multas.SITUACOES, multas: multas.listar(db, { empresaId: req.motorista.empresa_id, motoristaId: req.motorista.id })
      .map((m) => ({ ...multasPublico(m), arquivos: db.prepare('SELECT id, tipo FROM multa_arquivos WHERE multa_id = ? ORDER BY id').all(m.id) })) });
  });
  // Contrato: as condições, o arquivo assinado e o aceite do motorista.
  r.get('/contratos', autenticado, (req, res) => res.json({ contratos: require('../lib/contratos').doMotorista(db, req.motorista) }));
  r.post('/contratos/:id/aceite', autenticado, (req, res) => {
    const feito = require('../lib/contratos').aceitar(db, req.motorista, req.params.id, { ip: req.ip, dispositivo: req.get('user-agent') });
    registrar(db, req, 'contrato_aceito_motorista', { contrato_id: Number(req.params.id), motorista_id: req.motorista.id }, req.motorista.empresa_id);
    res.json(feito);
  });
  r.get('/contratos/:id/arquivo', autenticado, (req, res) => {
    const a = require('../lib/contratos').arquivoDoMotorista(db, req.motorista, req.params.id);
    if (!a) return res.status(404).json({ erro: 'Arquivo não encontrado.' });
    res.set({ 'Content-Type': a.mime, 'Cache-Control': 'private, no-store' }).sendFile(a.caminho);
  });
  // Financeiro do motorista: as faturas do aluguel e o caução dos contratos dele.
  r.get('/financeiro', autenticado, (req, res) => res.json(require('../lib/contratos').financeiroDoMotorista(db, req.motorista)));
  r.get('/multas/arquivos/:id', autenticado, (req, res) => {
    const a = require('../lib/multas').arquivo(db, req.motorista.empresa_id, req.params.id);
    const dele = a && db.prepare('SELECT 1 FROM multas WHERE id = ? AND motorista_id = ?').get(a.multa_id, req.motorista.id);
    if (!dele) return res.status(404).json({ erro: 'Arquivo não encontrado.' });
    res.set({ 'Content-Type': a.tipo, 'Cache-Control': 'private, max-age=3600' }).sendFile(a.caminho);
  });

  r.post('/liberacoes', autenticado, (req, res) => {
    const x = condutores.doMotorista(db, req.motorista, req.body.veiculo_id);
    res.status(201).json(agenda.pedirLiberacao(db, req.motorista, x, req.body.horas));
  });

  // ---------- QR code do veículo: assumir e devolver ----------
  r.get('/qr/:codigo', autenticado, (req, res) => {
    const x = condutores.veiculoPorCodigo(db, req.motorista.empresa_id, req.params.codigo);
    const c = condutores.atual(db, x.id);
    res.json({ id: x.id, placa: x.placa, descricao: x.descricao, com_voce: c?.motorista_id === req.motorista.id, com: c && c.motorista_id !== req.motorista.id ? c.nome : null });
  });
  r.post('/assumir', autenticado, (req, res) => {
    const x = condutores.veiculoPorCodigo(db, req.motorista.empresa_id, req.body.codigo);
    condutores.assumir(db, req.motorista, x);
    res.status(201).json({ placa: x.placa });
  });
  r.post('/devolver', autenticado, (req, res) => {
    condutores.devolver(db, req.motorista);
    res.status(204).end();
  });

  // ---------- SOS: alerta de pânico com a localização do celular ----------
  r.post('/sos', autenticado, (req, res) => {
    res.status(201).json(diario.sos(db, req.motorista, req.body));
  });

  // ---------- Checklist de saída, abastecimento e avaria ----------
  r.post('/checklists', autenticado, (req, res) => {
    const x = condutores.doMotorista(db, req.motorista, req.body.veiculo_id);
    res.status(201).json(diario.checklist(db, req.motorista, x, req.body));
  });
  r.post('/abastecimentos', autenticado, (req, res) => {
    const x = condutores.doMotorista(db, req.motorista, req.body.veiculo_id);
    res.status(201).json(diario.abastecimento(db, req.motorista, x, req.body));
  });
  r.post('/avarias', autenticado, (req, res) => {
    const x = condutores.doMotorista(db, req.motorista, req.body.veiculo_id);
    res.status(201).json(diario.avaria(db, req.motorista, x, req.body));
  });
  r.get('/historico', autenticado, (req, res) => res.json(diario.historicoMotorista(db, req.motorista)));

  // ---------- Pneus (Gestão de Frota, quando a empresa tem o módulo): o motorista mede o sulco dos pneus do veículo dele ----------
  const comGestao = (m) => {
    if (!db.prepare('SELECT gestao_frota FROM empresas WHERE id = ?').get(m.empresa_id)?.gestao_frota) throw new ErroNegocio('Sua empresa não usa a gestão de pneus.', 403);
  };
  r.get('/pneus', autenticado, (req, res) => {
    comGestao(req.motorista);
    const x = condutores.doMotorista(db, req.motorista, req.query.veiculo_id);
    res.json(require('../lib/gestaoFrota').pneusDoVeiculo(db, req.motorista.empresa_id, x.id));
  });
  r.post('/pneus/:id/medicao', autenticado, (req, res) => {
    comGestao(req.motorista);
    const gf = require('../lib/gestaoFrota');
    const veiculos = condutores.veiculosDo(db, req.motorista).map((x) => x.id);
    const p = db.prepare("SELECT veiculo_id FROM frota_pneus WHERE id = ? AND empresa_id = ? AND status = 'montado'").get(Number(req.params.id), req.motorista.empresa_id);
    if (!p || !veiculos.includes(p.veiculo_id)) throw new ErroNegocio('Este pneu não está num veículo seu.', 403);
    res.status(201).json({ estado: gf.medirPneu(db, req.motorista.empresa_id, req.params.id, req.body, { motoristaId: req.motorista.id }) });
  });

  // ---------- Minha nota (com as dicas do que mais pesou) ----------
  r.get('/nota', autenticado, (req, res) => {
    const m = req.motorista;
    const hojeL = hoje();
    const semana = somarDias(hojeL, -((new Date(`${hojeL}T12:00:00Z`).getUTCDay() + 6) % 7));
    const de = req.query.periodo === 'mes' ? `${hojeL.slice(0, 7)}-01` : semana;
    const d = desempenho.calcular(db, m.empresa_id, de, hojeL);
    const i = d.ranking.findIndex((x) => x.motorista_id === m.id);
    const eu = i >= 0 ? d.ranking[i] : null;
    const mostrarRanking = Boolean(db.prepare('SELECT app_ranking FROM empresas WHERE id = ?').get(m.empresa_id)?.app_ranking);
    res.json({
      de, ate: hojeL, periodo: req.query.periodo === 'mes' ? 'mes' : 'semana',
      nota: eu?.nota ?? null, descontos: eu?.descontos ?? null, km: eu?.km ?? 0, excessos: eu?.excessos ?? 0, fora_horario: eu?.fora_horario ?? 0,
      ocioso_s: eu?.ocioso_s ?? 0, bruscos: eu?.bruscos ?? 0, dicas: eu ? desempenho.dicas(eu) : [],
      ocorrencias: (eu?.ocorrencias ?? []).map((o) => ({ tipo: o.tipo, mensagem: o.mensagem, em: o.ocorrido_em, placa: o.placa })),
      posicao: mostrarRanking && eu ? { lugar: i + 1, de: d.ranking.length } : null,
    });
  });

  // ---------- Avisos no celular ----------
  r.post('/avisos', autenticado, (req, res) => {
    if (!push.inscrever(db, req.motorista.id, req.body)) throw new ErroNegocio('Não foi possível ativar os avisos neste aparelho.', 422);
    res.status(201).json({ ok: true });
  });
  r.delete('/avisos', autenticado, (req, res) => {
    push.cancelar(db, req.motorista.id, req.body?.endpoint);
    res.status(204).end();
  });

  return r;
};
