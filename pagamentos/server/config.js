'use strict';

const path = require('node:path');
const crypto = require('node:crypto');

const producao = process.env.NODE_ENV === 'production';
const teste = process.env.NODE_ENV === 'test';

const secret = process.env.PAYAX_SECRET || crypto.randomBytes(32).toString('hex');
if (!process.env.PAYAX_SECRET && !teste) {
  console.warn('[PAY AX] PAYAX_SECRET não definido: usando segredo temporário (as sessões expiram ao reiniciar).');
}

// Em produção, recusa iniciar sem os segredos — o sistema movimenta dinheiro de terceiros.
if (producao) {
  const faltando = ['PAYAX_SECRET', 'PAYAX_ADMIN_SENHA', 'PAYAX_CHAVE_CREDENCIAIS'].filter((k) => !process.env[k]);
  if (faltando.length) throw new Error(`[PAY AX] Produção sem configuração obrigatória: ${faltando.join(', ')}.`);
  if (process.env.PAYAX_SECRET.length < 32) throw new Error('[PAY AX] PAYAX_SECRET deve ter pelo menos 32 caracteres.');
  if (process.env.PAYAX_ADMIN_SENHA.length < 12) throw new Error('[PAY AX] PAYAX_ADMIN_SENHA deve ter pelo menos 12 caracteres.');
  if (!/^[0-9a-f]{64}$/i.test(process.env.PAYAX_CHAVE_CREDENCIAIS)) throw new Error('[PAY AX] PAYAX_CHAVE_CREDENCIAIS deve ter 64 caracteres hexadecimais (32 bytes).');
}

// Cifra as credenciais do banco e dos IXC guardadas no banco de dados (AES-256-GCM). Fora de produção, deriva do segredo.
const chaveCredenciais = process.env.PAYAX_CHAVE_CREDENCIAIS
  ? Buffer.from(process.env.PAYAX_CHAVE_CREDENCIAIS, 'hex')
  : crypto.createHash('sha256').update(`credenciais:${secret}`).digest();

const caminho = (v, padrao) => String(v ?? padrao).replace(/\/+$/, '').replace(/^(?=[^/])/, '/');
const basePath = String(process.env.PAYAX_BASE_PATH || '').replace(/\/+$/, '').replace(/^(?=[^/])/, '/');
const dados = process.env.PAYAX_DADOS || path.join(__dirname, '..', 'data');

module.exports = {
  producao,
  teste,
  // Backoffice PAY AX (nossa área) e Área do Cliente do cliente final, em endereços diferentes.
  basePath,
  clientePath: process.env.PAYAX_CLIENTE_PATH ? caminho(process.env.PAYAX_CLIENTE_PATH) : `${basePath}/cliente`,
  port: Number(process.env.PORT) || 3600,
  // Em produção atrás de proxy: 127.0.0.1 — o sistema não fica exposto direto na internet.
  host: process.env.PAYAX_HOST || undefined,
  dbFile: process.env.PAYAX_DB || path.join(dados, 'payax.db'),
  // Comprovantes, remessas e retornos: fora da pasta pública, com nome aleatório.
  arquivos: process.env.PAYAX_ARQUIVOS || path.join(dados, 'arquivos'),
  arquivoMaxBytes: (Number(process.env.PAYAX_ARQUIVO_MAX_MB) || 10) * 1024 * 1024,
  secret,
  chaveCredenciais,
  tokenTtlSeconds: Number(process.env.PAYAX_SESSAO_HORAS || 8) * 3600,
  trustProxy: process.env.PAYAX_TRUST_PROXY ?? 'loopback',
  limiteLoginPorMinuto: Number(process.env.PAYAX_LIMITE_LOGIN) || 10,
  // Pedidos de abertura de conta pelo site, por endereço IP, a cada 10 minutos.
  limiteAberturaPor10Min: Number(process.env.PAYAX_LIMITE_ABERTURA || 5),
  // Ativação do acesso pelo link (consultar + criar a senha), por endereço IP, a cada 10 minutos.
  limiteAtivacaoPor10Min: Number(process.env.PAYAX_LIMITE_ATIVACAO || 30),
  // Código de 6 dígitos da segunda etapa: limite próprio e baixo (força bruta).
  limite2faPorMinuto: Number(process.env.PAYAX_LIMITE_2FA) || 10,
  fusoPadrao: process.env.PAYAX_FUSO || 'America/Sao_Paulo',
  urlPublica: process.env.PAYAX_URL_PUBLICA || '',
  // Domínios do site público (ex.: payax.com.br,www.payax.com.br): mostram o site e a Área do Cliente;
  // o Backoffice não aparece neles.
  siteHosts: String(process.env.PAYAX_SITE_HOSTS || '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean),
  // Página de ativação do acesso do cliente (ex.: acesso.payax.com.br): só ela e a API dela nesse endereço.
  acessoHosts: String(process.env.PAYAX_ACESSO_HOSTS || '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean),
  // Origens do app da Área do Cliente (iPhone: capacitor://localhost; Android: https://localhost). Só elas
  // podem chamar a API da Área do Cliente de fora do próprio site. O app manda o token no cabeçalho, sem cookie.
  appOrigens: String(process.env.PAYAX_APP_ORIGENS ?? 'capacitor://localhost,https://localhost')
    .split(',').map((o) => o.trim().toLowerCase()).filter(Boolean),
  // Repasse manual (o PIX é feito pela equipe no internet banking e registrado no sistema): '1' liga, '0' desliga.
  // Sem valor, liga sozinho no modo arquivo (CNAB) enquanto não houver credenciais da API do banco.
  repasseManual: process.env.PAYAX_REPASSE_MANUAL ?? '',
  // Validade do link de ativação, em dias.
  ativacaoDias: Number(process.env.PAYAX_ATIVACAO_DIAS) || 7,

  banco: {
    // 'simulador' registra os títulos localmente (desenvolvimento e homologação interna);
    // 'bradesco'  fala com a API de Cobrança Registrada / Boleto Híbrido;
    // 'cnab'      registra por arquivo de remessa e concilia pelo retorno (CNAB 400).
    modo: process.env.PAYAX_BANCO_MODO || (producao ? 'bradesco' : 'simulador'),
    ambiente: process.env.PAYAX_BANCO_AMBIENTE || 'homologacao',
    timeoutMs: Number(process.env.PAYAX_BANCO_TIMEOUT_MS) || 20_000,
    // Em quantos dias úteis o banco credita na nossa conta o boleto pago pelo código de barras,
    // quando o aviso não traz a data de crédito. PIX (Bolepix) é creditado na hora.
    // Conferir no contrato de cobrança: é o que define quando o repasse ao cliente sai.
    diasCredito: Number.isInteger(Number(process.env.PAYAX_DIAS_CREDITO_BOLETO)) && process.env.PAYAX_DIAS_CREDITO_BOLETO !== undefined
      ? Number(process.env.PAYAX_DIAS_CREDITO_BOLETO) : 1,
  },

  /*
   * Troca de arquivos com o banco (CNAB 400), sem ninguém gerando arquivo na mão:
   * escrevemos a remessa na pasta de saída e varremos a pasta de entrada atrás de retornos novos.
   * Quem leva e traz os arquivos é o agente de transferência do banco, apontado para essas pastas.
   */
  cnab: {
    pastaRemessa: process.env.PAYAX_CNAB_REMESSA || path.join(dados, 'cnab', 'remessa'),
    pastaRetorno: process.env.PAYAX_CNAB_RETORNO || path.join(dados, 'cnab', 'retorno'),
    pastaProcessados: process.env.PAYAX_CNAB_PROCESSADOS || path.join(dados, 'cnab', 'processados'),
    // Gera a remessa sozinho quando há títulos esperando (em dia útil).
    remessaAutomatica: process.env.PAYAX_CNAB_REMESSA_AUTO !== '0',
    // Quantos títulos no máximo por arquivo.
    titulosPorRemessa: Number(process.env.PAYAX_CNAB_TITULOS) || 500,
  },
  // Consulta de CEP e CNPJ para preencher os cadastros sozinho.
  dados: {
    // 'publica' (ViaCEP / BrasilAPI, sem custo) ou 'apibrasil' (consome crédito da conta contratada).
    // O CEP é consultado em toda emissão de boleto; o CNPJ, só ao cadastrar. Daí os padrões diferentes.
    cepFonte: process.env.PAYAX_CEP_FONTE || 'publica',
    cnpjFonte: process.env.PAYAX_CNPJ_FONTE || 'apibrasil',
    timeoutMs: Number(process.env.PAYAX_DADOS_TIMEOUT_MS) || 8000,
    cacheCepDias: Number(process.env.PAYAX_CACHE_CEP_DIAS) || 180,
    cacheCnpjDias: Number(process.env.PAYAX_CACHE_CNPJ_DIAS) || 30,
    // Endereços das fontes, reunidos aqui para apontar a outro provedor sem mexer no resto.
    // API Brasil (gateway v2): só o token, em "Authorization: Bearer" — o DeviceToken é só das APIs de WhatsApp.
    urlApiBrasil: process.env.PAYAX_APIBRASIL_URL || 'https://gateway.apibrasil.io/api/v2',
    caminhoApiBrasilCnpj: process.env.PAYAX_APIBRASIL_CNPJ || '/consulta/juridico-empresa-cnpj/credits',
    caminhoApiBrasilCep: process.env.PAYAX_APIBRASIL_CEP || '/consulta/cpf/credits',
    urlViaCep: process.env.PAYAX_VIACEP_URL || 'https://viacep.com.br/ws',
    urlBrasilApi: process.env.PAYAX_BRASILAPI_URL || 'https://brasilapi.com.br/api',
  },
  // SMS (avisos ao cliente). Operadoras aceitas: API Brasil (padrão), Zenvia e Twilio; o token fica cifrado.
  sms: {
    timeoutMs: Number(process.env.PAYAX_SMS_TIMEOUT_MS) || 10_000,
    // API Brasil "SMS Avulso": o mesmo Bearer Token da consulta de CNPJ; R$ 0,10 por mensagem, até 160 caracteres.
    urlApiBrasil: process.env.PAYAX_APIBRASIL_SMS_URL || `${process.env.PAYAX_APIBRASIL_URL || 'https://gateway.apibrasil.io/api/v2'}/sms/send/credits`,
    urlZenvia: process.env.PAYAX_ZENVIA_URL || 'https://api.zenvia.com/v2/channels/sms/messages',
    urlTwilio: process.env.PAYAX_TWILIO_URL || 'https://api.twilio.com/2010-04-01',
  },
  ixc: {
    timeoutMs: Number(process.env.PAYAX_IXC_TIMEOUT_MS) || 15_000,
    // Permite apontar o IXC para endereços da rede interna (evita SSRF quando desligado).
    redeInterna: process.env.PAYAX_IXC_REDE_INTERNA === '1',
  },
  // Backup do banco: a conta gráfica é o livro-razão do dinheiro dos clientes.
  backupDir: process.env.PAYAX_BACKUPS || path.join(dados, 'backups'),
  backupManter: Number(process.env.PAYAX_BACKUP_MANTER) || 30,
  backupIntervaloHoras: Number(process.env.PAYAX_BACKUP_HORAS) || 12,
  backupAutomatico: process.env.PAYAX_BACKUP !== '0' && !teste,

  // Rotinas automáticas (liberação de saldo, repasses, sincronismo e cobrança de vencidos).
  rotinas: process.env.PAYAX_ROTINAS !== '0' && !teste,
  rotinaIntervaloMin: Number(process.env.PAYAX_ROTINA_MIN) || 15,

  admin: {
    nome: process.env.PAYAX_ADMIN_NOME || 'Administrador',
    email: process.env.PAYAX_ADMIN_EMAIL || 'admin@payax.local',
    senha: process.env.PAYAX_ADMIN_SENHA || 'admin12345',
  },
};
