/** Segurança (só o master): situação da máquina e dos serviços, segurança, backups e reinício — sem precisar de SSH. */
import { api } from '../api.js';
import { cabecalho } from '../app.js';
import { el, limpar, icone, modal, campo, acao, toast, dataHora, vazio, confirmar } from '../ui.js';

const ESTADO = { ok: ['OK', 'ok'], aviso: ['Atenção', 'aviso'], erro: ['Problema', 'erro'] };
const gb = (b) => (b == null ? '—' : b >= 1073741824 ? `${(b / 1073741824).toFixed(1).replace('.', ',')} GB` : `${Math.max(0.1, b / 1048576).toFixed(1).replace('.', ',')} MB`);
const duracao = (s) => { const d = Math.floor(s / 86400); const h = Math.floor((s % 86400) / 3600); return d ? `${d} dia(s) e ${h} h` : `${h} h ${Math.floor((s % 3600) / 60)} min`; };
const quando = (t) => String(t ?? '').replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, (iso) => dataHora(iso));
const etiqueta = (e) => el('span', { class: `etiqueta ${ESTADO[e]?.[1] ?? ''}` }, ESTADO[e]?.[0] ?? e);

/** Pede a senha de novo antes de ações sensíveis (baixar backup, reiniciar). */
const pedirSenha = (titulo, texto) => modal(titulo, (fechar) => {
  const campo = el('input', { type: 'password', autocomplete: 'current-password', required: true });
  return el('form', { class: 'form', onsubmit: (e) => { e.preventDefault(); fechar(campo.value); } },
    el('p', { class: 'mudo' }, texto),
    el('label', { class: 'campo' }, el('span', {}, 'Sua senha'), campo),
    el('div', { class: 'acoes' }, el('button', { type: 'button', class: 'btn', onclick: () => fechar() }, 'Voltar'), el('button', { class: 'btn primario' }, 'Confirmar')));
});

/** Página avulsa (endereço antigo #/master-servidor). O caminho normal é Configuração › Segurança. */
export async function render(raiz) {
  raiz.append(cabecalho('Segurança', 'Servidor, acessos, backups e atualização do sistema — só o master vê esta área.'));
  const alvo = el('div');
  raiz.append(alvo);
  await montar(alvo);
  return null;
}

/** Monta a área de Segurança (sub-abas Servidor, Acessos e bloqueios, Backups e Atualizar o sistema) dentro de `alvo`. */
export async function montar(alvo) {
  let aba = 'situacao';
  const abas = el('div', { class: 'abas' });
  const corpo = el('div');
  limpar(alvo, el('div', { class: 'linha entre', style: { gap: '10px', alignItems: 'center' } }, abas,
    el('button', { class: 'btn pequeno', onclick: () => carregar() }, icone('atualizar'), 'Recarregar')), el('div', { style: { height: '14px' } }), corpo);
  const desenharAbas = () => limpar(abas, [['situacao', 'Servidor'], ['seguranca', 'Acessos e bloqueios'], ['backups', 'Backups'], ['atualizar', 'Atualizar o sistema']].map(([k, t]) =>
    el('button', { class: aba === k ? 'ativo' : '', onclick: () => { aba = k; desenharAbas(); carregar(); } }, t)));
  desenharAbas();

  async function carregar() {
    limpar(corpo, el('div', { class: 'carregando' }, el('span', { class: 'spinner' }), 'Consultando o servidor…'));
    if (aba === 'seguranca') return seguranca();
    if (aba === 'backups') return backups();
    if (aba === 'atualizar') return atualizar();
    return situacao();
  }

  async function situacao() {
    const s = await api.get('/master/servidor');
    const barra = (uso) => el('div', { style: { height: '8px', borderRadius: '99px', background: 'var(--vidro-forte)', overflow: 'hidden', marginTop: '8px' } },
      el('div', { style: { width: `${Math.round(uso * 100)}%`, height: '100%', background: uso > 0.9 ? '#e5484d' : uso > 0.8 ? '#e8b65c' : 'var(--menta)' } }));
    const k = (rot, v, det, uso) => el('div', { class: 'cartao vidro kpi' }, el('div', { class: 'rotulo' }, rot), el('div', { class: 'valor' }, v), det ? el('div', { class: 'det' }, det) : null, uso != null ? barra(uso) : null);
    const usoMem = 1 - s.memoria.livre / s.memoria.total;
    const usoDisco = s.disco ? 1 - s.disco.livre / s.disco.total : null;
    const linhas = (itens) => el('table', {}, el('tbody', {}, itens.map((i) => el('tr', {}, el('td', {}, el('b', {}, i.nome)), el('td', { class: 'mudo pequeno' }, quando(i.texto)), el('td', { class: 'direita' }, etiqueta(i.estado))))));
    const reiniciar = el('button', { class: 'btn perigo', onclick: () => acao(reiniciar, async () => {
      const senha = await pedirSenha('Reiniciar o sistema', 'O painel e os salões ficam fora do ar por alguns segundos. O WhatsApp e os dados não são afetados.');
      if (!senha) return;
      await api.post('/master/servidor/reiniciar', { senha });
      toast('Reiniciando… a página recarrega sozinha.');
      setTimeout(() => location.reload(), 7000);
    }) }, icone('atualizar'), 'Reiniciar o sistema');

    limpar(corpo, el('div', { class: 'pilha' },
      el('div', { class: 'grade g4' },
        k('Disco', s.disco ? `${Math.round(usoDisco * 100)}%` : '—', s.disco ? `${gb(s.disco.livre)} livres de ${gb(s.disco.total)}` : 'Não verificado', usoDisco),
        k('Memória', `${Math.round(usoMem * 100)}%`, `${gb(s.memoria.livre)} livres de ${gb(s.memoria.total)}`, usoMem),
        k('Processador', String(s.maquina.carga[0]).replace('.', ','), `carga média · ${s.maquina.cpus} núcleo(s)`, Math.min(1, s.maquina.carga[0] / s.maquina.cpus)),
        k('Ligado há', duracao(s.maquina.ligado_ha_s), s.maquina.sistema)),
      el('div', { class: 'grade g2' },
        el('div', { class: 'cartao vidro' }, el('div', { class: 'titulo' }, el('h3', {}, 'Serviços')), linhas(s.servicos)),
        el('div', { class: 'cartao vidro' }, el('div', { class: 'titulo' }, el('h3', {}, 'Verificações')), linhas(s.verificacoes))),
      s.dominio ? el('div', { class: 'cartao vidro' },
        el('div', { class: 'titulo' }, el('h3', {}, `Domínio ${s.dominio.dominio}`), etiqueta(s.dominio.https ? 'ok' : 'aviso')),
        el('table', {}, el('tbody', {}, s.dominio.apontamentos.map((a) => el('tr', {}, el('td', {}, el('b', {}, a.nome)),
          el('td', { class: 'num' }, a.ips.length ? a.ips.join(', ') : 'não aponta ainda'))))),
        el('p', { class: 'mudo pequeno' }, s.dominio.https ? 'Cadeado (HTTPS) funcionando.' : 'Quando os três nomes apontarem para o IP do servidor, o cadeado é emitido sozinho.')) : null,
      el('div', { class: 'grade g2' },
        el('div', { class: 'cartao vidro' }, el('div', { class: 'titulo' }, el('h3', {}, 'Sistema')),
          el('table', {}, el('tbody', {}, [
            ['Versão', s.processo.versao], ['No ar desde', dataHora(s.processo.iniciado_em)], ['Memória do sistema', `${s.processo.memoria_mb} MB`],
            ['Node.js', s.processo.node], ['Máquina', s.maquina.nome], ['Salões', String(s.dados.qtd_saloes)],
            ['Banco master', gb(s.dados.banco_master)], ['Bancos dos salões', gb(s.dados.saloes)], ['Backups guardados', gb(s.dados.backups)],
            ['Portas abertas', s.portas.join('  ') || '—'],
          ].map(([a, b]) => el('tr', {}, el('td', { class: 'mudo' }, a), el('td', { class: 'num' }, b))))),
          el('div', { class: 'acoes', style: { marginTop: '12px' } }, s.processo.reinicio_automatico ? reiniciar : el('span', { class: 'mudo pequeno' }, 'Reinício pelo painel só com o sistema rodando como serviço.'))),
        el('div', { class: 'cartao vidro' }, el('div', { class: 'titulo' }, el('h3', {}, 'Erros recentes')),
          s.erros.length ? el('div', { class: 'pilha', style: { gap: '8px', maxHeight: '360px', overflow: 'auto' } }, s.erros.map((e) => el('div', {},
            el('div', { class: 'mudo pequeno num' }, dataHora(e.em)), el('pre', { style: { whiteSpace: 'pre-wrap', margin: 0, fontSize: '12px' } }, e.texto))))
            : vazio('Nenhum erro desde a última subida.', 'check')))));
  }

  async function seguranca() {
    const s = await api.get('/master/servidor/seguranca');
    const bloquear = async (ip) => {
      const alvo = ip ?? (await modal('Bloquear IP', (fechar) => {
        const campo = el('input', { required: true, placeholder: 'Ex.: 200.100.50.25' });
        return el('form', { class: 'form', onsubmit: (e) => { e.preventDefault(); fechar(campo.value.trim()); } },
          el('label', { class: 'campo' }, el('span', {}, 'Endereço IP'), campo),
          el('div', { class: 'acoes' }, el('button', { type: 'button', class: 'btn', onclick: () => fechar() }, 'Voltar'), el('button', { class: 'btn perigo' }, 'Bloquear')));
      }));
      if (!alvo) return;
      try { await api.post('/master/servidor/ips', { ip: alvo }); toast('IP bloqueado.'); seguranca(); } catch (e) { toast(e.message, true); }
    };
    limpar(corpo, el('div', { class: 'pilha' },
      el('div', { class: 'grade g3' },
        el('div', { class: 'cartao vidro kpi' }, el('div', { class: 'rotulo' }, 'Senhas erradas (24 h)'), el('div', { class: 'valor' }, String(s.falhas_24h)), el('div', { class: 'det' }, `${s.por_ip.length} IP(s)`)),
        el('div', { class: 'cartao vidro kpi' }, el('div', { class: 'rotulo' }, 'IPs bloqueados'), el('div', { class: 'valor' }, String(s.bloqueados.length)), el('div', { class: 'det' }, 'não conseguem nem abrir o login')),
        el('div', { class: 'cartao vidro kpi' }, el('div', { class: 'rotulo' }, 'Bloqueio automático'), el('div', { class: 'valor', style: { fontSize: '18px' } }, 'Ligado'),
          el('div', { class: 'det' }, `${s.regras.falhas_para_bloquear} senhas erradas em ${s.regras.minutos} min = ${s.regras.bloqueio_h} h bloqueado`))),
      el('div', { class: 'grade g2' },
        el('div', { class: 'cartao vidro' }, el('div', { class: 'titulo' }, el('h3', {}, 'Tentativas com senha errada')),
          s.por_ip.length ? el('div', { class: 'tabela-rolagem' }, el('table', {}, el('tbody', {}, s.por_ip.map((f) => el('tr', {},
            el('td', {}, el('b', { class: 'num' }, f.ip), el('div', { class: 'mudo pequeno' }, f.emails ?? '')),
            el('td', { class: 'num' }, `${f.falhas}x`), el('td', { class: 'mudo pequeno' }, dataHora(f.ultima)),
            el('td', { class: 'direita' }, el('button', { class: 'btn pequeno', onclick: () => bloquear(f.ip) }, 'Bloquear'))))))) : vazio('Nenhuma senha errada nas últimas 24 horas.', 'check')),
        el('div', { class: 'cartao vidro' }, el('div', { class: 'titulo' }, el('h3', {}, 'IPs bloqueados'),
          el('button', { class: 'btn pequeno', onclick: () => bloquear() }, icone('mais'), 'Bloquear IP')),
          s.bloqueados.length ? el('table', {}, el('tbody', {}, s.bloqueados.map((b) => el('tr', {},
            el('td', {}, el('b', { class: 'num' }, b.ip), el('div', { class: 'mudo pequeno' }, b.motivo ?? '')),
            el('td', { class: 'mudo pequeno' }, b.ate ? `até ${dataHora(b.ate)}` : 'permanente'),
            el('td', { class: 'direita' }, el('button', { class: 'btn pequeno', onclick: async () => { await api.del(`/master/servidor/ips/${encodeURIComponent(b.ip)}`); toast('IP liberado.'); seguranca(); } }, 'Liberar')))))) : vazio('Nenhum IP bloqueado.', 'cadeado'))),
      el('div', { class: 'cartao vidro' }, el('h3', {}, 'Proteções já ligadas'),
        el('ul', { class: 'mudo', style: { margin: '8px 0 0', paddingLeft: '18px', lineHeight: 1.7 } },
          el('li', {}, 'Senhas guardadas com criptografia (scrypt); ninguém consegue ler a senha, nem o master.'),
          el('li', {}, 'Limite de tentativas de login por minuto e bloqueio automático de IP.'),
          el('li', {}, 'Cabeçalhos de segurança do navegador (CSP, HSTS, anti-iframe) e cadeado HTTPS automático.'),
          el('li', {}, 'WhatsApp (Evolution) e banco de dados fechados para a internet: só o próprio servidor acessa.'),
          el('li', {}, 'Backup automático diário dos bancos, com as 7 últimas cópias guardadas.'),
          el('li', {}, 'Toda ação do painel master fica registrada em Configuração › Histórico.')))));
  }

  async function backups() {
    const d = await api.get('/master/servidor/backups');
    const novo = el('button', { class: 'btn primario', onclick: () => acao(novo, async () => { const r = await api.post('/master/servidor/backups'); toast(`Backup criado: ${r.nome}`); backups(); }) }, icone('mais'), 'Fazer backup agora');
    limpar(corpo, el('div', { class: 'cartao vidro' },
      el('div', { class: 'titulo' }, el('div', {}, el('h3', {}, 'Backups dos bancos de dados'),
        el('div', { class: 'mudo pequeno' }, `Automático 1x por dia. Ficam guardadas as ${d.manter} últimas cópias (banco master + um banco por salão).`)), novo),
      d.backups.length ? el('div', { class: 'tabela-rolagem' }, el('table', {}, el('tbody', {}, d.backups.map((b) => el('tr', {},
        el('td', {}, el('b', {}, dataHora(b.criado_em)), el('div', { class: 'mudo pequeno num' }, b.nome)),
        el('td', { class: 'num' }, gb(b.tamanho)),
        el('td', { class: 'direita' }, el('button', { class: 'btn pequeno', onclick: async () => {
          const senha = await pedirSenha('Baixar backup', 'O backup tem os dados de todos os salões. Guarde num lugar seguro.');
          if (!senha) return;
          try { await api.baixar(`/master/servidor/backups/${b.nome}`, b.nome, { 'x-confirmacao': senha }); } catch (e) { toast(e.message, true); }
        } }, 'Baixar'))))))) : vazio('Nenhum backup ainda. O primeiro automático sai em até 1 hora, ou clique em "Fazer backup agora".', 'lista')));
  }

  async function atualizar() {
    const v = await api.get('/master/versao');
    const arquivo = el('input', { type: 'file', accept: '.zip,application/zip' });
    const ok = el('button', { class: 'btn primario', onclick: async () => {
      const f = arquivo.files[0];
      if (!f) return toast('Escolha o arquivo .zip do instalador.', true);
      if (!(await confirmar("Atualizar o sistema", `Enviar "${f.name}"? O painel fica fora do ar por alguns segundos.`, "Atualizar"))) return;
      acao(ok, async () => {
        const r = await api.enviar('/master/atualizar', f);
        toast(`Atualizado para a versão ${r.nova ?? 'nova'}. Recarregando…`);
        setTimeout(() => location.reload(), 6000);
      });
    } }, icone('check'), 'Enviar e atualizar');
    limpar(corpo, el('div', { class: 'grade g2' },
      el('div', { class: 'cartao vidro form' },
        el('h3', {}, 'Atualizar o sistema'),
        el('div', { class: 'mudo pequeno' }, 'Funciona pelo celular: baixe o .zip que recebeu e envie aqui. O sistema guarda as 3 últimas versões para voltar se precisar.'),
        campo('Arquivo do instalador (.zip)', arquivo),
        el('div', { class: 'acoes' }, ok)),
      el('div', { class: 'cartao vidro form' },
        el('h3', {}, 'Versão instalada'),
        el('div', { class: 'num', style: { fontSize: '22px', fontWeight: 700 } }, v.versao ?? 'desenvolvimento'),
        v.gerado_em ? el('div', { class: 'mudo pequeno' }, `Gerada em ${dataHora(v.gerado_em)}`) : null,
        el('div', { class: 'mudo pequeno' }, v.reinicio_automatico ? 'Reinicia sozinho depois de atualizar.' : 'Atenção: reinicie o serviço depois de atualizar (rodando fora do systemd).'),
        el('div', { class: 'mudo pequeno' }, v.site ? 'O site também é atualizado.' : 'Só o sistema é atualizado (site não configurado aqui).'))));
  }

  await carregar();
}
