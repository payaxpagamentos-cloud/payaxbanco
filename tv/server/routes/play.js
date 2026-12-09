'use strict';

const { Router } = require('express');
const config = require('../config');
const { ErroNegocio, naoEncontrado } = require('../lib/erros');
const assinaturas = require('../lib/assinaturas');
const catalogo = require('../lib/catalogo');
const player = require('../lib/player');
const relay = require('../lib/relay');
const aovivo = require('../lib/aovivo');
const midia = require('../lib/midia');
const versoes = require('../lib/versoes');
const qualidades = require('../lib/qualidades');
const epg = require('../lib/epg');
const v = require('../lib/validacao');
const monitoramento = require('../lib/monitoramento');

const baseApi = () => `${config.basePath}/api`;

// O que o teste de conexão do aparelho baixa: bytes ao acaso, que nenhum proxy consegue encolher
// (com zeros, a compressão do caminho faria qualquer conexão parecer rápida).
const LASTRO_DA_SONDA = require('node:crypto').randomBytes(256 * 1024);

/**
 * Reprodução. O que precisa de sessão (abrir, sinal de vida, fechar) usa o token da conta;
 * o que o player pede sozinho (lista HLS, pedaços do sinal, vídeo e legenda) usa o token
 * de reprodução assinado, que vai na URL e vale por poucas horas.
 */
module.exports = (db, autenticado, comPerfil) => {
  const r = Router();

  const canalDe = (id) => {
    const c = db.prepare('SELECT * FROM canais WHERE id = ? AND ativo = 1').get(v.inteiro(id, 'o canal', { min: 1 }));
    if (!c) throw naoEncontrado('Canal');
    return c;
  };

  const videoPronto = (id, oQue) => {
    const m = db.prepare("SELECT * FROM midias WHERE id = ? AND tipo = 'video' AND status = 'pronta'").get(Number(id));
    if (!m) throw new ErroNegocio(`${oQue} ainda não tem vídeo disponível.`, 409);
    return m;
  };

  /** Próximo episódio publicado e com vídeo (para o "próximo episódio" no fim da reprodução). */
  const proximoEpisodio = (tituloId, episodioId) => db.prepare(`SELECT e.id, e.numero, e.nome, e.duracao_s, e.thumb_midia_id AS thumb, tm.numero AS temporada
    FROM episodios e JOIN temporadas tm ON tm.id = e.temporada_id
    WHERE e.titulo_id = ? AND e.situacao = 'publicado' AND e.video_midia_id IS NOT NULL
      AND (tm.numero, e.numero) > (SELECT tm2.numero, e2.numero FROM episodios e2 JOIN temporadas tm2 ON tm2.id = e2.temporada_id WHERE e2.id = ?)
    ORDER BY tm.numero, e.numero LIMIT 1`).get(Number(tituloId), Number(episodioId)) ?? null;

  const legendasDe = (tituloId, episodioId, token) => db.prepare(`SELECT id, idioma, rotulo, padrao, midia_id FROM legendas
    WHERE (titulo_id = ? AND episodio_id IS NULL) OR episodio_id = ? ORDER BY padrao DESC, rotulo`).all(Number(tituloId) || -1, Number(episodioId) || -1)
    .map((l) => ({ id: l.id, idioma: l.idioma, rotulo: l.rotulo, padrao: Boolean(l.padrao), url: `${baseApi()}/play/legenda/${l.midia_id}?t=${encodeURIComponent(token)}` }));

  /** Abre uma tela: confere assinatura, classificação, plano e limite de telas simultâneas. */
  r.post('/abrir', autenticado, comPerfil, async (req, res) => {
    const acesso = assinaturas.exigirAcesso(db, req.usuario);
    const perfil = req.perfilView;
    const d = req.body;
    const tipo = v.opcao(d.tipo, 'o tipo de reprodução', player.TIPOS);
    const dispositivo = v.opcional(d.dispositivo, 'o aparelho', 120);

    if (tipo === 'canal') {
      const canal = canalDe(d.canal_id);
      catalogo.conferirPermissao(db, { item: canal, tipo: 'canal', perfil, acesso });
      if (canal.fonte === 'embed' ? !canal.url_embed : !canal.url_hls) {
        throw new ErroNegocio('Este canal ainda não tem sinal cadastrado. Fale com o atendimento.', 409, { motivo: 'sem_sinal' });
      }
      // RTMP/SRT: é aqui que o canal entra no ar. A conversão só roda para canal que alguém
      // está assistindo, então abrir a tela é o que liga o sinal — e esperamos o primeiro
      // pedaço antes de responder, para o player não receber uma lista vazia.
      if (canal.fonte === 'rtmp' && !await aovivo.garantir(canal, db)) {
        const sit = aovivo.situacao(canal.id);
        // Origem sem sinal: o motivo é outro ('fora_do_ar') para o app parar de insistir e dizer
        // isso na hora. Com 'aquecendo' para os dois casos, o app tentava de novo por 45 s com
        // "Entrando no ar…" na tela — e, no fim, fechava a espera sem dizer nada.
        if (sit.erro) {
          throw new ErroNegocio(`${canal.nome} está fora do ar no momento: o sinal não está chegando do fornecedor. Tente de novo em alguns minutos.`,
            503, { motivo: 'fora_do_ar' });
        }
        throw new ErroNegocio('Este canal está entrando no ar. Tente de novo em alguns segundos.', 503, { motivo: 'aquecendo' });
      }
      const { sessao, token } = player.abrirSessao(db, { usuario: req.usuario, perfil, acesso, tipo, canal, dispositivo, ip: req.ip });
      const noAr = epg.noAr(db, canal.id);
      return res.status(201).json({
        sessao_id: sessao.id,
        token,
        ao_vivo: true,
        // 'embed' abre o player oficial da emissora; 'hls' toca no nosso player.
        // Canal em RTMP/SRT sempre sai pela nossa lista: o endereço da origem não é tocável
        // por player nenhum, e ele nem aparece para o assinante.
        fonte: canal.fonte === 'embed'
          ? { tipo: 'embed', url: canal.url_embed, nossos_servidores: false, emissora: true }
          : canal.fonte === 'rtmp' || (canal.relay && config.relay.ligado)
            // `atraso_s`: a que distância do ar o player deve ficar neste canal (TV aberta com
            // atraso escolhido no painel). Só vai quando a conversão que está no ar guarda vídeo
            // suficiente para isso — ver `atrasoNoAr`.
            ? { tipo: 'hls', url: `${baseApi()}/play/canal/${canal.id}/lista.m3u8?t=${encodeURIComponent(token)}`, nossos_servidores: true,
              ...(canal.fonte === 'rtmp' && aovivo.atrasoNoAr(canal.id) ? { atraso_s: aovivo.atrasoNoAr(canal.id) } : {}) }
            : { tipo: 'hls', url: canal.url_hls, nossos_servidores: false },
        info: {
          titulo: canal.nome,
          subtitulo: noAr ? noAr.titulo : 'Ao vivo',
          descricao: noAr?.descricao ?? canal.descricao,
          canal: { id: canal.id, nome: canal.nome, numero: canal.numero, logo: canal.logo_midia_id },
          classificacao: Math.max(canal.classificacao, noAr?.classificacao ?? 0),
          agora: noAr ? { titulo: noAr.titulo, inicio: noAr.inicio, fim: noAr.fim, andamento: epg.andamento(noAr) } : null,
        },
        legendas: [],
        retomar_s: 0,
        limites: { telas: acesso.telas, qualidade: acesso.qualidade },
      });
    }

    // Sob demanda: filme, episódio ou trailer.
    const titulo = catalogo.buscarTitulo(db, v.inteiro(d.titulo_id, 'o título', { min: 1 }));
    if (!titulo || titulo.situacao !== 'publicado') throw naoEncontrado('Título');
    catalogo.conferirPermissao(db, { item: titulo, tipo: 'titulo', perfil, acesso });

    let episodio = null;
    let m;
    if (tipo === 'episodio') {
      episodio = db.prepare("SELECT e.*, tm.numero AS temporada FROM episodios e JOIN temporadas tm ON tm.id = e.temporada_id WHERE e.id = ? AND e.titulo_id = ? AND e.situacao = 'publicado'")
        .get(v.inteiro(d.episodio_id, 'o episódio', { min: 1 }), titulo.id);
      if (!episodio) throw naoEncontrado('Episódio');
      m = videoPronto(episodio.video_midia_id, 'Este episódio');
    } else if (tipo === 'trailer') {
      m = videoPronto(titulo.trailer_midia_id, 'Este título');
    } else {
      if (titulo.tipo !== 'filme') throw new ErroNegocio('Este título é uma série: escolha um episódio.', 422);
      m = videoPronto(titulo.video_midia_id, 'Este filme');
    }

    // Menu de qualidades: a versão principal mais as cadastradas (SD, HD, Full HD, 4K).
    const alvo = episodio ? { episodioId: episodio.id } : { tituloId: titulo.id };
    const { lista, escolhida } = tipo === 'trailer'
      ? { lista: [], escolhida: null }
      : versoes.menu(db, { ...alvo, principal: m, limitePlano: acesso.qualidade });
    const tocando = escolhida ? db.prepare('SELECT * FROM midias WHERE id = ?').get(escolhida.midia_id) : m;

    const { sessao, token } = player.abrirSessao(db, {
      usuario: req.usuario, perfil, acesso, tipo, titulo, episodio, midiaId: tocando.id,
      midiasPermitidas: lista.filter((q) => !q.bloqueada).map((q) => q.midia_id).concat(tocando.id),
      dispositivo, ip: req.ip,
      qualidade: escolhida?.qualidade ?? m.qualidade ?? acesso.qualidade,
    });
    const urlDaMidia = (id) => `${baseApi()}/play/video/${id}?t=${encodeURIComponent(token)}`;
    const menuQualidades = lista.map((q) => ({
      qualidade: q.qualidade,
      rotulo: qualidades.rotulo(q.qualidade),
      linha: qualidades.linha(q.qualidade),
      largura: q.largura,
      altura: q.altura,
      tamanho: q.tamanho,
      mime: q.mime,
      bloqueada: q.bloqueada,
      // A bloqueada aparece no menu, em cinza, com o aviso do plano: não ganha endereço.
      url: q.bloqueada ? null : urlDaMidia(q.midia_id),
      atual: q.midia_id === tocando.id,
    }));
    const retomar = tipo === 'trailer' ? 0 : player.retomarEm(db, perfil.id, titulo.id, episodio?.id ?? 0);
    res.status(201).json({
      sessao_id: sessao.id,
      token,
      ao_vivo: false,
      fonte: { tipo: 'video', url: urlDaMidia(tocando.id), mime: tocando.mime, duracao_s: tocando.duracao_s, qualidade: escolhida?.qualidade ?? tocando.qualidade },
      qualidades: menuQualidades,
      info: {
        titulo: titulo.nome,
        subtitulo: episodio ? `T${episodio.temporada} E${episodio.numero} · ${episodio.nome}` : tipo === 'trailer' ? 'Trailer' : null,
        descricao: episodio?.sinopse ?? titulo.sinopse,
        titulo_id: titulo.id,
        episodio_id: episodio?.id ?? null,
        classificacao: titulo.classificacao,
        capa: titulo.capa_midia_id,
      },
      legendas: tipo === 'trailer' ? [] : legendasDe(titulo.id, episodio?.id, token),
      retomar_s: retomar,
      proximo_episodio: episodio ? proximoEpisodio(titulo.id, episodio.id) : null,
      download: acesso.downloads && tipo !== 'trailer' ? `${baseApi()}/play/baixar/${tocando.id}?t=${encodeURIComponent(token)}` : null,
      limites: { telas: acesso.telas, qualidade: acesso.qualidade },
    });
  });

  /** Sinal de vida da tela: segura a vaga do plano e guarda onde o assinante parou. */
  r.post('/ping', autenticado, (req, res) => res.json(player.ping(db, req.usuario.id, v.inteiro(req.body.sessao_id, 'a tela', { min: 1 }), {
    segundos: req.body.segundos ?? null,
    posicao: req.body.posicao ?? null,
    duracao: req.body.duracao ?? null,
    qualidade: req.body.qualidade ?? null,
  })));

  /**
   * O aparelho avisa que o vídeo travou (ao voltar, ou ao fechar ainda travado). O servidor
   * cruza o horário com o que viu no canal e em si mesmo e guarda a causa provável — é o que a
   * tela Monitoramento do painel mostra. Uma vez a cada 15 s por tela, no máximo.
   */
  const ultimoAviso = new Map();
  r.post('/travamento', autenticado, (req, res) => {
    const sessaoId = v.inteiro(req.body.sessao_id, 'a tela', { min: 1 });
    const sessao = db.prepare('SELECT id, usuario_id, canal_id, titulo_id, dispositivo FROM sessoes_player WHERE id = ? AND usuario_id = ?').get(sessaoId, req.usuario.id);
    if (!sessao) throw naoEncontrado('Tela');
    const agora = Date.now();
    if (agora - (ultimoAviso.get(sessaoId) ?? 0) < 15_000) return res.status(202).json({ registrado: false });
    ultimoAviso.set(sessaoId, agora);
    if (ultimoAviso.size > 5000) ultimoAviso.clear();
    const segundos = v.inteiro(req.body.segundos, 'quanto tempo ficou parado', { min: 1, max: 6 * 3600 });
    const mbps = Number(req.body.mbps);
    const rede = {
      mbps: Number.isFinite(mbps) && mbps > 0 && mbps < 10_000 ? Math.round(mbps * 10) / 10 : null,
      tipo: /^(slow-2g|2g|3g|4g|5g|wifi|ethernet|cellular)$/.test(String(req.body.rede ?? '')) ? req.body.rede : null,
    };
    // As medidas que o aparelho tirou na hora (reserva de vídeo, teste de conexão, erros do player).
    const prova = monitoramento.lerProva(req.body.prova);
    // O aviso sai do aparelho alguns segundos depois de o vídeo voltar (ele espera o vídeo se
    // firmar e o teste de conexão terminar): `atraso_s` põe o travamento na hora em que foi.
    const atraso = Number(req.body.atraso_s);
    const fim = agora - (Number.isFinite(atraso) && atraso > 0 ? Math.min(120, atraso) * 1000 : 0);
    res.status(201).json(monitoramento.registrar(db, { sessao, segundos, rede, prova, fechou: Boolean(req.body.fechou), fim }));
  });

  r.post('/fechar', autenticado, (req, res) => {
    const sessaoId = v.inteiro(req.body.sessao_id, 'a tela', { min: 1 });
    const tela = db.prepare('SELECT tipo, canal_id, iniciada_em FROM sessoes_player WHERE id = ? AND usuario_id = ? AND encerrada_em IS NULL')
      .get(sessaoId, req.usuario.id);
    const resposta = player.fechar(db, req.usuario.id, sessaoId, req.body.motivo ?? 'fim');
    // Tela de canal que durou poucos segundos: a pessoa estava zapeando. O canal por onde ela só
    // passou não fica 15 minutos convertendo à toa (ver `aovivo.passouDeRelance`).
    // Só quando não há mais ninguém com este canal aberto: quem está assistindo (mesmo em
    // pausa, quando o player para de pedir a lista) não perde o canal porque outro passou por ele.
    if (resposta.encerrada && tela?.tipo === 'canal' && tela.canal_id
      && Date.now() - Date.parse(tela.iniciada_em) < config.aoVivo.relanceSegundos * 1000) {
      const corte = new Date(Date.now() - config.sessaoPlayerSegundos * 1000).toISOString();
      const outras = db.prepare('SELECT COUNT(*) AS n FROM sessoes_player WHERE encerrada_em IS NULL AND ultimo_ping >= ? AND canal_id = ?')
        .get(corte, tela.canal_id).n;
      if (!outras) aovivo.passouDeRelance(tela.canal_id);
    }
    res.json(resposta);
  });

  // ---------- O que o player busca sozinho (token na URL) ----------

  /**
   * Teste de conexão do aparelho, feito na hora em que o vídeo trava: sem `kb`, uma resposta
   * vazia (mede quanto a resposta do servidor demora para chegar lá); com `kb`, até 256 KB de
   * lastro (mede a velocidade de descida). O resultado volta no aviso do travamento e é uma
   * das provas da causa. Só para tela aberta, e um lastro a cada 5 s por tela.
   */
  const ultimoLastro = new Map();
  r.get('/sonda', (req, res) => {
    const d = player.conferirToken(db, String(req.query.t ?? ''), { sessaoComMemoria: true });
    const kb = Math.min(256, Math.max(0, Math.floor(Number(req.query.kb) || 0)));
    res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    if (!kb) return res.status(204).end();
    const agora = Date.now();
    const chave = Number(d.s) || 0;
    if (agora - (ultimoLastro.get(chave) ?? 0) < 5_000) return res.status(429).end();
    ultimoLastro.set(chave, agora);
    if (ultimoLastro.size > 5000) ultimoLastro.clear();
    return res.type('application/octet-stream').send(LASTRO_DA_SONDA.subarray(0, kb * 1024));
  });

  /**
   * Lista HLS do canal, servida pelos nossos servidores: os endereços dos pedaços são
   * reescritos para cá, então a origem da emissora não aparece para o assinante.
   */
  r.get('/canal/:id/lista.m3u8', async (req, res, next) => {
    try {
      const canal = canalDe(req.params.id);
      const token = String(req.query.t ?? '');
      // Cada pedido de lista ou de pedaço fica anotado por tela: é o que mostra, num travamento,
      // se a conexão daquele aparelho com o servidor caiu (ver lib/monitoramento.js).
      monitoramento.pedido(player.conferirToken(db, token, { tipo: 'canal', canalId: canal.id }).s);
      // Canal em RTMP/SRT: a lista é a que o nosso ffmpeg está escrevendo em disco. Não há origem
      // para buscar, e cada pedaço aponta para a rota que serve o arquivo local.
      if (canal.fonte === 'rtmp') {
        // Cada pedido de lista (o player repete a cada poucos segundos) segura o canal vivo.
        aovivo.marcarUso(canal.id);
        return res.set({
          'Content-Type': 'application/vnd.apple.mpegurl',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        }).send(aovivo.listaDoPlayer(canal.id, { playToken: token, baseApi: baseApi() }));
      }
      if (!canal.relay || !config.relay.ligado) throw new ErroNegocio('Este canal não passa pelos nossos servidores.', 409);
      const url = req.query.u ? relay.lerUrlAssinada(canal.id, req.query.u) : canal.url_hls;
      if (!url) throw new ErroNegocio('Endereço de lista inválido.', 403);
      const lista = await relay.listaReescrita(canal, { url, playToken: token, baseApi: baseApi() });
      return res.set({
        'Content-Type': 'application/vnd.apple.mpegurl',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      }).send(lista);
    } catch (err) {
      next(err);
    }
  });

  /** Pedaço do sinal ao vivo (segmento, chave ou cabeçalho), repassado em fluxo. */
  r.get('/canal/:id/segmento', async (req, res, next) => {
    try {
      const canalId = v.inteiro(req.params.id, 'o canal', { min: 1 });
      // A tela tem de estar viva — conferido com memória curta, porque são muitos pedaços por
      // minuto (ver `sessaoVivaComMemoria`).
      monitoramento.pedido(player.conferirToken(db, String(req.query.t ?? ''), { tipo: 'canal', canalId, sessaoComMemoria: true }).s);
      const url = relay.lerUrlAssinada(canalId, req.query.u);
      if (!url) throw new ErroNegocio('Endereço de pedaço inválido.', 403);
      await relay.repassarSegmento(req, res, url, db.prepare('SELECT cabecalhos FROM canais WHERE id = ?').get(canalId));
    } catch (err) {
      next(err);
    }
  });

  /**
   * Pedaço de um canal em RTMP/SRT: arquivo que o nosso ffmpeg acabou de escrever.
   * O nome vem da nossa própria lista e é conferido contra o formato 'p000123.ts' antes de
   * virar caminho — é o que impede alguém de pedir um arquivo qualquer do servidor por aqui.
   */
  r.get('/canal/:id/pedaco/:arquivo', (req, res) => {
    const canalId = v.inteiro(req.params.id, 'o canal', { min: 1 });
    // A tela tem de estar viva. Só o token não basta: o nome do pedaço é previsível e o token
    // vale horas, então sem isto dava para continuar assistindo depois de fechar a tela.
    monitoramento.pedido(player.conferirToken(db, String(req.query.t ?? ''), { tipo: 'canal', canalId, sessaoComMemoria: true }).s);
    const caminho = aovivo.caminhoDoPedaco(canalId, req.params.arquivo);
    if (!caminho) throw new ErroNegocio('Pedaço do sinal inválido.', 403);
    // Pedaço do ao vivo vive poucos segundos: o cache privado é curto e nada é guardado adiante.
    res.sendFile(caminho, {
      headers: { 'Content-Type': 'video/mp2t', 'Cache-Control': 'private, max-age=6', 'X-Content-Type-Options': 'nosniff' },
    }, (err) => {
      if (!err) return;
      // Pedaço que já saiu da lista e foi apagado: o player pede o seguinte e segue sem engasgo.
      if (!res.headersSent) res.status(err.status === 404 || err.code === 'ENOENT' ? 404 : 500).end();
      else res.destroy();
    });
  });

  /** Vídeo sob demanda, com Range (o player adianta e volta sem baixar tudo). */
  r.get('/video/:id', (req, res) => {
    const id = v.inteiro(req.params.id, 'o vídeo', { min: 1 });
    player.conferirToken(db, String(req.query.t ?? ''), { midiaId: id, exigirSessaoViva: false });
    const m = midia.buscar(db, id);
    if (m.tipo !== 'video' || m.status !== 'pronta') throw new ErroNegocio('Vídeo não disponível.', 409);
    midia.enviar(req, res, m);
  });

  r.get('/legenda/:id', (req, res) => {
    const id = v.inteiro(req.params.id, 'a legenda', { min: 1 });
    const t = player.conferirToken(db, String(req.query.t ?? ''), { exigirSessaoViva: false });
    const l = db.prepare(`SELECT * FROM legendas WHERE midia_id = ? AND ((titulo_id = ? AND episodio_id IS NULL) OR episodio_id = ?)`)
      .get(id, Number(t.i) || -1, Number(t.e) || -1);
    if (!l) throw naoEncontrado('Legenda');
    const m = midia.buscar(db, id);
    midia.enviar(req, res, m, { cache: 'private, max-age=3600' });
  });

  /** Download para assistir sem internet (só nos planos que incluem). */
  r.get('/baixar/:id', (req, res) => {
    const id = v.inteiro(req.params.id, 'o vídeo', { min: 1 });
    const t = player.conferirToken(db, String(req.query.t ?? ''), { midiaId: id, exigirSessaoViva: false });
    const usuario = db.prepare('SELECT * FROM usuarios WHERE id = ?').get(t.u);
    if (!usuario) throw naoEncontrado('Conta');
    const acesso = assinaturas.acessoDe(db, usuario);
    if (!acesso.ativa) throw new ErroNegocio('Assinatura sem acesso ativo.', 402);
    if (!acesso.downloads) throw new ErroNegocio('Seu plano não inclui downloads.', 403, { motivo: 'plano' });
    const m = midia.buscar(db, id);
    if (m.tipo !== 'video' || m.status !== 'pronta') throw new ErroNegocio('Vídeo não disponível.', 409);
    midia.enviar(req, res, m, { download: true });
  });

  return r;
};
