/*
 Rastreador de Veículos — © 2026 Adriano Almeida. Todos os direitos reservados.
 Software proprietário. Uso mediante licença. É proibida a reprodução, distribuição, engenharia reversa ou
 criação de obra derivada sem autorização expressa do titular (Leis 9.609/98 e 9.610/98 — Brasil).
*/
/**
 * Arquivos do cadastro (documento do veículo; foto, CNH, comprovantes e caução do motorista): o campo para escolher o arquivo
 * dentro do formulário, o envio depois de salvar, a abertura do arquivo guardado e os cartões da documentação.
 */
import { api } from './api.js';
import { el, toast, inteiro, etiqueta, icone } from './ui.js';
import { indicador } from './comum.js';

const base = (ctx) => `/empresas/${ctx.empresaId}`;
const MAX = 8_000_000;

/** Abre o arquivo guardado numa aba nova (a busca leva a sessão; o navegador mostra a foto ou o PDF). */
export async function abrirAnexo(ctx, id) {
  const janela = window.open('', '_blank');
  try {
    const b = await (await api.get(`${base(ctx)}/anexos/${id}`, { bruto: true })).blob();
    const url = URL.createObjectURL(b);
    if (janela) janela.location = url; else location.href = url;
  } catch (err) { janela?.close(); toast(err.message, true); }
}

/** Foto guardada (ex.: a foto do motorista) num <img>; sem foto, as iniciais. */
export function fotoAnexo(ctx, id, nome = '', classe = 'foto-cadastro') {
  const caixa = el('span', { class: classe, title: nome });
  const iniciais = String(nome).trim().split(/\s+/).slice(0, 2).map((p) => p[0]?.toUpperCase() ?? '').join('');
  caixa.textContent = iniciais;
  if (id) {
    api.get(`${base(ctx)}/anexos/${id}`, { bruto: true }).then((r) => r.blob()).then((b) => {
      const url = URL.createObjectURL(b);
      const img = el('img', { alt: nome, src: url, onload: () => URL.revokeObjectURL(url) });
      caixa.textContent = ''; caixa.append(img);
    }).catch(() => { /* fica com as iniciais */ });
  }
  return caixa;
}

const lerComoDataUrl = (arquivo) => new Promise((ok, erro) => { const l = new FileReader(); l.onload = () => ok(l.result); l.onerror = () => erro(new Error('Não consegui ler o arquivo.')); l.readAsDataURL(arquivo); });
/** Foto tirada no celular chega com vários megabytes: reduz para até 1.800 px e JPEG, que fica leve e legível. */
async function prepararArquivo(arquivo) {
  if (arquivo.type === 'application/pdf') {
    if (arquivo.size > MAX) throw new Error('O PDF passa de 8 MB. Envie um arquivo menor.');
    return lerComoDataUrl(arquivo);
  }
  if (!arquivo.type.startsWith('image/')) throw new Error('Envie uma foto (JPEG, PNG) ou um PDF.');
  try {
    const bmp = await createImageBitmap(arquivo);
    const escala = Math.min(1, 1800 / Math.max(bmp.width, bmp.height));
    const tela = Object.assign(document.createElement('canvas'), { width: Math.round(bmp.width * escala), height: Math.round(bmp.height * escala) });
    tela.getContext('2d').drawImage(bmp, 0, 0, tela.width, tela.height);
    return tela.toDataURL('image/jpeg', 0.86);
  } catch {
    if (arquivo.size > MAX) throw new Error('A foto passa de 8 MB. Envie uma menor.');
    return lerComoDataUrl(arquivo);
  }
}

/**
 * Conjunto de arquivos de um formulário. Cada `campo(tipo, rótulo)` mostra o que já está guardado (ver, trocar, tirar) e deixa
 * escolher um arquivo; nada é enviado até `enviar(rota, id)`, chamado depois que o cadastro foi salvo.
 * `atuais`: { tipo: id do arquivo guardado }.
 */
export function arquivosDoFormulario(ctx, atuais = {}) {
  const escolhidos = new Map(); // tipo → File
  const tirar = new Set();      // ids guardados que o usuário mandou tirar
  function campo(tipo, rotulo, { aceita = 'application/pdf,image/*', dica = '', aoEscolher = null } = {}) {
    const entrada = el('input', { type: 'file', accept: aceita, style: 'display:none' });
    const estado = el('span', { class: 'arquivo-estado' });
    const acoes = el('span', { class: 'arquivo-acoes' });
    const desenhar = () => {
      const novo = escolhidos.get(tipo);
      const guardado = atuais[tipo] && !tirar.has(atuais[tipo]);
      estado.replaceChildren(novo ? etiqueta(`novo: ${novo.name.slice(0, 28)}`, 'info') : guardado ? etiqueta('arquivado', 'ok') : etiqueta('não anexado', ''));
      acoes.replaceChildren(...[
        guardado && !novo ? el('button', { type: 'button', class: 'btn pequeno', onclick: () => abrirAnexo(ctx, atuais[tipo]) }, 'Ver') : null,
        el('button', { type: 'button', class: 'btn pequeno', onclick: () => entrada.click() }, guardado || novo ? 'Trocar' : 'Anexar'),
        novo ? el('button', { type: 'button', class: 'btn pequeno', onclick: () => { escolhidos.delete(tipo); entrada.value = ''; desenhar(); } }, 'Desfazer')
          : guardado ? el('button', { type: 'button', class: 'btn pequeno perigo', onclick: () => { tirar.add(atuais[tipo]); desenhar(); } }, 'Tirar') : null].filter(Boolean));
    };
    entrada.addEventListener('change', async () => {
      const f = entrada.files?.[0];
      if (!f) return;
      escolhidos.set(tipo, f); desenhar();
      try { await aoEscolher?.(f); } catch (err) { toast(err.message, true); }
    });
    desenhar();
    return el('div', { class: 'campo-arquivo' }, el('div', { class: 'arquivo-rotulo' }, el('strong', {}, rotulo), dica ? el('span', { class: 'pequeno mudo' }, dica) : null), estado, acoes, entrada);
  }
  /** Envia o que foi escolhido e tira o que foi marcado para sair. Devolve quantos arquivos subiram. */
  async function enviar(rota, id) {
    let n = 0;
    for (const anexoId of tirar) { if (![...escolhidos.keys()].some((t) => atuais[t] === anexoId)) await api.del(`${base(ctx)}/anexos/${anexoId}`); }
    for (const [tipo, f] of escolhidos) {
      await api.post(`${base(ctx)}/${rota}/${id}/anexos`, { tipo, nome: f.name, arquivo: await prepararArquivo(f) });
      n++;
    }
    return n;
  }
  return { campo, enviar, escolhido: (tipo) => escolhidos.get(tipo) ?? null, tem: (tipo) => escolhidos.has(tipo) || Boolean(atuais[tipo] && !tirar.has(atuais[tipo])) };
}

/** Etiqueta da documentação na lista: completa, ou pendente com o que falta (no texto ao passar o mouse e embaixo). */
export function etiquetaDocumentacao(pendencias = []) {
  if (!pendencias.length) return etiqueta('completa', 'ok');
  return el('span', { title: pendencias.join('\n') }, etiqueta(`${pendencias.length} pendência${pendencias.length > 1 ? 's' : ''}`, 'aviso'),
    el('div', { class: 'pequeno mudo', style: 'max-width:220px;white-space:normal' }, pendencias[0] + (pendencias.length > 1 ? ` e mais ${pendencias.length - 1}` : '')));
}

/** Cartões do alto da lista: cadastrados, ativos, com a documentação completa e com pendência. */
export function cartoesDocumentacao(lista, { nome, icone: ic = 'veiculos', extra = null } = {}) {
  const ativos = lista.filter((x) => x.ativo);
  const completos = ativos.filter((x) => !(x.pendencias ?? []).length).length;
  const pendentes = ativos.length - completos;
  return el('div', { class: 'grade', style: 'margin-bottom:18px' },
    indicador(`${nome} cadastrados`, inteiro(lista.length), lista.length === ativos.length ? 'todos ativos' : `${inteiro(lista.length - ativos.length)} inativo(s)`, '', ic),
    indicador('Ativos', inteiro(ativos.length), 'em uso na empresa', '', 'check'),
    indicador('Documentação completa', inteiro(completos), ativos.length ? `${Math.round((completos / ativos.length) * 100)}% dos ativos` : 'nenhum ativo', completos && !pendentes ? 'ok' : '', 'relatorios'),
    indicador('Com pendência', inteiro(pendentes), pendentes ? 'falta documento ou dado' : 'nada faltando', pendentes ? 'aviso' : 'ok', 'alertas'),
    extra);
}

export { icone };
