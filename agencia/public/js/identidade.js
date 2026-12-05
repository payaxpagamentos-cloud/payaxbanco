import { api } from './api.js';
import { h, escolherArquivos, toast } from './ui.js';

/**
 * Seção "Identidade visual" do cadastro do cliente: logos, cores, fontes, estilo, usar/evitar, contatos e referências.
 * Tudo que for pedido de criação para o cliente leva esta identidade como modelo (o servidor acrescenta o caminho no pedido).
 */

const IMAGENS = 'image/png,image/jpeg,image/webp,image/svg+xml';
const LOGOS = [['logo-principal', 'Logo principal'], ['logo-fundo-escuro', 'Logo para fundo escuro'], ['simbolo', 'Símbolo / ícone']];
const CORES_PADRAO = ['Principal', 'Secundária', 'Destaque'];

/** Imagem da pasta de entregas com a sessão (vira blob). Sem cache: o logo pode ter sido trocado. */
export function imagem(caminho, alt = '') {
  const img = h('img', { alt, loading: 'lazy' });
  api.blob(`/agencia/sala/imagem?caminho=${encodeURIComponent(caminho)}&v=${Date.now()}`).then((url) => { if (url) img.src = url; }).catch(() => {});
  return img;
}

/** Mini resumo (lista de clientes): logo pequeno e as cores. */
export function resumoIdentidade(r) {
  if (!r?.tem) return h('span', { class: 'sub' }, 'Não cadastrada');
  return h('span', { class: 'idv-resumo' },
    r.logo ? h('span', { class: 'idv-mini-logo' }, imagem(r.logo, 'logo')) : null,
    r.cores.slice(0, 5).map((c) => h('i', { class: 'idv-bolinha', style: `background:${c}`, title: c })));
}

/**
 * Monta a seção. slug = null para cliente novo (os dados são guardados depois de criar o cliente).
 * Devolve { el, salvar(slug) }.
 */
export async function blocoIdentidade(slug) {
  let atual = { dados: {}, logos: {}, referencias: [] };
  if (slug) { try { atual = await api.get(`/agencia/identidade/${slug}`); } catch (e) { toast(e.message, 'erro'); } }
  const d = atual.dados ?? {};
  const remover = new Set();

  // Logos: um por tipo, com a imagem atual e a opção de trocar ou remover.
  const escolhasLogo = {};
  const logos = h('div', { class: 'idv-logos' }, LOGOS.map(([tipo, rotulo]) => {
    const esc = escolherArquivos({ aceitar: IMAGENS, multiplo: false, texto: atual.logos?.[tipo] ? 'Trocar' : 'Enviar', solto: true });
    escolhasLogo[tipo] = esc.entrada;
    const caminho = atual.logos?.[tipo];
    const previa = h('div', { class: `idv-previa${tipo === 'logo-fundo-escuro' ? ' escuro' : ''}` }, caminho ? imagem(caminho, rotulo) : h('span', { class: 'sub' }, 'sem arquivo'));
    const btnRemover = caminho ? h('button', { type: 'button', class: 'link-botao pequeno', onclick: () => { remover.add(caminho); previa.replaceChildren(h('span', { class: 'sub' }, 'será removido ao salvar')); btnRemover.remove(); } }, 'Remover') : null;
    return h('div', { class: 'idv-logo' }, h('strong', {}, rotulo), previa, esc.el, btnRemover);
  }));

  // Cores: seletor + código (#F5C400) + nome. Só entra a linha que tiver código.
  const listaCores = h('div', { class: 'idv-cores' });
  const linhaCor = (c = {}) => {
    const hex = h('input', { type: 'text', value: c.hex ?? '', placeholder: 'escolher', maxlength: 7, class: 'idv-hex', 'aria-label': 'Código da cor (ex.: #F5C400)' });
    const seletor = h('input', { type: 'color', value: /^#[0-9a-f]{6}$/i.test(c.hex ?? '') ? c.hex : '#000000', 'aria-label': 'Escolher cor' });
    const nome = h('input', { type: 'text', value: c.nome ?? '', placeholder: 'Nome (ex.: Principal)', maxlength: 40, 'aria-label': 'Nome da cor' });
    // Sem código, o quadradinho fica "vazio" (xadrez) para não parecer que a cor já foi escolhida.
    const marcar = () => seletor.classList.toggle('vazia', !/^#[0-9a-f]{6}$/i.test(hex.value));
    seletor.addEventListener('input', () => { hex.value = seletor.value.toUpperCase(); marcar(); });
    hex.addEventListener('input', () => { if (/^#[0-9a-f]{6}$/i.test(hex.value)) seletor.value = hex.value; marcar(); });
    marcar();
    const linha = h('div', { class: 'idv-cor' }, seletor, hex, nome, h('button', { type: 'button', class: 'btn-icone', 'aria-label': 'Tirar esta cor', onclick: () => linha.remove() }, '✕'));
    listaCores.append(linha);
  };
  (d.cores?.length ? d.cores : CORES_PADRAO.map((nome) => ({ nome }))).forEach(linhaCor);
  const maisCor = h('button', { type: 'button', class: 'btn btn-pequeno', onclick: () => { if (listaCores.children.length < 8) linhaCor(); else toast('No máximo 8 cores.', 'erro'); } }, '+ Adicionar cor');

  const campo = (nome, rotulo, { tipo = 'input', placeholder, meia = false, max } = {}) => {
    const el = tipo === 'textarea'
      ? h('textarea', { 'data-idv': nome, rows: 2, placeholder, maxlength: max }, d[nome] ?? '')
      : h('input', { type: 'text', 'data-idv': nome, value: d[nome] ?? '', placeholder, maxlength: max });
    return h('label', { class: meia ? 'campo meia' : 'campo' }, h('span', {}, rotulo), el);
  };

  // Referências: peças que o cliente gosta (a equipe segue o estilo, não copia).
  const refs = h('div', { class: 'galeria' }, (atual.referencias ?? []).map((c) => {
    const item = h('div', { class: 'galeria-item' }, imagem(c, 'referência'),
      h('button', { type: 'button', class: 'link-botao pequeno', onclick: () => { remover.add(c); item.remove(); } }, 'Remover'));
    return item;
  }));
  const novasRefs = escolherArquivos({ aceitar: IMAGENS, solto: true });

  const el = h('fieldset', { class: 'idv' },
    h('legend', {}, '🎨 Identidade visual'),
    h('p', { class: 'sub' }, 'Tudo que for pedido de criação para este cliente (flyer, banner, post, vídeo, anúncio) usa esta identidade como modelo.'),
    h('h4', {}, 'Logos'), logos,
    h('h4', {}, 'Cores'), listaCores, maisCor,
    h('div', { class: 'form' },
      campo('fonte_titulos', 'Fonte dos títulos', { meia: true, placeholder: 'Ex.: Montserrat Bold', max: 80 }),
      campo('fonte_textos', 'Fonte dos textos', { meia: true, placeholder: 'Ex.: Open Sans', max: 80 }),
      campo('estilo', 'Estilo visual', { tipo: 'textarea', placeholder: 'Ex.: moderno e limpo, fotos claras, bastante espaço em branco', max: 600 }),
      campo('usar', 'Usar sempre', { tipo: 'textarea', placeholder: 'Ex.: logo no canto inferior direito, fundo amarelo nas ofertas', max: 800 }),
      campo('evitar', 'Evitar', { tipo: 'textarea', placeholder: 'Ex.: fundo vermelho, letras finas, foto escura', max: 800 }),
      campo('slogan', 'Slogan / assinatura', { meia: true, max: 160 }),
      campo('contatos', 'Contatos que vão nas peças', { meia: true, placeholder: 'WhatsApp, @, site, endereço', max: 300 }),
      campo('observacoes', 'Observações', { tipo: 'textarea', max: 1500 })),
    h('h4', {}, 'Referências (peças que o cliente gosta)'), refs, novasRefs.el);

  async function salvar(slugFinal) {
    const dados = { cores: [...listaCores.children].map((l) => ({ hex: l.querySelector('.idv-hex').value.trim(), nome: l.querySelectorAll('input[type=text]')[1].value.trim() })).filter((c) => c.hex) };
    for (const inp of el.querySelectorAll('[data-idv]')) dados[inp.dataset.idv] = inp.value;
    const base = `/agencia/identidade/${slugFinal}`;
    await api.put(base, dados);
    for (const c of remover) await api.del(`${base}/arquivo?caminho=${encodeURIComponent(c)}`);
    const enviar = (tipo, arq) => api.enviarArquivo(`${base}/arquivo?tipo=${tipo}`, arq, { 'Content-Type': 'application/octet-stream', 'X-Nome-Arquivo': encodeURIComponent(arq.name) });
    for (const [tipo, inp] of Object.entries(escolhasLogo)) if (inp.files[0]) await enviar(tipo, inp.files[0]);
    for (const arq of novasRefs.entrada.files) await enviar('referencia', arq);
  }

  return { el, salvar };
}

/**
 * Aviso nos formulários de pedido: ao escolher o cliente, mostra se a identidade visual dele vai junto.
 * form = o formulário com o select name="cliente_slug".
 */
export async function avisoIdentidade(form) {
  const sel = form.querySelector('select[name=cliente_slug]');
  if (!sel) return;
  let idv = {};
  try { idv = (await api.get('/agencia/identidade')).identidades; } catch { return; }
  const aviso = h('p', { class: 'idv-aviso' });
  const mostrar = () => {
    const r = idv[sel.value];
    const nome = sel.selectedOptions[0]?.textContent ?? '';
    aviso.className = `idv-aviso${r?.tem ? '' : ' falta'}`;
    aviso.replaceChildren(...(r?.tem
      ? ['🎨 A equipe vai usar a identidade visual de ', h('b', {}, nome), ' como modelo. ', resumoIdentidade(r)]
      : ['⚠️ ', h('b', {}, nome), ` ainda não tem identidade visual cadastrada. Cadastre em ${sel.value === 'interno' ? 'Clientes → 🎨 Identidade da Konquiste' : 'Clientes → Editar'} para as peças saírem no padrão certo.`]));
  };
  sel.addEventListener('change', mostrar);
  sel.closest('label').after(aviso);
  mostrar();
}
