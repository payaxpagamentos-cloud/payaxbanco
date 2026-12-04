import { api } from '../api.js';
import { h, limpar, toast, modal, confirmar, fmtData, icones } from '../ui.js';
import { pode, estado } from '../app.js';
const fuso = () => estado.usuario?.fuso;

const STATUS_SITE = { pendente: ['Pendente', 'aviso'], ativo: ['Ativo', 'ok'], pausado: ['Pausado', 'neutro'] };

export async function telaEscudo(root) {
  const d = await api.get('escudo');
  limpar(root);
  const cfg = d.config || {};

  root.append(h('div', { class: 'cabecalho' }, [
    h('div', {}, [h('h1', { text: 'Escudo' }), h('div', { class: 'sub', text: 'Proteja os sites dos clientes: proxy com WAF e limites, ou Cloudflare for SaaS white-label.' })]),
    h('div', { class: 'acoes' }, [
      pode('escudo.ver') ? h('button', { class: 'btn fantasma', html: `${icones.doc}<span>Caddyfile</span>`, onclick: baixarCaddyfile }) : null,
      pode('escudo.operar') ? h('button', { class: 'btn', html: `${icones.mais}<span>Proteger site</span>`, onclick: () => formSite() }) : null,
    ]),
  ]));

  // Resumo + custos
  const ativos = d.sites.filter((s) => s.status === 'ativo').length;
  const cf = d.sites.filter((s) => s.modo === 'cloudflare').length;
  root.append(h('div', { class: 'grade kpis', style: 'margin-bottom:16px' }, [
    h('div', { class: 'kpi' }, [h('div', { class: 'n', text: String(d.sites.length) }), h('div', { class: 'r', text: 'Sites no escudo' })]),
    h('div', { class: 'kpi' }, [h('div', { class: 'n', text: String(ativos) }), h('div', { class: 'r', text: 'Ativos' })]),
    h('div', { class: 'kpi' }, [h('div', { class: 'n', text: String(cf) }), h('div', { class: 'r', text: 'Via Cloudflare' })]),
    h('div', { class: 'kpi destaque' }, [h('div', { class: 'n', text: `US$ ${d.custos.usd_mes.toFixed(2)}` }), h('div', { class: 'r', text: `Custo CF/mês (${d.custos.gratis} grátis)` })]),
  ]));

  // Config Cloudflare (admin)
  if (pode('escudo.configurar')) {
    const estadoCf = cfg.cloudflare_configurado
      ? (cfg.cf_ultimo_teste_ok ? h('span', { class: 'selo ok', text: 'Token OK' }) : cfg.cf_ultimo_teste_em ? h('span', { class: 'selo perigo', text: 'Token com erro' }) : h('span', { class: 'selo aviso', text: 'Não testado' }))
      : h('span', { class: 'selo neutro', text: 'Não configurado' });
    root.append(h('div', { class: 'cartao pad', style: 'margin-bottom:16px' }, [
      h('div', { style: 'display:flex; justify-content:space-between; align-items:center; margin-bottom:6px' }, [
        h('h2', { style: 'font-size:16px' }, ['Cloudflare for SaaS ', estadoCf]),
        h('button', { class: 'btn fantasma pequeno', text: 'Configurar', onclick: () => formConfig(cfg) }),
      ]),
      h('p', { style: 'margin:0; color:var(--suave); font-size:13.5px', text: cfg.cf_cname_alvo ? `Destino (fallback): ${cfg.cf_cname_alvo}` : 'Configure a zona, o token e o CNAME de destino para oferecer domínios dos clientes como custom hostnames white-label.' }),
      cfg.cf_ultimo_teste_erro && !cfg.cf_ultimo_teste_ok ? h('div', { class: 'aviso-legal', style: 'margin-top:8px', text: cfg.cf_ultimo_teste_erro }) : null,
    ]));
  }

  // Lista de sites
  if (!d.sites.length) {
    root.append(h('div', { class: 'cartao' }, [h('div', { class: 'vazio' }, [h('div', { html: icones.escudo }),
      h('p', { text: 'Nenhum site protegido ainda.' }),
      pode('escudo.operar') ? h('button', { class: 'btn', text: 'Proteger o primeiro', onclick: () => formSite() }) : null])]));
    return;
  }
  root.append(h('table', { class: 'tabela' }, [
    h('thead', {}, h('tr', {}, ['Domínio', 'Cliente', 'Modo', 'Proteções', 'Status', ''].map((t) => h('th', { text: t })))),
    h('tbody', {}, d.sites.map((s) => {
      const [nome, cls] = STATUS_SITE[s.status] || [s.status, 'neutro'];
      return h('tr', {}, [
        h('td', {}, [h('div', { style: 'font-weight:600', text: s.hostname }), h('div', { style: 'font-size:12px; color:var(--suave)', text: `→ ${s.origem}` })]),
        h('td', { text: s.cliente_nome }),
        h('td', {}, [h('span', { class: 'pilula', text: s.modo === 'cloudflare' ? 'Cloudflare' : 'Proxy próprio' })]),
        h('td', { style: 'font-size:12.5px' }, [
          s.waf ? h('span', { class: 'selo ok', style: 'margin-right:4px', text: s.waf_modo === 'detectar' ? 'WAF (detecta)' : 'WAF' }) : null,
          h('span', { class: 'pilula', text: `${s.limite_rps}/s` }),
        ]),
        h('td', {}, [h('span', { class: `selo ${cls}`, text: nome })]),
        h('td', { style: 'text-align:right; white-space:nowrap' }, [
          h('button', { class: 'btn fantasma pequeno', text: 'Instruções', onclick: () => instrucoes(s) }),
          pode('escudo.operar') ? h('button', { class: 'btn fantasma pequeno', style: 'margin-left:6px', text: '⋯', onclick: () => gerirSite(s) }) : null,
        ]),
      ]);
    })),
  ]));

  // ---- Configurar Cloudflare ----
  function formConfig(c) {
    const f = {};
    const campo = (n, rot, attrs = {}) => { const el = h('input', { value: c[n] ?? '', ...attrs }); f[n] = el; return h('label', { class: 'campo' }, [rot, attrs.dica ? h('span', { class: 'dica', text: attrs.dica }) : null, el]); };
    const m = modal({
      titulo: 'Configurar Cloudflare for SaaS', largo: true,
      conteudo: [
        h('p', { style: 'color:var(--suave); font-size:13.5px', text: 'Os domínios dos clientes entram como custom hostnames na sua zona. 100 hostnames grátis, depois US$ 0,10 por hostname/mês.' }),
        h('div', { class: 'dupla' }, [campo('cf_zone_id', 'Zone ID'), campo('cf_cname_alvo', 'CNAME de destino', { dica: 'Para onde o domínio do cliente aponta (seu fallback).', placeholder: 'escudo.suaempresa.com.br' })]),
        h('label', { class: 'campo' }, ['Token da API', h('span', { class: 'dica', text: c.cloudflare_configurado ? 'Já há um token salvo. Preencha só para trocar.' : 'Permissão: SSL and Certificates + Custom Hostnames (Edit).' }), f.cf_token = h('input', { type: 'password', placeholder: c.cloudflare_configurado ? '•••••• (mantém o atual)' : 'Token' })]),
        h('div', { class: 'dupla' }, [campo('cf_fallback_origem', 'Origem de fallback', { placeholder: 'Opcional' }), campo('caddy_email_acme', 'E-mail ACME (Caddy)', { type: 'email' })]),
        h('label', { class: 'campo' }, ['IPs do seu proxy', h('span', { class: 'dica', text: 'Um por linha ou separados por vírgula. Usados nas regras de firewall que escondem a origem.' }), f.proxy_ips = h('textarea', { text: (c.proxy_ips || '') })]),
      ],
      rodape: [
        c.cloudflare_configurado ? h('button', { class: 'btn fantasma', style: 'margin-right:auto', text: 'Testar token', onclick: async (ev) => {
          ev.target.disabled = true;
          try { const r = await api.post('escudo/config/testar', {}); toast(`Zona ${r.zona.nome}: ${r.zona.status}.`, 'ok'); } catch (e) { toast(e.message, 'erro'); } finally { ev.target.disabled = false; }
        } }) : null,
        h('button', { class: 'btn fantasma', text: 'Cancelar', onclick: () => m.fechar() }),
        h('button', { class: 'btn', text: 'Salvar', onclick: async (ev) => {
          ev.target.disabled = true;
          const corpo = { cf_zone_id: f.cf_zone_id.value.trim(), cf_cname_alvo: f.cf_cname_alvo.value.trim(), cf_fallback_origem: f.cf_fallback_origem.value.trim(), caddy_email_acme: f.caddy_email_acme.value.trim(), proxy_ips: f.proxy_ips.value.trim() };
          if (f.cf_token.value.trim()) corpo.cf_token = f.cf_token.value.trim();
          try { await api.put('escudo/config', corpo); m.fechar(); toast('Configuração salva.', 'ok'); telaEscudo(root); } catch (e) { toast(e.message, 'erro'); ev.target.disabled = false; }
        } }),
      ],
    });
  }

  // ---- Proteger site ----
  async function formSite() {
    const clientes = (await api.get('clientes')).filter((c) => c.ativo);
    if (!clientes.length) return toast('Cadastre um cliente ativo primeiro.', 'erro');
    const cliente = h('select', {}, clientes.map((c) => h('option', { value: c.id, text: c.nome })));
    const hostname = h('input', { placeholder: 'app.cliente.com.br', required: true });
    const origem = h('input', { placeholder: 'https://servidor-real-ou-ip', required: true });
    const modo = h('select', {}, [h('option', { value: 'cloudflare', text: 'Cloudflare for SaaS (white-label)' }), h('option', { value: 'proprio', text: 'Proxy próprio (Caddy)' })]);
    const waf = h('input', { type: 'checkbox', checked: true });
    const wafModo = h('select', {}, [h('option', { value: 'bloquear', text: 'Bloquear ataques' }), h('option', { value: 'detectar', text: 'Só detectar (log)' })]);
    const rps = h('input', { type: 'number', value: 20, min: 1, max: 10000 });
    const loginRpm = h('input', { type: 'number', value: 10, min: 1, max: 1000 });
    const m = modal({
      titulo: 'Proteger um site', largo: true,
      conteudo: [
        h('div', { class: 'dupla' }, [h('label', { class: 'campo' }, ['Cliente', cliente]), h('label', { class: 'campo' }, ['Modo', modo])]),
        h('div', { class: 'dupla' }, [h('label', { class: 'campo' }, ['Domínio do cliente *', hostname]), h('label', { class: 'campo' }, ['Origem (servidor real) *', h('span', { class: 'dica', text: 'Para onde o escudo encaminha. Pode ser um IP.' }), origem])]),
        h('fieldset', {}, [h('legend', { text: 'Proteções' }),
          h('label', { class: 'check', style: 'margin-bottom:10px' }, [waf, 'Ativar WAF (OWASP CRS)']),
          h('label', { class: 'campo' }, ['Modo do WAF', wafModo]),
          h('div', { class: 'dupla' }, [h('label', { class: 'campo' }, ['Limite por segundo', rps]), h('label', { class: 'campo' }, ['Limite de login/min', loginRpm])]),
        ]),
        h('div', { class: 'aviso-legal' }, [h('div', { html: icones.alerta }), h('div', { text: 'No modo Cloudflare, configure antes a zona, o token e o CNAME de destino. Depois você recebe os registros DNS para o cliente apontar.' })]),
      ],
      rodape: [h('button', { class: 'btn fantasma', text: 'Cancelar', onclick: () => m.fechar() }),
        h('button', { class: 'btn', text: 'Proteger', onclick: async (ev) => {
          if (!hostname.value.trim() || !origem.value.trim()) return toast('Preencha domínio e origem.', 'erro');
          ev.target.disabled = true;
          try {
            const s = await api.post('escudo/sites', { cliente_id: Number(cliente.value), hostname: hostname.value.trim(), origem: origem.value.trim(), modo: modo.value, waf: waf.checked, waf_modo: wafModo.value, limite_rps: Number(rps.value), limite_login_rpm: Number(loginRpm.value) });
            m.fechar(); toast('Site adicionado ao escudo.', 'ok'); await telaEscudo(root); instrucoes(s);
          } catch (e) { toast(e.message, 'erro'); ev.target.disabled = false; }
        } })],
    });
  }

  // ---- Instruções do site ----
  async function instrucoes(s) {
    const ins = await api.get(`escudo/sites/${s.id}/instrucoes`);
    const copia = (rot, val) => h('div', { style: 'margin-bottom:6px' }, [h('div', { style: 'font-size:12px; color:var(--suave)', text: rot }),
      h('div', { style: 'display:flex; gap:6px' }, [h('code', { style: 'flex:1; background:#f3f0ea; padding:6px 9px; border-radius:6px; word-break:break-all; font-size:12.5px', text: val }),
        h('button', { class: 'btn fantasma pequeno', text: 'Copiar', onclick: () => { navigator.clipboard.writeText(val); toast('Copiado.'); } })])]);
    const blocoFw = (titulo, texto) => h('details', { style: 'margin-top:8px' }, [h('summary', { style: 'cursor:pointer; font-size:13.5px', text: titulo }), h('pre', { text: texto })]);
    modal({
      titulo: `Instruções — ${ins.hostname}`, largo: true,
      conteudo: [
        h('fieldset', {}, [h('legend', { text: '1. DNS (o cliente aponta o domínio)' }),
          ins.dns?.length ? h('div', {}, ins.dns.map((r) => copia(`${r.tipo} ${r.nome} ${r.para ? '— ' + r.para : ''}`, r.valor)))
            : h('p', { style: 'color:var(--suave); font-size:13px', text: 'Sem registros de validação pendentes.' })]),
        h('fieldset', {}, [h('legend', { text: '2. Firewall da origem (esconde o IP real)' }),
          h('p', { style: 'margin:0 0 6px; font-size:13px; color:var(--suave)', text: `Libere 80/443 só para: ${ins.firewall_origem.origem_ips || 'os IPs do seu proxy'}.` }),
          blocoFw('UFW (Ubuntu/Debian)', ins.firewall_origem.ufw),
          blocoFw('iptables', ins.firewall_origem.iptables),
          blocoFw('MikroTik (RouterOS)', ins.firewall_origem.mikrotik),
        ]),
      ],
      rodape: [
        (s.modo === 'cloudflare' && pode('escudo.operar')) ? h('button', { class: 'btn fantasma', style: 'margin-right:auto', text: 'Sincronizar do Cloudflare', onclick: async (ev) => {
          ev.target.disabled = true; try { await api.post(`escudo/sites/${s.id}/sincronizar`, {}); toast('Status atualizado.', 'ok'); telaEscudo(root); } catch (e) { toast(e.message, 'erro'); ev.target.disabled = false; }
        } }) : null,
      ],
    });
  }

  // ---- Gerir site (status/pausar/remover) ----
  function gerirSite(s) {
    const status = h('select', {}, ['pendente', 'ativo', 'pausado'].map((x) => h('option', { value: x, text: STATUS_SITE[x][0], selected: x === s.status })));
    const m = modal({
      titulo: `Gerir ${s.hostname}`,
      conteudo: [h('label', { class: 'campo' }, ['Status', status]),
        h('p', { style: 'color:var(--suave); font-size:13px', text: 'Marque como "Ativo" quando o DNS e o certificado estiverem prontos — só então o escudo passa a servir o domínio.' })],
      rodape: [
        h('button', { class: 'btn perigo', style: 'margin-right:auto', text: 'Remover', onclick: async () => {
          if (!await confirmar({ titulo: 'Remover do escudo', texto: `Remover ${s.hostname}? No modo Cloudflare, o custom hostname também é apagado.`, rotulo: 'Remover', perigo: true })) return;
          try { await api.del(`escudo/sites/${s.id}`); m.fechar(); toast('Site removido.'); telaEscudo(root); } catch (e) { toast(e.message, 'erro'); }
        } }),
        h('button', { class: 'btn fantasma', text: 'Cancelar', onclick: () => m.fechar() }),
        h('button', { class: 'btn', text: 'Salvar', onclick: async (ev) => {
          ev.target.disabled = true;
          try { await api.patch(`escudo/sites/${s.id}`, { status: status.value, versao: s.versao }); m.fechar(); toast('Site atualizado.', 'ok'); telaEscudo(root); } catch (e) { toast(e.message, 'erro'); ev.target.disabled = false; }
        } }),
      ],
    });
  }

  async function baixarCaddyfile() {
    try {
      const url = await api.baixarHtml('escudo/caddyfile');
      const a = h('a', { href: url, download: 'Caddyfile' }); document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (e) { toast(e.message, 'erro'); }
  }
}
