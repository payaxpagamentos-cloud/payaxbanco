'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { iniciar } = require('./helpers');
const gt = require('../server/lib/gt06');
const { viagens, paradas, situacaoManutencao } = require('../server/lib/relatorios');
const { dentroPoligono, distancia } = require('../server/lib/geo');
const { foraDoHorario } = require('../server/lib/posicoes');
const { manutencao } = require('../server/lib/manutencao');
const { local } = require('../server/lib/datas');

// IMEI do rastreador J16 4G da etiqueta.
const IMEI = '866557088453933';
const min = (n, base = Date.now()) => new Date(base + n * 60_000).toISOString();
/** Ponto a `metros` ao norte de (lat, lng). */
const norte = (lat, lng, metros) => ({ lat: lat + metros / 111_195, lng });

/** Conteúdo de GPS do GT06 (18 bytes): data UTC, satélites, latitude, longitude, velocidade e curso com os sinais. */
function gpsGt06({ em, lat, lng, vel = 0, curso = 0, valido = true }) {
  const d = new Date(em);
  const b = Buffer.alloc(18);
  b.set([d.getUTCFullYear() - 2000, d.getUTCMonth() + 1, d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), 0xc8], 0);
  b.writeUInt32BE(Math.round(Math.abs(lat) * 1_800_000), 7);
  b.writeUInt32BE(Math.round(Math.abs(lng) * 1_800_000), 11);
  b[15] = vel;
  b.writeUInt16BE((valido ? 0x1000 : 0) | (lat >= 0 ? 0x0400 : 0) | (lng < 0 ? 0x0800 : 0) | curso, 16);
  return b;
}
const loginGt06 = (imei, serial = 1) => gt.quadro(0x01, Buffer.from(`0${imei}`, 'hex'), serial);

test('protocolo GT06: CRC, quadros e decodificação', () => {
  // Exemplo do manual do protocolo: login do IMEI 123456789012345.
  const login = Buffer.from('78780d01012345678901234500018cdd0d0a', 'hex');
  assert.equal(gt.crc16(login.subarray(2, 14)), 0x8cdd);
  assert.deepEqual(gt.quadro(0x01, Buffer.from('0123456789012345', 'hex'), 1), login);
  const { quadros, resto } = gt.extrair(Buffer.concat([Buffer.from([0x00, 0x11]), login, login.subarray(0, 6)]));
  assert.equal(quadros.length, 1);
  assert.equal(resto.length, 6, 'o pedaço incompleto fica para a próxima leitura');
  assert.deepEqual(gt.decodificar(quadros[0]), { tipo: 'login', imei: '123456789012345', fusoMin: 0, ack: true });
  // CRC errado: o quadro é ignorado.
  const ruim = Buffer.from(login);
  ruim[14] ^= 0xff;
  assert.equal(gt.extrair(ruim).quadros.length, 0);

  const em = '2026-10-20T13:45:10.000Z';
  const pos = gt.decodificar(gt.extrair(gt.quadro(0x12, Buffer.concat([gpsGt06({ em, lat: -23.55052, lng: -46.633308, vel: 62, curso: 271 }), Buffer.alloc(8)]), 7)).quadros[0]);
  assert.equal(pos.tipo, 'posicao');
  assert.deepEqual({ ...pos.mensagem }, { gps_em: em, satelites: 8, lat: -23.55052, lng: -46.633308, velocidade_kmh: 62, curso: 271, valido: true });
  // Modelo novo (0x22): ignição depois do LBS.
  const p22 = gt.decodificar(gt.extrair(gt.quadro(0x22, Buffer.concat([gpsGt06({ em, lat: 1, lng: 2 }), Buffer.alloc(8), Buffer.from([1, 0, 0])]), 8)).quadros[0]);
  assert.equal(p22.mensagem.ignicao, true);
  // Estado: ACC ligado, corte de combustível e alarme de pânico (bits 3-5 = 100).
  const est = gt.decodificar(gt.extrair(gt.quadro(0x13, Buffer.from([0x80 | 0x20 | 0x02, 4, 3, 0, 2]), 9)).quadros[0]);
  assert.deepEqual(est.mensagem, { ignicao: true, bloqueado: true, evento: 'panico', tensao: 3.8, sinal: 3 });
  // Alarme 0x16 com corte de energia.
  const alarme = Buffer.concat([gpsGt06({ em, lat: 1, lng: 2 }), Buffer.from([9]), Buffer.alloc(8), Buffer.from([0x02, 5, 4, 0x02, 0x02])]);
  assert.equal(gt.decodificar(gt.extrair(gt.quadro(0x16, alarme, 10)).quadros[0]).mensagem.evento, 'bateria_desconectada');
  // Comando: tamanho, identificador, texto e idioma; a resposta 0x15 casa pelo identificador.
  const cmd = gt.extrair(gt.quadroComando(42, 'RELAY,1#', 3)).quadros[0];
  assert.equal(cmd.protocolo, 0x80);
  assert.equal(cmd.conteudo.readUInt32BE(1), 42);
  const resp = Buffer.concat([Buffer.from([4 + 2]), cmd.conteudo.subarray(1, 5), Buffer.from('OK'), Buffer.from([0, 2])]);
  assert.deepEqual(gt.decodificar(gt.extrair(gt.quadro(0x15, resp, 4)).quadros[0]), { tipo: 'resposta', comando: 42, texto: 'OK', ack: false });

  // Modelos 4G (J16 4G): login com o fuso (oeste 3:00 = UTC-3), posição 0xA0 com a célula 4G e a ignição, alarme 0xA4 e tensão (0x94).
  const login4g = Buffer.concat([Buffer.from('0866557088453933', 'hex'), Buffer.from([0x36, 0x08]), Buffer.from([(300 << 4 | 0x08) >> 8, (300 << 4 | 0x08) & 0xff])]);
  const l = gt.decodificar(gt.extrair(gt.quadro(0x01, login4g, 1)).quadros[0]);
  assert.deepEqual([l.imei, l.fusoMin], ['866557088453933', -180]);
  const celula4g = Buffer.concat([Buffer.from([0x02, 0xd4, 0x0b]), Buffer.alloc(4), Buffer.alloc(8)]); // MCC 724 (Brasil), MNC 11
  const a0 = gt.extrair(gt.quadro(0xa0, Buffer.concat([gpsGt06({ em: '2026-10-20T10:45:10Z', lat: -23.5, lng: -46.6, vel: 40 }), celula4g, Buffer.from([1, 0, 0])]), 2)).quadros[0];
  const p4g = gt.decodificar(a0, { fusoMin: -180 });
  assert.equal(p4g.mensagem.gps_em, em, 'hora local (UTC-3) convertida para UTC');
  assert.deepEqual([p4g.mensagem.lat, p4g.mensagem.ignicao, p4g.mensagem.velocidade_kmh], [-23.5, true, 40]);
  const a4 = Buffer.concat([gpsGt06({ em, lat: 1, lng: 2 }), Buffer.from([16]), celula4g, Buffer.from([0x02, 5, 4, 0x01, 0x02, 0x00])]);
  assert.equal(gt.decodificar(gt.extrair(gt.quadro(0xa4, a4, 3)).quadros[0]).mensagem.evento, 'panico');
  const info = gt.decodificar({ protocolo: 0x94, conteudo: Buffer.from([0x00, 0x04, 0xd8]), serial: 1 });
  assert.deepEqual(info.mensagem, { tensao: 12.4 });
  // Quadro longo (79 79, tamanho em 2 bytes).
  const corpo = Buffer.concat([Buffer.from([0x00, 0x08, 0x94]), Buffer.from([0x00, 0x04, 0xd8]), Buffer.from([0x00, 0x05])]);
  const longo = Buffer.concat([Buffer.from([0x79, 0x79]), corpo, Buffer.from([gt.crc16(corpo) >> 8, gt.crc16(corpo) & 0xff]), Buffer.from([0x0d, 0x0a])]);
  assert.equal(gt.extrair(longo).quadros[0].protocolo, 0x94);
});

test('GT06 4G: sinal de vida 0x23, resposta 0x21 e corte adiado', () => {
  // Quadro de teste do Traccar: sinal de vida 0x23 com 2,90 V e sinal 4.
  const [hb] = gt.extrair(Buffer.from('78780B23C00122040001000818720D0A', 'hex')).quadros;
  const d = gt.decodificar(hb);
  assert.equal(d.mensagem.tensao, 2.9);
  assert.equal(d.mensagem.sinal, 4);
  // Resposta 0x21 em ASCII (codificação 1).
  const txt = Buffer.from('DYD=Success!', 'latin1');
  const r21 = gt.decodificar({ protocolo: 0x21, conteudo: Buffer.concat([Buffer.from([0, 0, 0, 7, 1]), txt]) });
  assert.equal(r21.texto, 'DYD=Success!');
  const r21b = gt.decodificar({ protocolo: 0x21, conteudo: Buffer.concat([Buffer.from([0, 0, 0, 7, 2]), Buffer.from(txt.toString('latin1'), 'utf16le').swap16()]) });
  assert.equal(r21b.texto, 'DYD=Success!', 'UTF-16 big-endian');
  const com = require('../server/lib/comandos');
  assert.ok(com.respostaAdiada('Cut off the fuel supply will be executed after GPS fixed and speed less than 20km/h!'));
  assert.ok(!com.respostaAdiada('Cut off the fuel supply: Success! Speed: 0km/h.'));
});

test('respostas do rastreador: sucesso, falha e explicação em português', () => {
  const com = require('../server/lib/comandos');
  for (const t of ['Unknown command', 'Command not supported', 'Wrong password', 'Format error!', '执行失败']) assert.equal(com.respostaSucesso(t), false, t);
  for (const t of ['RELAY 1 OK', 'OK', 'RESET OK', 'Battery:4.2V;GPRS:Online']) assert.equal(com.respostaSucesso(t), true, t);
  const x = (tipo, status, resposta) => com.explicarResposta({ tipo, status, resposta });
  assert.equal(x('bloquear', 'confirmado', 'RELAY 1 OK'), 'Bloqueio confirmado pelo rastreador.');
  assert.match(x('bloquear', 'enviado', 'Command will be executed after GPS fixed'), /corta assim que tiver GPS/);
  assert.match(x('status', 'confirmado', 'Battery:4.22V;GPRS:Online;GSM Signal Level:8;ACC:OFF;GPS:OFF;'), /^Bateria 4,2 V · internet ligada · sinal 8 de 31 \(fraco\) · ignição desligada · GPS sem posição\.$/);
  assert.match(x('parametros', 'confirmado', 'TIMER:30,300;SERVER:0,1.2.3.4,5023,0;APN:zap.vivo.com.br'), /servidor 1\.2\.3\.4:5023 · APN zap\.vivo\.com\.br/);
  assert.match(x('personalizado', 'falhou', 'Format error!'), /recusou/);
  assert.equal(x('bloquear', 'pendente', null), 'Esperando o rastreador conectar para enviar.');
});

test('API Brasil (Débitos V4): tradução da resposta', () => {
  const { traduzirApiBrasil } = require('../server/lib/multasConsulta');
  const r = traduzirApiBrasil({ error: false, homolog: true, valor_consulta: '8,00', data: {
    dadosDoVeiculo: { placa: 'ABC1234', totalDebito: 1075.64 },
    debitosMultas: { quantidade: 1, totalDebito: 293.47, ocorrencia: [{ dataHoraMulta: '2025-02-15 10:45', dataVencimento: '2025-04-18', descricao: 'Avançar o sinal vermelho',
      fonte: 'DETRAN - MARINGA', identificador: 'HML0004521', local: 'Av. Brasil', uf: 'PR', valor: 293.47 }] },
    debitosIPVA: { ocorrencia: null, totalDebito: 782.17 }, debitosLicenciamento: { ocorrencia: null, totalDebito: 0 }, restricoes: null } });
  assert.equal(r.multas[0].auto_infracao, 'HML0004521');
  assert.equal(r.multas[0].valor_centavos, 29347);
  assert.equal(new Date(r.multas[0].ocorrida_em).toISOString(), '2025-02-15T13:45:00.000Z');
  assert.deepEqual(r.apontamentos.map((x) => [x.tipo, x.valor_centavos]), [['ipva', 78217]]);
  assert.equal(r.homolog, true);
  assert.throws(() => traduzirApiBrasil({ error: true, message: 'Placa inválida' }), /Placa inválida/);
});

test('API Brasil: consultas rápida (Renainf) e simples (resumida), lidas de forma flexível', () => {
  const { lerRenainf, lerResumida } = require('../server/lib/multasConsulta');
  const r = lerRenainf({ error: false, data: { renainf: { infracoes: [{ numero_auto: 'B123', orgao_autuador: 'PRF', descricao_infracao: 'Velocidade até 20%', valor: 'R$ 130,16', data_infracao: '10/11/2026 08:15', municipio: 'SAO PAULO' }] } } });
  assert.equal(r.multas.length, 1);
  assert.equal(r.multas[0].auto_infracao, 'B123');
  assert.equal(r.multas[0].valor_centavos, 13016);
  assert.equal(r.multas[0].ocorrida_em, '2026-11-10T08:15:00-03:00');
  assert.deepEqual(r.estrutura.campos_item.slice(0, 2), ['numero_auto', 'orgao_autuador']);
  assert.deepEqual(lerRenainf({ error: false, data: { mensagem: 'Nada consta' } }).multas, []);
  const s2 = lerResumida({ error: false, data: { possui_debito: true, valor: '1.234,56', multas: { total: 2 } } });
  assert.ok(s2.resumida);
  assert.deepEqual(s2.apontamentos.map((x) => [x.descricao, x.quantidade, x.situacao]), [['Multas', 2, 'em aberto']]);
  // Por tipo: quantos, o valor e o ano; o que não tem débito sai como "nada consta"
  const s3 = lerResumida({ error: false, data: { debitos: { possui_debito: true, valor_total: '3.500,00',
    multas: { possui_debito: true, quantidade: 8, valor: '2.000,00' }, ipva: { possui_debito: true, valor: 1500, exercicio: 2025 },
    dpvat: { possui_debito: false, valor: 0 }, licenciamento: { possui_debito: 'N', valor: '0,00' } } } });
  assert.deepEqual(s3.apontamentos.map((x) => [x.descricao, x.quantidade, x.valor_centavos, x.situacao]), [
    ['Multas', 8, 200000, 'em aberto'], ['IPVA 2025', 1, 150000, 'em aberto'], ['DPVAT (seguro obrigatório)', 0, 0, 'nada consta'], ['Licenciamento', 0, 0, 'nada consta']]);
  const s5 = lerResumida({ error: false, data: { resumo: { possui_debito: true, valor_total: 279.89 }, multas: { possui_debito: true, valor: 279.89 }, ipva: { possui_debito: false, valor: 0 } } });
  assert.deepEqual(s5.apontamentos.map((x) => x.descricao), ['Multas', 'IPVA'], 'o total geral não entra de novo na soma');
  const s4 = lerResumida({ error: false, data: { ipva: { debitos: [{ exercicio: 2024, valor: '700,00' }, { exercicio: 2025, valor: '800,00' }] } } });
  assert.deepEqual(s4.apontamentos.map((x) => [x.descricao, x.quantidade, x.valor_centavos]), [['IPVA 2024, 2025', 2, 150000]]);
  // Completa: a lista das multas com outro nome, ou só o total, e o IPVA por exercício também entram (nada sai zerado)
  const { traduzirApiBrasil } = require('../server/lib/multasConsulta');
  const c1 = traduzirApiBrasil({ error: false, data: { debitosMultas: { totalDebito: 260.32, ocorrencias: [{ identificador: 'A1', descricao: 'Multa - A1 - AVANÇAR O SINAL', valor: 130.16, dataHoraMulta: '2026-10-01 10:00' }, { identificador: 'A2', descricao: 'ESTACIONAR', valor: '130,16' }] },
    debitosIPVA: { totalDebito: '1.500,00', ocorrencia: [{ exercicio: 2025, valor: 1500 }] } } });
  assert.deepEqual(c1.multas.map((m) => [m.auto_infracao, m.descricao, m.valor_centavos]), [['A1', 'AVANÇAR O SINAL', 13016], ['A2', 'ESTACIONAR', 13016]]);
  assert.deepEqual(c1.apontamentos.map((a) => [a.tipo, a.descricao, a.valor_centavos]), [['ipva', 'IPVA 2025', 150000]]);
  assert.ok(c1.bruto?.debitosMultas, 'guarda a resposta original');
  const c2 = traduzirApiBrasil({ error: false, data: { debitosMultas: { totalDebito: 2000, quantidade: 8 } } });
  assert.deepEqual(c2.apontamentos.map((a) => [a.tipo, a.quantidade, a.valor_centavos]), [['multas', 8, 200000]]);
});

test('viagens, paradas, cercas, horário e manutenção', () => {
  const t0 = Date.parse('2026-10-20T10:00:00Z');
  const p = (m, metros, vel, ignicao = 1) => ({ ...norte(-23.5, -46.6, metros), velocidade_kmh: vel, ignicao, gps_em: min(m, t0) });
  const pontos = [
    p(0, 0, 0), p(1, 500, 40), p(2, 1500, 60), p(3, 2000, 30), p(4, 2000, 0), // primeira viagem: 2 km
    p(6, 2000, 0), p(10, 2000, 0), // parada de 7 min (3 a 10) com a ignição ligada
    p(11, 2600, 36), p(12, 3200, 36), p(13, 3200, 0, 0), // segunda viagem, encerrada pela ignição
    p(30, 3200, 0, 0),
  ];
  const vs = viagens(pontos, 5);
  assert.equal(vs.length, 2);
  assert.equal(vs[0].inicio, min(0, t0));
  assert.equal(vs[0].fim, min(3, t0));
  assert.ok(Math.abs(vs[0].distancia_m - 2000) < 5, `distância ${vs[0].distancia_m}`);
  assert.equal(vs[0].velocidade_max_kmh, 60);
  assert.equal(vs[1].fim, min(13, t0));
  assert.ok(Math.abs(vs[1].distancia_m - 1200) < 5);
  const ps = paradas(vs, pontos, 5);
  assert.deepEqual(ps.map((x) => x.duracao_s), [7 * 60, 17 * 60]);
  // Oscilação parada do GPS não vira viagem.
  assert.equal(viagens([p(0, 0, 0), p(1, 30, 6), p(2, 0, 0)], 5).length, 0);

  const quadrado = [[0, 0], [0, 1], [1, 1], [1, 0]];
  assert.equal(dentroPoligono({ lat: 0.5, lng: 0.5 }, quadrado), true);
  assert.equal(dentroPoligono({ lat: 1.5, lng: 0.5 }, quadrado), false);
  assert.ok(Math.abs(distancia({ lat: 0, lng: 0 }, norte(0, 0, 1000)) - 1000) < 1);

  // Horário de uso 08:00–18:00 em dias úteis (o teste usa o fuso padrão, America/Sao_Paulo: UTC-3).
  const empresa = { horario_inicio: '08:00', horario_fim: '18:00', dias_uso: '12345' };
  assert.equal(foraDoHorario('2026-10-20T13:00:00Z', empresa), false); // terça, 10:00
  assert.equal(foraDoHorario('2026-10-20T22:30:00Z', empresa), true); // terça, 19:30
  assert.equal(foraDoHorario('2026-10-18T13:00:00Z', empresa), true); // domingo
  assert.equal(foraDoHorario('2026-10-21T02:00:00Z', { horario_inicio: '22:00', horario_fim: '06:00', dias_uso: '0123456' }), false); // 23:00, turno da noite
  assert.equal(foraDoHorario('2026-10-20T13:00:00Z', { horario_inicio: null, horario_fim: null, dias_uso: '' }), false);

  const plano = { intervalo_km: 10_000, intervalo_dias: 180, ultima_km: 50_000, ultima_data: '2026-06-01' };
  assert.equal(situacaoManutencao(plano, 55_000, '2026-07-01').situacao, 'em_dia');
  assert.equal(situacaoManutencao(plano, 59_200, '2026-07-01').situacao, 'proxima');
  assert.equal(situacaoManutencao(plano, 60_000, '2026-07-01').situacao, 'vencida');
  assert.equal(situacaoManutencao(plano, 51_000, '2026-11-28').situacao, 'vencida');
  assert.equal(situacaoManutencao(plano, 51_000, '2026-07-01').proxima_data, '2026-11-28');
});

test('domínio próprio (Caddy): só nome de site, bloco marcado, validação antes de valer e volta se algo falha', async () => {
  const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
  const arq = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'caddy-')), 'Caddyfile');
  const original = 'meumanager.com.br {\n\treverse_proxy 127.0.0.1:3000\n}\n';
  fs.writeFileSync(arq, original);
  process.env.RASTREADOR_CADDYFILE_TESTE = arq;
  delete require.cache[require.resolve('../server/lib/dominio')];
  const d = require('../server/lib/dominio');
  // Nada que o Caddy interprete entra como domínio.
  for (const ruim of ['a b.com', 'x.com {', 'x.com/../y', '-x.com', 'x', 'x.com\nredir / http://mal', 'meumanager.com.br; rm -rf /', '*.x.com', '127.0.0.1']) {
    assert.throws(() => d.lerDominio(ruim), /inválido/, ruim);
  }
  assert.equal(d.lerDominio(' https://Frota.MeuManager.com.br/ '), 'frota.meumanager.com.br');
  // Simulador dos programas do sistema.
  const chamadas = [];
  const fazer = (falha = {}) => (prog, args) => {
    chamadas.push([prog, ...args].join(' '));
    if (prog === 'caddy' && args[0] === 'version') return { ok: true, existe: true, saida: 'v2.8.4' };
    if (prog === 'systemctl' && args[0] === 'is-active') return { ok: true, existe: true, saida: 'active' };
    if (prog === 'systemctl' && args[0] === 'show') return { ok: true, existe: true, saida: `ExecStart={ path=/usr/bin/caddy ; argv[]=/usr/bin/caddy run --environ --config ${arq} }\nExecReload={ argv[]=/usr/bin/caddy reload --config ${arq} --force }` };
    if (prog === 'caddy' && args[0] === 'validate') return falha.validar ? { ok: false, existe: true, saida: 'Error: adapting config: unexpected token' } : { ok: true, existe: true, saida: 'Valid configuration' };
    if (prog === 'systemctl' && args[0] === 'reload') return falha.recarga && chamadas.filter((c) => c === 'systemctl reload caddy').length === 1 ? { ok: false, existe: true, saida: 'Job failed' } : { ok: true, existe: true, saida: '' };
    return { ok: false, existe: false, saida: '' };
  };
  assert.equal(d.situacao(fazer()).pode, true);
  // Sem o serviço usando este arquivo, não mexe.
  assert.equal(d.situacao((p, a) => (p === 'systemctl' && a[0] === 'show' ? { ok: true, existe: true, saida: 'ExecStart={ argv[]=/usr/bin/caddy run --resume }' } : fazer()(p, a))).pode, false);
  // Domínio que não aponta para lugar nenhum: recusa antes de tocar no arquivo.
  await assert.rejects(d.publicar('nao-existe-mesmo.invalid', fazer()), /não aponta/);
  assert.equal(fs.readFileSync(arq, 'utf8'), original);
  // Bloco novo entra no fim, marcado; o resto fica igual; retirar devolve o arquivo exatamente como era.
  const novo = d.comBloco(original, 'frota.meumanager.com.br', { porta: 3410, basePath: '/rastreador' });
  assert.ok(novo.startsWith(original.trimEnd()) && novo.includes('reverse_proxy 127.0.0.1:3410') && novo.includes('redir / /rastreador/'));
  assert.deepEqual(d.publicados(novo), ['frota.meumanager.com.br']);
  assert.equal(d.semBloco(novo, 'frota.meumanager.com.br'), original);
  assert.throws(() => d.comBloco(original, 'meumanager.com.br'), /outro site/);
  assert.throws(() => d.comBloco(novo, 'frota.meumanager.com.br'), /já está publicado/);
  // Validação recusada ou recarga com erro: o arquivo anterior volta.
  fs.writeFileSync(arq, novo);
  assert.throws(() => d.retirar('frota.meumanager.com.br', fazer({ validar: true })), /recusou/);
  assert.equal(fs.readFileSync(arq, 'utf8'), novo, 'validação falhou: nada mudou');
  chamadas.length = 0;
  assert.throws(() => d.retirar('frota.meumanager.com.br', fazer({ recarga: true })), /recarregar/);
  assert.equal(fs.readFileSync(arq, 'utf8'), novo, 'recarga falhou: nada mudou');
  // Caminho feliz: retira e o arquivo volta ao original.
  d.retirar('frota.meumanager.com.br', fazer());
  assert.equal(fs.readFileSync(arq, 'utf8'), original);
  delete process.env.RASTREADOR_CADDYFILE_TESTE;
  delete require.cache[require.resolve('../server/lib/dominio')];
});

test('Rastreador', async (t) => {
  const api = await iniciar();
  t.after(api.fechar);
  const master = await api.login();
  let empresa, outra, cliente, operador, rastreador, veiculo, app, chave;
  const base = () => `/empresas/${empresa}`;
  const veic = () => api.db.prepare('SELECT * FROM veiculos WHERE id = ?').get(veiculo);
  const alertas = (tipo) => api.db.prepare('SELECT * FROM alertas WHERE veiculo_id = ? AND tipo = ? ORDER BY id').all(veiculo, tipo);

  await t.test('master cria empresas, administrador e rastreadores do estoque', async () => {
    assert.equal((await api.post('/master/empresas', { nome: 'X', documento: '11.111.111/1111-11' }, master)).status, 422);
    const r = await api.post('/master/empresas', {
      nome: 'Transportes Rota Ltda', documento: '11.222.333/0001-81', limite_veiculos: 2, mensalidade_centavos: 5990,
      administrador: { nome: 'Gestora', email: 'gestora@rota.com', senha: 'senha-da-gestora' },
    }, master);
    assert.equal(r.status, 201);
    empresa = r.dados.id;
    assert.equal((await api.post('/master/empresas', { nome: 'Sem plano' }, master)).status, 422, 'o plano é informado no cadastro');
    outra = (await api.post('/master/empresas', { nome: 'Outra', limite_veiculos: 5, mensalidade_centavos: 3990 }, master)).dados.id;
    cliente = await api.login('gestora@rota.com', 'senha-da-gestora');
    const x = await api.post('/master/rastreadores', { imei: `IMEI:${IMEI}`, modelo: 'J16 4G', protocolo: 'gt06', chip_numero: '(11) 99999-0000', empresa_id: empresa }, master);
    assert.equal(x.status, 201);
    rastreador = x.dados.id;
    assert.equal((await api.post('/master/rastreadores', { imei: IMEI }, master)).status, 409);
    assert.equal((await api.post('/master/rastreadores', { imei: 'x' }, master)).status, 422);
    const digito = await api.post('/master/rastreadores', { imei: '866557088453934' }, master);
    assert.equal(digito.status, 422, 'IMEI com o dígito verificador errado');
    assert.match(digito.dados.erro, /confira os 15 dígitos/);
    const estoque = (await api.get('/master/rastreadores?situacao=empresa', master)).dados;
    assert.deepEqual(estoque.map((e) => e.imei), [IMEI]);
  });

  await t.test('cliente só acessa a própria empresa', async () => {
    assert.equal((await api.get(`${base()}/dashboard`, cliente)).status, 200);
    assert.equal((await api.get(`/empresas/${outra}/dashboard`, cliente)).status, 404);
    assert.equal((await api.get('/master/empresas', cliente)).status, 403);
    assert.equal((await api.get('/empresas/999/dashboard', master)).status, 404);
  });

  await t.test('veículos: placa válida, rastreador da empresa e limite do plano', async () => {
    assert.equal((await api.post(`${base()}/veiculos`, { placa: 'AB-123' }, cliente)).status, 422);
    const r = await api.post(`${base()}/veiculos`, { placa: 'abc-1d23', descricao: 'Caminhão 01', tipo: 'caminhao', rastreador_id: rastreador, limite_velocidade_kmh: 80,
      hodometro_km: 120_000 }, cliente);
    assert.equal(r.status, 201);
    veiculo = r.dados.id;
    assert.equal(veic().placa, 'ABC1D23');
    assert.equal(veic().hodometro_m, 120_000_000);
    assert.equal((await api.post(`${base()}/veiculos`, { placa: 'ABC1D23' }, cliente)).status, 409);
    // O mesmo rastreador não vai em dois veículos; rastreador de outra empresa não aparece.
    const dois = await api.post(`${base()}/veiculos`, { placa: 'DEF4567', rastreador_id: rastreador }, cliente);
    assert.equal(dois.status, 422);
    assert.match(dois.dados.erro, /outro veículo/);
    const deOutra = (await api.post('/master/rastreadores', { imei: '111122223333442', empresa_id: outra }, master)).dados.id;
    assert.equal((await api.post(`${base()}/veiculos`, { placa: 'DEF4567', rastreador_id: deOutra }, cliente)).status, 422);
    // Celular como rastreador (Traccar Client), cadastrado pela própria empresa.
    app = (await api.post(`${base()}/rastreadores`, {}, cliente)).dados;
    assert.match(app.imei, /^app-\d{10}$/);
    assert.equal((await api.post(`${base()}/veiculos`, { placa: 'DEF4567', descricao: 'Moto', tipo: 'moto', rastreador_id: app.id }, cliente)).status, 201);
    const cheio = await api.post(`${base()}/veiculos`, { placa: 'GHI8901' }, cliente);
    assert.equal(cheio.status, 422);
    assert.match(cheio.dados.erro, /Limite de 2 veículos/);
  });

  await t.test('operador consulta e trata alertas, sem alterar cadastros', async () => {
    assert.equal((await api.post(`${base()}/usuarios`, { nome: 'Op', email: 'op@rota.com', senha: 'senha-do-op', perfil: 'operador' }, cliente)).status, 201);
    assert.equal((await api.post(`${base()}/usuarios`, { nome: 'M', email: 'm@rota.com', senha: 'senha-do-m', perfil: 'master' }, cliente)).status, 422);
    operador = await api.login('op@rota.com', 'senha-do-op');
    assert.equal((await api.get(`${base()}/mapa`, operador)).status, 200);
    assert.equal((await api.post(`${base()}/veiculos`, { placa: 'JKL2345' }, operador)).status, 403);
    assert.equal((await api.post(`${base()}/veiculos/${veiculo}/comandos`, { tipo: 'localizar' }, operador)).status, 403);
    assert.equal((await api.post(`${base()}/alertas/tratar-todos`, {}, operador)).status, 200);
  });

  await t.test('celular (OsmAnd): posições, velocidade em nós, repetidas e salto do GPS', async () => {
    const t0 = Date.now() - 50 * 60_000;
    const lat = -23.55;
    const lng = -46.63;
    assert.equal((await api.osmand({ id: app.imei, lat, lon: lng, timestamp: Math.floor(t0 / 1000), speed: 10, bearing: 90 })).status, 200);
    const moto = api.db.prepare('SELECT * FROM veiculos WHERE placa = ?').get('DEF4567');
    assert.equal(moto.lat, lat);
    assert.equal(Math.round(moto.velocidade_kmh), 19); // 10 nós
    assert.equal(moto.curso, 90);
    // Mesma posição de novo: não duplica.
    await api.osmand({ id: app.imei, lat, lon: lng, timestamp: Math.floor(t0 / 1000), speed: 10 });
    assert.equal(api.db.prepare('SELECT COUNT(*) AS n FROM posicoes WHERE veiculo_id = ?').get(moto.id).n, 1);
    // 50 km em 1 minuto: erro do GPS, descartado.
    const longe = norte(lat, lng, 50_000);
    await api.osmand({ id: app.imei, lat: longe.lat, lon: longe.lng, timestamp: Math.floor(t0 / 1000) + 60 });
    assert.equal(api.db.prepare('SELECT COUNT(*) AS n FROM posicoes WHERE veiculo_id = ?').get(moto.id).n, 1);
    // JSON do Traccar Client novo (velocidade em m/s).
    const perto = norte(lat, lng, 300);
    const r = await fetch(`${api.raiz}/api/osmand`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      device_id: app.imei, location: { timestamp: new Date(t0 + 60_000).toISOString(), coords: { latitude: perto.lat, longitude: perto.lng, speed: 5, heading: 0 } } }) });
    assert.equal(r.status, 200);
    const depois = api.db.prepare('SELECT * FROM veiculos WHERE id = ?').get(moto.id);
    assert.equal(depois.velocidade_kmh, 18);
    assert.ok(Math.abs(depois.hodometro_m - 300) < 2, `hodômetro ${depois.hodometro_m}`);
    // Equipamento desconhecido: aceito (200) e listado para o master cadastrar.
    assert.equal((await api.osmand({ id: 'celular-novo', lat, lon: lng })).status, 200);
    assert.deepEqual((await api.get('/master/desconhecidos', master)).dados.map((d) => d.imei), ['celular-novo']);
    assert.equal((await api.osmand({ lat, lon: lng })).status, 400);
  });

  await t.test('GT06 por TCP: login, posições, alertas e bloqueio confirmado', async () => {
    // Cerca circular de 500 m em volta do pátio e regra de ignição.
    const patio = { lat: -23.6, lng: -46.7 };
    assert.equal((await api.post(`${base()}/cercas`, { nome: 'Pátio', tipo: 'circulo', ...patio, raio_m: 500 }, cliente)).status, 201);
    assert.equal((await api.post(`${base()}/cercas`, { nome: 'Ruim', tipo: 'poligono', pontos: [[1, 1], [2, 2]] }, cliente)).status, 422);
    assert.equal((await api.put(`${base()}/configuracoes`, { alertar_ignicao: true }, cliente)).status, 204);

    const sock = net.connect(api.portaGt06, '127.0.0.1');
    await new Promise((r) => sock.once('connect', r));
    let recebido = Buffer.alloc(0);
    sock.on('data', (d) => { recebido = Buffer.concat([recebido, d]); });
    const esperar = async (cond, ms = 2000) => {
      const fim = Date.now() + ms;
      while (!cond()) {
        if (Date.now() > fim) throw new Error('tempo esgotado');
        await new Promise((r) => setTimeout(r, 10));
      }
    };
    const enviar = (b) => new Promise((r) => sock.write(b, r));

    // Comando criado antes do login fica pendente e é entregue quando o equipamento conecta.
    const loc = await api.post(`${base()}/veiculos/${veiculo}/comandos`, { tipo: 'localizar' }, cliente);
    assert.equal(loc.status, 201);
    assert.equal(loc.dados.status, 'pendente');

    await enviar(loginGt06(IMEI, 1));
    // No login chegam o comando pendente e a configuração automática (dormir conectado + perfil de envio), uma vez só.
    await esperar(() => gt.extrair(recebido).quadros.length >= 5);
    let qs = gt.extrair(recebido).quadros;
    assert.deepEqual([qs[0].protocolo, qs[0].serial], [0x01, 1], 'confirmação do login');
    const textos = qs.slice(1).map((q) => { assert.equal(q.protocolo, 0x80); return q.conteudo.subarray(5, q.conteudo.length - 2).toString(); });
    assert.deepEqual([...textos].sort(), ['HBT,30,300#', 'SZCS#SLPDISCONNECT=0', 'TIMER,30,300#', 'WHERE#']);
    assert.ok(api.db.prepare('SELECT configurado_em FROM rastreadores WHERE imei = ?').get(IMEI).configurado_em);
    assert.equal(api.db.prepare('SELECT status FROM comandos WHERE id = ?').get(loc.dados.id).status, 'enviado');
    assert.ok(api.gt06.conectado(IMEI));

    const t0 = Math.floor((Date.now() - 40 * 60_000) / 1000) * 1000; // o GT06 manda a hora em segundos
    const gps = (m, ponto, vel) => gt.quadro(0x12, Buffer.concat([gpsGt06({ em: min(m, t0), lat: ponto.lat, lng: ponto.lng, vel }), Buffer.alloc(8)]), 10 + m);
    const estado = (ignicao, serial) => gt.quadro(0x13, Buffer.from([0x40 | (ignicao ? 0x02 : 0), 5, 4, 0, 2]), serial);
    await enviar(estado(false, 2));
    await enviar(gps(0, patio, 0)); // dentro do pátio, desligado
    await enviar(estado(true, 3)); // ligou
    await enviar(gps(1, norte(patio.lat, patio.lng, 300), 40));
    await enviar(gps(2, norte(patio.lat, patio.lng, 1500), 95)); // saiu da cerca acima do limite (80)
    await enviar(gps(3, norte(patio.lat, patio.lng, 3000), 100)); // continua em excesso: não repete
    await enviar(gps(4, norte(patio.lat, patio.lng, 4000), 60));
    await esperar(() => veic().posicao_em === min(4, t0));

    const v = veic();
    assert.equal(v.ignicao, 1);
    assert.equal(v.velocidade_kmh, 60);
    assert.ok(Math.abs(v.hodometro_m - 120_000_000 - 4000) < 5, `hodômetro ${v.hodometro_m}`);
    assert.equal(alertas('ignicao_ligada').length, 1);
    assert.equal(alertas('cerca_saida').length, 1);
    assert.equal(alertas('cerca_entrada').length, 0, 'a primeira posição só registra onde o veículo está');
    const vel = alertas('velocidade');
    assert.equal(vel.length, 1);
    assert.match(vel[0].mensagem, /95 km\/h \(limite 80/);
    const uso = api.db.prepare('SELECT * FROM uso_diario WHERE veiculo_id = ?').all(veiculo);
    assert.equal(uso.reduce((s, x) => s + x.posicoes, 0), 5);
    assert.equal(uso.reduce((s, x) => s + x.ligado_s, 0), 4 * 60, "ligado desde a mensagem de estado, antes da posição 1");

    // Botão de pânico pelo estado do terminal: um alerta, mesmo com o alarme repetido.
    await enviar(gt.quadro(0x13, Buffer.from([0x20 | 0x02, 5, 4, 0, 2]), 30));
    await enviar(gt.quadro(0x13, Buffer.from([0x20 | 0x02, 5, 4, 0, 2]), 31));
    await esperar(() => alertas('panico').length === 1);

    // Bloqueio: exige digitar a placa; o equipamento conectado recebe na hora e a resposta confirma.
    assert.equal((await api.post(`${base()}/veiculos/${veiculo}/comandos`, { tipo: 'bloquear' }, cliente)).status, 422);
    // Andando acima da velocidade segura, o corte comum também espera (bloqueio inteligente); desbloquear cancela antes do corte.
    const situacaoAntes = api.db.prepare('SELECT velocidade_kmh, ignicao, posicao_em FROM veiculos WHERE id = ?').get(veiculo);
    api.db.prepare('UPDATE veiculos SET velocidade_kmh = 62, ignicao = 1, posicao_em = ? WHERE id = ?').run(new Date().toISOString(), veiculo);
    const quadrosAntes = gt.extrair(recebido).quadros.length;
    const espera = await api.post(`${base()}/veiculos/${veiculo}/comandos`, { tipo: 'bloquear', confirmacao: 'abc-1d23' }, cliente);
    assert.equal(espera.status, 201);
    assert.equal(espera.dados.status, 'aguardando_velocidade');
    assert.equal((await api.post(`${base()}/veiculos/${veiculo}/comandos`, { tipo: 'bloquear', confirmacao: 'abc-1d23' }, cliente)).status, 422, 'um bloqueio por vez');
    assert.equal((await api.post(`${base()}/veiculos/${veiculo}/comandos`, { tipo: 'desbloquear' }, cliente)).status, 201);
    assert.equal(api.db.prepare('SELECT status FROM ocorrencias WHERE id = ?').get(espera.dados.ocorrencia_id).status, 'encerrada');
    assert.ok(!gt.extrair(recebido).quadros.slice(quadrosAntes).some((q) => q.protocolo === 0x80), 'nenhum corte saiu com o veículo andando');
    // Devagar (posição recente abaixo de 20 km/h), o corte sai na hora.
    api.db.prepare('UPDATE veiculos SET velocidade_kmh = 5, posicao_em = ? WHERE id = ?').run(new Date().toISOString(), veiculo);
    const antes = gt.extrair(recebido).quadros.length;
    const bl = await api.post(`${base()}/veiculos/${veiculo}/comandos`, { tipo: 'bloquear', confirmacao: 'abc-1d23' }, cliente);
    api.db.prepare('UPDATE veiculos SET velocidade_kmh = ?, ignicao = ?, posicao_em = ? WHERE id = ?').run(situacaoAntes.velocidade_kmh, situacaoAntes.ignicao, situacaoAntes.posicao_em, veiculo);
    assert.equal(bl.status, 201);
    await esperar(() => gt.extrair(recebido).quadros.slice(antes).some((q) => q.protocolo === 0x80));
    qs = gt.extrair(recebido).quadros.slice(antes).filter((q) => q.protocolo === 0x80);
    const id = qs[0].conteudo.readUInt32BE(1);
    assert.equal(id, bl.dados.id);
    assert.equal(qs[0].conteudo.subarray(5, qs[0].conteudo.length - 2).toString(), 'RELAY,1#');
    const texto = Buffer.from('Cut off the fuel supply: Success!');
    await enviar(gt.quadro(0x15, Buffer.concat([Buffer.from([4 + texto.length]), qs[0].conteudo.subarray(1, 5), texto, Buffer.from([0, 2])]), 40));
    await esperar(() => veic().bloqueado === 1);
    const c = api.db.prepare('SELECT * FROM comandos WHERE id = ?').get(id);
    assert.equal(c.status, 'confirmado');
    assert.equal(c.resposta, 'Cut off the fuel supply: Success!');
    // Consulta de estado do J16: o texto do modelo (STATUS#) e a resposta guardada no comando.
    const st = await api.post(`${base()}/veiculos/${veiculo}/comandos`, { tipo: 'status' }, cliente);
    assert.equal(st.status, 201);
    await esperar(() => gt.extrair(recebido).quadros.some((q) => q.protocolo === 0x80 && q.conteudo.readUInt32BE(1) === st.dados.id));
    const qst = gt.extrair(recebido).quadros.find((q) => q.protocolo === 0x80 && q.conteudo.readUInt32BE(1) === st.dados.id);
    assert.equal(qst.conteudo.subarray(5, qst.conteudo.length - 2).toString(), 'STATUS#');
    const txt = Buffer.from('Battery:100%; GPRS:Link Up; GSM Signal:4; GPS:Successful positioning');
    await enviar(gt.quadro(0x15, Buffer.concat([Buffer.from([4 + txt.length]), qst.conteudo.subarray(1, 5), txt]), 41));
    await esperar(() => api.db.prepare('SELECT status FROM comandos WHERE id = ?').get(st.dados.id).status === 'confirmado');
    // Posição 4G (0xA0) com a ignição desligada no fim do quadro.
    const cel = Buffer.concat([Buffer.from([0x02, 0xd4, 0x0b]), Buffer.alloc(12)]);
    await enviar(gt.quadro(0xa0, Buffer.concat([gpsGt06({ em: min(5, t0), lat: norte(patio.lat, patio.lng, 4100).lat, lng: patio.lng, vel: 0 }), cel, Buffer.from([0, 0, 0])]), 42));
    await esperar(() => veic().posicao_em === min(5, t0));
    assert.equal(veic().ignicao, 0);
    // Celular não recebe comandos.
    const moto = api.db.prepare('SELECT id FROM veiculos WHERE placa = ?').get('DEF4567').id;
    assert.equal((await api.post(`${base()}/veiculos/${moto}/comandos`, { tipo: 'localizar' }, cliente)).status, 422);
    sock.destroy();
    await esperar(() => !api.gt06.conectado(IMEI));
  });

  await t.test('mapa, percurso, relatórios e alertas', async () => {
    // As posições deste teste são de até 1 h atrás: logo depois da meia-noite elas ficam no dia anterior, então o período começa nesse dia.
    const desde = `de=${local(Date.now() - 60 * 60_000).data}`;
    const mapa = (await api.get(`${base()}/mapa`, operador)).dados;
    const v = mapa.veiculos.find((x) => x.id === veiculo);
    assert.equal(v.situacao, 'parado', 'a última posição (0xA0) chegou parada e desligada');
    assert.equal(v.bloqueado, 1);
    assert.equal(mapa.cercas.length, 1);

    const p = (await api.get(`${base()}/veiculos/${veiculo}/percurso?${desde}`, cliente)).dados;
    assert.equal(p.pontos.length, 6);
    assert.equal(p.viagens.length, 1);
    assert.equal(p.viagens[0].em_andamento, false, 'a ignição desligada encerrou a viagem');
    assert.equal(p.velocidade_max_kmh, 100);
    assert.ok(p.alertas.length >= 3);
    assert.equal((await api.get(`${base()}/veiculos/${veiculo}/percurso?de=2026-01-01&ate=2026-01-30`, cliente)).status, 422);

    const resumo = (await api.get(`${base()}/relatorios/resumo?${desde}`, cliente)).dados;
    const linha = resumo.linhas.find((x) => x.id === veiculo);
    assert.ok(Math.abs(linha.distancia_m - 4100) < 5);
    assert.equal(linha.excessos, 1);
    assert.equal(linha.velocidade_max_kmh, 100);
    const arquivo = await api.get(`${base()}/relatorios/resumo?csv=1&${desde}`, cliente);
    assert.match(arquivo.headers.get('content-type'), /text\/csv/);
    assert.match(arquivo.dados, /ABC1D23;Caminhão 01;;4,1;/);
    const viag = (await api.get(`${base()}/relatorios/viagens?veiculo_id=${veiculo}&${desde}`, cliente)).dados;
    assert.equal(viag.viagens.length, 1);

    const pend = (await api.get(`${base()}/alertas`, operador)).dados;
    assert.ok(pend.every((a) => !a.tratado_em));
    const panico = pend.find((a) => a.tipo === 'panico');
    assert.equal((await api.post(`${base()}/alertas/${panico.id}/tratar`, { observacao: 'Falso alarme, motorista confirmou.' }, operador)).status, 204);
    assert.equal((await api.post(`${base()}/alertas/${panico.id}/tratar`, {}, operador)).status, 404);
    const tratados = (await api.get(`${base()}/alertas?status=tratados`, cliente)).dados;
    assert.deepEqual(tratados.map((a) => a.tratado_por_nome), ['Op']);
    const dash = (await api.get(`${base()}/dashboard`, cliente)).dados;
    assert.equal(dash.veiculos.total, 2);
    assert.equal(dash.veiculos.bloqueados, 1);
    assert.equal(dash.alertas_pendentes, pend.length - 1);
  });

  await t.test('uso fora do horário e sem comunicação', async () => {
    // Horário de uso que não inclui agora: a próxima posição com o veículo ligado gera um alerta (uma vez).
    const h = local().hora;
    const hh = (n) => `${String((h + n) % 24).padStart(2, '0')}:00`;
    assert.equal((await api.put(`${base()}/configuracoes`, { horario_inicio: hh(2), horario_fim: hh(3), dias_uso: '0123456' }, cliente)).status, 204);
    const { receber } = require('../server/lib/posicoes');
    const ultimo = veic();
    const prox = norte(ultimo.lat, ultimo.lng, 200);
    receber(api.db, { imei: IMEI, protocolo: 'gt06', ...prox, velocidade_kmh: 40, ignicao: true, gps_em: min(-1) });
    receber(api.db, { imei: IMEI, protocolo: 'gt06', ...norte(prox.lat, prox.lng, 200), velocidade_kmh: 40, ignicao: true, gps_em: min(0) });
    assert.equal(alertas('fora_horario').length, 1);
    // Sem comunicar além do tempo da empresa: um alerta, e só de novo depois de voltar a comunicar.
    api.db.prepare('UPDATE veiculos SET comunicacao_em = ? WHERE id = ?').run(min(-200), veiculo);
    assert.equal(manutencao(api.db).sem_comunicacao, 1);
    assert.equal(manutencao(api.db).sem_comunicacao, 0);
    assert.match(alertas('sem_comunicacao')[0].mensagem, /há 3 h/);
  });

  await t.test('API de integração: frota, posições de outro sistema e comandos', async () => {
    chave = (await api.post(`${base()}/chaves`, { nome: 'ERP' }, cliente)).dados.chave;
    assert.match(chave, /^rst_[0-9a-f]{8}_/);
    const i = api.integracao(chave);
    assert.equal((await api.integracao('rst_00000000_xxxxxxxxxxxxxxxxxxxxxxxx').get('/veiculos')).status, 401);
    const frota = (await i.get('/veiculos')).dados;
    assert.deepEqual(frota.map((x) => x.placa).sort(), ['ABC1D23', 'DEF4567']);
    assert.equal(frota.find((x) => x.placa === 'ABC1D23').bloqueado, true);
    const pos = (await i.get(`/veiculos/ABC1D23/posicoes?de=${min(-120)}`)).dados;
    assert.equal(pos.length, 8);

    // Rastreador do protocolo "api" (outro sistema entrega as posições e os comandos).
    const gw = (await api.post('/master/rastreadores', { imei: 'gw-0001', protocolo: 'api', empresa_id: empresa }, master)).dados.id;
    const moto = api.db.prepare('SELECT id FROM veiculos WHERE placa = ?').get('DEF4567').id;
    assert.equal((await api.put(`${base()}/veiculos/${moto}`, { rastreador_id: gw }, cliente)).status, 204);
    const lote = await i.post('/posicoes', [
      { imei: 'gw-0001', lat: -23.548, lng: -46.631, velocidade_kmh: 30, ignicao: true, gps_em: min(-2) },
      { imei: 'gw-0001', lat: -23.548, lng: -46.631, velocidade_kmh: 30, ignicao: true, gps_em: min(-2) },
      { imei: 'nao-cadastrado-01', lat: 1, lng: 1 },
      { lat: 1, lng: 1 },
    ]);
    assert.equal(lote.status, 200);
    assert.deepEqual(lote.dados.resultado.map((x) => x.status), ['gravada', 'repetida', 'desconhecido', 'invalida']);
    const c = (await api.post(`${base()}/veiculos/${moto}/comandos`, { tipo: 'desbloquear' }, cliente)).dados;
    const pend = (await i.get('/comandos')).dados;
    assert.deepEqual(pend.map((x) => [x.id, x.texto, x.imei]), [[c.id, 'desbloquear', 'gw-0001']]);
    assert.equal((await i.get('/comandos')).dados.length, 0, 'devolvido uma vez só');
    assert.equal((await i.post(`/comandos/${c.id}`, { sucesso: true, resposta: 'ok' })).status, 200);
    assert.equal(api.db.prepare('SELECT status FROM comandos WHERE id = ?').get(c.id).status, 'confirmado');
    assert.equal((await i.post(`/comandos/${c.id}`, { sucesso: true })).status, 404);
    assert.ok((await i.get(`/alertas?desde=${min(-600)}`)).dados.length >= 4);
  });

  await t.test('central de multas: cadastro com notificação, cruzamento com o rastreamento, motorista e cliente', async () => {
    const db = api.db;
    const mot = (await api.post(`${base()}/motoristas`, { nome: 'Motorista da Multa', cpf: '111.444.777-35' }, cliente)).dados;
    const quando = new Date(Date.now() - 3 * 3600_000);
    quando.setSeconds(0, 0);
    // Uma posição do veículo 2 minutos antes da infração, a 87 km/h, e o motorista com check-in pelo QR naquele horário.
    db.prepare('INSERT OR IGNORE INTO posicoes (veiculo_id, lat, lng, velocidade_kmh, ignicao, gps_em, recebido_em) VALUES (?, ?, ?, ?, 1, ?, ?)')
      .run(veiculo, -23.5611, -46.6559, 87, new Date(quando.getTime() - 120_000).toISOString(), new Date().toISOString());
    db.prepare('INSERT INTO condutores (empresa_id, veiculo_id, motorista_id, inicio, fim) VALUES (?, ?, ?, ?, ?)')
      .run(empresa, veiculo, mot.id, new Date(quando.getTime() - 3600_000).toISOString(), new Date(quando.getTime() + 3600_000).toISOString());
    const pdf = `data:application/pdf;base64,${Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF').toString('base64')}`;
    const nova = { placa: 'ABC-1D23', auto_infracao: 'SP12345678', orgao: 'DER-SP', infracao_codigo: '74550', descricao: 'Transitar em velocidade superior à máxima permitida em até 20%',
      gravidade: 'media', valor_centavos: 13016, ocorrida_em: quando.toISOString(), local_texto: 'Av. Paulista, 1000', municipio: 'São Paulo', prazo_indicacao: '2099-01-01', arquivos: [pdf] };
    assert.equal((await api.post(`${base()}/multas`, nova, operador)).status, 403, 'operador não cadastra');
    const r = await api.post(`${base()}/multas`, nova, cliente);
    assert.equal(r.status, 201);
    assert.equal(r.dados.pontos, 4, 'pontos pela gravidade');
    assert.equal(r.dados.motorista_id, mot.id, 'quem dirigia no horário já vem como condutor');
    assert.equal(r.dados.cruzamento.condutor.origem, 'check-in pelo QR code do veículo');
    assert.equal(r.dados.cruzamento.posicao.velocidade_kmh, 87);
    assert.equal(r.dados.cruzamento.posicao.diferenca_min, 2);
    assert.equal(r.dados.arquivos.length, 1);
    assert.equal((await api.post(`${base()}/multas`, nova, cliente)).status, 409, 'o mesmo auto não entra duas vezes');
    const arq = await fetch(`${api.raiz}/api${base()}/multas/arquivos/${r.dados.arquivos[0].id}`, { headers: { Authorization: `Bearer ${cliente}` } });
    assert.equal(arq.headers.get('content-type'), 'application/pdf');
    const lista = (await api.get(`${base()}/multas`, operador)).dados;
    assert.equal(lista.resumo.em_aberto, 1);
    assert.equal(lista.resumo.valor_aberto_centavos, 13016);
    assert.equal(lista.consulta_automatica, false, 'sem o serviço contratado');
    assert.equal((await api.put(`${base()}/multas/${r.dados.id}`, { situacao: 'condutor_indicado' }, cliente)).dados.situacao, 'condutor_indicado');
    // Master vê; outra empresa não vê.
    assert.equal((await api.get('/master/multas', master)).dados.multas.length >= 1, true);
    assert.equal((await api.get(`/empresas/${outra}/multas/${r.dados.id}`, master)).status, 404);
    // App do motorista: Minhas multas.
    assert.equal((await api.put(`${base()}/motoristas/${mot.id}/app`, { senha: '4321' }, cliente)).status, 204);
    const tk = (await api.post('/motorista/login', { cpf: '111.444.777-35', senha: '4321' })).dados.token;
    const minhas = (await api.get('/motorista/multas', tk)).dados.multas;
    assert.deepEqual(minhas.map((m) => m.auto_infracao), ['SP12345678']);
    assert.ok(!('observacao' in minhas[0]));
    // Consultar multas na hora (serviço de consulta simulado): multa nova entra na central; apontamentos aparecem; erro sem serviço.
    assert.equal((await api.post(`${base()}/multas/consultar-placa`, { placa: 'ABC1D23' }, cliente)).status, 422, 'sem o serviço contratado');
    // Créditos: o master lança crédito para a empresa poder consultar.
    assert.equal((await api.post(`/master/multas/creditos/empresas/${empresa}/ajuste`, { valor_centavos: 20000 }, cliente)).status, 403);
    assert.equal((await api.post(`/master/multas/creditos/empresas/${empresa}/ajuste`, { valor_centavos: 20000, descricao: 'Crédito inicial' }, master)).dados.saldo_centavos, 20000);
    // A consulta roda em segundo plano: o POST devolve o id e a tela acompanha até sair do "consultando".
    const consultar = async (placaC) => {
      const ini = await api.post(`${base()}/multas/consultar-placa`, { placa: placaC }, cliente);
      assert.equal(ini.status, 202);
      for (let i = 0; i < 50; i++) {
        const c = (await api.get(`${base()}/multas/consultas/${ini.dados.id}`, cliente)).dados;
        if (c.status !== 'consultando') return { status: 200, dados: c.resultado, c };
        await new Promise((ok) => { setTimeout(ok, 50); });
      }
      throw new Error('a consulta não terminou');
    };
    const http = require('node:http');
    const falso = http.createServer((q, s2) => { s2.setHeader('Content-Type', 'application/json'); s2.end(JSON.stringify({
      multas: [{ auto: 'RJ999', descricao: 'Avançar o sinal vermelho', gravidade: 'Gravíssima', valor: '293,47', data_hora: new Date(Date.now() - 86_400_000).toISOString() }],
      apontamentos: [{ tipo: 'ipva', descricao: 'IPVA 2026', valor: 1200.5, situacao: 'vencido' }] })); }).listen(0);
    await new Promise((ok) => falso.once('listening', ok));
    process.env.RASTREADOR_MULTAS_URL = `http://127.0.0.1:${falso.address().port}/`;
    process.env.RASTREADOR_MULTAS_CHAVE = 'teste';
    try {
      const c1 = await consultar('ABC-1D23');
      assert.equal(c1.status, 200);
      assert.equal(c1.dados.novas, 1);
      assert.equal(c1.dados.multas[0].gravidade, 'gravissima');
      assert.equal(c1.dados.apontamentos[0].valor_centavos, 120050);
      const repetida = await api.post(`${base()}/multas/consultar-placa`, { placa: 'ABC1D23' }, cliente);
      assert.equal(repetida.dados.guardada, true, 'consultada há pouco: volta na hora, sem pagar de novo');
      assert.equal(repetida.dados.id, c1.c.id);
      const forcada = await api.post(`${base()}/multas/consultar-placa`, { placa: 'ABC1D23', forcar: true }, cliente);
      assert.notEqual(forcada.dados.id, c1.c.id, 'consultar de novo agora faz uma consulta nova');
      for (let i = 0; i < 50 && (await api.get(`${base()}/multas/consultas/${forcada.dados.id}`, cliente)).dados.status === 'consultando'; i++) await new Promise((ok) => { setTimeout(ok, 30); });
      assert.equal((await api.get(`${base()}/multas/consultas/${forcada.dados.id}`, cliente)).dados.resultado.multas[0].na_central, true, 'segunda vez: já na central');
      const hist = (await api.get(`${base()}/multas/consultas`, operador)).dados;
      assert.equal(hist.ligada, true);
      assert.equal(hist.automatica.intervalo_dias, 0, 'automática desligada por padrão');
      assert.equal(hist.automatica.uf, 'SP');
      // Consulta automática: o gestor escolhe os carros, a frequência e o tipo; a estimativa de custo acompanha.
      assert.equal((await api.put(`${base()}/multas/automatica`, { dias: 3, veiculos: [] }, cliente)).status, 422);
      assert.equal((await api.put(`${base()}/multas/automatica`, { dias: 7, tipo: 'renainf', veiculos: [veiculo] }, operador)).status, 403);
      const au = (await api.put(`${base()}/multas/automatica`, { dias: 7, tipo: 'renainf', veiculos: [veiculo] }, cliente)).dados;
      assert.equal(au.marcados, 1);
      assert.equal(au.consultas_mes, 4);
      assert.equal(au.custo_mes_centavos, Math.round(4.3 * 345), 'cerca de 4,3 consultas por mês a R$ 3,45');
      assert.equal((await api.get(`${base()}/multas/automatica`, operador)).dados.veiculos.find((x) => x.id === veiculo).multas_auto, 1);
      assert.equal((await api.put(`${base()}/multas/automatica`, { dias: 0, veiculos: [] }, cliente)).dados.marcados, 0);
      assert.ok(hist.consultas.length >= 2);
      assert.equal((await api.post(`${base()}/multas/consultar-placa`, { placa: 'ABC1D23' }, operador)).status, 403, 'operador não consulta');
      // A fonte fora do ar (504) duas vezes e depois responde: o sistema tenta de novo sozinho.
      let pedidos = 0;
      const instavel = http.createServer((q, s3) => { pedidos++; if (pedidos <= 2) { s3.statusCode = 504; return s3.end(); }
        s3.setHeader('Content-Type', 'application/json'); s3.end(JSON.stringify({ multas: [], apontamentos: [] })); }).listen(0);
      await new Promise((ok) => instavel.once('listening', ok));
      process.env.RASTREADOR_MULTAS_URL = `http://127.0.0.1:${instavel.address().port}/`;
      process.env.RASTREADOR_MULTAS_ESPERA_MS = '20';
      const c3 = await consultar('XYZ9A88');
      assert.equal(pedidos, 3);
      assert.deepEqual(c3.dados.multas, []);
      pedidos = -10; // agora sempre 504
      const ini = await api.post(`${base()}/multas/consultar-placa`, { placa: 'QWE1R23' }, cliente);
      let c4;
      for (let i = 0; i < 50; i++) { c4 = (await api.get(`${base()}/multas/consultas/${ini.dados.id}`, cliente)).dados; if (c4.status !== 'consultando') break; await new Promise((ok) => { setTimeout(ok, 50); }); }
      assert.equal(c4.status, 'erro');
      assert.match(c4.erro, /DETRAN não respondeu/);
      instavel.close(); delete process.env.RASTREADOR_MULTAS_ESPERA_MS;
      // A consulta que falhou devolveu o valor; as que deram certo descontaram o preço de venda.
      const cr = (await api.get(`${base()}/multas/creditos`, cliente)).dados;
      assert.ok(cr.extrato.some((x) => x.tipo === 'estorno' && x.valor_centavos === 1200), 'estorno da consulta que falhou');
      assert.ok(cr.extrato.some((x) => x.tipo === 'consulta' && x.valor_centavos === -1200));
      assert.equal(cr.precos.completa, 1200);
      // Sem saldo: a consulta não roda.
      assert.equal((await api.put(`/master/multas/creditos/empresas/${empresa}/precos`, { completa: 99999 }, master)).dados.precos.completa, 99999);
      const semSaldo = await api.post(`${base()}/multas/consultar-placa`, { placa: 'ZZZ1Z11' }, cliente);
      assert.equal(semSaldo.status, 402);
      assert.match(semSaldo.dados.erro, /Crédito insuficiente/);
      assert.equal((await api.put(`/master/multas/creditos/empresas/${empresa}/precos`, { completa: null }, master)).dados.precos.completa, 1200);
      // Recarga por PIX: código com o valor; a empresa informa; o master confirma e o crédito entra (uma vez só).
      assert.equal((await api.post(`${base()}/multas/creditos/pix`, { valor_centavos: 5000 }, cliente)).status, 422, 'sem chave PIX configurada');
      assert.equal((await api.put('/master/multas/creditos/config', { pix_chave: 'financeiro@rastreador.com.br', pix_nome: 'Rastreador Ltda', pix_cidade: 'São Paulo' }, master)).status, 200);
      assert.equal((await api.post(`${base()}/multas/creditos/pix`, { valor_centavos: 500 }, cliente)).status, 422, 'mínimo R$ 10');
      const px = (await api.post(`${base()}/multas/creditos/pix`, { valor_centavos: 5000 }, cliente)).dados;
      assert.match(px.copia_cola, /^000201.*br\.gov\.bcb\.pix.*540550\.00.*6304[0-9A-F]{4}$/);
      assert.match(px.qr_svg, /<svg/);
      assert.equal((await api.post(`${base()}/multas/creditos/pix/${px.id}/informar`, {}, cliente)).dados.status, 'informado');
      const antesPix = (await api.get(`${base()}/multas/creditos`, cliente)).dados.saldo_centavos;
      assert.equal((await api.post(`/master/multas/creditos/pix/${px.id}/confirmar`, {}, master)).dados.status, 'pago');
      assert.equal((await api.get(`${base()}/multas/creditos`, cliente)).dados.saldo_centavos, antesPix + 5000);
      assert.equal((await api.post(`/master/multas/creditos/pix/${px.id}/confirmar`, {}, master)).status, 409, 'não credita duas vezes');
      // Limpar o histórico: saem os erros (e os testes); ficam as que deram certo.
      assert.equal((await api.del(`${base()}/multas/consultas/limpar`, undefined, operador)).status, 403);
      const limpo = await api.del(`${base()}/multas/consultas/limpar`, undefined, cliente);
      assert.ok(limpo.dados.apagadas >= 1);
      const depois = (await api.get(`${base()}/multas/consultas`, cliente)).dados.consultas;
      assert.ok(depois.length >= 1 && depois.every((x) => !x.erro && x.status === 'ok'));
    } finally {
      delete process.env.RASTREADOR_MULTAS_URL; delete process.env.RASTREADOR_MULTAS_CHAVE; falso.close();
    }
    // API Brasil assíncrona: pedido → job-id → "processing" → "completed" com o payload; o webhook só confirma.
    const pedidosAb = [];
    const ab = http.createServer((q, s4) => { let b = ''; q.on('data', (x) => { b += x; }); q.on('end', () => {
      const corpo = JSON.parse(b); pedidosAb.push(corpo); s4.setHeader('Content-Type', 'application/json');
      if (corpo.tipo === 'debitos-v4-async') return s4.end(JSON.stringify({ error: false, data: { accepted: true, 'job-id': 'job-1', msg: 'consulta em processamento' } }));
      const pronto = pedidosAb.filter((x) => x.tipo === 'consulta-chave').length >= 2;
      s4.end(JSON.stringify({ error: false, data: pronto ? { 'job-id': 'job-1', job_status: 'completed', payload: { success: true, dados: [{
        dadosDoVeiculo: { placa: 'ABC1D23' }, debitosMultas: { ocorrencia: [{ identificador: 'SP-ASYNC-1', descricao: 'Estacionar em local proibido', fonte: 'PREFEITURA DE SAO PAULO', valor: 195.23, dataHoraMulta: '2026-10-01 09:30', uf: 'SP' }] },
        debitosIPVA: { ocorrencia: null, totalDebito: 0 } }] } } : { 'job-id': 'job-1', job_status: 'processing' } }));
    }); }).listen(0);
    await new Promise((ok) => ab.once('listening', ok));
    Object.assign(process.env, { RASTREADOR_MULTAS_FORNECEDOR: 'apibrasil', RASTREADOR_MULTAS_CHAVE: 'teste', RASTREADOR_MULTAS_URL_ASYNC: `http://127.0.0.1:${ab.address().port}/`, RASTREADOR_MULTAS_INTERVALO_MS: '20' });
    try {
      const ini = await api.post(`${base()}/multas/consultar-placa`, { placa: 'ABC1D23', forcar: true }, cliente);
      let c5;
      for (let i = 0; i < 100; i++) { c5 = (await api.get(`${base()}/multas/consultas/${ini.dados.id}`, cliente)).dados; if (c5.status !== 'consultando') break; await new Promise((ok) => { setTimeout(ok, 30); }); }
      assert.equal(c5.status, 'ok', c5.erro);
      assert.equal(c5.resultado.multas[0].auto_infracao, 'SP-ASYNC-1');
      assert.equal(c5.resultado.novas, 1, 'a multa real entra na central');
      assert.equal(pedidosAb[0].tipo, 'debitos-v4-async');
      assert.match(pedidosAb[0].webhook_url, /\/api\/publico\/multas-retorno$/);
      assert.equal(pedidosAb[1]['job-id'], 'job-1');
      assert.equal((await api.post('/publico/multas-retorno', { qualquer: 'coisa' })).status, 204);
    } finally {
      for (const k of ['RASTREADOR_MULTAS_FORNECEDOR', 'RASTREADOR_MULTAS_CHAVE', 'RASTREADOR_MULTAS_URL_ASYNC', 'RASTREADOR_MULTAS_INTERVALO_MS']) delete process.env[k];
      ab.close();
    }
    db.prepare('DELETE FROM condutores WHERE veiculo_id = ? AND motorista_id = ?').run(veiculo, mot.id);
    db.prepare('UPDATE multas SET motorista_id = NULL WHERE motorista_id = ?').run(mot.id);
    assert.equal((await api.del(`${base()}/motoristas/${mot.id}`, undefined, cliente)).status, 204);
  });

  await t.test('link de localização compartilhada', async () => {
    const r = await api.post(`${base()}/veiculos/${veiculo}/compartilhar`, { horas: 2 }, cliente);
    assert.equal(r.status, 201);
    const pub = await api.get(`/publico/compartilhado/${r.dados.codigo}`);
    assert.equal(pub.status, 200);
    assert.equal(pub.dados.placa, 'ABC1D23');
    assert.equal(typeof pub.dados.lat, 'number');
    assert.ok(!('imei' in pub.dados));
    assert.equal((await api.get('/publico/compartilhado/codigo-errado')).status, 404);
    const link = (await api.get(`${base()}/veiculos/${veiculo}`, cliente)).dados.compartilhamentos[0];
    assert.equal((await api.del(`${base()}/compartilhamentos/${link.id}`, undefined, cliente)).status, 204);
    assert.equal((await api.get(`/publico/compartilhado/${r.dados.codigo}`)).status, 404);
  });

  await t.test('manutenção e motoristas', async () => {
    const m = await api.post(`${base()}/manutencoes`, { veiculo_id: veiculo, descricao: 'Troca de óleo', intervalo_km: 10_000, ultima_km: 110_000 }, cliente);
    assert.equal(m.status, 201);
    assert.equal((await api.post(`${base()}/manutencoes`, { veiculo_id: veiculo, descricao: 'Sem intervalo' }, cliente)).status, 422);
    let planos = (await api.get(`${base()}/manutencoes`, cliente)).dados.planos;
    assert.equal(planos[0].situacao, 'vencida');
    assert.equal((await api.post(`${base()}/manutencoes/${m.dados.id}/realizar`, { custo_centavos: 45_000 }, cliente)).status, 204);
    const lista = (await api.get(`${base()}/manutencoes`, cliente)).dados;
    planos = lista.planos;
    assert.equal(planos[0].situacao, 'em_dia');
    assert.equal(planos[0].ultima_km, 120_004);
    assert.equal(lista.registros[0].custo_centavos, 45_000);

    assert.equal((await api.post(`${base()}/motoristas`, { nome: 'João', cpf: '111.111.111-11' }, cliente)).status, 422);
    const mot = await api.post(`${base()}/motoristas`, { nome: 'João Silva', cpf: '529.982.247-25', cnh_validade: '2026-10-01', telefone: '11988887777' }, cliente);
    assert.equal(mot.status, 201);
    assert.equal((await api.put(`${base()}/veiculos/${veiculo}`, { motorista_id: mot.dados.id }, cliente)).status, 204);
    const dash = (await api.get(`${base()}/dashboard`, cliente)).dados;
    assert.deepEqual(dash.cnh.map((x) => x.nome), ['João Silva'], 'CNH vencida aparece no dashboard');
    assert.equal((await api.get(`${base()}/mapa`, cliente)).dados.veiculos.find((x) => x.id === veiculo).motorista, 'João Silva');
  });

  await t.test('estado do relé: vale também no sinal de vida (sem GPS) e respeita o relé invertido', async () => {
    const { receber } = require('../server/lib/posicoes');
    const db = api.db;
    const bloq = () => db.prepare('SELECT bloqueado FROM veiculos WHERE id = ?').get(veiculo).bloqueado;
    const rid = db.prepare('SELECT rastreador_id FROM veiculos WHERE id = ?').get(veiculo).rastreador_id;
    const antes = db.prepare('SELECT * FROM veiculos WHERE id = ?').get(veiculo);
    // J16: o bit de corte das mensagens de estado não é confiável e é ignorado (vale o último comando confirmado).
    db.prepare('UPDATE veiculos SET bloqueado = 0 WHERE id = ?').run(veiculo);
    receber(db, { imei: IMEI, protocolo: 'gt06', bloqueado: true, ignicao: false });
    assert.equal(db.prepare('SELECT bloqueado FROM veiculos WHERE id = ?').get(veiculo).bloqueado, 0, 'J16: bit de estado ignorado');
    // Os demais GT06 seguem o bit.
    const modeloAntes = db.prepare('SELECT modelo FROM rastreadores WHERE id = ?').get(rid).modelo;
    db.prepare("UPDATE rastreadores SET modelo = 'GT06 genérico' WHERE id = ?").run(rid);
    // Sinal de vida do GT06: estado sem posição.
    receber(db, { imei: IMEI, protocolo: 'gt06', bloqueado: true, ignicao: false });
    assert.equal(bloq(), 1, 'relé normal: acionado = bloqueado');
    receber(db, { imei: IMEI, protocolo: 'gt06', bloqueado: false, ignicao: false });
    assert.equal(bloq(), 0, 'relé normal: solto = liberado');
    db.prepare('UPDATE rastreadores SET rele_invertido = 1 WHERE id = ?').run(rid);
    receber(db, { imei: IMEI, protocolo: 'gt06', bloqueado: true, ignicao: true });
    assert.equal(bloq(), 0, 'relé invertido: acionado = liberado');
    receber(db, { imei: IMEI, protocolo: 'gt06', bloqueado: false, ignicao: false });
    assert.equal(bloq(), 1, 'relé invertido: solto = bloqueado');
    // Desbloqueio enviado e sem resposta em texto: o estado do aparelho (liberado) confirma o comando.
    const cid = db.prepare(`INSERT INTO comandos (empresa_id, veiculo_id, rastreador_id, tipo, texto, status, criado_em, enviado_em)
      VALUES (?, ?, ?, 'desbloquear', 'RELAY,1#', 'enviado', ?, ?)`).run(antes.empresa_id, veiculo, rid, new Date().toISOString(), new Date().toISOString()).lastInsertRowid;
    receber(db, { imei: IMEI, protocolo: 'gt06', bloqueado: true, ignicao: true });
    assert.equal(db.prepare('SELECT status FROM comandos WHERE id = ?').get(cid).status, 'confirmado', 'o estado do aparelho confirma o desbloqueio');
    assert.equal(bloq(), 0);
    // Alarme (SOS) com a mesma posição da última: a posição não duplica, mas o alarme e a ignição valem.
    const fix = { imei: IMEI, protocolo: 'gt06', lat: antes.lat, lng: antes.lng, velocidade_kmh: 0, gps_em: new Date().toISOString() };
    assert.equal(receber(db, { ...fix, ignicao: true }).status, 'gravada');
    const nAlertas = () => db.prepare("SELECT COUNT(*) AS n FROM alertas WHERE veiculo_id = ? AND tipo = 'panico'").get(veiculo).n;
    db.prepare("DELETE FROM alertas WHERE veiculo_id = ? AND tipo = 'panico'").run(veiculo); // um SOS de outro teste há pouco seria agrupado
    const antesSos = nAlertas();
    assert.equal(receber(db, { ...fix, ignicao: false, evento: 'panico' }).status, 'repetida');
    assert.equal(nAlertas(), antesSos + 1, 'o SOS repetindo a posição gera o alerta');
    assert.equal(db.prepare('SELECT ignicao FROM veiculos WHERE id = ?').get(veiculo).ignicao, 0);
    db.prepare('UPDATE rastreadores SET rele_invertido = 0, modelo = ? WHERE id = ?').run(modeloAntes, rid);
    const cols = Object.keys(antes).filter((k) => k !== 'id');
    db.prepare(`UPDATE veiculos SET ${cols.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...cols.map((k) => antes[k]), veiculo);
  });

  await t.test('modo roubo: bloqueio inteligente só corta abaixo da velocidade segura', async () => {
    const { receber } = require('../server/lib/posicoes');
    const { responder } = require('../server/lib/comandos');
    const db = api.db;
    db.prepare('UPDATE veiculos SET bloqueado = 0 WHERE id = ?').run(veiculo);
    db.prepare("UPDATE comandos SET status = 'cancelado' WHERE veiculo_id = ? AND status IN ('pendente','enviado')").run(veiculo);
    const placaV = db.prepare('SELECT placa FROM veiculos WHERE id = ?').get(veiculo).placa;
    const p0 = db.prepare('SELECT lat, lng FROM veiculos WHERE id = ?').get(veiculo);
    let t1 = Date.now() - 60_000;
    const posicao = (vel, ign = true) => { t1 += 20_000; return receber(db, { imei: IMEI, protocolo: 'gt06', lat: p0.lat, lng: p0.lng, velocidade_kmh: vel, ignicao: ign, gps_em: new Date(t1).toISOString() }); };
    const cortes = () => db.prepare("SELECT * FROM comandos WHERE veiculo_id = ? AND tipo = 'bloquear' AND status = 'pendente'").all(veiculo);
    posicao(70);
    // Sem a placa digitada, não aciona; o operador (só acompanha) também não.
    assert.equal((await api.post(`${base()}/veiculos/${veiculo}/roubo`, { confirmacao: 'XXX' }, cliente)).status, 422);
    assert.equal((await api.post(`${base()}/veiculos/${veiculo}/roubo`, { confirmacao: placaV }, operador)).status, 403);
    const ab = await api.post(`${base()}/veiculos/${veiculo}/roubo`, { confirmacao: placaV, observacao: 'Levado no estacionamento' }, cliente);
    assert.equal(ab.status, 201);
    assert.equal(ab.dados.status, 'aguardando', 'a 70 km/h o corte espera');
    assert.equal(cortes().length, 0);
    assert.equal((await api.post(`${base()}/veiculos/${veiculo}/roubo`, { confirmacao: placaV }, cliente)).status, 422, 'um modo roubo por vez');
    posicao(45);
    assert.equal(cortes().length, 0, 'ainda acima de 20 km/h');
    posicao(12);
    assert.equal(cortes().length, 1, 'abaixo de 20 km/h o corte sai');
    let oc = (await api.get(`${base()}/roubo`, operador)).dados.ocorrencias.find((o) => o.id === ab.dados.id);
    assert.equal(oc.status, 'bloqueio_enviado');
    assert.ok(oc.eventos.some((e) => /12 km\/h/.test(e.texto)));
    assert.equal((await api.get(`${base()}/mapa`, cliente)).dados.veiculos.find((x) => x.id === veiculo).roubo, 'bloqueio_enviado');
    responder(db, cortes()[0].id, { sucesso: true, resposta: 'RELAY=1 OK' });
    oc = (await api.get(`${base()}/roubo`, cliente)).dados.ocorrencias.find((o) => o.id === ab.dados.id);
    assert.equal(oc.status, 'bloqueado');
    assert.equal(db.prepare('SELECT bloqueado FROM veiculos WHERE id = ?').get(veiculo).bloqueado, 1);
    // Encerrar com desbloqueio manda o RELAY,0#.
    assert.equal((await api.post(`${base()}/roubo/${ab.dados.id}/encerrar`, { desbloquear: true }, cliente)).status, 204);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM comandos WHERE veiculo_id = ? AND tipo = 'desbloquear' AND status = 'pendente'").get(veiculo).n, 1);
    // Corte forçado: sai na hora, mesmo andando.
    responder(db, db.prepare("SELECT id FROM comandos WHERE veiculo_id = ? AND tipo = 'desbloquear' AND status = 'pendente'").get(veiculo).id, { sucesso: true });
    posicao(80);
    const ab2 = await api.post(`${base()}/veiculos/${veiculo}/roubo`, { confirmacao: placaV }, cliente);
    assert.equal(ab2.dados.status, 'aguardando');
    assert.equal((await api.post(`${base()}/roubo/${ab2.dados.id}/forcar`, { confirmacao: placaV }, cliente)).status, 204);
    assert.equal(cortes().length, 1);
    assert.equal((await api.post(`${base()}/roubo/${ab2.dados.id}/encerrar`, {}, cliente)).status, 204);
    assert.equal(cortes().length, 0, 'encerrar cancela o corte ainda não entregue');
  });

  await t.test('bloqueio desativado no cadastro: nada de corte ou desbloqueio até reativar', async () => {
    const db = api.db;
    const placaV = db.prepare('SELECT placa FROM veiculos WHERE id = ?').get(veiculo).placa;
    db.prepare("UPDATE comandos SET status = 'cancelado' WHERE veiculo_id = ? AND status IN ('pendente','enviado')").run(veiculo);
    // Bloqueado não desativa: o botão Desbloquear sumiria e o veículo ficaria preso.
    db.prepare('UPDATE veiculos SET bloqueado = 1 WHERE id = ?').run(veiculo);
    const preso = await api.put(`${base()}/veiculos/${veiculo}`, { bloqueio_desativado: true }, cliente);
    assert.equal(preso.status, 422);
    assert.match(preso.dados.erro, /Desbloqueie primeiro/);
    db.prepare('UPDATE veiculos SET bloqueado = 0 WHERE id = ?').run(veiculo);
    // Um bloqueio esperando o aparelho (na fila): desativar cancela.
    assert.equal((await api.post(`${base()}/veiculos/${veiculo}/comandos`, { tipo: 'localizar' }, cliente)).status, 201);
    db.prepare(`INSERT INTO comandos (empresa_id, veiculo_id, rastreador_id, tipo, texto, status, criado_em) SELECT empresa_id, id, rastreador_id, 'bloquear', 'RELAY,1#', 'pendente', ?
      FROM veiculos WHERE id = ?`).run(new Date().toISOString(), veiculo);
    // Um corte já aceito pelo aparelho para depois ("executa com GPS"): espera a confirmação.
    const adiado = db.prepare(`INSERT INTO comandos (empresa_id, veiculo_id, rastreador_id, tipo, texto, status, resposta, criado_em, enviado_em) SELECT empresa_id, id, rastreador_id, 'bloquear', 'RELAY,1#', 'enviado', 'will be executed after GPS fixed', ?, ?
      FROM veiculos WHERE id = ?`).run(new Date().toISOString(), new Date().toISOString(), veiculo).lastInsertRowid;
    assert.equal((await api.put(`${base()}/veiculos/${veiculo}`, { bloqueio_desativado: true }, cliente)).status, 422, 'corte a caminho');
    db.prepare("UPDATE comandos SET status = 'cancelado' WHERE id = ?").run(adiado);
    assert.equal((await api.put(`${base()}/veiculos/${veiculo}`, { bloqueio_desativado: true }, operador)).status, 403, 'operador não muda o cadastro');
    assert.equal((await api.put(`${base()}/veiculos/${veiculo}`, { bloqueio_desativado: true }, cliente)).status, 204);
    // O anti-jammer liga um corte automático no aparelho: com o bloqueio desativado, não.
    assert.equal((await api.post(`${base()}/veiculos/${veiculo}/equipamento`, { ajuste: 'anti_jammer', valor: true }, master)).status, 422);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM comandos WHERE veiculo_id = ? AND tipo IN ('bloquear','desbloquear') AND status = 'pendente'").get(veiculo).n, 0);
    const recusa = await api.post(`${base()}/veiculos/${veiculo}/comandos`, { tipo: 'bloquear', confirmacao: placaV }, cliente);
    assert.equal(recusa.status, 422);
    assert.match(recusa.dados.erro, /desativado/);
    assert.equal((await api.post(`${base()}/veiculos/${veiculo}/comandos`, { tipo: 'desbloquear' }, cliente)).status, 422);
    assert.equal((await api.post(`${base()}/veiculos/${veiculo}/roubo`, { confirmacao: placaV }, cliente)).status, 422, 'Modo Roubo não corta');
    assert.equal((await api.post(`${base()}/veiculos/${veiculo}/comandos`, { tipo: 'localizar' }, cliente)).status, 201, 'os outros comandos continuam');
    assert.equal((await api.get(`${base()}/mapa`, cliente)).dados.veiculos.find((x) => x.id === veiculo).bloqueio_desativado, 1);
    // A posição continua sendo gravada normalmente.
    const p = db.prepare('SELECT lat, lng FROM veiculos WHERE id = ?').get(veiculo);
    assert.equal(require('../server/lib/posicoes').receber(db, { imei: IMEI, protocolo: 'gt06', lat: p.lat + 0.01, lng: p.lng, velocidade_kmh: 5, ignicao: true, gps_em: new Date().toISOString() }).status, 'gravada');
    // Reativado: volta a aceitar, e o anti-jammer (JAMRELAY montado pelo sistema) é aceito.
    assert.equal((await api.put(`${base()}/veiculos/${veiculo}`, { bloqueio_desativado: false }, cliente)).status, 204);
    assert.equal((await api.post(`${base()}/veiculos/${veiculo}/comandos`, { tipo: 'desbloquear' }, cliente)).status, 201);
    const aj = await api.post(`${base()}/veiculos/${veiculo}/equipamento`, { ajuste: 'anti_jammer', valor: true }, master);
    assert.equal(aj.status, 201, `anti-jammer: ${aj.dados?.erro}`);
    assert.ok(db.prepare("SELECT 1 FROM comandos WHERE veiculo_id = ? AND texto LIKE 'JAMRELAY%'").get(veiculo));
    // Digitado à mão, RELAY continua proibido.
    assert.equal((await api.post(`${base()}/veiculos/${veiculo}/comandos`, { tipo: 'personalizado', texto: 'JAMRELAY,1#' }, cliente)).status, 422);
    // Bloquear andando espera a velocidade baixar; "Cancelar o bloqueio" antes do corte não manda nada ao rastreador.
    db.prepare("UPDATE comandos SET status = 'cancelado' WHERE veiculo_id = ? AND status IN ('pendente','enviado')").run(veiculo);
    const agoraIso = new Date().toISOString();
    db.prepare('UPDATE veiculos SET velocidade_kmh = 70, ignicao = 1, posicao_em = ?, comunicacao_em = ?, bloqueado = 0 WHERE id = ?').run(agoraIso, agoraIso, veiculo);
    const esp = await api.post(`${base()}/veiculos/${veiculo}/comandos`, { tipo: 'bloquear', confirmacao: placaV }, cliente);
    assert.equal(esp.dados.status, 'aguardando_velocidade');
    const canc = await api.post(`${base()}/veiculos/${veiculo}/comandos`, { tipo: 'desbloquear' }, cliente);
    assert.equal(canc.dados.cancelado, true, 'cancelado antes do corte');
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM comandos WHERE veiculo_id = ? AND tipo IN ('bloquear','desbloquear') AND status = 'pendente'").get(veiculo).n, 0);
    db.prepare("UPDATE comandos SET status = 'cancelado' WHERE veiculo_id = ? AND status IN ('pendente','enviado')").run(veiculo);
    db.prepare('UPDATE veiculos SET bloqueado = 0 WHERE id = ?').run(veiculo);
  });

  await t.test('aparelho trocado na oficina: aparece como provável troca e o master troca o IMEI em um clique', async () => {
    const { receber } = require('../server/lib/posicoes');
    const db = api.db;
    const NOVO = '860755518110002';
    const p = db.prepare('SELECT lat, lng FROM veiculos WHERE id = ?').get(veiculo);
    const fix = (imei) => receber(db, { imei, protocolo: 'gt06', lat: p.lat, lng: p.lng + 0.001, velocidade_kmh: 0, ignicao: false, gps_em: new Date().toISOString() });
    db.prepare('UPDATE rastreadores SET ultima_comunicacao = ? WHERE id = ?').run(new Date(Date.now() - 3_600_000).toISOString(), rastreador);
    assert.equal(fix(NOVO).status, 'desconhecido');
    const desc = (await api.get('/master/desconhecidos', master)).dados.find((d) => d.imei === NOVO);
    assert.equal(desc.sugestoes[0].id, rastreador, 'o rastreador que parou de falar antes é a troca provável');
    assert.equal((await api.post(`/master/rastreadores/${rastreador}/trocar-imei`, { imei: NOVO }, cliente)).status, 403, 'só a plataforma');
    assert.equal((await api.post(`/master/rastreadores/${rastreador}/trocar-imei`, { imei: '123' }, master)).status, 422);
    // Bloqueio que esperava o aparelho antigo não vai para o novo.
    const velho = db.prepare(`INSERT INTO comandos (empresa_id, veiculo_id, rastreador_id, tipo, texto, status, criado_em) SELECT empresa_id, id, rastreador_id, 'bloquear', 'RELAY,1#', 'pendente', ?
      FROM veiculos WHERE id = ?`).run(new Date().toISOString(), veiculo).lastInsertRowid;
    assert.equal((await api.post(`/master/rastreadores/${rastreador}/trocar-imei`, { imei: NOVO }, master)).status, 204, 'o código que o aparelho manda vale como veio');
    assert.equal(db.prepare('SELECT status FROM comandos WHERE id = ?').get(velho).status, 'cancelado');
    const r = db.prepare('SELECT imei, configurado_em FROM rastreadores WHERE id = ?').get(rastreador);
    assert.equal(r.imei, NOVO);
    assert.equal(r.configurado_em, null, 'o aparelho novo recebe a configuração automática');
    assert.ok(!db.prepare('SELECT 1 FROM desconhecidos WHERE imei = ?').get(NOVO));
    assert.notEqual(fix(NOVO).status, 'desconhecido', 'as posições do aparelho novo já caem no veículo');
    assert.equal(veic().teste_bloqueio_ok, null, 'o aparelho novo precisa do teste de bloqueio');
    // Volta o aparelho original para os próximos testes.
    assert.equal((await api.post(`/master/rastreadores/${rastreador}/trocar-imei`, { imei: IMEI }, master)).status, 204);
    db.prepare("UPDATE rastreadores SET configurado_em = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").run(rastreador);
  });

  await t.test('gestão de frota: módulo pago, plano preventivo pelo km do GPS, OS, pneus, documentos e custo por km', async () => {
    const db = api.db;
    const G = `${base()}/gestao`;
    // Sem o módulo contratado, nada responde.
    assert.equal((await api.get(`${G}/painel`, cliente)).status, 403);
    assert.equal((await api.put(`/master/empresas/${empresa}/gestao-frota`, { ativo: true, preco_centavos: 9900 }, cliente)).status, 403, 'só o master liga');
    assert.equal((await api.put(`/master/empresas/${empresa}/gestao-frota`, { ativo: true, preco_centavos: 9900 }, master)).status, 204);
    assert.equal((await api.get(base(), cliente)).dados.modulos.gestao_frota, true);
    const tipoAntes = veic().tipo;
    db.prepare("UPDATE veiculos SET tipo = 'carro', hodometro_m = 50000000 WHERE id = ?").run(veiculo); // 50.000 km
    // Plano padrão: cria os componentes do carro instalados no km de hoje.
    const plano = await api.post(`${G}/veiculos/${veiculo}/plano-padrao`, {}, cliente);
    assert.ok(plano.dados.criados >= 15, `plano padrão: ${plano.dados.criados}`);
    assert.equal((await api.post(`${G}/veiculos/${veiculo}/plano-padrao`, {}, cliente)).dados.criados, 0, 'não duplica');
    // Rodou 9.000 km: o óleo (10.000 km) entra em atenção; 10.500 km: vencido.
    db.prepare('UPDATE veiculos SET hodometro_m = 59000000 WHERE id = ?').run(veiculo);
    let comps = (await api.get(`${G}/componentes?veiculo_id=${veiculo}`, cliente)).dados;
    const oleo = () => comps.find((c) => c.tipo === 'oleo_motor');
    assert.equal(oleo().estado, 'atencao');
    assert.equal(oleo().restante_km, 1000);
    db.prepare('UPDATE veiculos SET hodometro_m = 60500000 WHERE id = ?').run(veiculo);
    comps = (await api.get(`${G}/componentes?veiculo_id=${veiculo}`, cliente)).dados;
    assert.equal(oleo().estado, 'vencido');
    const painel = (await api.get(`${G}/painel`, cliente)).dados;
    assert.ok(painel.atencao.some((a) => a.tipo === 'componente' && a.gravidade === 2), 'o painel mostra o vencido');
    // OS preventiva com o óleo e o filtro: ao concluir, os dois são trocados e o contador recomeça no km da conclusão.
    const filtro = comps.find((c) => c.tipo === 'filtro_oleo');
    assert.equal((await api.post(`${G}/os`, { veiculo_id: veiculo, descricao: 'Troca de óleo' }, operador)).status, 403, 'operador só consulta');
    const os = await api.post(`${G}/os`, { veiculo_id: veiculo, tipo: 'preventiva', descricao: 'Revisão 60 mil', componentes: [oleo().id, filtro.id], parado: true }, cliente);
    assert.equal(os.status, 201);
    const os2 = await api.post(`${G}/os`, { veiculo_id: veiculo, descricao: 'Outra' }, cliente);
    assert.equal(os2.dados.numero, os.dados.numero + 1, 'numeração própria por empresa');
    // Revisão: peça em OS aberta não se exclui; data inválida não entra; peça repetida não duplica; editar a marca não reenvia o aviso.
    assert.equal((await api.del(`${G}/componentes/${filtro.id}`, undefined, cliente)).status, 422, 'componente em OS aberta');
    const velas = comps.find((c) => c.tipo === 'velas');
    assert.equal((await api.post(`${G}/componentes/${velas.id}/trocar`, { data: 'abc' }, cliente)).status, 422, 'data inválida');
    assert.equal((await api.post(`${G}/componentes/${velas.id}/trocar`, { custo_centavos: -5 }, cliente)).status, 422, 'custo negativo');
    assert.equal((await api.get(`${G}/painel`, cliente)).status, 200, 'o painel continua de pé');
    const osDup = await api.post(`${G}/os`, { veiculo_id: veiculo, descricao: 'Velas', componentes: [velas.id, velas.id] }, cliente);
    assert.equal((await api.get(`${G}/os/${osDup.dados.id}`, cliente)).dados.itens.length, 1, 'a mesma peça entra uma vez');
    await api.post(`${G}/os/${osDup.dados.id}/cancelar`, {}, cliente);
    db.prepare('UPDATE frota_componentes SET aviso_enviado = 1 WHERE id = ?').run(velas.id);
    await api.put(`${G}/componentes/${velas.id}`, { marca: 'NGK' }, cliente);
    assert.equal(db.prepare('SELECT aviso_enviado FROM frota_componentes WHERE id = ?').get(velas.id).aviso_enviado, 1, 'só a marca: aviso não volta');
    await api.post(`${G}/os/${os2.dados.id}/cancelar`, {}, cliente);
    assert.equal((await api.post(`${G}/os/${os.dados.id}/itens`, { tipo: 'servico', descricao: 'Mão de obra', valor_centavos: 12000 }, cliente)).status, 201);
    assert.equal((await api.put(`${G}/os/${os.dados.id}`, { observacao: 'Óleo 5W30' }, cliente)).status, 200);
    let det = (await api.get(`${G}/os/${os.dados.id}`, cliente)).dados;
    const itOleo = det.itens.find((i) => i.descricao === 'Óleo do motor');
    assert.equal((await api.post(`${G}/os/${os.dados.id}/itens`, { descricao: 'Óleo de novo', componente_id: oleo().id }, cliente)).status, 422, 'a mesma peça do plano não entra duas vezes');
    assert.equal((await api.del(`${G}/os/${os.dados.id}/itens/${itOleo.id}`, undefined, cliente)).status, 204);
    await api.post(`${G}/os/${os.dados.id}/itens`, { tipo: 'peca', descricao: 'Óleo do motor 5W30 (4 L)', quantidade: 4, valor_centavos: 4500, componente_id: oleo().id }, cliente);
    assert.equal((await api.get(`${G}/painel`, cliente)).dados.indicadores.parados, 1, 'veículo parado na oficina');
    const fim = await api.post(`${G}/os/${os.dados.id}/concluir`, {}, cliente);
    assert.equal(fim.dados.componentes_trocados, 2);
    assert.equal(fim.dados.total_centavos, 12000 + 4 * 4500 + filtro.custo_centavos);
    comps = (await api.get(`${G}/componentes?veiculo_id=${veiculo}`, cliente)).dados;
    assert.equal(oleo().instalado_km, 60500);
    assert.equal(oleo().estado, 'ok');
    assert.equal(oleo().custo_centavos, 18000);
    assert.equal((await api.post(`${G}/os/${os.dados.id}/itens`, { descricao: 'x' }, cliente)).status, 422, 'OS concluída não muda');
    const hist = (await api.get(`${G}/veiculos/${veiculo}/historico`, cliente)).dados;
    assert.ok(hist.componentes.some((c) => c.tipo === 'oleo_motor' && c.trocado_km === 60500 && c.os_numero === os.dados.numero));
    // Avaria do motorista vira OS; concluir a OS resolve a avaria.
    const av = db.prepare("INSERT INTO avarias (empresa_id, veiculo_id, descricao, gravidade, criado_em) VALUES (?, ?, 'Barulho na suspensão', 'media', ?)").run(empresa, veiculo, new Date().toISOString()).lastInsertRowid;
    const osAv = await api.post(`${G}/os`, { veiculo_id: veiculo, descricao: 'Barulho na suspensão', origem: 'avaria', origem_id: av }, cliente);
    assert.equal((await api.post(`${G}/os`, { veiculo_id: veiculo, descricao: 'x', origem: 'avaria', origem_id: av }, cliente)).status, 422, 'uma OS por avaria');
    assert.equal(db.prepare('SELECT status FROM avarias WHERE id = ?').get(av).status, 'em_andamento');
    await api.post(`${G}/os/${osAv.dados.id}/concluir`, {}, cliente);
    assert.equal(db.prepare('SELECT status FROM avarias WHERE id = ?').get(av).status, 'resolvida');

    // Pneus: cadastro, montagem, km pelo GPS, rodízio, sulco, recapagem e custo por km.
    const p1 = await api.post(`${G}/pneus`, { numero_fogo: 'f-001', marca: 'Pirelli', medida: '205/55 R16', custo_centavos: 50000, sulco_novo_mm: 8, veiculo_id: veiculo, posicao: 'DE' }, cliente);
    const p2 = await api.post(`${G}/pneus`, { numero_fogo: 'F-002', marca: 'Pirelli', custo_centavos: 50000, sulco_novo_mm: 8 }, cliente);
    assert.equal((await api.post(`${G}/pneus`, { numero_fogo: 'F-001' }, cliente)).status, 422, 'número de fogo único');
    assert.equal((await api.post(`${G}/pneus/${p2.dados.id}/montar`, { veiculo_id: veiculo, posicao: 'DE' }, cliente)).status, 422, 'posição ocupada');
    assert.equal((await api.post(`${G}/pneus/${p2.dados.id}/montar`, { veiculo_id: veiculo, posicao: 'X9' }, cliente)).status, 422, 'posição que o carro não tem');
    await api.post(`${G}/pneus/${p2.dados.id}/montar`, { veiculo_id: veiculo, posicao: 'DD' }, cliente);
    db.prepare('UPDATE veiculos SET hodometro_m = 70500000 WHERE id = ?').run(veiculo); // +10.000 km
    let pneus = (await api.get(`${G}/pneus`, cliente)).dados;
    assert.equal(pneus.find((p) => p.numero_fogo === 'F-001').km_pneu, 10000);
    assert.equal(pneus.find((p) => p.numero_fogo === 'F-001').custo_km_centavos, 5, 'R$ 500 em 10.000 km = 5 centavos/km');
    assert.equal((await api.post(`${G}/veiculos/${veiculo}/rodizio`, { trocas: [{ pneu_id: p1.dados.id, posicao: 'DD' }, { pneu_id: p2.dados.id, posicao: 'DE' }] }, cliente)).status, 200);
    const mapa = (await api.get(`${G}/veiculos/${veiculo}/pneus`, cliente)).dados;
    assert.equal(mapa.posicoes.find((x) => x.codigo === 'DD').pneu.numero_fogo, 'F-001', 'rodízio trocou as posições');
    assert.equal(mapa.posicoes.length, 5, 'carro: 4 rodas + estepe');
    assert.equal((await api.post(`${G}/pneus/${p1.dados.id}/medir`, { sulco_mm: 2.5 }, cliente)).dados.estado, 'atencao');
    pneus = (await api.get(`${G}/pneus`, cliente)).dados;
    assert.equal(pneus.find((p) => p.numero_fogo === 'F-001').km_restante, 1636, '5,5 mm gastos em 10.000 km; faltam 0,9 mm até 1,6 mm = 1.636 km');
    assert.ok((await api.get(`${G}/painel`, cliente)).dados.atencao.some((a) => a.tipo === 'pneu'));
    await api.post(`${G}/pneus/${p1.dados.id}/desmontar`, { destino: 'recapagem', sulco_mm: 2.4 }, cliente);
    await api.post(`${G}/pneus/${p1.dados.id}/voltar-recapagem`, { custo_centavos: 20000, sulco_mm: 7 }, cliente);
    pneus = (await api.get(`${G}/pneus`, cliente)).dados;
    const rec = pneus.find((p) => p.numero_fogo === 'F-001');
    assert.deepEqual([rec.status, rec.vida, rec.km_pneu, rec.custo_total_centavos], ['estoque', 1, 10000, 70000]);
    assert.ok((await api.get(`${G}/pneus/${p1.dados.id}/historico`, cliente)).dados.length >= 6);

    // Documentos e o aviso (uma vez).
    // Data local (a do sistema), não a do relógio mundial: depois das 21h de Brasília elas são dias diferentes.
    const datasLocais = require('../server/lib/datas');
    const hojeIso = datasLocais.hoje();
    const daqui = (n) => datasLocais.somarDias(hojeIso, n);
    assert.equal((await api.post(`${G}/documentos`, { tipo: 'licenciamento', veiculo_id: veiculo, vencimento: daqui(10), valor_centavos: 16000 }, cliente)).status, 201);
    assert.equal((await api.post(`${G}/documentos`, { tipo: 'cnh', vencimento: daqui(5) }, cliente)).status, 422, 'CNH pede o motorista');
    const docs = (await api.get(`${G}/documentos`, cliente)).dados;
    assert.equal(docs[0].estado, 'vencendo');
    const gf = require('../server/lib/gestaoFrota');
    gf.rodadaAvisos(db, { forcar: true });
    assert.equal(db.prepare('SELECT aviso_enviado FROM frota_documentos WHERE veiculo_id = ?').get(veiculo).aviso_enviado, 1);
    assert.equal(gf.rodadaAvisos(db, { forcar: true }), 0, 'não repete o aviso');

    // Custos do mês: manutenção (OS), pneus (compra no 1º uso + recapagem) e documentos, com o custo por km.
    db.prepare('INSERT INTO uso_diario (veiculo_id, data, distancia_m, ligado_s, velocidade_max_kmh, posicoes) VALUES (?, ?, 1000000, 0, 0, 1) ON CONFLICT DO UPDATE SET distancia_m = distancia_m + 1000000').run(veiculo, hojeIso);
    const c = (await api.get(`${G}/custos?de=${hojeIso}&ate=${daqui(30)}`, cliente)).dados;
    const linha = c.veiculos.find((x) => x.id === veiculo);
    assert.equal(linha.manutencao_centavos, fim.dados.total_centavos);
    assert.equal(linha.pneus_centavos, 50000 + 50000 + 20000);
    assert.equal(linha.documentos_centavos, 16000);
    assert.ok(linha.km >= 1000 && linha.custo_km_centavos > 0);
    // Fornecedor e o gasto com ele.
    const f = await api.post(`${G}/fornecedores`, { nome: 'Auto Center Silva', tipo: 'oficina', telefone: '(11) 98888-7777' }, cliente);
    const os3 = await api.post(`${G}/os`, { veiculo_id: veiculo, descricao: 'Alinhamento', fornecedor_id: f.dados.id, itens: [{ tipo: 'servico', descricao: 'Alinhamento', valor_centavos: 8000 }] }, cliente);
    await api.post(`${G}/os/${os3.dados.id}/concluir`, {}, cliente);
    assert.equal((await api.get(`${G}/fornecedores`, cliente)).dados.find((x) => x.id === f.dados.id).gasto_centavos, 8000);
    // Excluir o veículo devolve os pneus montados ao estoque (não some com o pneu).
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM frota_pneus WHERE veiculo_id = ? AND status = 'montado'").get(veiculo).n, 1);
    // Detran: IPVA, licenciamento, seguro e multas do veículo no ano, com o que está pago e o que está em aberto.
    const anoD = new Date().getFullYear();
    db.prepare("DELETE FROM frota_documentos WHERE veiculo_id = ?").run(veiculo);
    const antes = (await api.get(`${G}/detran?ano=${anoD}&veiculo_id=${veiculo}`, cliente)).dados.totais; // multas de testes anteriores
    await api.post(`${G}/documentos`, { tipo: 'ipva', veiculo_id: veiculo, vencimento: `${anoD}-12-30`, valor_centavos: 180000 }, cliente);
    const lic = await api.post(`${G}/documentos`, { tipo: 'licenciamento', veiculo_id: veiculo, vencimento: `${anoD}-12-31`, valor_centavos: 16000 }, cliente);
    await api.put(`${G}/documentos/${lic.dados.id}`, { pago: true }, cliente);
    db.prepare("INSERT INTO multas (empresa_id, veiculo_id, placa, descricao, valor_centavos, pontos, ocorrida_em, situacao, criada_em) VALUES (?, ?, 'ABC1D23', 'Excesso de velocidade', 13016, 4, ?, 'a_pagar', ?)")
      .run(empresa, veiculo, `${anoD}-01-15T12:00:00.000Z`, new Date().toISOString());
    const detr = (await api.get(`${G}/detran?ano=${anoD}&veiculo_id=${veiculo}`, cliente)).dados;
    assert.equal(detr.totais.ipva_centavos, 180000);
    assert.equal(detr.totais.licenciamento_seguro_centavos, 16000);
    assert.equal(detr.totais.multas, antes.multas + 1);
    assert.equal(detr.totais.pago_centavos - antes.pago_centavos, 16000, 'licenciamento pago');
    assert.equal(detr.totais.aberto_centavos - antes.aberto_centavos, 180000 + 13016, 'IPVA e multa em aberto');
    assert.equal(detr.veiculos[0].total - antes.total_centavos, 180000 + 16000 + 13016);
    assert.equal((await api.get(`${G}/detran`, operador)).status, 200, 'o operador consulta');
    // Filtro do mês: a multa de 15 de janeiro aparece em janeiro e não em fevereiro.
    const jan = (await api.get(`${G}/detran?ano=${anoD}&mes=1&veiculo_id=${veiculo}`, cliente)).dados;
    const fev = (await api.get(`${G}/detran?ano=${anoD}&mes=2&veiculo_id=${veiculo}`, cliente)).dados;
    assert.equal(jan.mes, 1);
    assert.ok(jan.lancamentos.some((l) => l.categoria === 'multa' && l.data === `${anoD}-01-15`));
    assert.ok(!fev.lancamentos.some((l) => l.data === `${anoD}-01-15`));
    assert.equal(fev.totais.ipva_centavos, 0, 'o IPVA vence em dezembro');
    // Financeiro: contas a pagar e a receber, parcelas, baixa, saldo das contas, o que vem da frota, fluxo e resultado.
    {
      const F = `${G}/financeiro`;
      const catF = (await api.get(`${F}/catalogos`, cliente)).dados;
      assert.ok(catF.categorias.some((c) => c.nome === 'Combustível' && c.tipo === 'despesa'), 'categorias de referência criadas no primeiro uso');
      const caixa = catF.contas[0];
      assert.equal(caixa.nome, 'Caixa');
      const banco = (await api.post(`${F}/contas`, { nome: 'Banco', tipo: 'banco', saldo_inicial_centavos: 500000 }, cliente)).dados.id;
      const despesa = catF.categorias.find((c) => c.nome === 'Aluguel').id;
      const receita = catF.categorias.find((c) => c.nome === 'Fretes').id;
      assert.equal((await api.post(`${F}/lancamentos`, { tipo: 'pagar', descricao: 'x', valor_centavos: 100, vencimento: hojeIso }, operador)).status, 403, 'operador só consulta');
      assert.equal((await api.post(`${F}/lancamentos`, { tipo: 'pagar', descricao: 'Sem valor', valor_centavos: 0, vencimento: hojeIso }, cliente)).status, 422);
      assert.equal((await api.post(`${F}/lancamentos`, { tipo: 'pagar', descricao: 'Categoria do lado errado', valor_centavos: 100, vencimento: hojeIso, categoria_id: receita }, cliente)).status, 422);
      // Parcelado: 1.000,00 em 3 vezes, o resto dos centavos na última, um mês entre cada uma.
      const parc = await api.post(`${F}/lancamentos`, { tipo: 'pagar', descricao: 'Compra de peças', valor_centavos: 100000, vencimento: '2026-01-31', modo: 'parcelado', parcelas: 3, categoria_id: despesa }, cliente);
      assert.equal(parc.dados.ids.length, 3);
      const linhasP = db.prepare('SELECT valor_centavos, vencimento, parcela FROM fin_lancamentos WHERE id IN (?, ?, ?) ORDER BY parcela').all(...parc.dados.ids);
      assert.deepEqual(linhasP.map((x) => x.valor_centavos), [33333, 33333, 33334]);
      assert.deepEqual(linhasP.map((x) => x.vencimento), ['2026-01-31', '2026-02-28', '2026-03-31'], 'dia 31 vira o último dia do mês curto');
      // Todo mês: o mesmo valor repetido.
      const rec = await api.post(`${F}/lancamentos`, { tipo: 'pagar', descricao: 'Aluguel do galpão', valor_centavos: 250000, vencimento: hojeIso, modo: 'recorrente', parcelas: 4, categoria_id: despesa }, cliente);
      assert.equal(rec.dados.ids.length, 4);
      const aluguel = rec.dados.ids[0];
      // Conta a receber e as duas baixas: o saldo do banco sobe com o recebimento e desce com o pagamento.
      const frete = (await api.post(`${F}/lancamentos`, { tipo: 'receber', descricao: 'Frete SP-Campinas', pessoa: 'Cliente A', valor_centavos: 800000, vencimento: hojeIso, categoria_id: receita, veiculo_id: veiculo }, cliente)).dados.ids[0];
      assert.equal((await api.post(`${F}/lancamentos/${frete}/baixar`, { conta_id: 999999 }, cliente)).status, 404);
      assert.equal((await api.post(`${F}/lancamentos/${frete}/baixar`, { conta_id: banco, data: daqui(1) }, cliente)).status, 422, 'baixa no futuro');
      assert.equal((await api.post(`${F}/lancamentos/${frete}/baixar`, { conta_id: banco, forma: 'pix' }, cliente)).status, 200);
      assert.equal((await api.post(`${F}/lancamentos/${frete}/baixar`, { conta_id: banco }, cliente)).status, 422, 'não dá baixa duas vezes');
      assert.equal((await api.post(`${F}/lancamentos/${aluguel}/baixar`, { conta_id: banco, valor_pago_centavos: 255000 }, cliente)).status, 200, 'pago com juros');
      assert.equal((await api.put(`${F}/lancamentos/${aluguel}`, { descricao: 'outra' }, cliente)).status, 422, 'conta paga não se edita');
      assert.equal((await api.del(`${F}/lancamentos/${aluguel}`, undefined, cliente)).status, 422, 'conta paga não se exclui');
      const saldo = async (id) => (await api.get(`${F}/contas`, cliente)).dados.contas.find((c) => c.id === id).saldo_centavos;
      assert.equal(await saldo(banco), 500000 + 800000 - 255000);
      // Transferência entre contas e estorno da baixa.
      assert.equal((await api.post(`${F}/transferencias`, { de_conta_id: banco, para_conta_id: banco, valor_centavos: 100 }, cliente)).status, 422);
      assert.equal((await api.post(`${F}/transferencias`, { de_conta_id: banco, para_conta_id: caixa.id, valor_centavos: 20000 }, cliente)).status, 201);
      assert.equal(await saldo(banco), 500000 + 800000 - 255000 - 20000);
      assert.equal(await saldo(caixa.id), 20000);
      assert.equal((await api.post(`${F}/lancamentos/${aluguel}/estornar`, {}, cliente)).status, 200);
      assert.equal(await saldo(banco), 500000 + 800000 - 20000);
      assert.equal((await api.post(`${F}/lancamentos/${aluguel}/baixar`, { conta_id: banco }, cliente)).status, 200);
      // Excluir uma parcela com "todas": saem só as que estão em aberto do mesmo lançamento.
      assert.equal((await api.del(`${F}/lancamentos/${rec.dados.ids[1]}?todas=1`, undefined, cliente)).dados.excluidas, 3);
      // O que a frota gerou vira conta a pagar uma vez só; a baixa marca o documento como pago lá.
      const docF = (await api.post(`${G}/documentos`, { tipo: 'seguro', veiculo_id: veiculo, vencimento: daqui(40), valor_centavos: 90000 }, cliente)).dados.id;
      const pend = (await api.get(`${F}/frota`, cliente)).dados;
      const itemDoc = pend.find((x) => x.origem === 'documento' && x.origem_id === docF);
      assert.ok(itemDoc && pend.some((x) => x.origem === 'os'), 'documento e OS concluída aparecem para trazer');
      assert.equal((await api.post(`${F}/frota`, { itens: [itemDoc, itemDoc, { origem: 'documento', origem_id: 999999 }] }, cliente)).dados.criadas, 1);
      assert.ok(!(await api.get(`${F}/frota`, cliente)).dados.some((x) => x.origem === 'documento' && x.origem_id === docF), 'não entra duas vezes');
      const contaDoc = db.prepare("SELECT id, categoria_id FROM fin_lancamentos WHERE origem = 'documento' AND origem_id = ?").get(docF);
      assert.equal(db.prepare('SELECT nome FROM fin_categorias WHERE id = ?').get(contaDoc.categoria_id).nome, 'Seguro');
      await api.post(`${F}/lancamentos/${contaDoc.id}/baixar`, { conta_id: banco }, cliente);
      assert.equal(db.prepare('SELECT pago FROM frota_documentos WHERE id = ?').get(docF).pago, 1, 'o documento fica pago na frota');
      await api.post(`${F}/lancamentos/${contaDoc.id}/estornar`, {}, cliente);
      assert.equal(db.prepare('SELECT pago FROM frota_documentos WHERE id = ?').get(docF).pago, 0);
      // Listas, resumo e resultado.
      const abertas = (await api.get(`${F}/lancamentos?tipo=pagar&status=aberto`, cliente)).dados;
      assert.ok(abertas.itens.some((x) => x.situacao === 'vencido' && x.descricao === 'Compra de peças'), 'parcela de janeiro está vencida');
      assert.equal((await api.get(`${F}/lancamentos?tipo=receber&status=pago`, cliente)).dados.itens[0].valor_pago_centavos, 800000);
      const res = (await api.get(`${F}/resumo`, cliente)).dados;
      assert.equal(res.saldo_centavos, 500000 + 800000 - 250000);
      assert.equal(res.mes.resultado_centavos, 800000 - 250000);
      assert.equal(res.meses.length, 7);
      assert.ok(res.pagar.vencido_centavos >= 33333);
      const dre = (await api.get(`${F}/resultado`, cliente)).dados;
      assert.equal(dre.resultado_centavos, 800000 - 250000);
      assert.equal(dre.despesas[0].categoria, 'Aluguel');
      assert.equal(dre.veiculos[0].receita_centavos, 800000);
      // Conta de outra empresa não existe para esta; o módulo desligado fecha o financeiro (conferido adiante).
      assert.equal((await api.put(`${F}/categorias/999999`, { nome: 'x' }, cliente)).status, 404);
    }

    // Arquivos do cadastro: CRLV do veículo; foto, CNH, comprovantes e caução do motorista; pendências da documentação.
    {
      const pdf = `data:application/pdf;base64,${Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n').toString('base64')}`;
      const png = `data:image/png;base64,${Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]).toString('base64')}`;
      const doVeiculo = async () => (await api.get(`${base()}/veiculos`, cliente)).dados.find((x) => x.id === veiculo);
      assert.ok((await doVeiculo()).pendencias.includes('Documento do veículo (CRLV) não anexado'));
      assert.equal((await api.post(`${base()}/veiculos/${veiculo}/anexos`, { tipo: 'crlv', arquivo: 'data:application/pdf;base64,AAAAAAAAAAAAAAAAAAAAAAAA' }, cliente)).status, 422, 'conteúdo conferido, não o nome');
      assert.equal((await api.post(`${base()}/veiculos/${veiculo}/anexos`, { tipo: 'cnh', arquivo: pdf }, cliente)).status, 422, 'tipo que não é do veículo');
      const a1 = await api.post(`${base()}/veiculos/${veiculo}/anexos`, { tipo: 'crlv', arquivo: pdf, nome: 'crlv.pdf' }, cliente);
      assert.equal(a1.status, 201);
      const a2 = await api.post(`${base()}/veiculos/${veiculo}/anexos`, { tipo: 'crlv', arquivo: png, nome: 'crlv.png' }, cliente);
      assert.equal(a2.status, 201, 'enviar de novo troca o arquivo');
      const va = (await api.get(`${base()}/veiculos/${veiculo}/anexos`, cliente)).dados;
      assert.equal(va.length, 1);
      assert.equal(va[0].mime, 'image/png');
      assert.equal((await api.get(`${base()}/anexos/${a1.dados.id}`, cliente)).status, a1.dados.id === a2.dados.id ? 200 : 404);
      assert.equal((await api.get(`${base()}/anexos/${a2.dados.id}`, cliente)).status, 200);
      assert.equal((await api.get(`${base()}/anexos/${a2.dados.id}`)).status, 401, 'sem sessão não abre');
      assert.ok(!(await doVeiculo()).pendencias.includes('Documento do veículo (CRLV) não anexado'));
      assert.equal((await doVeiculo()).anexos.crlv, a2.dados.id);
      assert.equal((await api.put(`${base()}/veiculos/${veiculo}`, { chassi: '123' }, cliente)).status, 422);
      assert.ok((await api.put(`${base()}/veiculos/${veiculo}`, { chassi: '9bwzzz377vt004251' }, cliente)).status < 300);
      assert.equal((await doVeiculo()).chassi, '9BWZZZ377VT004251');
      // Motorista: e-mail, caução e os arquivos
      assert.equal((await api.post(`${base()}/motoristas`, { nome: 'Sem Mail', email: 'nao-e-email' }, cliente)).status, 422);
      const mot = (await api.post(`${base()}/motoristas`, { nome: 'Carla Documentos', email: 'Carla@Exemplo.com', caucao_centavos: 150000, caucao_data: '2026-03-10' }, cliente)).dados.id;
      const doMot = async () => (await api.get(`${base()}/motoristas`, cliente)).dados.find((m) => m.id === mot);
      let m = await doMot();
      assert.equal(m.email, 'carla@exemplo.com');
      assert.equal(m.caucao_centavos, 150000);
      assert.equal(m.caucao_data, '2026-03-10');
      assert.ok(m.pendencias.length >= 3, 'sem documentos: pendente');
      assert.equal((await api.post(`${base()}/motoristas/${mot}/anexos`, { tipo: 'foto', arquivo: pdf }, cliente)).status, 422, 'a foto do motorista é imagem');
      for (const tipo of ['foto', 'cnh', 'endereco', 'foto_documento', 'caucao']) {
        assert.equal((await api.post(`${base()}/motoristas/${mot}/anexos`, { tipo, arquivo: tipo === 'cnh' ? pdf : png }, cliente)).status, 201, tipo);
      }
      m = await doMot();
      assert.deepEqual(Object.keys(m.anexos).sort(), ['caucao', 'cnh', 'endereco', 'foto', 'foto_documento']);
      assert.ok(!m.pendencias.some((x) => /não anexad/.test(x)), 'os três documentos exigidos estão arquivados');
      const guardados = (await api.get(`${G}/anexos`, cliente)).dados;
      assert.ok(guardados.some((x) => x.tipo === 'crlv' && x.placa) && guardados.some((x) => x.tipo === 'cnh' && x.motorista === 'Carla Documentos'));
      assert.ok(!guardados.some((x) => x.tipo === 'foto'), 'a foto do rosto não é documento');
      assert.equal((await api.del(`${base()}/anexos/${m.anexos.endereco}`, undefined, cliente)).status, 204);
      assert.ok((await doMot()).pendencias.includes('Comprovante de endereço não anexado'));
      assert.equal((await api.put(`${base()}/motoristas/${mot}`, { caucao_centavos: null, caucao_data: '' }, cliente)).status < 300, true);
      assert.equal((await doMot()).caucao_centavos, null);
      assert.equal((await api.del(`${base()}/motoristas/${mot}`, undefined, cliente)).status, 204);
      assert.ok(!(await api.get(`${G}/anexos`, cliente)).dados.some((x) => x.dono === 'motorista' && x.dono_id === mot), 'excluir o motorista apaga os arquivos dele');
      // Contratos: motorista × veículo com retirada e prazo; vigentes, a vencer e vencidos; a multa vai para o motorista do contrato
      {
        const ct = require('../server/lib/contratos');
        assert.equal(ct.somarMeses('2026-01-31', 1), '2026-02-28');
        assert.equal(ct.somarMeses('2026-06-15', 12), '2027-06-15');
        // Renovado antes do fim: segue vigente até o término; depois dele (ou devolvido), encerrado
        assert.equal(ct.situacao({ inicio: '2026-01-01', fim: '2026-12-31', encerrado_em: '2026-12-31', motivo_fim: 'renovado' }, '2026-06-01'), 'vigente');
        assert.equal(ct.situacao({ inicio: '2026-01-01', fim: '2026-12-31', encerrado_em: '2026-12-31', motivo_fim: 'renovado' }, '2027-01-01'), 'encerrado');
        assert.equal(ct.situacao({ inicio: '2026-01-01', fim: '2026-12-31', encerrado_em: '2026-05-01', motivo_fim: 'devolvido' }, '2026-06-01'), 'encerrado');
        assert.equal(ct.situacao({ inicio: '2026-01-01', fim: '2026-06-20', encerrado_em: null }, '2026-06-01'), 'vencendo');
        const dia = require('../server/lib/datas').hoje();
        const menos = (n) => require('../server/lib/datas').somarDias(dia, -n);
        const fixo = api.db.prepare('SELECT motorista_id FROM veiculos WHERE id = ?').get(veiculo).motorista_id;
        const m1 = (await api.post(`${base()}/motoristas`, { nome: 'Contrato Um' }, cliente)).dados.id;
        const m2 = (await api.post(`${base()}/motoristas`, { nome: 'Contrato Dois' }, cliente)).dados.id;
        assert.equal((await api.post(`${base()}/contratos`, { veiculo_id: veiculo, motorista_id: 999999, inicio: dia, prazo_meses: 6 }, cliente)).status, 422);
        // Contrato antigo de 3 meses que já venceu e não foi devolvido
        const c1 = await api.post(`${base()}/contratos`, { veiculo_id: veiculo, motorista_id: m1, inicio: menos(120), prazo_meses: 3, valor_centavos: 60000, periodicidade: 'semanal', cobranca_inicio: menos(120) }, cliente);
        assert.equal(c1.status, 201);
        // Só entra em vigor no aceite do motorista: até lá fica aguardando e não gera aluguel
        const aceito = (id) => ct.aceitar(api.db, { id: api.db.prepare('SELECT motorista_id FROM contratos WHERE id = ?').get(id).motorista_id, empresa_id: empresa }, id);
        assert.equal(ct.buscar(api.db, empresa, c1.dados.id).situacao, 'aguardando_aceite');
        assert.equal(api.db.prepare("SELECT COUNT(*) AS n FROM fin_lancamentos l JOIN contrato_cobrancas cb ON cb.id = l.origem_id WHERE l.origem = 'aluguel' AND cb.contrato_id = ?").get(c1.dados.id).n, 0, 'sem aceite, sem aluguel');
        assert.equal(ct.resumo(api.db, empresa).veiculos_livres, ct.resumo(api.db, empresa).veiculos - 1, 'aguardando aceite o carro já não está livre');
        aceito(c1.dados.id);
        assert.ok(ct.buscar(api.db, empresa, c1.dados.id).vigor_em, 'o aceite põe em vigor');
        // Aluguel: uma fatura por ciclo (toda semana, desde a retirada) no contas a receber, mais a próxima a vencer; nunca em dobro
        const alugueis = (id) => api.db.prepare(`SELECT l.id, l.descricao, l.valor_centavos, l.vencimento, l.status, cb.periodo_ate FROM fin_lancamentos l JOIN contrato_cobrancas cb ON cb.id = l.origem_id
          WHERE l.origem = 'aluguel' AND cb.contrato_id = ? ORDER BY l.vencimento`).all(id);
        const { somarDias: maisDias } = require('../server/lib/datas');
        let al = alugueis(c1.dados.id);
        assert.equal(al.length, 18, '18 semanas (0 a 119 dias); a próxima só nasce no dia dela');
        assert.equal(al[0].vencimento, menos(120)); assert.equal(al.at(-1).vencimento, menos(1));
        assert.equal(new Date(`${ct.buscar(api.db, empresa, c1.dados.id).cobranca_inicio}T12:00:00Z`).getUTCDay() >= 0, true);
        assert.ok(al.every((x, i) => x.valor_centavos === 60000 && (i === 0 || x.vencimento === maisDias(al[i - 1].vencimento, 7))));
        assert.match(al[0].descricao, /^Aluguel referente ao contrato nº 0001 · /);
        assert.equal(ct.gerarCobrancas(api.db, empresa), 0, 'rodar de novo não cria nada');
        // Fatura excluída pelo gestor não volta
        assert.equal((await api.del(`${G}/financeiro/lancamentos/${al[1].id}`, undefined, cliente)).status < 300, true);
        assert.equal(ct.gerarCobrancas(api.db, empresa), 0); assert.equal(alugueis(c1.dados.id).length, 17);
        // O motorista vê as faturas dele no app; outro motorista não
        const finM = ct.financeiroDoMotorista(api.db, { id: m1, empresa_id: empresa });
        assert.equal(finM.faturas.length, 1, 'só a fatura da semana'); assert.equal(finM.faturas[0].vencimento, menos(1));
        assert.equal(finM.resumo.abertas, 17); assert.equal(finM.resumo.atrasadas, 16); assert.equal(finM.resumo.atrasado_centavos, 16 * 60000);
        assert.equal(ct.financeiroDoMotorista(api.db, { id: m2, empresa_id: empresa }).faturas.length, 0);
        // Mudou o valor: as faturas em aberto passam a valer o novo valor; a recebida fica como estava
        const cx0 = (await api.get(`${G}/financeiro/catalogos`, cliente)).dados.contas[0].id;
        assert.ok((await api.post(`${G}/financeiro/lancamentos/${al[0].id}/baixar`, { conta_id: cx0 }, cliente)).status < 300);
        assert.equal((await api.put(`${base()}/contratos/${c1.dados.id}`, { valor_centavos: 70000 }, cliente)).status, 204);
        al = alugueis(c1.dados.id);
        assert.equal(al.length, 17, 'refeitas pela regra nova; a que o gestor excluiu continua fora');
        assert.deepEqual(al.map((x) => x.valor_centavos), [60000, ...Array(16).fill(70000)]); assert.equal(al[0].status, 'pago');
        let lista = (await api.get(`${base()}/contratos`, cliente)).dados;
        const v1 = lista.contratos.find((c) => c.id === c1.dados.id);
        assert.equal(v1.fim, ct.somarMeses(menos(120), 3));
        assert.equal(v1.situacao, 'vencido');
        assert.equal(lista.resumo.vencidos, 1);
        assert.equal((await api.get(`${base()}/veiculos`, cliente)).dados.find((x) => x.id === veiculo).motorista, 'Contrato Um', 'o motorista do contrato vira o motorista do veículo');
        // Enquanto não for encerrado, o carro está com ele: outro contrato no mesmo veículo é recusado
        assert.equal((await api.post(`${base()}/contratos`, { veiculo_id: veiculo, motorista_id: m2, inicio: dia, prazo_meses: 6 }, cliente)).status, 409);
        // Multa na vigência: o condutor sugerido é o do contrato
        const mu = await api.post(`${base()}/multas`, { placa: (await api.get(`${base()}/veiculos/${veiculo}`, cliente)).dados.placa, descricao: 'Teste do contrato', ocorrida_em: `${menos(100)}T15:00:00-03:00`, valor_centavos: 13016 }, cliente);
        assert.equal(mu.status, 201);
        assert.equal((await api.get(`${base()}/multas/${mu.dados.id}`, cliente)).dados.motorista_id, m1);
        // Caução no contrato: entra sozinho no Financeiro (conta a receber), acompanha a mudança e sai se for tirado
        assert.equal((await api.put(`${base()}/contratos/${c1.dados.id}`, { caucao_centavos: 150000, caucao_data: menos(120) }, cliente)).status, 204);
        const lc = api.db.prepare("SELECT * FROM fin_lancamentos WHERE origem = 'caucao' AND origem_id = ?").all(c1.dados.id);
        assert.equal(lc.length, 1);
        assert.equal(lc[0].tipo, 'receber');
        assert.equal(lc[0].valor_centavos, 150000);
        assert.equal(lc[0].vencimento, menos(120));
        assert.equal(lc[0].descricao, `Caução referente ao contrato nº ${v1.numero_texto} · ${v1.placa} · Contrato Um`);
        assert.equal(v1.numero_texto, '0001');
        assert.equal(api.db.prepare('SELECT nome FROM fin_categorias WHERE id = ?').get(lc[0].categoria_id).nome, 'Caução de motoristas');
        assert.equal(api.db.prepare('SELECT caucao_centavos FROM motoristas WHERE id = ?').get(m1).caucao_centavos, 150000);
        assert.equal((await api.put(`${base()}/contratos/${c1.dados.id}`, { caucao_centavos: 200000 }, cliente)).status, 204);
        assert.deepEqual(api.db.prepare("SELECT valor_centavos FROM fin_lancamentos WHERE origem = 'caucao' AND origem_id = ?").all(c1.dados.id).map((x) => x.valor_centavos), [200000], 'uma conta só, com o valor novo');
        assert.equal((await api.put(`${base()}/contratos/${c1.dados.id}`, { caucao_centavos: '' }, cliente)).status, 204);
        assert.equal(api.db.prepare("SELECT COUNT(*) AS n FROM fin_lancamentos WHERE origem = 'caucao'").get().n, 0);
        assert.equal((await api.put(`${base()}/contratos/${c1.dados.id}`, { caucao_centavos: 150000 }, cliente)).status, 204);
        assert.equal((await api.get(`${base()}/contratos/${c1.dados.id}`, cliente)).dados.caucao_financeiro, 'aberto');
        // Renovar: o antigo encerra no fim dele e o novo começa no dia seguinte
        const rn = await api.post(`${base()}/contratos/${c1.dados.id}/renovar`, { prazo_meses: 6 }, cliente);
        assert.equal(rn.status, 201);
        assert.equal(ct.buscar(api.db, empresa, rn.dados.id).situacao, 'aguardando_aceite', 'renovação pelo gestor: o motorista aceita as condições novas');
        aceito(rn.dados.id);
        lista = (await api.get(`${base()}/contratos`, cliente)).dados;
        const novo = lista.contratos.find((c) => c.id === rn.dados.id);
        // Renovou: o aluguel do contrato antigo para no término dele e o novo segue no mesmo ritmo, sem buraco nem dobra
        const fimV = lista.contratos.find((c) => c.id === c1.dados.id).fim;
        const alV = alugueis(c1.dados.id); const alN = alugueis(novo.id);
        assert.ok(alV.every((x) => x.vencimento <= fimV) && alN.every((x) => x.vencimento > fimV));
        assert.equal(alV.length + alN.length, 17); assert.equal(alN[0].vencimento, maisDias(alV.at(-1).vencimento, 7));
        assert.match(alN[0].descricao, /^Aluguel referente ao contrato nº 0002 · /);
        assert.equal(lista.contratos.find((c) => c.id === c1.dados.id).situacao, 'encerrado');
        assert.equal(novo.inicio, require('../server/lib/datas').somarDias(v1.fim, 1));
        assert.equal(novo.valor_centavos, 70000);
        assert.equal(novo.numero, v1.numero + 1, 'a renovação ganha número novo');
        assert.ok(['vigente', 'vencendo'].includes(novo.situacao));
        assert.equal(lista.resumo.vigentes, 1);
        assert.equal(lista.resumo.vencidos, 0);
        assert.equal((await api.get(`${G}/painel`, cliente)).dados.contratos.vigentes, 1);
        // Arquivo do contrato assinado entra nos arquivos guardados
        assert.equal((await api.post(`${base()}/contratos/${novo.id}/anexos`, { arquivo: pdf, nome: 'contrato.pdf' }, cliente)).status, 201);
        assert.ok((await api.get(`${G}/anexos`, cliente)).dados.some((x) => x.dono === 'contrato' && x.motorista === 'Contrato Um'));
        // Saldo de caução: sobe ao receber; na devolução do veículo a devolução entra no contas a pagar e o saldo desce ao pagar
        const F2 = `${G}/financeiro`;
        const saldoCau = async () => (await api.get(`${F2}/lancamentos?tipo=receber&status=todos`, cliente)).dados.caucao;
        const caixaId = (await api.get(`${F2}/catalogos`, cliente)).dados.contas[0].id;
        const lcId = api.db.prepare("SELECT id FROM fin_lancamentos WHERE origem = 'caucao' AND origem_id = ?").get(c1.dados.id).id;
        assert.deepEqual({ ...(await saldoCau()) }, { saldo_centavos: 0, a_receber_centavos: 150000, a_devolver_centavos: 0, contratos: 0 });
        assert.equal((await api.post(`${F2}/lancamentos/${lcId}/baixar`, { conta_id: caixaId }, cliente)).status < 300, true);
        assert.equal((await saldoCau()).saldo_centavos, 150000, 'o caução acompanha a renovação');
        const catCau = api.db.prepare("SELECT id FROM fin_categorias WHERE nome = 'Caução de motoristas' AND empresa_id = ?").get(empresa).id;
        const soCau = (await api.get(`${F2}/lancamentos?tipo=receber&status=todos&categoria_id=${catCau}`, cliente)).dados.itens;
        assert.ok(soCau.length >= 1 && soCau.every((x) => x.categoria === 'Caução de motoristas'), 'filtro por categoria');
        assert.equal((await api.get(`${F2}/lancamentos?tipo=receber&status=todos&busca=Cau%C3%A7%C3%A3o%20referente%20ao%20contrato%20n%C2%BA%200001`, cliente)).dados.itens.length, 1, 'busca pelo número do contrato');
        const hojeF = require('../server/lib/datas').hoje();
        const dreCau = (await api.get(`${F2}/resultado?de=${hojeF.slice(0, 8)}01&ate=${hojeF}`, cliente)).dados;
        assert.ok(!dreCau.receitas.some((x) => x.categoria === 'Caução de motoristas'), 'caução não é receita');
        assert.equal(dreCau.caucao.recebido_centavos, 150000);
        assert.equal((await api.get(`${base()}/contratos/${novo.id}`, cliente)).dados.caucao_guardado.status, 'pago');
        assert.equal((await api.post(`${base()}/contratos/${novo.id}/encerrar`, { data: dia, devolver_caucao_centavos: 200000 }, cliente)).status, 422, 'não devolve mais do que recebeu');
        // Devolução: encerra, libera o veículo e aceita o próximo motorista
        assert.equal((await api.post(`${base()}/contratos/${novo.id}/encerrar`, { data: require('../server/lib/datas').somarDias(dia, 2) }, cliente)).status, 422, 'devolução no futuro');
        assert.equal((await api.post(`${base()}/contratos/${novo.id}/encerrar`, { data: dia, km_devolucao: 50000, devolver_caucao_centavos: 120000 }, cliente)).status, 204);
        const dev = api.db.prepare("SELECT * FROM fin_lancamentos WHERE origem = 'caucao_devolucao' AND origem_id = ?").get(c1.dados.id);
        assert.equal(dev.tipo, 'pagar');
        assert.equal(dev.valor_centavos, 120000);
        assert.match(dev.descricao, /^Devolução do caução referente ao contrato nº /);
        assert.match(dev.observacao, /retido 300,00/);
        assert.deepEqual({ ...(await saldoCau()) }, { saldo_centavos: 120000, a_receber_centavos: 0, a_devolver_centavos: 120000, contratos: 0 }, 'falta devolver 1.200; os 300 retidos já saíram do saldo');
        assert.equal((await api.post(`${F2}/lancamentos/${dev.id}/baixar`, { conta_id: caixaId }, cliente)).status < 300, true);
        assert.equal((await saldoCau()).saldo_centavos, 0);
        assert.ok(alugueis(novo.id).every((x) => x.vencimento <= dia), 'devolveu o veículo: a fatura do ciclo que nem começou sai');
        assert.equal((await api.put(`${base()}/contratos/${novo.id}`, { prazo_meses: 12 }, cliente)).status, 409, 'encerrado não muda');
        assert.equal((await api.get(`${base()}/veiculos`, cliente)).dados.find((x) => x.id === veiculo).motorista ?? null, null);
        const amanha = require('../server/lib/datas').somarDias(dia, 1);
        const c3 = await api.post(`${base()}/contratos`, { veiculo_id: veiculo, motorista_id: m2, inicio: amanha, prazo_meses: '', fim: require('../server/lib/datas').somarDias(dia, 20) }, cliente);
        assert.equal(c3.status, 201);
        assert.equal((await api.get(`${base()}/contratos/${c3.dados.id}`, cliente)).dados.situacao, 'aguardando_aceite');
        aceito(c3.dados.id);
        assert.equal((await api.get(`${base()}/contratos/${c3.dados.id}`, cliente)).dados.situacao, 'agendado');
        // Número excluído não volta: o próximo contrato continua a sequência
        assert.equal((await api.del(`${base()}/contratos/${c3.dados.id}`, undefined, cliente)).status, 204);
        const c4 = await api.post(`${base()}/contratos`, { veiculo_id: veiculo, motorista_id: m2, inicio: amanha, prazo_meses: 3 }, cliente);
        assert.equal((await api.get(`${base()}/contratos/${c4.dados.id}`, cliente)).dados.numero, v1.numero + 3);
        aceito(c4.dados.id);
        // Renovação automática: no fim, o sistema cria o próximo sozinho, com o mesmo prazo e número novo, até alcançar hoje
        {
          const segundo = api.db.prepare('SELECT id, motorista_id FROM veiculos WHERE empresa_id = ? AND id <> ? LIMIT 1').get(empresa, veiculo);
          const outro = segundo.id;
          const ca = await api.post(`${base()}/contratos`, { veiculo_id: outro, motorista_id: m1, inicio: menos(100), prazo_meses: 1, renovar_auto: true, caucao_centavos: 50000 }, cliente);
          assert.equal(ca.status, 201);
          ct.renovarAutomaticos(api.db, empresa);
          assert.equal(ct.listar(api.db, empresa, { veiculoId: outro }).length, 1, 'sem aceite não renova sozinho');
          aceito(ca.dados.id);
          ct.renovarAutomaticos(api.db, empresa);
          const doCarro = async () => (await api.get(`${base()}/contratos?veiculo_id=${outro}`, cliente)).dados.contratos;
          const serie = await doCarro();
          assert.ok(serie.length >= 4, 'um contrato por mês até hoje');
          const emCurso = serie.filter((c) => c.situacao !== 'encerrado');
          assert.equal(emCurso.length, 1);
          assert.equal(emCurso[0].situacao, 'vigente', 'com renovação automática não entra em "vence em breve"');
          assert.equal(emCurso[0].renovar_auto, 1);
          assert.ok(emCurso[0].vigor_em && emCurso[0].aceite_em, 'a renovação automática repete as condições aceitas: segue em vigor');
          assert.equal(new Set(serie.map((c) => c.numero)).size, serie.length, 'números sem repetir');
          assert.equal(api.db.prepare("SELECT COUNT(*) AS n FROM fin_lancamentos WHERE origem = 'caucao' AND origem_id IN (SELECT id FROM contratos WHERE veiculo_id = ?)").get(outro).n, 1, 'o caução não se repete nas renovações');
          // Desligar: passa a avisar e não renova mais sozinho
          assert.equal((await api.post(`${base()}/contratos/${emCurso[0].id}/renovacao-automatica`, { ligar: false }, cliente)).status, 204);
          api.db.prepare('UPDATE contratos SET fim = ? WHERE id = ?').run(menos(1), emCurso[0].id);
          const depois = await doCarro();
          assert.equal(depois.length, serie.length);
          assert.equal(depois.find((c) => c.id === emCurso[0].id).situacao, 'vencido');
          for (const c of depois) assert.equal((await api.del(`${base()}/contratos/${c.id}`, undefined, cliente)).status, 204);
          api.db.prepare('UPDATE veiculos SET motorista_id = ? WHERE id = ?').run(segundo.motorista_id, outro);
        }
        // Contrato em curso renovado e devolvido antes do fim: a renovação que nem começou é cancelada junto
        api.db.prepare('UPDATE contratos SET inicio = ? WHERE id = ?').run(menos(10), c4.dados.id);
        const r4 = await api.post(`${base()}/contratos/${c4.dados.id}/renovar`, { prazo_meses: 3 }, cliente);
        assert.equal(r4.status, 201);
        assert.equal((await api.get(`${base()}/contratos/${c4.dados.id}`, cliente)).dados.situacao, 'vigente');
        assert.equal((await api.post(`${base()}/contratos/${c4.dados.id}/renovar`, {}, cliente)).status, 409, 'não renova duas vezes');
        assert.equal((await api.post(`${base()}/contratos/${c4.dados.id}/encerrar`, { data: dia }, cliente)).status, 204);
        assert.equal((await api.get(`${base()}/contratos/${r4.dados.id}`, cliente)).status, 404);
        assert.equal((await api.get(`${base()}/contratos/${c4.dados.id}`, cliente)).dados.situacao, 'encerrado');
        assert.equal((await api.get(`${base()}/contratos?situacao=abertos`, cliente)).dados.contratos.length, 0);
        // Excluir o motorista leva os contratos dele; a multa e o resto ficam
        assert.equal((await api.del(`${base()}/multas/${mu.dados.id}`, undefined, cliente)).status < 300, true);
        for (const m of [m1, m2]) assert.equal((await api.del(`${base()}/motoristas/${m}`, undefined, cliente)).status, 204);
        assert.equal((await api.get(`${base()}/contratos`, cliente)).dados.contratos.length, 0);
        api.db.prepare('UPDATE veiculos SET motorista_id = ? WHERE id = ?').run(fixo, veiculo); // o resto dos testes usa o motorista fixo
      }
      // Multas: filtro por mês e por veículo
      const todas = (await api.get(`${base()}/multas`, cliente)).dados.multas;
      if (todas.length) {
        const ref = todas[0];
        const dl = new Date(Date.parse(ref.ocorrida_em) - 3 * 3_600_000).toISOString();
        const [ano, mes] = [Number(dl.slice(0, 4)), Number(dl.slice(5, 7))];
        assert.ok((await api.get(`${base()}/multas?ano=${ano}&mes=${mes}`, cliente)).dados.multas.some((x) => x.id === ref.id));
        assert.ok(!(await api.get(`${base()}/multas?ano=${ano - 3}&mes=${mes}`, cliente)).dados.multas.some((x) => x.id === ref.id));
        assert.ok((await api.get(`${base()}/multas?veiculo_id=${ref.veiculo_id}`, cliente)).dados.multas.every((x) => x.veiculo_id === ref.veiculo_id));
        assert.equal((await api.get(`${base()}/multas?veiculo_id=999999`, cliente)).dados.multas.length, 0);
      }
    }

    // Empresa que contratou só a Gestão de Frota (sem rastreamento): o módulo, os cadastros e as multas; nada de mapa, alertas ou comandos.
    assert.equal((await api.put(`/master/empresas/${empresa}/gestao-frota`, { ativo: false, rastreamento: false }, master)).status, 422, 'ao menos um produto');
    assert.equal((await api.put(`/master/empresas/${empresa}/gestao-frota`, { ativo: true, rastreamento: false, preco_centavos: 9900 }, master)).status, 204);
    assert.deepEqual((await api.get(base(), cliente)).dados.modulos, { gestao_frota: true, rastreamento: false });
    for (const rota of ['/dashboard', '/mapa', '/alertas', '/cercas', '/rastreadores', '/comandos', `/veiculos/${veiculo}/posicoes`, '/relatorios/uso']) {
      assert.equal((await api.get(`${base()}${rota}`, cliente)).status, 403, `sem rastreamento: ${rota}`);
    }
    assert.equal((await api.post(`${base()}/veiculos/${veiculo}/comandos`, { tipo: 'bloquear', confirmacao: 'x' }, cliente)).status, 403);
    for (const rota of ['/veiculos', `/veiculos/${veiculo}`, '/motoristas', '/multas', '/configuracoes', '/gestao/painel', '/gestao/detran']) {
      assert.equal((await api.get(`${base()}${rota}`, cliente)).status, 200, `continua valendo: ${rota}`);
    }
    assert.equal((await api.get(`${base()}/dashboard`, master)).status, 200, 'a plataforma continua vendo tudo');
    assert.equal((await api.put(`/master/empresas/${empresa}/gestao-frota`, { ativo: true, rastreamento: true, preco_centavos: 9900 }, master)).status, 204);
    assert.equal((await api.get(`${base()}/dashboard`, cliente)).status, 200);
    // Usuário "Somente Gestão de Frota": entra no módulo e não enxerga nada do rastreamento.
    const uf = await api.post(`${base()}/usuarios`, { nome: 'Frota Só', email: 'frota@rota.com', senha: 'senha-da-frota', perfil: 'cliente', acesso: 'frota' }, cliente);
    assert.equal(uf.status, 201);
    const soFrota = await api.login('frota@rota.com', 'senha-da-frota');
    assert.equal((await api.get('/auth/me', soFrota)).dados.usuario.acesso, 'frota');
    assert.equal((await api.get(base(), soFrota)).status, 200, 'nome da empresa e módulos');
    assert.equal((await api.get(`${G}/painel`, soFrota)).status, 200);
    const vs = (await api.get(`${G}/veiculos`, soFrota)).dados;
    assert.ok(vs.length && vs.every((x) => x.lat === undefined && x.imei === undefined), 'veículos sem posição nem rastreador');
    assert.equal((await api.get(`${G}/motoristas`, soFrota)).status, 200);
    assert.equal((await api.get(`${base()}/multas`, soFrota)).status, 200, 'as multas fazem parte do módulo');
    assert.equal((await api.get(`${G}/financeiro/resumo`, soFrota)).status, 200, 'o financeiro faz parte do módulo');
    assert.equal((await api.post(`${G}/financeiro/lancamentos`, { tipo: 'receber', descricao: 'Frete', valor_centavos: 5000, vencimento: hojeIso }, soFrota)).status, 201);
    for (const rota of ['/veiculos', '/dashboard', '/alertas', '/motoristas', '/configuracoes', `/veiculos/${veiculo}`]) {
      assert.equal((await api.get(`${base()}${rota}`, soFrota)).status, 403, `bloqueado: ${rota}`);
    }
    assert.equal((await api.post(`${base()}/veiculos/${veiculo}/comandos`, { tipo: 'bloquear' }, soFrota)).status, 403, 'nenhum comando');
    assert.equal((await api.post(`${G}/fornecedores`, { nome: 'Borracharia', tipo: 'borracharia' }, soFrota)).status, 201, 'lança na gestão');
    // Ninguém muda o próprio acesso; o administrador volta o usuário para o acesso completo.
    assert.equal((await api.put(`${base()}/usuarios/${uf.dados.id}`, { acesso: 'completo' }, soFrota)).status, 403);
    assert.equal((await api.put(`${base()}/usuarios/${uf.dados.id}`, { acesso: 'completo' }, cliente)).status, 204);
    assert.equal((await api.get(`${base()}/dashboard`, soFrota)).status, 200);
    assert.equal((await api.put(`${base()}/usuarios/${uf.dados.id}`, { acesso: 'frota' }, cliente)).status, 204);
    // Desligar o módulo fecha o acesso; os dados continuam.
    await api.put(`/master/empresas/${empresa}/gestao-frota`, { ativo: false }, master);
    assert.equal((await api.get(`${G}/painel`, cliente)).status, 403);
    assert.equal((await api.get(base(), soFrota)).status, 403, 'sem o módulo, o usuário só da frota não entra');
    assert.equal((await api.get(`${G}/financeiro/resumo`, cliente)).status, 403, 'sem o módulo, o financeiro fecha');
    assert.equal((await api.post(`${base()}/usuarios`, { nome: 'X', email: 'x2@rota.com', senha: 'senha-qualquer', perfil: 'operador', acesso: 'frota' }, cliente)).status, 422);
    db.prepare('UPDATE usuarios SET ativo = 0 WHERE id = ?').run(uf.dados.id);
    db.prepare('UPDATE veiculos SET tipo = ? WHERE id = ?').run(tipoAntes, veiculo);
  });

  await t.test('segurança: estacionado, sumiço suspeito, bloqueio programado com código do motorista e WhatsApp', async () => {
    const http = require('node:http');
    const config = require('../server/config');
    const { receber } = require('../server/lib/posicoes');
    const { manutencao } = require('../server/lib/manutencao');
    const agenda = require('../server/lib/agenda');
    const zap = require('../server/lib/whatsapp');
    const { local } = require('../server/lib/datas');
    const db = api.db;
    // Só os alertas criados neste teste (os anteriores podem ter o mesmo horário).
    const desde = db.prepare('SELECT COALESCE(MAX(id), 0) AS n FROM alertas').get().n;
    // Evolution de mentira: guarda o que chegar.
    const recebidas = [];
    const evo = http.createServer((q, rs) => { let b = ''; q.on('data', (c) => { b += c; }); q.on('end', () => { recebidas.push({ url: q.url, apikey: q.headers.apikey, corpo: JSON.parse(b || '{}') }); rs.end('{"key":{"id":"1"}}'); }); });
    await new Promise((ok) => evo.listen(0, '127.0.0.1', ok));
    Object.assign(config.whatsapp, { url: `http://127.0.0.1:${evo.address().port}`, instancia: 'central', chave: 'chave-teste' });
    // Espera a fila esvaziar (o envio também começa sozinho logo depois de a mensagem entrar).
    const esvaziar = async () => {
      for (let i = 0; i < 100; i++) {
        await zap.processarFila(db);
        if (!db.prepare("SELECT 1 FROM mensagens WHERE status = 'pendente'").get()) return;
        await new Promise((ok) => { setTimeout(ok, 20); });
      }
    };
    try {
      db.prepare("UPDATE ocorrencias SET status = 'encerrada', encerrada_em = ? WHERE veiculo_id = ? AND status <> 'encerrada'").run(new Date().toISOString(), veiculo);
      db.prepare('UPDATE veiculos SET bloqueado = 0 WHERE id = ?').run(veiculo);
      const c = await api.post(`${base()}/contatos`, { nome: 'Ana', numero: '(11) 99999-0000', tipos: ['estacionado_violado', 'sumico_suspeito', 'voltou_comunicar', 'liberacao'] }, cliente);
      assert.equal(c.status, 201);
      const p0 = db.prepare('SELECT lat, lng, posicao_em FROM veiculos WHERE id = ?').get(veiculo);
      // Depois da última posição já gravada (os testes anteriores deixaram posições de até alguns segundos à frente).
      let t1 = Math.max(Date.now(), Date.parse(p0.posicao_em ?? 0)) + 1000;
      const posicao = (dLat, vel, ign) => { t1 += 2000; return receber(db, { imei: IMEI, protocolo: 'gt06', lat: p0.lat + dLat, lng: p0.lng, velocidade_kmh: vel, ignicao: ign, gps_em: new Date(t1).toISOString() }); };
      posicao(0, 0, false);

      // Estacionado: saiu 300 m do ponto → alerta (e WhatsApp para a Ana); o aparelho recebe o MOVING.
      assert.equal((await api.post(`${base()}/veiculos/${veiculo}/estacionar`, {}, cliente)).status, 201);
      assert.ok(db.prepare("SELECT 1 FROM comandos WHERE veiculo_id = ? AND texto LIKE 'MOVING,ON,%'").get(veiculo));
      assert.equal((await api.post(`${base()}/veiculos/${veiculo}/estacionar`, {}, cliente)).status, 422, 'um por vez');
      posicao(0.0001, 0, false);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM alertas WHERE veiculo_id = ? AND tipo = 'estacionado_violado' AND id > ?").get(veiculo, desde).n, 0, '11 m não dispara');
      posicao(0.0027, 12, false);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM alertas WHERE veiculo_id = ? AND tipo = 'estacionado_violado' AND id > ?").get(veiculo, desde).n, 1);
      await esvaziar();
      const msg = recebidas.find((x) => /Estacionado violado/.test(x.corpo.text ?? ''));
      assert.ok(msg, 'aviso pelo WhatsApp');
      assert.equal(msg.corpo.number, '5511999990000');
      assert.equal(msg.apikey, 'chave-teste');
      assert.match(msg.url, /\/message\/sendText\/central$/);
      assert.equal((await api.post(`${base()}/veiculos/${veiculo}/desarmar`, {}, cliente)).status, 204);
      assert.ok(db.prepare("SELECT 1 FROM comandos WHERE veiculo_id = ? AND texto = 'MOVING,OFF#'").get(veiculo));

      // Sumiço suspeito: andando e 10 min sem comunicar → alerta; voltou → outro alerta.
      posicao(0, 45, true);
      db.prepare('UPDATE veiculos SET comunicacao_em = ? WHERE id = ?').run(new Date(Date.now() - 10 * 60_000).toISOString(), veiculo);
      manutencao(db);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM alertas WHERE veiculo_id = ? AND tipo = 'sumico_suspeito' AND id > ?").get(veiculo, desde).n, 1);
      manutencao(db);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM alertas WHERE veiculo_id = ? AND tipo = 'sumico_suspeito' AND id > ?").get(veiculo, desde).n, 1, 'uma vez só');
      posicao(0, 0, false);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM alertas WHERE veiculo_id = ? AND tipo = 'voltou_comunicar' AND id > ?").get(veiculo, desde).n, 1);

      // Bloqueio programado agora (janela que contém este minuto): o corte sai pelo bloqueio inteligente (parado).
      const l = local();
      const hm = (m) => { const x = ((m % 1440) + 1440) % 1440; return `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`; };
      const agoraMin = l.hora * 60 + l.minuto;
      assert.equal((await api.put(`${base()}/veiculos/${veiculo}/agenda`, { dias: '0123456', inicio: hm(agoraMin - 60), fim: hm(agoraMin + 60) }, cliente)).status, 204);
      agenda.verificar(db);
      let oc = db.prepare("SELECT * FROM ocorrencias WHERE veiculo_id = ? AND status <> 'encerrada'").get(veiculo);
      assert.equal(oc.tipo, 'agenda');
      assert.equal(oc.status, 'bloqueio_enviado');
      agenda.verificar(db);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ocorrencias WHERE veiculo_id = ? AND tipo = 'agenda'").get(veiculo).n, 1, 'um corte por noite');

      // App do motorista: senha numérica, login pelo CPF, código de 6 números.
      const mot = db.prepare('SELECT id FROM motoristas WHERE cpf = ?').get('52998224725');
      assert.equal((await api.put(`${base()}/motoristas/${mot.id}/app`, { senha: '12' }, cliente)).status, 422);
      assert.equal((await api.put(`${base()}/motoristas/${mot.id}/app`, { senha: '4321' }, cliente)).status, 204);
      assert.equal((await api.post('/motorista/login', { cpf: '529.982.247-25', senha: '0000' })).status, 401);
      const lg = await api.post('/motorista/login', { cpf: '529.982.247-25', senha: '4321' });
      assert.equal(lg.status, 200);
      assert.equal((await api.get('/motorista/eu', cliente)).status, 401, 'o token do painel não abre o app');
      const eu = (await api.get('/motorista/eu', lg.dados.token)).dados;
      assert.equal(eu.veiculos[0].agenda.em_horario, true);
      const pedido = await api.post('/motorista/liberacoes', { veiculo_id: veiculo, horas: 2 }, lg.dados.token);
      assert.equal(pedido.status, 201);
      assert.match(pedido.dados.codigo, /^\d{6}$/);
      assert.equal((await api.post(`${base()}/liberacoes/consultar`, { codigo: '000000' === pedido.dados.codigo ? '111111' : '000000' }, cliente)).status, 422);
      const conf = await api.post(`${base()}/liberacoes/consultar`, { codigo: pedido.dados.codigo }, cliente);
      assert.equal(conf.dados.motorista, 'João Silva');
      assert.equal(conf.dados.horas_pedidas, 2);
      assert.equal((await api.post(`${base()}/liberacoes/aplicar`, { codigo: pedido.dados.codigo, horas: 1 }, operador)).status, 403, 'o operador não libera');
      const ap = await api.post(`${base()}/liberacoes/aplicar`, { codigo: pedido.dados.codigo, horas: 1 }, cliente);
      assert.equal(ap.status, 200);
      assert.equal(db.prepare("SELECT status FROM ocorrencias WHERE id = ?").get(oc.id).status, 'encerrada');
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM comandos WHERE veiculo_id = ? AND tipo = 'desbloquear' AND status = 'pendente'").get(veiculo).n, 1);
      assert.equal((await api.post(`${base()}/liberacoes/aplicar`, { codigo: pedido.dados.codigo, horas: 1 }, cliente)).status, 422, 'código vale uma vez');
      agenda.verificar(db);
      assert.ok(!db.prepare("SELECT 1 FROM ocorrencias WHERE veiculo_id = ? AND status <> 'encerrada'").get(veiculo), 'liberado: não corta');
      // Fim da liberação, ainda no horário: o corte volta.
      db.prepare("UPDATE liberacoes SET libera_ate = ? WHERE veiculo_id = ? AND status = 'ativa'").run(new Date(Date.now() - 1000).toISOString(), veiculo);
      agenda.verificar(db);
      agenda.verificar(db);
      oc = db.prepare("SELECT * FROM ocorrencias WHERE veiculo_id = ? AND status <> 'encerrada'").get(veiculo);
      assert.equal(oc?.tipo, 'agenda', 'voltou ao bloqueio programado');
      await esvaziar();
      assert.ok(recebidas.some((x) => /Liberação/.test(x.corpo.text ?? '')), 'aviso da liberação pelo WhatsApp');
      // Remover o horário libera o veículo.
      assert.equal((await api.del(`${base()}/veiculos/${veiculo}/agenda`, undefined, cliente)).status, 204);
      assert.equal(db.prepare('SELECT status FROM ocorrencias WHERE id = ?').get(oc.id).status, 'encerrada');
    } finally {
      Object.assign(config.whatsapp, { url: '', instancia: '', chave: '' });
      await new Promise((ok) => evo.close(ok));
    }
  });

  await t.test('assistente com IA: só dados da empresa, recusa e limite por dia', async () => {
    const assistente = require('../server/lib/assistente');
    const config = require('../server/config');
    const geo = { ...config.geocoder };
    Object.assign(config.geocoder, { url: '', reverso: '' });
    const pedidos = [];
    const roteiro = [];
    assistente.definirCliente({ beta: { messages: { create: async (p) => { pedidos.push(structuredClone(p)); return roteiro.shift(); } } } });
    try {
      assert.equal((await api.get(`${base()}/assistente`, cliente)).dados.ligado, true);
      // Volta 1: o modelo pede a frota, a posição e uma placa de outra empresa; volta 2: responde.
      const quando = `${local().data} ${String(local().hora).padStart(2, '0')}:00`;
      roteiro.push({
        stop_reason: 'tool_use', usage: { input_tokens: 100, output_tokens: 20 },
        content: [
          { type: 'thinking', thinking: '', signature: 'x' },
          { type: 'tool_use', id: 't1', name: 'situacao_frota', input: {} },
          { type: 'tool_use', id: 't2', name: 'posicao_em', input: { placa: 'abc-1d23', quando } },
          { type: 'tool_use', id: 't3', name: 'trajeto', input: { placa: 'ZZZ9Z99', de: '2026-01-01', ate: '2026-01-02' } },
        ],
      }, { stop_reason: 'end_turn', usage: { input_tokens: 300, output_tokens: 40 }, content: [{ type: 'text', text: 'O **ABC1D23** está na garagem.' }] });
      const r = await api.post(`${base()}/assistente`, { pergunta: 'Onde está o caminhão?', historico: [{ papel: 'assistente', texto: 'oi' }, { papel: 'usuario', texto: 'Bom dia' }, { papel: 'assistente', texto: 'Bom dia!' }] }, operador);
      assert.equal(r.status, 200, JSON.stringify(r.dados));
      assert.equal(r.dados.resposta, 'O **ABC1D23** está na garagem.');
      assert.deepEqual(r.dados.ferramentas, ['situacao_frota', 'posicao_em', 'trajeto']);
      const [p1, p2] = pedidos;
      assert.equal(p1.model, config.ia.modelo);
      assert.equal(p1.fallbacks, 'default');
      assert.deepEqual(p1.betas, ['server-side-fallback-2026-07-01']);
      assert.ok(!p1.tool_choice, 'o modelo decide quando usar as ferramentas');
      assert.match(p1.system, /Transportes Rota Ltda/);
      assert.deepEqual(p1.messages.map((m) => m.role), ['user', 'assistant', 'user'], 'histórico começa pelo usuário e alterna');
      // As três respostas voltam numa mensagem só, depois do turno do modelo com o raciocínio intacto.
      assert.equal(p2.messages.at(-2).content[0].type, 'thinking');
      const resultados = p2.messages.at(-1).content;
      assert.deepEqual(resultados.map((x) => x.tool_use_id), ['t1', 't2', 't3']);
      const frota = JSON.parse(resultados[0].content);
      assert.ok(frota.some((x) => x.placa === 'ABC1D23'));
      assert.ok(!JSON.stringify(frota).includes('Outra'), 'nada de outra empresa');
      assert.equal(JSON.parse(resultados[1].content).placa, 'ABC1D23');
      assert.equal(resultados[2].is_error, true);
      assert.match(resultados[2].content, /Não há veículo com a placa/);
      const uso = api.db.prepare('SELECT * FROM ia_uso WHERE empresa_id = ?').get(empresa);
      assert.deepEqual([uso.perguntas, uso.tokens_entrada, uso.tokens_saida], [1, 400, 60]);

      // Recusa do modelo: resposta educada, sem texto parcial.
      roteiro.push({ stop_reason: 'refusal', usage: { input_tokens: 10, output_tokens: 0 }, content: [] });
      assert.match((await api.post(`${base()}/assistente`, { pergunta: 'x' }, cliente)).dados.resposta, /Não posso ajudar/);

      // Limite por dia (parâmetro da plataforma) e assistente desligado com limite 0.
      assert.ok((await api.patch('/master/configuracoes', { ia_limite_dia: 2 }, master)).status < 300);
      const cheio = await api.post(`${base()}/assistente`, { pergunta: 'mais uma' }, cliente);
      assert.equal(cheio.status, 429);
      assert.match(cheio.dados.erro, /Limite de 2 perguntas/);
      assert.ok((await api.patch('/master/configuracoes', { ia_limite_dia: 0 }, master)).status < 300);
      assert.equal((await api.post(`${base()}/assistente`, { pergunta: 'x' }, cliente)).status, 403);
      const painel = (await api.get('/master/ia', master)).dados;
      assert.equal(painel.uso.find((u) => u.empresa_id === empresa).hoje, 2);
      assert.equal((await api.post(`${base()}/assistente`, { pergunta: '' }, cliente)).status, 400);
    } finally {
      await api.patch('/master/configuracoes', { ia_limite_dia: 50 }, master);
      assistente.definirCliente(null);
      Object.assign(config.geocoder, geo);
    }
  });

  await t.test('frota: custo, nota, ficha do equipamento e a senha do app do motorista', async () => {
    const db = api.db;
    assert.ok((await api.put(`${base()}/configuracoes`, { preco_combustivel_centavos: 600, ocioso_l_h: '1,0' }, cliente)).status < 300);
    assert.ok((await api.put(`${base()}/veiculos/${veiculo}`, { consumo_km_l: '5,0' }, cliente)).status < 300);
    const d = (await api.get(`${base()}/desempenho`, cliente)).dados;
    const x = d.veiculos.find((y) => y.id === veiculo);
    assert.equal(x.consumo_km_l, 5);
    assert.equal(d.totais.sem_consumo, d.veiculos.filter((y) => !y.consumo_km_l).length);
    assert.ok(d.totais.sem_consumo < d.veiculos.length, 'o veículo com consumo não conta como "sem consumo"');
    // km ÷ consumo × preço + horas paradas ligado × litros/h × preço (o km da resposta vem arredondado a 100 m).
    assert.ok(Math.abs(x.custo_centavos - ((x.km / 5) * 600 + (x.ocioso_s / 3600) * 1.0 * 600)) <= 10, `custo ${x.custo_centavos}`);
    assert.ok(x.nota >= 0 && x.nota <= 100);

    // Ficha do J16: a empresa consulta; os ajustes são da equipe da plataforma; o operador só vê.
    const ficha = await api.get(`${base()}/veiculos/${veiculo}/equipamento`, operador);
    assert.equal(ficha.status, 200);
    assert.ok(ficha.dados.perfis.padrao);
    assert.equal((await api.post(`${base()}/veiculos/${veiculo}/equipamento`, { ajuste: 'status' }, cliente)).status, 201, 'a empresa consulta');
    assert.equal((await api.post(`${base()}/veiculos/${veiculo}/equipamento`, { ajuste: 'perfil', valor: 'precisao' }, cliente)).status, 403, 'o ajuste é da plataforma');
    assert.equal((await api.post(`${base()}/veiculos/${veiculo}/equipamento`, { ajuste: 'status' }, operador)).status, 403);
    assert.equal((await api.post(`${base()}/veiculos/${veiculo}/equipamento`, { ajuste: 'xpto' }, master)).status, 422);
    const perfil = await api.post(`${base()}/veiculos/${veiculo}/equipamento`, { ajuste: 'perfil', valor: 'precisao' }, master);
    assert.equal(perfil.status, 201);
    assert.deepEqual(db.prepare(`SELECT texto FROM comandos WHERE id IN (${perfil.dados.comandos.join(',')}) ORDER BY id`).all().map((c) => c.texto), ['TIMER,10,60#', 'HBT,10,60#']);
    assert.equal(db.prepare('SELECT perfil FROM rastreadores WHERE id = ?').get(rastreador).perfil, 'precisao');

    // App do motorista: a senha é guardada com hash e a lista de motoristas não devolve o hash.
    const m = await api.post(`${base()}/motoristas`, { nome: 'Zé do App', cpf: '153.509.460-56' }, cliente);
    assert.equal(m.status, 201);
    assert.equal((await api.put(`${base()}/motoristas/${m.dados.id}/app`, { senha: '12a4' }, cliente)).status, 422);
    assert.equal((await api.put(`${base()}/motoristas/${m.dados.id}/app`, { senha: '4321' }, cliente)).status, 204);
    const lista = (await api.get(`${base()}/motoristas`, cliente)).dados;
    const ze = lista.find((y) => y.id === m.dados.id);
    assert.equal(ze.app, true);
    assert.ok(lista.every((y) => !('senha_hash' in y)), 'o hash da senha não sai do servidor');
    assert.equal((await api.post('/motorista/login', { cpf: '15350946056', senha: '4321' })).status, 200);
    assert.equal((await api.post('/motorista/login', { cpf: '15350946056', senha: '0000' })).status, 401);
  });

  await t.test('app do motorista: QR do veículo, SOS, checklist com foto, abastecimento, avaria, nota e avisos no celular', async () => {
    const db = api.db;
    const push = require('../server/lib/push');
    const condutores = require('../server/lib/condutores');
    const enviados = [];
    push.definirEnvio(async (inscricao, corpo, opcoes) => {
      enviados.push({ inscricao, corpo: JSON.parse(corpo), opcoes });
      if (inscricao.endpoint.endsWith('/sumiu')) { const e = new Error('Gone'); e.statusCode = 410; throw e; }
    });
    try {
      const login = await api.post('/motorista/login', { cpf: '15350946056', senha: '4321' });
      const tk = login.dados.token;
      const ze = db.prepare("SELECT id FROM motoristas WHERE cpf = '15350946056'").get().id;
      const mot = (metodo, c, b) => api.req(metodo, `/motorista${c}`, b, tk);
      // Sem veículo: o checklist pede para escanear o QR.
      assert.match((await mot('POST', '/checklists', { itens: [] })).dados.erro, /Escaneie o QR code/);

      // QR code do veículo: o painel gera; o motorista escaneia e assume.
      const qr = (await api.get(`${base()}/veiculos/${veiculo}/qr`, cliente)).dados;
      assert.match(qr.svg, /^<svg/);
      const codigo = qr.link.split('#veiculo=')[1];
      assert.ok(codigo && codigo.length >= 10);
      assert.ok(!(await api.get(`${base()}/veiculos`, cliente)).dados.some((x) => 'codigo_qr' in x), 'o código não vai na lista');
      assert.equal((await mot('GET', `/qr/${codigo}`)).dados.placa, 'ABC1D23');
      assert.equal((await mot('GET', '/qr/naoexiste123')).status, 404);
      assert.equal((await mot('POST', '/assumir', { codigo })).status, 201);
      const eu = (await mot('GET', '/eu')).dados;
      assert.equal(eu.veiculos[0].placa, 'ABC1D23');
      assert.ok(eu.veiculos[0].assumido_em);
      assert.equal(eu.checklist_itens.length, 8);
      assert.equal((await api.get(`${base()}/veiculos`, cliente)).dados.find((x) => x.id === veiculo).condutor, 'Zé do App');
      // Trechos: antes do QR, o motorista fixo; depois, quem assumiu.
      const vv = db.prepare('SELECT * FROM veiculos WHERE id = ?').get(veiculo);
      const tr = condutores.trechos(db, vv, '2000-01-01T00:00:00.000Z', '2100-01-01T00:00:00.000Z');
      assert.deepEqual(tr.map((x) => x.motorista_id), [vv.motorista_id, ze]);

      // SOS com a localização do celular: vira alerta de pânico (e não duplica em menos de 1 minuto).
      const sos = await mot('POST', '/sos', { lat: -23.6, lng: -46.7 });
      assert.equal(sos.status, 201);
      const al = db.prepare("SELECT * FROM alertas WHERE veiculo_id = ? AND tipo = 'panico' ORDER BY id DESC LIMIT 1").get(veiculo);
      assert.match(al.mensagem, /SOS pelo app do motorista: Zé do App/);
      assert.equal(al.lat, -23.6);
      assert.equal((await mot('POST', '/sos', {})).dados.repetido, true);

      // Checklist: todos os itens respondidos; um problema reprova; a foto fica guardada e o painel abre.
      const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, 1)]).toString('base64');
      assert.equal((await mot('POST', '/checklists', { itens: [{ id: 'pneus', ok: true }] })).status, 422);
      const itens = eu.checklist_itens.map((i) => ({ id: i.id, ok: i.id !== 'pneus', obs: i.id === 'pneus' ? 'estepe murcho' : undefined }));
      assert.equal((await mot('POST', '/checklists', { itens, km: 1, fotos: [Buffer.from('não é foto').toString('base64')] })).status, 422);
      const grande = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(1_600_000)]).toString('base64');
      assert.match((await mot('POST', '/checklists', { itens, km: 1, fotos: [grande] })).dados.erro, /grande demais/, 'corpo grande passa do limite geral e a foto é recusada pelo tamanho');
      // km e as 4 fotos (frente, traseira, lado do motorista e lado do passageiro) são obrigatórios (direto na regra, para não gastar o limite de envios por minuto)
      const regraCk = (d) => () => require('../server/lib/diario').checklist(api.db, { id: 0 }, { id: 0, empresa_id: 0 }, d);
      assert.throws(regraCk({ itens }), /Informe o km do painel/);
      assert.throws(regraCk({ itens, km: 120500, fotos: [`data:image/jpeg;base64,${jpeg}`] }), /4 fotos/);
      const ck = await mot('POST', '/checklists', { itens, km: 120500, fotos: Array(4).fill(`data:image/jpeg;base64,${jpeg}`) });
      assert.equal(ck.status, 201);
      assert.equal(ck.dados.aprovado, false);
      const lista = (await api.get(`${base()}/checklists?reprovados=1`, operador)).dados.checklists;
      assert.equal(lista[0].motorista, 'Zé do App');
      assert.equal(lista[0].itens.find((i) => i.id === 'pneus').obs, 'estepe murcho');
      const foto = await fetch(`${api.raiz}/api${base()}/fotos/${lista[0].fotos[0]}`, { headers: { Authorization: `Bearer ${cliente}` } });
      assert.equal(foto.status, 200);
      assert.equal(foto.headers.get('content-type'), 'image/jpeg');
      assert.equal((await api.get(`/empresas/${outra}/fotos/${lista[0].fotos[0]}`, master)).status, 404, 'foto de outra empresa não abre');

      // Abastecimento: entra no consumo real e no valor abastecido da tela de Custos.
      const ab = await mot('POST', '/abastecimentos', { litros: '40,5', valor_centavos: 25_000, km: 120_600, posto: 'Posto Centro' });
      assert.equal(ab.status, 201);
      assert.equal(ab.dados.preco_litro_centavos, 617);
      const dsp = (await api.get(`${base()}/desempenho`, cliente)).dados;
      const xv = dsp.veiculos.find((y) => y.id === veiculo);
      assert.equal(xv.abastecido_centavos, 25_000);
      assert.equal(xv.litros_abastecidos, 40.5);
      if (xv.km > 0) assert.equal(xv.consumo_real_km_l, Math.round((xv.km / 40.5) * 10) / 10);
      assert.equal(dsp.totais.abastecido_centavos, 25_000);
      assert.equal((await api.get(`${base()}/abastecimentos`, cliente)).dados.abastecimentos[0].posto, 'Posto Centro');

      // Avaria: aberta → resolvida pelo gestor; o operador só vê.
      const av = await mot('POST', '/avarias', { descricao: 'Retrovisor quebrado', gravidade: 'media' });
      assert.equal(av.status, 201);
      assert.equal((await api.get(`${base()}/avarias`, operador)).dados.avarias[0].descricao, 'Retrovisor quebrado');
      assert.equal((await api.put(`${base()}/avarias/${av.dados.id}`, { status: 'resolvida' }, operador)).status, 403);
      assert.equal((await api.put(`${base()}/avarias/${av.dados.id}`, { status: 'resolvida', observacao: 'Trocado' }, cliente)).status, 204);
      assert.equal((await api.get(`${base()}/avarias?status=abertas`, cliente)).dados.avarias.length, 0);
      assert.equal((await api.get(`${base()}/avarias?status=resolvidas`, cliente)).dados.avarias[0].resolvida_por_nome, 'Gestora');
      const hist = (await mot('GET', '/historico')).dados;
      assert.deepEqual([hist.checklists.length, hist.abastecimentos.length, hist.avarias.length], [1, 1, 1]);

      // Minha nota: a posição no ranking só aparece se a empresa permitir.
      const n1 = (await mot('GET', '/nota?periodo=mes')).dados;
      assert.equal(n1.periodo, 'mes');
      assert.equal(n1.posicao, null);
      assert.ok(n1.dicas.length >= 1);
      assert.ok((await api.put(`${base()}/configuracoes`, { app_ranking: true }, cliente)).status < 300);
      const n2 = (await mot('GET', '/nota?periodo=mes')).dados;
      assert.ok(n2.posicao && n2.posicao.lugar >= 1, JSON.stringify(n2));

      // Avisos no celular: inscreve o aparelho; o aviso sai assinado; aparelho que sumiu (410) sai da lista.
      assert.equal((await mot('POST', '/avisos', { endpoint: 'http://inseguro', keys: { p256dh: 'a', auth: 'b' } })).status, 422);
      assert.equal((await mot('POST', '/avisos', { endpoint: 'https://10.0.0.5:8443/admin', keys: { p256dh: 'chave', auth: 'segredo' } })).status, 422, 'só serviços de aviso conhecidos');
      assert.equal((await mot('POST', '/avisos', { endpoint: 'https://fcm.googleapis.com/fcm/send/ok', keys: { p256dh: 'chave', auth: 'segredo' } })).status, 201);
      assert.equal((await mot('POST', '/avisos', { endpoint: 'https://fcm.googleapis.com/fcm/send/sumiu', keys: { p256dh: 'chave', auth: 'segredo' } })).status, 201);
      assert.equal((await mot('GET', '/eu')).dados.avisos.inscrito, true);
      assert.equal(await push.enviar(db, ze, { titulo: 'Teste', texto: 'Olá' }), 1);
      assert.equal(enviados.length, 2);
      assert.ok(enviados[0].opcoes.vapidDetails.publicKey && enviados[0].opcoes.vapidDetails.privateKey);
      assert.equal(enviados[0].corpo.titulo, 'Teste');
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM push_inscricoes WHERE motorista_id = ?').get(ze).n, 1);
      assert.ok(!JSON.stringify((await api.get('/master/configuracoes', master)).dados).includes(enviados[0].opcoes.vapidDetails.privateKey), 'a chave privada não aparece no painel');

      // Devolver: o veículo volta ao motorista fixo.
      assert.equal((await mot('POST', '/devolver', {})).status, 204);
      assert.equal((await mot('GET', '/eu')).dados.veiculos.length, 0);
    } finally {
      push.definirEnvio(null);
    }
  });

  await t.test('modo roubo: corte sem resposta do aparelho volta a esperar a próxima posição segura', async () => {
    const db = api.db;
    db.prepare('UPDATE veiculos SET velocidade_kmh = 0, ignicao = 0, posicao_em = ? WHERE id = ?').run(new Date().toISOString(), veiculo);
    const r = await api.post(`${base()}/veiculos/${veiculo}/roubo`, { confirmacao: 'ABC1D23' }, cliente);
    assert.equal(r.status, 201);
    assert.equal(r.dados.status, 'bloqueio_enviado', 'parado: o corte sai na hora');
    const oc = db.prepare('SELECT * FROM ocorrencias WHERE id = ?').get(r.dados.id);
    // O aparelho não respondeu dentro do prazo: a manutenção expira o comando e a ocorrência volta a "aguardando".
    db.prepare("UPDATE comandos SET criado_em = ? WHERE id = ?").run(new Date(Date.now() - 100 * 3_600_000).toISOString(), oc.comando_id);
    const m = manutencao(db);
    assert.ok(m.expirados >= 1);
    assert.equal(db.prepare('SELECT status FROM ocorrencias WHERE id = ?').get(oc.id).status, 'aguardando');
    assert.match(db.prepare('SELECT texto FROM ocorrencia_eventos WHERE ocorrencia_id = ? ORDER BY id DESC LIMIT 1').get(oc.id).texto, /não respondeu ao corte/);
    assert.equal((await api.post(`${base()}/roubo/${oc.id}/encerrar`, { desbloquear: false }, cliente)).status, 204);
  });

  await t.test('robustez da API: corpo ausente, listas no lugar de texto, limite de tentativas e dados internos', async () => {
    // Sem corpo ou com um valor solto: resposta 4xx, nunca 500.
    const semCorpo = await fetch(`${api.raiz}/api/auth/login`, { method: 'POST' });
    assert.equal(semCorpo.status, 401);
    const solto = await fetch(`${api.raiz}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '"texto"' });
    assert.equal(solto.status, 400);
    // Lista onde se espera texto: 422 (antes passava pela regex e quebrava no banco).
    assert.equal((await api.post(`${base()}/cercas`, { nome: 'X', tipo: 'circulo', lat: -23.5, lng: -46.6, raio_m: 100, cor: ['#aabbcc'] }, cliente)).status, 422);
    assert.equal((await api.put(`${base()}/veiculos/${veiculo}/agenda`, { dias: '12345', inicio: ['23:00'], fim: '06:00' }, cliente)).status, 422);
    assert.equal((await api.post(`${base()}/veiculos`, { placa: ['ABC1D23'] }, cliente)).status, 422);
    assert.equal((await api.post(`${base()}/veiculos/${veiculo}/equipamento`, { ajuste: 'perfil', valor: ['padrao'] }, master)).status, 422);
    assert.equal((await api.post(`${base()}/veiculos/${veiculo}/equipamento`, { ajuste: 'servidor' }, master)).status, 422);
    assert.equal((await api.post(`${base()}/veiculos/${veiculo}/equipamento`, { ajuste: 'constructor' }, master)).status, 422);
    assert.equal((await api.post(`${base()}/veiculos/${veiculo}/equipamento`, { ajuste: 'servidor', valor: { host: '10.0.0.1', porta: 5023 } }, master)).status, 201);
    // O código do QR não sai no detalhe do veículo (só na rota do QR, para gestores).
    assert.ok(!('codigo_qr' in (await api.get(`${base()}/veiculos/${veiculo}`, cliente)).dados));
    assert.equal((await api.get(`${base()}/veiculos/${veiculo}/qr`, operador)).status, 403);
    // Só o master mexe no plano; o suporte segue editando o cadastro.
    assert.equal((await api.post(`${base()}/usuarios`, { nome: 'Sup', email: 'sup@plataforma.com', senha: 'senha-do-sup', perfil: 'suporte' }, cliente)).status, 422);
    assert.equal((await api.post('/master/usuarios', { nome: 'Sup', email: 'sup@plataforma.com', senha: 'senha-do-sup', perfil: 'suporte' }, master)).status, 403, 'conta da plataforma pede a senha de quem cria');
    assert.equal((await api.post('/master/usuarios', { nome: 'Sup', email: 'sup@plataforma.com', senha: 'senha-do-sup', perfil: 'suporte', confirmacao: 'master123' }, master)).status, 201);
    const suporte = await api.login('sup@plataforma.com', 'senha-do-sup');
    // Diagnóstico do servidor: só o master, consultas fixas, sem segredo na resposta.
    assert.equal((await api.get('/master/sistema/diagnostico', suporte)).status, 403);
    assert.equal((await api.get('/master/sistema/diagnostico', cliente)).status, 403);
    const diag = await api.get('/master/sistema/diagnostico', master);
    assert.equal(diag.status, 200);
    assert.match(diag.dados.texto, /Servidor web instalado/);
    assert.ok(!diag.dados.texto.includes(require('../server/config').secret), 'sem segredo');
    // Segurança: o suporte não cria acessos na empresa; ninguém troca a própria senha pelo cadastro de usuários.
    assert.equal((await api.post(`${base()}/usuarios`, { nome: 'Porta', email: 'porta@rota.com', senha: 'senha-qualquer', perfil: 'cliente' }, suporte)).status, 403);
    assert.equal((await api.post(`${base()}/chaves`, { nome: 'x' }, suporte)).status, 403);
    const eu = (await api.get('/auth/me', cliente)).dados.usuario.id;
    assert.equal((await api.put(`${base()}/usuarios/${eu}`, { senha: 'outra-senha-123' }, cliente)).status, 422);
    assert.equal((await api.put(`${base()}/usuarios/${eu}`, { ativo: 0 }, cliente)).status, 422, 'não se desativa (nem com 0)');
    const euMaster = (await api.get('/auth/me', master)).dados.usuario.id;
    assert.equal((await api.patch(`/master/usuarios/${euMaster}`, { senha: 'outra-senha-123' }, master)).status, 422);
    // Trocar a senha derruba as sessões antigas; quem trocou segue com o token novo.
    await api.post(`${base()}/usuarios`, { nome: 'Troca', email: 'troca@rota.com', senha: 'senha-antiga-1', perfil: 'operador' }, cliente);
    const tAntigo = await api.login('troca@rota.com', 'senha-antiga-1');
    const outraSessao = await api.login('troca@rota.com', 'senha-antiga-1');
    const troca = await api.post('/auth/senha', { atual: 'senha-antiga-1', nova: 'senha-nova-22' }, tAntigo);
    assert.equal(troca.status, 200);
    assert.equal((await api.get('/auth/me', outraSessao)).status, 401, 'sessão antiga cai');
    assert.equal((await api.get('/auth/me', troca.dados.token)).status, 200);
    // Empresa só pelo número puro; comando livre só consulta, sem letra "parecida" nem ajuste do aparelho.
    assert.equal((await api.get(`/empresas/${empresa}.0/dashboard`, cliente)).status, 404);
    const livre = (texto, quem = cliente) => api.post(`${base()}/veiculos/${veiculo}/comandos`, { tipo: 'personalizado', texto }, quem);
    assert.equal((await livre('\u0152ELAY,1#')).status, 422, 'Œ viraria R no fio');
    assert.equal((await livre('SERVER,1,evil.example,5023,0#')).status, 403);
    assert.equal((await livre('#SERVER,1,evil.example,5023,0#')).status, 403);
    assert.equal((await livre('CENTER,A,11999990000#')).status, 403);
    assert.equal((await livre('RELAY1#', master)).status, 422, 'corte nunca por texto livre');
    // Trava por conta: 5 senhas erradas seguidas e a conta descansa; o acerto zera.
    const { criarTrava } = require('../server/lib/tentativas');
    const trava = criarTrava({ maximo: 5, bloqueioMs: 60_000 });
    for (let i = 0; i < 4; i++) trava.falhou('m:1');
    trava.conferir('m:1'); trava.acertou('m:1');
    for (let i = 0; i < 5; i++) trava.falhou('m:1');
    assert.throws(() => trava.conferir('m:1'), /senhas erradas/);
    trava.conferir('m:2');
    assert.equal((await api.put(`/master/empresas/${empresa}`, { mensalidade_centavos: 100 }, suporte)).status, 403);
    assert.ok((await api.put(`/master/empresas/${empresa}`, { telefone: '11999990000' }, suporte)).status < 300);
    assert.equal((await api.post('/master/empresas', { nome: 'Nova', limite_veiculos: 1, mensalidade_centavos: 100 }, suporte)).status, 403);
    // O limite de tentativas do código vale também com maiúsculas e barra final.
    let bloqueado = 0;
    for (let i = 0; i < 25; i++) {
      const r = await api.post(`${base()}/Liberacoes/Consultar/`, { codigo: '000000' }, cliente);
      if (r.status === 429) bloqueado++;
    }
    assert.ok(bloqueado >= 4, `o limite por minuto tem de valer para o caminho em maiúsculas (${bloqueado} bloqueadas)`);
    // Posição pelo endereço público do celular com o IMEI de um GT06 é ignorada.
    const antes = api.db.prepare('SELECT COUNT(*) AS n FROM posicoes WHERE veiculo_id = ?').get(veiculo).n;
    await api.osmand({ id: IMEI, lat: -10, lon: -50, timestamp: Math.floor(Date.now() / 1000) });
    assert.equal(api.db.prepare('SELECT COUNT(*) AS n FROM posicoes WHERE veiculo_id = ?').get(veiculo).n, antes);
  });

  await t.test('bloqueio da empresa e exclusão', async () => {
    assert.equal((await api.post(`/master/empresas/${empresa}/bloquear`, { motivo: 'Inadimplente' }, master)).status, 204);
    assert.equal((await api.get(`${base()}/mapa`, cliente)).status, 401);
    const antes = api.db.prepare('SELECT COUNT(*) AS n FROM posicoes').get().n;
    await api.osmand({ id: app.imei, lat: -23.5, lon: -46.6 });
    assert.equal(api.db.prepare('SELECT COUNT(*) AS n FROM posicoes').get().n, antes, 'empresa bloqueada não grava posições');
    assert.equal((await api.post(`/master/empresas/${empresa}/desbloquear`, {}, master)).status, 204);
    const dash = (await api.get('/master/dashboard', master)).dados;
    assert.equal(dash.faturamento_mensal_centavos, 2 * 5990);
    assert.equal(dash.desconhecidos, 1);
    // Financeiro: o valor de cada cliente e o total batem com o faturamento do dashboard; a planilha sai em CSV; só o master vê.
    const fin = (await api.get('/master/financeiro', master)).dados;
    assert.equal(fin.resumo.faturamento_mensal_centavos, dash.faturamento_mensal_centavos);
    const linhaFin = fin.clientes.find((c) => c.id === empresa);
    assert.equal(linhaFin.veiculos, 2);
    assert.equal(linhaFin.total_centavos, 2 * 5990);
    const planilha = await api.get('/master/financeiro?csv=1', master);
    assert.match(planilha.headers.get('content-type'), /text\/csv/);
    assert.match(planilha.dados, /Transportes Rota Ltda;.*;2;.*;59,90;119,80/);
    assert.equal((await api.get('/master/financeiro', cliente)).status, 403);
    assert.equal((await api.get('/master/diagnostico', master)).status, 200);
    assert.equal((await api.del(`/master/empresas/${empresa}`, { confirmacao: 'errado' }, master)).status, 422);
    assert.equal((await api.del(`/master/empresas/${empresa}`, { confirmacao: 'Transportes Rota Ltda' }, master)).status, 204);
    assert.equal(api.db.prepare('SELECT empresa_id FROM rastreadores WHERE id = ?').get(rastreador).empresa_id, null, 'rastreador volta ao estoque');
    assert.equal((await api.integracao(chave).get('/veiculos')).status, 401);
  });
});

// Empresa de demonstração oculta: o dono entra no app do motorista e vê tudo preenchido, mas ela não aparece para o master.
test('demonstração: motorista demo oculto, só para pré-visualizar o app', async () => {
  const { abrir } = require('../server/db');
  const { criarApp } = require('../server/app');
  const anterior = process.env.NODE_ENV;
  delete process.env.NODE_ENV; // fora do modo de teste a empresa demo é semeada
  let db;
  try { db = abrir(':memory:'); } finally { process.env.NODE_ENV = anterior; }
  const servidor = criarApp(db, {}).listen(0);
  await new Promise((r) => servidor.once('listening', r));
  const base = `http://127.0.0.1:${servidor.address().port}${require('../server/config').basePath}/api`;
  const req = async (m, c, corpo, tk) => {
    const resp = await fetch(base + c, { method: m, headers: { 'Content-Type': 'application/json', ...(tk ? { Authorization: `Bearer ${tk}` } : {}) }, body: corpo === undefined ? undefined : JSON.stringify(corpo) });
    const t = await resp.text(); let d = t; try { d = JSON.parse(t); } catch { /* vazio */ } return { status: resp.status, dados: d };
  };
  try {
    // O motorista demo entra com CPF 111.111.111-11 e senha 123456
    const lg = await req('POST', '/motorista/login', { cpf: '111.111.111-11', senha: '123456' });
    assert.equal(lg.status, 200);
    const eu = (await req('GET', '/motorista/eu', undefined, lg.dados.token)).dados;
    assert.equal(eu.gestao_frota, true);
    // Antes do aceite o contrato fica aguardando e não há aluguel, só o caução
    const antes = (await req('GET', '/motorista/financeiro', undefined, lg.dados.token)).dados;
    assert.ok(!antes.faturas.some((f) => f.tipo === 'aluguel') && antes.faturas.some((f) => f.tipo === 'caucao'));
    assert.equal((await req('GET', '/motorista/contratos', undefined, lg.dados.token)).dados.contratos[0].situacao, 'aguardando_aceite');
    // Contrato no app: o motorista vê as condições e aceita; o gestor vê o aceite; mudou a condição, aceita de novo
    const ctLib = require('../server/lib/contratos');
    const tk = lg.dados.token;
    assert.deepEqual([eu.contratos, eu.contratos_pendentes], [1, 1]);
    const meus = (await req('GET', '/motorista/contratos', undefined, tk)).dados.contratos;
    assert.equal(meus.length, 1); assert.equal(meus[0].valor_centavos, 65000); assert.equal(meus[0].aceite_em, null); assert.equal(meus[0].arquivo, false);
    assert.equal((await req('GET', `/motorista/contratos/${meus[0].id}/arquivo`, undefined, tk)).status, 404, 'sem contrato assinado anexado');
    assert.equal((await req('POST', '/motorista/contratos/999999/aceite', {}, tk)).status, 404);
    const ac = await req('POST', `/motorista/contratos/${meus[0].id}/aceite`, {}, tk);
    assert.equal(ac.status, 200); assert.ok(ac.dados.aceite_em);
    assert.equal((await req('POST', `/motorista/contratos/${meus[0].id}/aceite`, {}, tk)).dados.aceite_em, ac.dados.aceite_em, 'aceitar de novo não muda a data');
    assert.equal((await req('GET', '/motorista/eu', undefined, tk)).dados.contratos_pendentes, 0);
    assert.equal((await req('GET', '/motorista/contratos', undefined, tk)).dados.contratos[0].situacao, 'vigente', 'aceitou: entrou em vigor');
    // No financeiro do app há a fatura da semana e o caução; nunca a lista inteira
    const fin = (await req('GET', '/motorista/financeiro', undefined, tk)).dados;
    assert.ok(fin.faturas.some((f) => f.tipo === 'aluguel') && fin.faturas.some((f) => f.tipo === 'caucao'));
    assert.equal(fin.faturas.filter((f) => f.tipo === 'aluguel').length, 1, 'só a fatura da semana');
    assert.ok(fin.resumo.atrasadas >= 1 && fin.contratos.length === 1);
    const empD = db.prepare('SELECT empresa_id FROM contratos WHERE id = ?').get(meus[0].id).empresa_id;
    const gravado = db.prepare('SELECT aceite_ip, aceite_dispositivo FROM contratos WHERE id = ?').get(meus[0].id);
    assert.ok(gravado.aceite_ip, 'guarda o endereço do aceite');
    assert.equal(ctLib.resumo(db, empD).aguardando_aceite, 0);
    ctLib.atualizar(db, empD, meus[0].id, { observacao: 'Combinado: lavagem semanal por conta do motorista.' }, null);
    assert.ok(ctLib.buscar(db, empD, meus[0].id).aceite_em, 'mudar só a observação mantém o aceite');
    ctLib.atualizar(db, empD, meus[0].id, { valor_centavos: 70000 }, null);
    assert.equal(ctLib.buscar(db, empD, meus[0].id).aceite_em, null, 'mudou o aluguel: precisa aceitar de novo');
    assert.equal(ctLib.resumo(db, empD).aguardando_aceite, 1);
    await req('POST', `/motorista/contratos/${meus[0].id}/aceite`, {}, tk);
    ctLib.definirRenovacao(db, empD, meus[0].id, true);
    assert.equal(ctLib.buscar(db, empD, meus[0].id).aceite_em, null, 'mudou a renovação: precisa aceitar de novo');
    // Checklist: o km do painel atualiza o hodômetro do veículo sem rastreador (só para a frente)
    const diario = require('../server/lib/diario');
    const vd = db.prepare('SELECT v.* FROM veiculos v JOIN empresas e ON e.id = v.empresa_id WHERE e.demo = 1').get();
    const md = db.prepare('SELECT id, nome FROM motoristas WHERE empresa_id = ?').get(vd.empresa_id);
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]).toString('base64');
    const itensD = diario.ITENS_CHECKLIST.map((i) => ({ id: i.id, ok: true }));
    diario.checklist(db, md, vd, { itens: itensD, km: 45210, fotos: Array(4).fill(`data:image/jpeg;base64,${jpg}`) });
    assert.equal(db.prepare('SELECT hodometro_m FROM veiculos WHERE id = ?').get(vd.id).hodometro_m, 45_210_000, 'km do checklist vai para o hodômetro');
    diario.checklist(db, md, { ...vd, hodometro_m: 45_210_000 }, { itens: itensD, km: 40000, fotos: Array(4).fill(`data:image/jpeg;base64,${jpg}`) });
    assert.equal(db.prepare('SELECT hodometro_m FROM veiculos WHERE id = ?').get(vd.id).hodometro_m, 45_210_000, 'km menor não volta o hodômetro');
    // O master não enxerga a empresa demo em lugar nenhum
    const master = (await req('POST', '/auth/login', { email: 'master@rastreador.com.br', senha: 'master123' })).dados.token;
    assert.ok(master, 'master criado');
    const empresas = (await req('GET', '/master/empresas', undefined, master)).dados;
    assert.ok(Array.isArray(empresas) && !empresas.some((e) => e.demo || /Demonstra/i.test(e.nome)), 'demo fora da lista de empresas');
    const dash = (await req('GET', '/master/dashboard', undefined, master)).dados;
    assert.equal(Object.values(dash.empresas).reduce((s, n) => s + n, 0), 0, 'demo não conta no total de empresas');
    assert.ok(!dash.top_empresas.some((e) => /Demonstra/i.test(e.nome)));
  } finally { await new Promise((r) => servidor.close(r)); }
});
