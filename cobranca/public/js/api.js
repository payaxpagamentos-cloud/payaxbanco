/** Endereço base (ex.: '/cobranca'), deduzido de onde este arquivo foi carregado. */
export const BASE = new URL('..', import.meta.url).pathname.replace(/\/$/, '');

const CHAVE = 'managercob.sessao';
let memoria = null;
export const sessao = {
  get() { try { return JSON.parse(localStorage.getItem(CHAVE)) || memoria; } catch { return memoria; } },
  set(d) { memoria = d; try { localStorage.setItem(CHAVE, JSON.stringify(d)); } catch { /* sem armazenamento */ } },
  limpar() { memoria = null; try { localStorage.removeItem(CHAVE); } catch { /* ignora */ } },
};

export class ErroApi extends Error { constructor(m, s) { super(m); this.status = s; } }

async function chamar(metodo, caminho, corpo, { bruto = false } = {}) {
  const headers = {};
  const s = sessao.get();
  if (s?.token) headers.Authorization = `Bearer ${s.token}`;
  if (corpo !== undefined) headers['Content-Type'] = 'application/json';
  let resp;
  try {
    resp = await fetch(`${BASE}/api${caminho}`, { method: metodo, headers, body: corpo === undefined ? undefined : JSON.stringify(corpo) });
  } catch {
    throw new ErroApi('Sem conexão com o servidor.', 0);
  }
  if (resp.status === 401 && !caminho.startsWith('/auth/')) { sessao.limpar(); window.dispatchEvent(new CustomEvent('cob:sair')); }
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
  del: (c, b) => chamar('DELETE', c, b),
};

export async function baixar(caminho, nome) {
  const resp = await chamar('GET', caminho, undefined, { bruto: true });
  const url = URL.createObjectURL(await resp.blob());
  const a = Object.assign(document.createElement('a'), { href: url, download: nome });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const qs = (o) => {
  const p = new URLSearchParams(Object.entries(o).filter(([, v]) => v !== '' && v !== null && v !== undefined && v !== false));
  return p.toString() ? `?${p}` : '';
};
