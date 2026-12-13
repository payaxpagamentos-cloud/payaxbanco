/* Portal de autonegociação do devedor: vê a dívida, paga no PIX (QR Code) ou fecha acordo sozinho. */
const API = new URL('../api', import.meta.url).pathname;
const token = new URLSearchParams(location.search).get('t') ?? '';
const app = document.getElementById('app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const moeda = (c) => (Number(c || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const data = (d) => (d ? d.slice(0, 10).split('-').reverse().join('/') : '');

async function chamar(metodo, caminho, corpo) {
  const r = await fetch(`${API}/portal/${encodeURIComponent(token)}${caminho}`, { method: metodo, headers: corpo ? { 'Content-Type': 'application/json' } : {}, body: corpo ? JSON.stringify(corpo) : undefined });
  if (!r.ok) { let m = 'Não foi possível concluir. Tente de novo.'; try { m = (await r.json()).erro || m; } catch { /* sem corpo */ } throw new Error(m); }
  return r.status === 204 ? null : r.json();
}
function aviso(t) { const a = Object.assign(document.createElement('div'), { className: 'aviso', textContent: t }); document.body.append(a); setTimeout(() => a.remove(), 3000); }
async function copiar(t) { try { await navigator.clipboard.writeText(t); aviso('Código copiado! Cole no app do seu banco.'); } catch { aviso('Selecione e copie o código manualmente.'); } }
function folha(conteudo) {
  const v = Object.assign(document.createElement('div'), { className: 'veu' });
  v.innerHTML = `<div class="folha" role="dialog">${conteudo}</div>`;
  v.addEventListener('click', (e) => { if (e.target === v || e.target.closest('[data-fechar]')) v.remove(); });
  document.body.append(v);
  return v;
}

async function pix(titulo) {
  const f = folha('<p class="carregando" style="padding:40px">Gerando PIX…</p>');
  try {
    const p = await chamar('GET', `/pix?titulo=${titulo}`);
    f.querySelector('.folha').innerHTML = `<div class="qr"><h2>Pague ${moeda(p.valor)} no PIX</h2><p style="color:var(--t2);margin:0">Abra o app do banco, escolha PIX e leia o QR Code ou use o copia e cola.</p>
      ${p.qr}<div class="codigo">${esc(p.codigo)}</div><button class="btn bloco" id="cp">Copiar código PIX</button><button class="btn sec bloco" style="margin-top:8px" data-fechar>Fechar</button>
      <p style="color:var(--t3);font-size:12px">A baixa acontece automaticamente após a confirmação do pagamento.</p></div>`;
    f.querySelector('#cp').onclick = () => copiar(p.codigo);
  } catch (e) { f.querySelector('.folha').innerHTML = `<p class="erro">${esc(e.message)}</p><button class="btn sec bloco" data-fechar>Fechar</button>`; }
}

async function iniciar() {
  if (!token) { app.innerHTML = '<p class="erro">Link inválido. Use o link que você recebeu por mensagem.</p>'; return; }
  let d;
  try { d = await chamar('GET', ''); } catch (e) { app.innerHTML = `<p class="erro">${esc(e.message)}</p>`; return; }
  const vencidas = d.titulos.filter((t) => t.atraso > 0 && !t.acordo);
  const total = vencidas.reduce((s, t) => s + t.atualizado, 0);
  const melhor = d.opcoes[0];
  document.title = `${d.empresa} · Regularize sua situação`;
  app.innerHTML = `
    <header class="topo"><small>${esc(d.empresa)}${d.credor ? ` · credor ${esc(d.credor)}` : ''}</small><h1>Olá, ${esc(d.cliente)}!</h1><p>CPF/CNPJ ${esc(d.documento)} · Resolva agora, sem filas e sem ligação.</p></header>
    <section class="total"><span>${vencidas.length ? 'Total em atraso hoje' : 'Situação'}</span><b>${vencidas.length ? moeda(total) : 'Tudo em dia ✓'}</b>
      ${melhor && melhor.desconto ? `<small>À vista sai por <b style="display:inline;font-size:inherit;color:var(--marca-esc)">${moeda(melhor.total)}</b> <span class="selo">economize ${moeda(melhor.desconto)}</span></small>` : vencidas.length ? '<small>Valor com multa e juros até hoje.</small>' : ''}</section>
    ${d.opcoes.length ? `<section class="cartao"><h2>Negocie em poucos cliques</h2><form id="neg">${d.opcoes.map((o, i) => `<label class="op"><input type="radio" name="p" value="${o.parcelas}" ${i === 0 ? 'checked' : ''}>
      <span>${o.parcelas === 1 ? 'À vista' : `${o.parcelas}x de ${moeda(o.parcela)}`}${o.desconto ? `<span class="selo">-${moeda(o.desconto)}</span>` : ''}<small>1º vencimento ${data(o.primeiro_vencimento)}</small></span><b>${moeda(o.total)}</b></label>`).join('')}
      <button class="btn bloco" style="margin-top:14px">Fechar acordo</button></form></section>` : ''}
    <section class="cartao"><h2>Suas faturas em aberto</h2>${d.titulos.length ? d.titulos.map((t) => `<div class="fat"><div><b>${esc(t.descricao || 'Fatura')}</b><br><span style="color:var(--t2);font-size:13px">Venc. ${data(t.vencimento)} · ${moeda(t.valor)}</span><br>
      ${t.acordo ? '<em class="ok">Parcela do seu acordo</em>' : t.atraso > 0 ? `<em>${t.atraso} dias de atraso · hoje ${moeda(t.atualizado)}</em>` : '<em class="ok">A vencer</em>'}</div>
      ${d.pix ? `<button class="btn peq" data-pix="${t.id}">PIX</button>` : ''}${t.link_boleto ? `<a class="btn sec peq" href="${esc(t.link_boleto)}" target="_blank" rel="noopener">Boleto</a>` : ''}</div>`).join('') : '<p style="color:var(--t2)">Nenhuma fatura em aberto. Obrigado!</p>'}</section>
    <footer class="rodape"><p>Dúvidas? ${d.telefone ? `Fale com ${esc(d.empresa)}: ${esc(d.telefone)}` : `Fale com ${esc(d.empresa)}.`}</p>
      ${d.opt_out ? '<p>Você não recebe mais mensagens de cobrança.</p>' : '<button id="sair">Não quero receber mensagens de cobrança</button>'}<p>Ambiente seguro · Manager Cob</p></footer>`;

  app.querySelectorAll('[data-pix]').forEach((b) => b.addEventListener('click', () => pix(b.dataset.pix)));
  app.querySelector('#neg')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button');
    btn.disabled = true;
    try {
      const a = await chamar('POST', '/acordo', { parcelas: Number(new FormData(e.target).get('p')) });
      const f = folha(`<div class="sucesso"><div class="ic">✓</div><h2>Acordo nº ${a.id} fechado!</h2><p style="color:var(--t2)">Total de ${moeda(a.total)}. Pague a 1ª parcela para garantir o desconto.</p>
        <table>${a.parcelas.map((p) => `<tr><td>${p.parcela}ª · ${data(p.vencimento)}</td><td>${moeda(p.valor_centavos)}</td></tr>`).join('')}</table>
        <button class="btn bloco" style="margin-top:16px" id="ok">Ver parcelas e pagar no PIX</button></div>`);
      f.querySelector('#ok').onclick = () => { f.remove(); iniciar(); };
    } catch (err) { aviso(err.message); btn.disabled = false; }
  });
  app.querySelector('#sair')?.addEventListener('click', async () => {
    if (!confirm('Parar de receber mensagens de cobrança? A dívida continua em aberto.')) return;
    await chamar('POST', '/optout').catch(() => null);
    aviso('Pronto. Você não receberá mais mensagens.');
    iniciar();
  });
}
iniciar();
