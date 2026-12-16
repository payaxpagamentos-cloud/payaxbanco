/*
 * Ponte entre as telas da Área do Cliente e o celular. Roda antes das telas (script comum, não módulo):
 * define window.PAYAX_APP, que as telas usam para falar com o servidor e para abrir e compartilhar
 * arquivos. Também cuida do que só existe no app: bloqueio com Face ID ou digital, botão Voltar do Android,
 * links abertos no navegador do app e a tela de abertura.
 */
import { Capacitor } from '@capacitor/core';
import { App } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { SplashScreen } from '@capacitor/splash-screen';
import { StatusBar, Style } from '@capacitor/status-bar';
import { Preferences } from '@capacitor/preferences';
import { NativeBiometric, BiometryType } from '@capgo/capacitor-native-biometric';
import { letreiro } from '../../comum/marca.js';

/* global __PAYAX_BASE__ */
const BASE = __PAYAX_BASE__;
const CHAVE_SESSAO = 'payax.cliente';
const PREF_BIOMETRIA = 'payax.app.biometria'; // 'sim' | 'nao' (perguntado uma vez por aparelho)
const BLOQUEIO_APOS_MS = 60_000; // fora do app por mais de 1 minuto: pede Face ID / digital de novo

const nativo = Capacitor.isNativePlatform();
const temSessao = () => { try { return Boolean(JSON.parse(localStorage.getItem(CHAVE_SESSAO))?.token); } catch { return false; } };

/** Só abre endereços https (ou o do servidor de teste); o resto é ignorado. */
function abrirUrl(endereco) {
  const url = new URL(endereco, `${BASE}/`);
  if (url.protocol !== 'https:' && url.origin !== new URL(BASE).origin) return;
  if (!nativo) { window.open(url.href, '_blank', 'noopener'); return; }
  return Browser.open({ url: url.href, toolbarColor: '#0a1526', presentationStyle: 'popover' });
}

const paraBase64 = (blob) => new Promise((resolve, reject) => {
  const leitor = new FileReader();
  leitor.onload = () => resolve(String(leitor.result).split(',')[1] ?? '');
  leitor.onerror = () => reject(leitor.error);
  leitor.readAsDataURL(blob);
});

/** Grava o arquivo no cache do app e abre a janela de compartilhar (Salvar em Arquivos, WhatsApp, e-mail). */
async function salvar(blob, nome) {
  const limpo = String(nome || 'arquivo').replace(/[^\w.\-]+/g, '-');
  if (!nativo) {
    const url = URL.createObjectURL(blob);
    Object.assign(document.createElement('a'), { href: url, download: limpo }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return;
  }
  const { uri } = await Filesystem.writeFile({ path: limpo, data: await paraBase64(blob), directory: Directory.Cache });
  try {
    await Share.share({ title: limpo, files: [uri], dialogTitle: 'Salvar ou enviar' });
  } catch (err) {
    // Fechar a janela de compartilhar sem escolher nada não é erro.
    if (!/cancel/i.test(String(err?.message ?? err))) throw err;
  }
}

window.PAYAX_APP = Object.freeze({ base: BASE, abrirUrl, salvar });
document.documentElement.classList.add('app-nativo', `app-${Capacitor.getPlatform()}`);

// Links que sairiam da tela (privacidade, páginas do servidor) abrem no navegador do app, não no lugar dele.
document.addEventListener('click', (e) => {
  const a = e.target instanceof Element ? e.target.closest('a[href]') : null;
  if (!a) return;
  const href = a.getAttribute('href');
  if (!href || href.startsWith('#') || href.startsWith('blob:') || href.startsWith('data:')) return;
  e.preventDefault();
  abrirUrl(href);
}, true);

if (nativo) {
  StatusBar.setStyle({ style: Style.Dark }).catch(() => {});
  if (Capacitor.getPlatform() === 'android') StatusBar.setBackgroundColor({ color: '#0a1526' }).catch(() => {});

  // Botão Voltar do Android: fecha a janela de cima, depois o menu, depois volta de tela; no Início, sai.
  App.addListener('backButton', () => {
    if (document.querySelector('.trava-app')) return;
    const janela = [...document.querySelectorAll('.modal-fundo')].at(-1);
    if (janela) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return; }
    const menu = document.querySelector('#menu.aberto');
    if (menu) { document.querySelector('.fundo-menu')?.click(); return; }
    const rota = location.hash.replace(/^#\/?/, '').split(/[/?]/)[0];
    if (rota && rota !== 'inicio' && history.length > 1) { history.back(); return; }
    App.minimizeApp();
  });
}

// ------------------------------------------------------------------ Bloqueio com Face ID / digital
let biometria = null; // { ok, nome }
async function verBiometria() {
  if (biometria) return biometria;
  biometria = { ok: false, nome: 'biometria' };
  if (!nativo) return biometria;
  try {
    const r = await NativeBiometric.isAvailable();
    const nome = r.biometryType === BiometryType.FACE_ID ? 'Face ID'
      : r.biometryType === BiometryType.TOUCH_ID ? 'Touch ID'
        : r.biometryType === BiometryType.FINGERPRINT ? 'digital' : 'biometria';
    biometria = { ok: Boolean(r.isAvailable), nome };
  } catch { /* sem biometria no aparelho */ }
  return biometria;
}
const lerPref = async () => (await Preferences.get({ key: PREF_BIOMETRIA })).value;
const gravarPref = (v) => Preferences.set({ key: PREF_BIOMETRIA, value: v });

async function confirmarIdentidade() {
  const { nome } = await verBiometria();
  try {
    await NativeBiometric.verifyIdentity({
      reason: 'Abrir a Área do Cliente PAY AX', title: 'Desbloquear', subtitle: `Use ${nome === 'digital' ? 'a sua digital' : `o ${nome}`}`,
      negativeButtonText: 'Cancelar', useFallback: true,
    });
    return true;
  } catch { return false; }
}

function sairDaConta() {
  try { localStorage.removeItem(CHAVE_SESSAO); } catch { /* ignora */ }
  location.hash = '';
  window.dispatchEvent(new CustomEvent('payax:sair'));
}

let travando = false;
async function travar() {
  if (travando || !temSessao() || (await lerPref()) !== 'sim' || !(await verBiometria()).ok) return;
  travando = true;
  const { nome } = await verBiometria();
  const botao = document.createElement('button');
  botao.className = 'botao trava-botao';
  botao.type = 'button';
  botao.textContent = `Desbloquear com ${nome === 'digital' ? 'a digital' : nome}`;
  const outra = document.createElement('button');
  outra.className = 'trava-sair';
  outra.type = 'button';
  outra.textContent = 'Entrar com e-mail e senha';
  const tela = document.createElement('div');
  tela.className = 'trava-app';
  tela.setAttribute('role', 'dialog');
  tela.setAttribute('aria-modal', 'true');
  tela.setAttribute('aria-label', 'App bloqueado');
  const marca = document.createElement('div');
  marca.className = 'trava-marca';
  marca.append(letreiro({ altura: 40 }));
  const texto = document.createElement('p');
  texto.textContent = 'Área do Cliente bloqueada';
  tela.append(marca, texto, botao, outra);
  document.body.append(tela);
  const liberar = () => { tela.remove(); travando = false; };
  const tentar = async () => { botao.disabled = true; if (await confirmarIdentidade()) liberar(); botao.disabled = false; };
  botao.addEventListener('click', tentar);
  outra.addEventListener('click', () => { liberar(); sairDaConta(); });
  tentar();
}

/** Depois do primeiro login no aparelho, pergunta uma vez se quer usar Face ID / digital. */
async function oferecerBiometria() {
  if (!temSessao() || (await lerPref()) || !(await verBiometria()).ok) return;
  const { nome } = await verBiometria();
  const rotulo = nome === 'digital' ? 'a digital' : nome;
  await gravarPref('nao'); // pergunta uma vez só, mesmo se fechar o app sem responder
  const fundo = document.createElement('div');
  fundo.className = 'modal-fundo';
  fundo.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-label="Desbloqueio rápido">
    <header><h2>Desbloqueio rápido</h2></header>
    <div class="corpo"><p></p></div>
    <footer><button type="button" class="botao sec" data-r="nao">Agora não</button><button type="button" class="botao" data-r="sim"></button></footer></div>`;
  fundo.querySelector('p').textContent = `Quer usar ${rotulo} para abrir o app? Assim ninguém vê os seus dados se pegar o seu celular desbloqueado.`;
  fundo.querySelector('[data-r=sim]').textContent = `Usar ${rotulo}`;
  fundo.addEventListener('click', async (e) => {
    const r = e.target instanceof Element ? e.target.closest('[data-r]')?.dataset.r : null;
    if (!r) return;
    if (r === 'sim' && !(await confirmarIdentidade())) return;
    await gravarPref(r);
    fundo.remove();
  });
  document.body.append(fundo);
}

if (nativo) {
  let saiuEm = 0;
  App.addListener('pause', () => { saiuEm = Date.now(); });
  App.addListener('resume', () => { if (saiuEm && Date.now() - saiuEm > BLOQUEIO_APOS_MS) travar(); });
  // Login feito: a tela muda para o Início. É a hora de oferecer o desbloqueio rápido.
  window.addEventListener('hashchange', () => { if (!travando) oferecerBiometria(); });
  // Saiu da conta: na próxima entrada não há o que desbloquear até logar de novo.
  window.addEventListener('payax:sair', () => { travando = false; document.querySelector('.trava-app')?.remove(); });
}

// Tela de abertura some quando a primeira tela estiver desenhada (ou em 3 segundos, no pior caso).
function quandoPronto() {
  const pronto = () => !document.querySelector('#app > .carregando');
  const esconder = () => { if (nativo) SplashScreen.hide({ fadeOutDuration: 200 }).catch(() => {}); };
  const inicio = Date.now();
  // A trava entra antes de a tela de abertura sumir: os dados não aparecem nem por um instante.
  const olhar = () => { if (pronto() || Date.now() - inicio > 3000) { (nativo ? travar() : Promise.resolve()).finally(esconder); } else requestAnimationFrame(olhar); };
  olhar();
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', quandoPronto); else quandoPronto();
