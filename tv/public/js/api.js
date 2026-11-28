/**
 * Endereço base da API.
 * No navegador, sai de onde este arquivo foi carregado (ex.: '/tv').
 * Dentro dos apps de TV, a interface vai empacotada no aparelho e o servidor fica noutro
 * endereço: aí o app define window.PLAYTECHVIP_API antes de carregar o script.
 */
export const BASE = window.PLAYTECHVIP_API
  ? String(window.PLAYTECHVIP_API).replace(/\/+$/, '')
  : new URL('..', import.meta.url).pathname.replace(/\/$/, '');

/** Transforma um caminho devolvido pelo servidor em endereço completo, quando o app é empacotado. */
export const absoluto = (caminho) => (!caminho || /^https?:/i.test(caminho) || !window.PLAYTECHVIP_API
  ? caminho
  : new URL(caminho, window.PLAYTECHVIP_API).toString());

const CHAVE_SESSAO = 'playtechvip.sessao';
const CHAVE_PERFIL = 'playtechvip.perfil';
let memoria = null;

const guardar = (chave, valor) => { try { localStorage.setItem(chave, JSON.stringify(valor)); } catch { /* sem armazenamento */ } };
const ler = (chave) => { try { return JSON.parse(localStorage.getItem(chave)); } catch { return null; } };
// "Lembrar de mim" desmarcado grava na sessionStorage: o acesso acaba quando o navegador fecha,
// que é o que a pessoa espera ao entrar num computador emprestado.
const guardarNaAba = (chave, valor) => { try { sessionStorage.setItem(chave, JSON.stringify(valor)); } catch { /* sem armazenamento */ } };
const lerDaAba = (chave) => { try { return JSON.parse(sessionStorage.getItem(chave)); } catch { return null; } };

export const sessao = {
  get: () => ler(CHAVE_SESSAO) ?? lerDaAba(CHAVE_SESSAO) ?? memoria,
  /** @param {{lembrar?: boolean}} opcoes lembrar=false mantém o acesso só enquanto a aba viver. */
  set(dados, { lembrar = true } = {}) {
    memoria = dados;
    if (lembrar) { guardar(CHAVE_SESSAO, dados); } else {
      guardarNaAba(CHAVE_SESSAO, dados);
      try { localStorage.removeItem(CHAVE_SESSAO); } catch { /* ignora */ }
    }
  },
  /**
   * Troca só o token, mantendo a sessão onde ela já estava ("lembrar de mim" ou só esta aba).
   * Serve à troca de senha: o servidor encerra todas as sessões da conta e devolve um token
   * novo para este aparelho — sem guardá-lo, a própria pessoa cairia junto com os invasores.
   */
  trocarToken(token) {
    const atual = this.get();
    if (!atual || !token) return;
    this.set({ ...atual, token }, { lembrar: Boolean(ler(CHAVE_SESSAO)) });
  },
  limpar() {
    memoria = null;
    try { localStorage.removeItem(CHAVE_SESSAO); localStorage.removeItem(CHAVE_PERFIL); } catch { /* ignora */ }
    try { sessionStorage.removeItem(CHAVE_SESSAO); } catch { /* ignora */ }
    copia.limparTudo();
  },
};

// ---------------------------------------------------------------- cópia guardada das telas
//
// O app abre mostrando a ÚLTIMA versão que viu da tela inicial e da lista de canais, guardada
// no aparelho, e busca a atual por trás. Sem isto, cada abertura esperava três idas ao servidor
// em fila (conta → tela inicial e canais) antes de desenhar qualquer coisa: medido num 4G
// simulado, 1,3 s de tela vazia — mais no celular de verdade.
//
// A cópia é por perfil (cada perfil vê canais e classificação próprios) e some ao sair da conta.
// Só guarda o que é da tela; o token continua onde sempre esteve.

const PREFIXO_COPIA = 'playtechvip.copia.';
const chaveDaCopia = (rota) => `${PREFIXO_COPIA}${perfil.get()?.id ?? 'sem-perfil'}.${rota}`;

export const copia = {
  /** A última resposta guardada desta rota, ou null. */
  ler: (rota) => ler(chaveDaCopia(rota)),
  guardar(rota, dados) {
    try { localStorage.setItem(chaveDaCopia(rota), JSON.stringify(dados)); } catch {
      // Armazenamento cheio: limpa as cópias (são descartáveis) e tenta de novo uma vez.
      copia.limparTudo();
      try { localStorage.setItem(chaveDaCopia(rota), JSON.stringify(dados)); } catch { /* fica sem cópia */ }
    }
  },
  limparTudo() {
    try {
      for (let i = localStorage.length - 1; i >= 0; i -= 1) {
        const k = localStorage.key(i);
        if (k?.startsWith(PREFIXO_COPIA)) localStorage.removeItem(k);
      }
    } catch { /* sem armazenamento */ }
  },
};

/**
 * Busca uma rota e guarda a resposta como cópia. Erro passa adiante (quem chama decide).
 * @returns {Promise<any>}
 */
export async function buscarEGuardar(rota) {
  const dados = await api.get(rota);
  copia.guardar(rota, dados);
  return dados;
}

/** Perfil de visualização escolhido na TV: { id, nome, cor, infantil, chave } (a chave vem do PIN). */
export const perfil = {
  get: () => ler(CHAVE_PERFIL),
  set: (p) => guardar(CHAVE_PERFIL, p),
  limpar() { try { localStorage.removeItem(CHAVE_PERFIL); } catch { /* ignora */ } },
};

export class ErroApi extends Error {
  constructor(mensagem, status, detalhes) {
    super(mensagem);
    this.status = status;
    this.detalhes = detalhes ?? null;
  }
}

async function chamar(metodo, caminho, corpo, { bruto = false, cabecalhos = {}, tipo } = {}) {
  const h = { ...cabecalhos };
  const s = sessao.get();
  if (s?.token) h.Authorization = `Bearer ${s.token}`;
  const p = perfil.get();
  if (p?.id) h['X-Perfil'] = String(p.id);
  if (p?.chave) h['X-Perfil-Chave'] = p.chave;
  let body;
  if (corpo instanceof Blob || corpo instanceof ArrayBuffer) {
    body = corpo;
    h['Content-Type'] = tipo ?? 'application/octet-stream';
  } else if (typeof corpo === 'string') {
    body = corpo;
    h['Content-Type'] = tipo ?? 'text/plain; charset=utf-8';
  } else if (corpo !== undefined) {
    body = JSON.stringify(corpo);
    h['Content-Type'] = 'application/json';
  }
  let resp;
  try {
    resp = await fetch(`${BASE}/api${caminho}`, { method: metodo, headers: h, body });
  } catch {
    throw new ErroApi('Sem conexão com o servidor. Verifique a internet.', 0);
  }
  if (resp.status === 401 && !caminho.startsWith('/auth/')) {
    sessao.limpar();
    window.dispatchEvent(new CustomEvent('tv:sair'));
  }
  if (!resp.ok) {
    let msg = `Erro ${resp.status}`;
    let detalhes = null;
    try {
      const j = await resp.json();
      msg = j.erro || msg;
      detalhes = j.detalhes ?? null;
    } catch { /* sem corpo */ }
    // 402: falta assinatura ativa. 423: o perfil pede PIN. As telas tratam estes dois.
    if (resp.status === 402) window.dispatchEvent(new CustomEvent('tv:assinatura', { detail: { mensagem: msg, detalhes } }));
    if (resp.status === 423) window.dispatchEvent(new CustomEvent('tv:pin', { detail: { mensagem: msg, detalhes } }));
    throw new ErroApi(msg, resp.status, detalhes);
  }
  if (bruto) return resp;
  if (resp.status === 204) return null;
  const ct = resp.headers.get('content-type') ?? '';
  return ct.includes('json') ? resp.json() : resp.text();
}

export const api = {
  get: (c, o) => chamar('GET', c, undefined, o),
  post: (c, b = {}, o) => chamar('POST', c, b, o),
  put: (c, b, o) => chamar('PUT', c, b, o),
  patch: (c, b, o) => chamar('PATCH', c, b, o),
  del: (c, b, o) => chamar('DELETE', c, b, o),
};

/** Endereço de uma arte (capa, banner, logo) pelo id do arquivo. */
/**
 * Endereço de uma imagem do acervo. Com `largura`, o servidor entrega a versão menor (160, 320,
 * 480, 960 ou 1280 px) em vez do arquivo original — a foto de um programa cai de ~280 KB para
 * ~60 KB. Use sempre a mesma largura para o mesmo lugar da tela: é o que deixa o navegador
 * aproveitar o que já baixou.
 */
export const arte = (id, largura = null) => (id ? `${BASE}/api/arte/${id}${largura ? `?l=${largura}` : ''}` : null);
