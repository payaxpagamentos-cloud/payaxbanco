/* Integrações (WhatsApp oficial e não oficial, IXC, SPC, Boa Vista, Serasa, e-mail, SMS) e configurações da cobrança. */
import { api } from '../api.js';
import { html, pintar, $, $$, icone, num, pct, dataHora, etiqueta, vazio, aviso, copiar, reais, BUREAUS } from '../ui.js';
import { estado, E } from '../app.js';
import { limparModelos } from './cliente.js';

const campo = (rot, nome, valor, { tipo = 'text', ajuda = '', ph = '', attrs = '' } = {}) => html`<label class="campo"><span>${rot}</span><input class="in" type="${tipo}" name="${nome}" value="${valor ?? ''}" placeholder="${ph}" ${attrs} autocomplete="off">${ajuda ? html`<small>${ajuda}</small>` : ''}</label>`;
const chave = (rot, nome, marcado) => html`<label class="chk"><span class="chave"><input type="checkbox" name="${nome}" ${marcado ? 'checked' : ''}><i></i></span> ${rot}</label>`;

async function salvar(secao, form, extra = {}) {
  const o = {};
  for (const el of form.querySelectorAll('[name]')) o[el.name] = el.type === 'checkbox' ? el.checked : el.type === 'number' ? Number(el.value) : el.value;
  await api.put(E('/config'), { [secao]: { ...o, ...extra } });
  aviso('Configuração salva.');
}

let abaInt = 'whatsapp';
export async function integracoes(el) {
  const d = await api.get(E('/config'));
  const c = d.config;
  const m = estado.ctx.modulos;
  const abas = [['whatsapp', 'WhatsApp', 'chat'], ...(m.ixc ? [['ixc', 'IXC Provedor', 'integracao']] : []), ...(m.negativacao || m.ofertas ? [['spc', 'SPC Brasil', 'negativar'], ['boavista', 'Boa Vista', 'negativar'], ['serasa', 'Serasa', 'negativar']] : []), ...(m.email_sms ? [['email', 'E-mail (SMTP)', 'email'], ['sms', 'SMS', 'sms']] : []), ['webhooks', 'Webhooks', 'raio']];
  if (!abas.some(([k]) => k === abaInt)) abaInt = 'whatsapp';
  const fila = Object.fromEntries(d.fila.map((x) => [x.status, x.n]));
  pintar(el, html`<div class="cab"><div><span class="sobre">Administração</span><h1>Integrações</h1><p>Conecte o WhatsApp (oficial da Meta ou não oficial), o IXC Provedor e os birôs. Senhas e tokens ficam mascarados depois de salvos.</p></div>
    <div class="acoes"><span class="bdg ${fila.falha ? 'vermelho' : 'verde'}">Fila 7 dias: ${num(fila.fila ?? 0)} aguardando · ${num(fila.falha ?? 0)} falhas</span></div></div>
    <div class="abas" id="abas">${abas.map(([k, t, i]) => html`<button data-a="${k}" class="${k === abaInt ? 'ativo' : ''}">${icone(i)} ${t}</button>`)}</div><div id="corpo"></div>`);
  $$('#abas button', el).forEach((b) => b.addEventListener('click', () => { abaInt = b.dataset.a; integracoes(el); }));
  const corpo = $('#corpo', el);
  const w = c.whatsapp;

  if (abaInt === 'whatsapp') {
    pintar(corpo, html`<div class="grade g-21"><div class="cartao"><form class="form" id="f">
      <div class="campo"><span>Provedor</span><div class="modalidade-op">
        ${[['oficial', 'WhatsApp oficial (Meta)', 'Cloud API da Meta: número verificado, modelos aprovados, sem risco de bloqueio. Recomendado para volume.'], ['evolution', 'Evolution API', 'Não oficial, auto-hospedada, via QR Code.'], ['zapi', 'Z-API', 'Não oficial, serviço brasileiro em nuvem.'], ['simulado', 'Simulado', 'Demonstração: nada sai de verdade, as mensagens viram "entregue".']]
          .map(([k, t, s]) => html`<label><input type="radio" name="provedor" value="${k}" ${w.provedor === k ? 'checked' : ''}><b>${icone('chat')} ${t}${k === 'oficial' ? html` <span class="bdg verde sem" style="margin-left:6px">Recomendado</span>` : ''}</b><span>${s}</span></label>`)}</div></div>
      <div data-p="oficial" class="form">
        <div class="linha">${campo('Phone number ID', 'phone_id', w.phone_id, { ajuda: 'Meta for Developers → WhatsApp → Configuração da API' })}${campo('WhatsApp Business Account ID (WABA)', 'waba_id', w.waba_id, { ajuda: 'Para importar os modelos aprovados' })}</div>
        <div class="linha">${campo('Token de acesso permanente', 'token', w.token, { tipo: 'password', ajuda: 'Token de usuário do sistema com whatsapp_business_messaging' })}${campo('App secret', 'app_secret', w.app_secret, { tipo: 'password', ajuda: 'Valida a assinatura X-Hub-Signature-256 do webhook' })}</div>
        <div class="linha">${campo('Versão da Graph API', 'versao', w.versao, { ph: 'v21.0' })}</div>
        <div class="nota">No painel da Meta, em <b>Webhooks</b>, use a URL de retorno <span class="mono">${d.webhooks.whatsapp}</span> e o token de verificação <span class="mono">${d.webhooks.verify_token}</span>; assine o campo <b>messages</b>. Assim chegam as respostas dos clientes e os status de entrega e leitura.</div>
      </div>
      <div data-p="evolution zapi" class="form">
        <div class="linha">${campo('URL da API', 'url', w.url, { ph: 'https://api.seudominio.com' })}${campo('Instância', 'instancia', w.instancia)}</div>
        <div class="linha">${campo('Token / API key', 'token', w.token, { tipo: 'password' })}<span data-p="zapi">${campo('Client-Token (Z-API)', 'client_token', w.client_token, { tipo: 'password' })}</span></div>
        <div class="nota">Configure o webhook de mensagens recebidas e de status da instância para <span class="mono">${d.webhooks.whatsapp}</span>.</div>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn pri">Salvar</button><button type="button" class="btn" id="testar">${icone('raio')} Testar conexão</button><button type="button" class="btn" id="enviar">${icone('enviar')} Enviar mensagem de teste</button>
        <button type="button" class="btn" id="importar" data-p="oficial">${icone('download')} Importar modelos aprovados</button></div></form></div>
      <div class="cartao"><h3>Boas práticas que o sistema já aplica</h3><ul class="cinza" style="padding-left:18px;font-size:13px;line-height:1.7">
        <li>Janela de 24 h do WhatsApp oficial: fora dela, só modelo aprovado.</li><li>Limite de envios por minuto e horário permitido (Configurações).</li>
        <li>Opt-out automático quando o cliente responde SAIR, PARAR ou CANCELAR.</li><li>Retentativa automática em falhas temporárias.</li><li>Status de entregue e lida em tempo real pelo webhook.</li></ul></div></div>`);
    const f = $('#f', corpo);
    const sync = () => { const p = f.querySelector('[name=provedor]:checked').value; $$('[data-p]', f).forEach((x) => { const on = x.dataset.p.split(' ').includes(p); x.style.display = on ? '' : 'none'; x.querySelectorAll('input').forEach((i) => { i.disabled = !on; }); }); };
    $$('[name=provedor]', f).forEach((r) => r.addEventListener('change', sync));
    sync();
    f.addEventListener('submit', async (ev) => { ev.preventDefault(); try { const o = {}; for (const i of f.querySelectorAll('[name]:not(:disabled)')) if (i.type !== 'radio' || i.checked) o[i.name] = i.value; await api.put(E('/config'), { whatsapp: o }); aviso('WhatsApp salvo.'); estado.ctx.config.whatsapp = o.provedor; limparModelos(); integracoes(el); } catch (e) { aviso(e.message, 'erro'); } });
    $('#testar', f).onclick = async () => { try { aviso((await api.post(E('/integracoes/whatsapp/testar'))).mensagem); } catch (e) { aviso(e.message, 'erro'); } };
    $('#enviar', f).onclick = async () => {
      const tel = prompt('Número com DDD para o teste (ex.: 11999998888):');
      if (!tel) return;
      try { const r = await api.post(E('/integracoes/whatsapp/enviar-teste'), { telefone: tel }); aviso(r.status === 'falha' ? `Falhou: ${r.erro}` : `Mensagem ${r.status}.`, r.status === 'falha' ? 'erro' : 'ok'); } catch (e) { aviso(e.message, 'erro'); }
    };
    $('#importar', f).onclick = async () => { try { const r = await api.post(E('/integracoes/whatsapp/importar-modelos')); limparModelos(); aviso(`${r.aprovados} modelos aprovados · ${r.importados} importados.`); } catch (e) { aviso(e.message, 'erro'); } };
  }

  if (abaInt === 'ixc') {
    const x = c.ixc;
    pintar(corpo, html`<div class="grade g-21"><div class="cartao"><form class="form" id="f">
      ${chave('Integração ativa (sincroniza sozinha)', 'ativo', x.ativo)}
      <div class="linha">${campo('URL do IXC', 'url', x.url, { ph: 'https://ixc.seuprovedor.com.br' })}${campo('Token (usuário:token)', 'token', x.token, { tipo: 'password', ajuda: 'Usuário do webservice com permissão em clientes, contratos e financeiro' })}</div>
      <div class="linha">${campo('Sincronizar a cada (horas)', 'sincronizar_horas', x.sincronizar_horas, { tipo: 'number', attrs: 'min="1" max="24"' })}${campo('Recurso de bloqueio (opcional)', 'bloqueio_recurso', x.bloqueio_recurso, { ajuda: 'Formulário do IXC usado para bloquear o contrato. Vazio = vira tarefa para a equipe conferir.' })}</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn pri">Salvar</button><button type="button" class="btn" id="testar">${icone('raio')} Testar</button><button type="button" class="btn" id="sinc">${icone('sistema')} Sincronizar agora</button></div></form></div>
      <div class="cartao"><h3>O que vem do IXC</h3><ul class="cinza" style="padding-left:18px;font-size:13px;line-height:1.7"><li>Clientes e contratos (com a situação de acesso).</li><li>Faturas em aberto (fn_areceber), que entram na régua.</li><li>Baixa automática das faturas pagas no IXC e cancelamento das canceladas.</li><li>Bloqueio e desbloqueio de confiança pelo sistema e pela régua.</li></ul>
        <div class="separador" style="margin:12px 0"></div><h3 style="margin-bottom:8px">Últimas sincronizações</h3>
        ${d.ixc_historico.length ? d.ixc_historico.map((s) => html`<div class="feed-l" style="grid-template-columns:1fr auto"><div><p>${dataHora(s.inicio)} · ${num(s.clientes)} clientes · ${num(s.titulos)} faturas · ${num(s.pagos)} baixas</p>${s.erro ? html`<small class="vermelho-txt">${s.erro}</small>` : ''}</div>${etiqueta(s.status === 'ok' ? 'concluida' : s.status === 'falha' ? 'falha' : 'enviando', s.status)}</div>`) : vazio('Nunca sincronizado.')}</div></div>`);
    const f = $('#f', corpo);
    f.addEventListener('submit', async (ev) => { ev.preventDefault(); try { await salvar('ixc', f); integracoes(el); } catch (e) { aviso(e.message, 'erro'); } });
    $('#testar', f).onclick = async () => { try { aviso((await api.post(E('/integracoes/ixc/testar'))).mensagem); } catch (e) { aviso(e.message, 'erro'); } };
    $('#sinc', f).onclick = async (ev) => { ev.target.classList.add('carregando'); try { const r = await api.post(E('/integracoes/ixc/sincronizar')); aviso(`Sincronizado: ${num(r.clientes ?? 0)} clientes, ${num(r.titulos ?? 0)} faturas, ${num(r.pagos ?? 0)} baixas.`); integracoes(el); } catch (e) { aviso(e.message, 'erro'); } finally { ev.target.classList.remove('carregando'); } };
  }

  if (['spc', 'boavista', 'serasa'].includes(abaInt)) {
    const b = c[abaInt];
    const servicos = { spc: 'Negativação (inclusão e exclusão) e ofertas no SPC Negocia', boavista: 'Negativação no SCPC e ofertas no Acordo Certo', serasa: 'Negativação (PEFIN) e ofertas no Serasa Recupera / Limpa Nome' }[abaInt];
    pintar(corpo, html`<div class="grade g-21"><div class="cartao"><form class="form" id="f">
      <div class="campo"><span>Modo</span><div class="pilulas"><label class="chk" style="padding:6px 10px"><input type="radio" name="modo" value="simulado" ${b.modo === 'simulado' ? 'checked' : ''}> Simulado (homologação)</label><label class="chk" style="padding:6px 10px"><input type="radio" name="modo" value="producao" ${b.modo === 'producao' ? 'checked' : ''}> Produção</label></div></div>
      <div class="linha">${campo('URL do serviço', 'url', b.url, { ph: 'https://…' })}${campo('Código do associado / convênio', 'codigo', b.codigo)}</div>
      <div class="linha">${campo('Usuário', 'usuario', b.usuario)}${campo('Senha / chave', 'senha', b.senha, { tipo: 'password' })}</div>
      ${campo('Programa de ofertas', 'programa', b.programa)}
      <div style="display:flex;gap:8px"><button class="btn pri">Salvar</button><button type="button" class="btn" id="testar">${icone('raio')} Testar</button></div></form></div>
      <div class="cartao"><h3>${BUREAUS[abaInt]}</h3><p class="cinza" style="font-size:13px">${servicos}.</p>
        <div class="nota alerta">Cada birô fornece o layout e as credenciais no contrato de associado. Em <b>simulado</b>, o sistema gera protocolos locais e todo o fluxo (aviso prévio, inclusão, baixa, ofertas) funciona para treinar a equipe. Para produção, informe a URL e as credenciais do contrato; o mapeamento dos campos é ajustado ao layout recebido.</div>
        <div class="separador" style="margin:12px 0"></div><p class="cinza" style="font-size:12.5px;margin:0">Eventos das ofertas (acordo, pagamento, retirada) chegam em:<br><span class="mono">${d.webhooks.bureau}</span></p></div></div>`);
    const f = $('#f', corpo);
    f.addEventListener('submit', async (ev) => { ev.preventDefault(); try { const o = {}; for (const i of f.querySelectorAll('[name]')) if (i.type !== 'radio' || i.checked) o[i.name] = i.value; await api.put(E('/config'), { [abaInt]: o }); aviso('Salvo.'); integracoes(el); } catch (e) { aviso(e.message, 'erro'); } });
    $('#testar', f).onclick = async () => { try { aviso((await api.post(E(`/integracoes/bureau/${abaInt}/testar`))).mensagem); } catch (e) { aviso(e.message, 'erro'); } };
  }

  if (abaInt === 'email') {
    const x = c.email;
    pintar(corpo, html`<div class="cartao" style="max-width:760px"><form class="form" id="f">
      <div class="linha">${campo('Servidor SMTP', 'host', x.host, { ph: 'smtp.seudominio.com.br' })}${campo('Porta', 'porta', x.porta, { tipo: 'number' })}</div>
      <div class="linha">${campo('Usuário', 'usuario', x.usuario)}${campo('Senha', 'senha', x.senha, { tipo: 'password' })}</div>
      ${campo('Remetente', 'remetente', x.remetente, { ph: 'Cobrança <cobranca@empresa.com.br>' })}
      <p class="nota" style="margin:0">Sem servidor configurado, os e-mails ficam simulados (aparecem como entregues).</p><div><button class="btn pri">Salvar</button></div></form></div>`);
    $('#f', corpo).addEventListener('submit', async (ev) => { ev.preventDefault(); try { await salvar('email', ev.target); } catch (e) { aviso(e.message, 'erro'); } });
  }
  if (abaInt === 'sms') {
    const x = c.sms;
    pintar(corpo, html`<div class="cartao" style="max-width:760px"><form class="form" id="f">
      <label class="campo"><span>Provedor</span><select class="in" name="provedor"><option value="simulado" ${x.provedor === 'simulado' ? 'selected' : ''}>Simulado</option><option value="http" ${x.provedor === 'http' ? 'selected' : ''}>Gateway HTTP (POST JSON)</option></select></label>
      <div class="linha">${campo('URL do gateway', 'url', x.url)}${campo('Token', 'token', x.token, { tipo: 'password' })}</div><div><button class="btn pri">Salvar</button></div></form></div>`);
    $('#f', corpo).addEventListener('submit', async (ev) => { ev.preventDefault(); try { await salvar('sms', ev.target); } catch (e) { aviso(e.message, 'erro'); } });
  }
  if (abaInt === 'webhooks') {
    pintar(corpo, html`<div class="grade g2">${[['WhatsApp (Meta, Evolution, Z-API)', d.webhooks.whatsapp, 'Mensagens recebidas, status de entrega e leitura, opt-out.'], ['Birôs (ofertas de negociação)', d.webhooks.bureau, 'POST JSON { protocolo, evento: acordo | pagamento | retirada, parcelas, valor_centavos }.'], ['Token de verificação da Meta', d.webhooks.verify_token, 'Usado no hub.verify_token ao cadastrar o webhook.']]
      .map(([t, u, s]) => html`<div class="cartao"><h3>${t}</h3><p class="sub">${s}</p><div class="codigo" style="margin-top:10px">${u}</div><button class="btn peq" style="margin-top:10px" data-c="${u}">${icone('copiar')} Copiar</button></div>`)}</div>`);
    $$('[data-c]', corpo).forEach((b) => b.addEventListener('click', () => copiar(b.dataset.c)));
  }
}

/* --------------------------------------------------------- Configurações */
export async function configuracoes(el) {
  const { config: c } = await api.get(E('/config'));
  const m = estado.ctx.modulos;
  const bp = (v) => String((v ?? 0) / 100).replace('.', ',');
  pintar(el, html`<div class="cab"><div><span class="sobre">Administração</span><h1>Configurações</h1><p>Regras da cobrança desta empresa: juros, descontos, horários, distribuição da carteira, negativação, portal e ofertas.</p></div></div>
    <form id="f" class="grade g2">
      <div class="cartao form"><h3>Empresa e PIX</h3>
        <div class="linha">${campo('Nome exibido ao cliente', 'empresa_nome', c.empresa_nome)}${campo('CNPJ', 'empresa_documento', c.empresa_documento)}</div>
        <div class="linha">${campo('Telefone de atendimento', 'empresa_telefone', c.empresa_telefone)}${campo('Endereço', 'empresa_endereco', c.empresa_endereco)}</div>
        <div class="linha">${campo('Chave PIX', 'pix_chave', c.pix_chave, { ajuda: 'Gera o PIX copia e cola e o QR Code no portal' })}${campo('Nome do recebedor', 'pix_nome', c.pix_nome)}${campo('Cidade', 'pix_cidade', c.pix_cidade)}</div></div>
      <div class="cartao form"><h3>Encargos, descontos e parcelamento</h3>
        <div class="linha">${campo('Multa (%)', 'multa_bp', bp(c.multa_bp), { attrs: 'data-bp' })}${campo('Juros ao mês (%)', 'juros_mes_bp', bp(c.juros_mes_bp), { attrs: 'data-bp', ajuda: 'Proporcional por dia' })}</div>
        <div class="linha">${campo('Desconto máx. cobrador (%)', 'desc_cobrador', bp(c.desconto_max_bp.cobrador))}${campo('Supervisor (%)', 'desc_supervisor', bp(c.desconto_max_bp.supervisor))}${campo('Gestor (%)', 'desc_gestor', bp(c.desconto_max_bp.gestor))}</div>
        <div class="linha">${campo('Parcelas no máximo', 'parcelas_max', c.parcelas_max, { tipo: 'number' })}${campo('Parcela mínima (R$)', 'parcela_minima', reais(c.parcela_minima_centavos))}${campo('Quebra do acordo após (dias)', 'quebra_acordo_dias', c.quebra_acordo_dias, { tipo: 'number' })}</div></div>
      <div class="cartao form"><h3>Envio e distribuição</h3>
        <div class="linha">${campo('Enviar a partir de', 'horario_inicio', c.horario_inicio, { tipo: 'time' })}${campo('Até', 'horario_fim', c.horario_fim, { tipo: 'time' })}${campo('Envios por minuto', 'envios_por_minuto', c.envios_por_minuto, { tipo: 'number' })}</div>
        ${chave('Enviar aos sábados', 'enviar_sabado', c.enviar_sabado)}${chave('Enviar aos domingos', 'enviar_domingo', c.enviar_domingo)}
        <label class="campo"><span>Distribuição de clientes novos</span><select class="in" name="distribuicao"><option value="menor_carteira" ${c.distribuicao === 'menor_carteira' ? 'selected' : ''}>Para quem tem a menor carteira</option><option value="rodizio" ${c.distribuicao === 'rodizio' ? 'selected' : ''}>Rodízio</option><option value="manual" ${c.distribuicao === 'manual' ? 'selected' : ''}>Manual</option></select></label></div>
      ${m.negativacao || m.notificacoes ? html`<div class="cartao form"><h3>Negativação e notificação</h3>
        <div class="linha">${campo('Prazo do aviso prévio (dias)', 'negativacao_prazo_dias', c.negativacao_prazo_dias, { tipo: 'number', ajuda: 'O CDC exige comunicação prévia; o mercado usa 10 dias' })}${campo('Valor mínimo para negativar (R$)', 'neg_minimo', reais(c.negativacao_valor_minimo_centavos))}</div>
        ${campo('Prazo dado na notificação extrajudicial (dias)', 'notificacao_prazo_dias', c.notificacao_prazo_dias, { tipo: 'number' })}</div>` : ''}
      ${m.portal ? html`<div class="cartao form"><h3>Portal de autonegociação</h3><div class="linha">${campo('Desconto à vista no portal (%)', 'portal_desconto_vista_bp', bp(c.portal_desconto_vista_bp), { attrs: 'data-bp', ajuda: 'Em até 3x vale metade do desconto' })}${campo('Parcelas no portal', 'portal_parcelas_max', c.portal_parcelas_max, { tipo: 'number' })}</div></div>` : ''}
      ${m.ofertas ? html`<div class="cartao form"><h3>Ofertas nos birôs (padrão)</h3><div class="linha">${campo('Desconto (%)', 'oferta_desconto_bp', bp(c.oferta_desconto_bp), { attrs: 'data-bp' })}${campo('Parcelas até', 'oferta_parcelas_max', c.oferta_parcelas_max, { tipo: 'number' })}${campo('Validade (dias)', 'oferta_validade_dias', c.oferta_validade_dias, { tipo: 'number' })}</div></div>` : ''}
      <div style="grid-column:1/-1;display:flex;justify-content:flex-end"><button class="btn pri" style="height:44px">${icone('check')} Salvar configurações</button></div>
    </form>`);
  $('#f', el).addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = ev.target;
    const val = (n) => f.querySelector(`[name=${n}]`);
    const pbp = (n) => Math.round(Number(String(val(n).value || 0).replace(',', '.')) * 100);
    const cent = (n) => Math.round(Number(String(val(n).value || 0).replace(/\./g, '').replace(',', '.')) * 100);
    const o = {};
    for (const k of ['empresa_nome', 'empresa_documento', 'empresa_telefone', 'empresa_endereco', 'pix_chave', 'pix_nome', 'pix_cidade', 'horario_inicio', 'horario_fim', 'distribuicao']) o[k] = val(k).value;
    for (const k of ['parcelas_max', 'quebra_acordo_dias', 'envios_por_minuto', 'negativacao_prazo_dias', 'notificacao_prazo_dias', 'portal_parcelas_max', 'oferta_parcelas_max', 'oferta_validade_dias']) if (val(k)) o[k] = Number(val(k).value);
    for (const k of ['multa_bp', 'juros_mes_bp', 'portal_desconto_vista_bp', 'oferta_desconto_bp']) if (val(k)) o[k] = pbp(k);
    o.enviar_sabado = val('enviar_sabado').checked; o.enviar_domingo = val('enviar_domingo').checked;
    o.desconto_max_bp = { cobrador: pbp('desc_cobrador'), supervisor: pbp('desc_supervisor'), gestor: pbp('desc_gestor') };
    o.parcela_minima_centavos = cent('parcela_minima');
    if (val('neg_minimo')) o.negativacao_valor_minimo_centavos = cent('neg_minimo');
    try { await api.put(E('/config'), o); aviso('Configurações salvas.'); } catch (e) { aviso(e.message, 'erro'); }
  });
}
export { pct };
