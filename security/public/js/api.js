// Cliente HTTP do Manager Security: token no localStorage, Bearer em toda chamada,
// Idempotency-Key nos POST/PUT, e erros tratados com a mensagem do servidor.
const RAIZ = new URL('api/', document.baseURI).href;
const CHAVE_TOKEN = 'ms_token';

export function getToken() { return localStorage.getItem(CHAVE_TOKEN) || ''; }
export function setToken(t) { t ? localStorage.setItem(CHAVE_TOKEN, t) : localStorage.removeItem(CHAVE_TOKEN); }

function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0; return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

export class ErroApi extends Error {
  constructor(msg, status, detalhes) { super(msg); this.status = status; this.detalhes = detalhes; }
}

async function pedir(metodo, caminho, corpo, opts = {}) {
  const cab = { Accept: 'application/json' };
  const tk = getToken();
  if (tk) cab.Authorization = `Bearer ${tk}`;
  const init = { method: metodo, headers: cab };
  if (corpo !== undefined && corpo !== null) {
    cab['Content-Type'] = 'application/json';
    init.body = JSON.stringify(corpo);
  }
  if (['POST', 'PUT'].includes(metodo)) cab['Idempotency-Key'] = opts.idem || uuid();

  let resp;
  try {
    resp = await fetch(RAIZ + caminho.replace(/^\//, ''), init);
  } catch {
    throw new ErroApi('Falha de conexão com o servidor.', 0);
  }
  if (resp.status === 401 && !opts.semRedirecionar) {
    setToken('');
    location.hash = '#/entrar';
    throw new ErroApi('Sessão expirada. Entre de novo.', 401);
  }
  if (opts.texto) {
    if (!resp.ok) throw new ErroApi('Falha ao gerar o conteúdo.', resp.status);
    return resp.text();
  }
  if (resp.status === 204) return null;
  let dados = null;
  try { dados = await resp.json(); } catch { /* sem corpo */ }
  if (!resp.ok) throw new ErroApi(dados?.erro || `Erro ${resp.status}.`, resp.status, dados?.detalhes);
  return dados;
}

export const api = {
  get: (c, opts) => pedir('GET', c, null, opts),
  post: (c, corpo, opts) => pedir('POST', c, corpo, opts),
  put: (c, corpo, opts) => pedir('PUT', c, corpo, opts),
  patch: (c, corpo, opts) => pedir('PATCH', c, corpo, opts),
  del: (c, opts) => pedir('DELETE', c, null, opts),
  // URL absoluta para abrir em nova aba (relatório), com o token embutido não — usa cookie? não há. Abre a rota autenticada via fetch+blob.
  async baixarHtml(caminho) {
    const html = await pedir('GET', caminho, null, { texto: true });
    const blob = new Blob([html], { type: 'text/html' });
    return URL.createObjectURL(blob);
  },
};
