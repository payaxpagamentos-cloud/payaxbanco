/*
 Rastreador de Veículos — © 2026 Adriano Almeida. Todos os direitos reservados.
 Software proprietário. Uso mediante licença. É proibida a reprodução, distribuição, engenharia reversa ou
 criação de obra derivada sem autorização expressa do titular (Leis 9.609/98 e 9.610/98 — Brasil).
*/
/**
 * Leitura do documento do veículo (CRLV digital, em PDF) para preencher o cadastro.
 *
 * O PDF do CRLV-e traz o texto dentro do arquivo. Cada campo tem o rótulo ("PLACA", "CÓDIGO RENAVAM"...) e o valor logo abaixo
 * dele (ou à direita, na mesma linha). A leitura procura o rótulo e pega o texto mais próximo nessa posição; quando o rótulo não
 * aparece, tenta reconhecer o valor pelo formato (placa, chassi de 17 caracteres, RENAVAM de 11 números).
 * Um PDF que é só a foto ou o escaneamento do papel não tem texto: aí nada é lido e o cadastro segue à mão.
 *
 * Este arquivo não depende de mais nada (os testes automáticos usam `lerCrlv` direto).
 */
const semAcento = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();
const titulo = (s) => String(s ?? '').toLowerCase().replace(/(^|[\s/-])([a-zà-ú])/g, (_, a, b) => a + b.toUpperCase()).trim();

const PLACA = /\b([A-Z]{3})-?(\d[A-Z0-9]\d{2})\b/;
const CHASSI = /\b[A-HJ-NPR-Z0-9]{17}\b/;
/** Rótulos do CRLV (sem acento, em maiúsculas). */
const ROTULOS = {
  placa: /^PLACA$/, renavam: /RENAVAM/, anoFab: /^ANO (DE )?FABRICACAO$|^ANO FAB/, anoMod: /^ANO (DO )?MODELO$|^ANO MOD/, marca: /MARCA.*MODELO/,
  especie: /ESPECIE.*TIPO/, chassi: /^CHASSI$/, cor: /COR PREDOMINANTE|^COR$/, combustivel: /^COMBUSTIVEL$/,
};
const eRotulo = (t) => Object.values(ROTULOS).some((r) => r.test(t)) || /^(EXERCICIO|NUMERO DO CRV|CODIGO DE SEGURANCA|CAT|CAPACIDADE|POTENCIA|PESO BRUTO|MOTOR|CMT|EIXOS|LOTACAO|CARROCERIA|NOME|CPF|LOCAL|DATA|PLACA ANTERIOR)/.test(t);
/** Tipo do veículo no cadastro, a partir da espécie/tipo do documento. */
function tipoDe(especie) {
  const t = semAcento(especie);
  if (/MOTOCICL|MOTONETA|CICLOMOTOR|TRICICLO/.test(t)) return 'moto';
  if (/ONIBUS/.test(t)) return 'onibus';
  if (/CAMINHAO|TRATOR|REBOQUE/.test(t)) return 'caminhao';
  if (/CAMIONETA|CAMINHONETE|UTILITARIO|FURGAO/.test(t)) return 'van';
  if (/AUTOMOVEL/.test(t)) return 'carro';
  return null;
}

/**
 * `itens`: os textos do PDF com a posição, [{ t: 'PLACA', x, y, w }], com y crescendo para baixo.
 * Devolve só o que conseguiu ler: { placa, renavam, ano, marca, modelo, cor, chassi, tipo }.
 */
export function lerCrlv(itens) {
  const its = (itens ?? []).map((i) => ({ ...i, n: semAcento(i.t) })).filter((i) => i.n);
  const texto = its.map((i) => i.n).join(' \n ');
  /** O valor do campo: na mesma caixa de texto do rótulo, logo abaixo dele ou à direita na mesma linha. */
  const valor = (rot) => {
    for (const L of its.filter((i) => rot.test(i.n) || rot.test(i.n.split(':')[0]))) {
      // "PLACA: ABC1D23" na mesma caixa
      const junto = /[:]\s*(.+)$/.exec(L.n)?.[1];
      if (junto && !eRotulo(junto)) return junto;
      const naLinha = () => its.filter((i) => i !== L && !eRotulo(i.n) && Math.abs(i.y - L.y) < 3 && i.x > L.x).sort((x1, x2) => x1.x - x2.x)[0];
      // Rótulo terminado em dois-pontos: o valor vem à direita, na mesma linha.
      if (/:$/.test(L.n) && naLinha()) return naLinha().n;
      const largura = Math.max(L.w ?? 0, 50);
      const abaixo = its.filter((i) => i !== L && !eRotulo(i.n) && i.y > L.y + 1 && i.y - L.y < 34 && i.x > L.x - 10 && i.x < L.x + largura)
        .sort((a, b) => (a.y - b.y) || (a.x - b.x));
      if (abaixo.length) {
        // tudo o que está na mesma linha do primeiro valor, na coluna do rótulo (o valor pode vir em mais de uma caixa de texto)
        const y0 = abaixo[0].y;
        const prox = its.filter((i) => i !== L && eRotulo(i.n) && Math.abs(i.y - L.y) < 3 && i.x > L.x).sort((a, b) => a.x - b.x)[0];
        const limite = prox ? prox.x - 4 : Infinity;
        return its.filter((i) => !eRotulo(i.n) && Math.abs(i.y - y0) < 3 && i.x > L.x - 10 && i.x < limite).sort((a, b) => a.x - b.x).map((i) => i.n).join(' ');
      }
      if (naLinha()) return naLinha().n;
    }
    return null;
  };
  const r = {};
  // Placa: a do campo PLACA; senão, a primeira com formato de placa que não seja a "placa anterior".
  const placaCampo = PLACA.exec((valor(ROTULOS.placa) ?? '').replace(/\s/g, ''));
  const placaTexto = PLACA.exec(texto.replace(/PLACA ANTERIOR[^\n]*\n[^\n]*/g, ' '));
  const p = placaCampo ?? placaTexto;
  if (p) r.placa = p[1] + p[2];
  const ren = (valor(ROTULOS.renavam) ?? '').replace(/\D/g, '') || /\b\d{11}\b/.exec(texto)?.[0];
  if (ren && /^\d{9,11}$/.test(ren)) r.renavam = ren.padStart(11, '0');
  const anoDe = (t) => { const a = /\b(19[5-9]\d|20\d\d)\b/.exec(t ?? '')?.[1]; return a ? Number(a) : null; };
  // "2021/2022" num campo só também vale: o segundo é o ano do modelo.
  const dois = /\b(19[5-9]\d|20\d\d)\s*\/\s*(19[5-9]\d|20\d\d)\b/.exec(texto);
  const ano = anoDe(valor(ROTULOS.anoMod)) ?? (dois ? Number(dois[2]) : null) ?? anoDe(valor(ROTULOS.anoFab));
  if (ano) r.ano = ano;
  const mm = valor(ROTULOS.marca);
  if (mm) {
    // "I/FIAT MOBI LIKE" (importado) ou "FIAT/MOBI LIKE": a marca é a primeira palavra depois do prefixo.
    const limpo = mm.replace(/^(I|IMP|R)\s*\/\s*/, '').trim();
    const [marca, ...resto] = limpo.includes('/') ? limpo.split('/') : limpo.split(' ');
    if (marca?.trim()) r.marca = titulo(marca.trim());
    const modelo = resto.join(limpo.includes('/') ? '/' : ' ').trim();
    if (modelo) r.modelo = titulo(modelo);
  }
  const cor = valor(ROTULOS.cor);
  if (cor && /^[A-Z ]{3,20}$/.test(cor)) r.cor = titulo(cor);
  const ch = CHASSI.exec((valor(ROTULOS.chassi) ?? '').replace(/\s/g, '')) ?? CHASSI.exec(texto.replace(/\b\d{11,}\b/g, ' '));
  if (ch && /[A-Z]/.test(ch[0]) && /\d/.test(ch[0])) r.chassi = ch[0];
  const tipo = tipoDe(valor(ROTULOS.especie) ?? '');
  if (tipo) r.tipo = tipo;
  return r;
}

/** Lê o texto das duas primeiras páginas do PDF e devolve { dados, temTexto }. `base`: o endereço em que o painel está publicado. */
export async function lerPdfDoVeiculo(arquivo, base) {
  const pdfjs = await import(`${base}/vendor/pdfjs/pdf.min.mjs`);
  pdfjs.GlobalWorkerOptions.workerSrc = `${base}/vendor/pdfjs/pdf.worker.min.mjs`;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await arquivo.arrayBuffer()), isEvalSupported: false }).promise;
  const itens = [];
  for (let n = 1; n <= Math.min(doc.numPages, 2); n++) {
    const pg = await doc.getPage(n);
    const altura = pg.getViewport({ scale: 1 }).height;
    for (const it of (await pg.getTextContent()).items) {
      if (it.str?.trim()) itens.push({ t: it.str, x: it.transform[4], y: (n - 1) * 2000 + altura - it.transform[5], w: it.width });
    }
  }
  await doc.destroy();
  return { dados: lerCrlv(itens), temTexto: itens.length > 5 };
}
