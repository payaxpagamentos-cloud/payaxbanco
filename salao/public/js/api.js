/** Endereço base do app (ex.: '/taxi'), deduzido de onde este arquivo foi carregado: funciona na raiz do domínio ou num caminho. */
export const BASE = new URL('..', import.meta.url).pathname.replace(/\/$/, '');

/** Chamadas à API com a sessão do usuário. */
let CHAVE = 'salao.sessao';
let memoria = null;
export const usarSessao = (nome) => { CHAVE = `salao.sessao.${nome}`; };

/** "Lembrar de mim": guarda a sessão no navegador; sem marcar, vale só enquanto a aba estiver aberta. */
export const sessao = {
  get() {
    try { return JSON.parse(localStorage.getItem(CHAVE) || sessionStorage.getItem(CHAVE)) || memoria; } catch { return memoria; }
  },
  set(dados, lembrar = true) {
    memoria = dados;
    try {
      (lembrar ? localStorage : sessionStorage).setItem(CHAVE, JSON.stringify(dados));
      (lembrar ? sessionStorage : localStorage).removeItem(CHAVE);
    } catch { /* armazenamento indisponível */ }
  },
  limpar() {
    memoria = null;
    try { localStorage.removeItem(CHAVE); sessionStorage.removeItem(CHAVE); } catch { /* ignora */ }
  },
};

export class ErroApi extends Error {
  constructor(mensagem, status) { super(mensagem); this.status = status; }
}

async function chamar(metodo, caminho, corpo, { bruto = false, arquivo = null, headers: extras = {} } = {}) {
  const headers = { ...extras };
  const s = sessao.get();
  if (s?.token) headers.Authorization = `Bearer ${s.token}`;
  if (arquivo) headers['Content-Type'] = 'application/octet-stream';
  else if (corpo !== undefined) headers['Content-Type'] = 'application/json';
  let resp;
  try {
    resp = await fetch(`${BASE}/api${caminho}`, { method: metodo, headers, body: arquivo ?? (corpo === undefined ? undefined : JSON.stringify(corpo)) });
  } catch {
    throw new ErroApi('Sem conexão com o servidor. Verifique a internet.', 0);
  }
  if (resp.status === 401 && !caminho.startsWith('/auth/')) {
    sessao.limpar();
    window.dispatchEvent(new CustomEvent('salao:sair'));
  }
  if (!resp.ok) {
    let msg = `Erro ${resp.status}`;
    try { msg = (await resp.json()).erro || msg; } catch { /* sem corpo */ }
    throw new ErroApi(msg, resp.status);
  }
  if (bruto) return resp;
  if (resp.status === 204) return null;
  return resp.json();
}

export const api = {
  get: (c, o) => chamar('GET', c, undefined, o),
  post: (c, b = {}) => chamar('POST', c, b),
  patch: (c, b) => chamar('PATCH', c, b),
  put: (c, b) => chamar('PUT', c, b),
  del: (c) => chamar('DELETE', c),
  /** Envia um arquivo inteiro como corpo (ex.: o .zip da atualização). */
  enviar: (c, arquivo) => chamar('POST', c, undefined, { arquivo }),
  /** Baixa um arquivo autenticado (ex.: backup) e entrega ao navegador para salvar. */
  async baixar(c, nome, headers = {}) {
    const resp = await chamar('GET', c, undefined, { bruto: true, headers });
    const url = URL.createObjectURL(await resp.blob());
    const a = Object.assign(document.createElement('a'), { href: url, download: nome });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  },
};
