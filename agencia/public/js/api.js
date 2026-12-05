/** Endereço base do portal (ex.: '/agencia'), deduzido de onde este arquivo foi carregado. */
export const BASE = new URL('..', import.meta.url).pathname.replace(/\/$/, '');

const CHAVE = 'agencia.sessao';
let memoria = null;

export const sessao = {
  get() {
    try { return JSON.parse(localStorage.getItem(CHAVE)) || memoria; } catch { return memoria; }
  },
  set(dados) {
    memoria = dados;
    try { localStorage.setItem(CHAVE, JSON.stringify(dados)); } catch { /* armazenamento indisponível */ }
  },
  limpar() {
    memoria = null;
    try { localStorage.removeItem(CHAVE); } catch { /* ignora */ }
  },
};

export class ErroApi extends Error {
  constructor(mensagem, status, detalhes) { super(mensagem); this.status = status; this.detalhes = detalhes; }
}

async function chamar(metodo, caminho, corpo, { bruto = false } = {}) {
  const headers = {};
  const s = sessao.get();
  if (s?.token) headers.Authorization = `Bearer ${s.token}`;
  if (corpo !== undefined) headers['Content-Type'] = 'application/json';
  let resp;
  try {
    resp = await fetch(`${BASE}/api${caminho}`, { method: metodo, headers, body: corpo === undefined ? undefined : JSON.stringify(corpo) });
  } catch {
    throw new ErroApi('Sem conexão com o servidor. Verifique a internet.', 0);
  }
  if (resp.status === 401 && !caminho.startsWith('/auth/')) {
    sessao.limpar();
    window.dispatchEvent(new CustomEvent('agencia:sair'));
  }
  if (!resp.ok) {
    let dados = {};
    try { dados = await resp.json(); } catch { /* sem corpo */ }
    throw new ErroApi(dados.erro || `Erro ${resp.status}.`, resp.status, dados.detalhes);
  }
  if (bruto) return resp;
  return resp.status === 204 ? null : resp.json();
}

export const api = {
  get: (c) => chamar('GET', c),
  post: (c, b = {}) => chamar('POST', c, b),
  put: (c, b = {}) => chamar('PUT', c, b),
  patch: (c, b = {}) => chamar('PATCH', c, b),
  del: (c) => chamar('DELETE', c),
  /** Envia um arquivo (o .zip da atualização) como corpo da requisição, com a sessão atual. */
  async enviarArquivo(c, arquivo, cabecalhos = {}) {
    const s = sessao.get();
    let resp;
    try {
      resp = await fetch(`${BASE}/api${c}`, { method: 'POST', headers: { 'Content-Type': 'application/zip', ...(s?.token ? { Authorization: `Bearer ${s.token}` } : {}), ...cabecalhos }, body: arquivo });
    } catch {
      throw new ErroApi('Sem conexão com o servidor. Verifique a internet.', 0);
    }
    let dados = {};
    try { dados = await resp.json(); } catch { /* sem corpo */ }
    if (!resp.ok) throw new ErroApi(dados.erro || `Erro ${resp.status}.`, resp.status);
    return dados;
  },
  /** Busca uma imagem com a sessão atual e devolve um endereço blob: para usar no <img>. */
  async blob(c) {
    const resp = await chamar('GET', c, undefined, { bruto: true });
    return URL.createObjectURL(await resp.blob());
  },
  /** Baixa um arquivo (CSV) com a sessão atual. */
  async baixar(c, nome) {
    const resp = await chamar('GET', c, undefined, { bruto: true });
    const url = URL.createObjectURL(await resp.blob());
    const a = Object.assign(document.createElement('a'), { href: url, download: nome });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },
};
