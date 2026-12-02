import { api } from './api.js';
import { h } from './ui.js';

/** Página pública (sem login) em que o cliente responde as perguntas da equipe: #/responder/<código>. */
export async function telaResponder(app, token) {
  const caixa = h('div', { class: 'login-caixa responder' });
  app.replaceChildren(h('main', { class: 'login' }, caixa));
  const topo = () => [
    h('img', { src: 'img/logo.png', alt: 'Konquiste Soluções', class: 'logo-login logo-claro', width: 520, height: 212 }),
    h('img', { src: 'img/logo-escuro.png', alt: 'Konquiste Soluções', class: 'logo-login logo-escuro', width: 520, height: 212 }),
  ];
  const obrigado = (txt) => caixa.replaceChildren(...topo(), h('h1', {}, 'Obrigado!'), h('p', { class: 'sub' }, txt));
  let q;
  try {
    q = await api.get(`/perguntas/${encodeURIComponent(token)}`);
  } catch (e) {
    caixa.replaceChildren(...topo(), h('h1', {}, 'Link indisponível'), h('p', { class: 'sub' }, e.message));
    return;
  }
  document.title = `Perguntas · ${q.agencia}`;
  if (q.status === 'respondido') return obrigado('Estas perguntas já foram respondidas. A equipe já está trabalhando com as suas informações.');

  const erro = h('p', { class: 'form-erro', role: 'alert' });
  const nome = h('input', { name: 'nome', autocomplete: 'name', placeholder: 'Seu nome' });
  const campos = q.perguntas.map((p, i) => h('textarea', { name: `r${i}`, rows: 2, 'aria-label': p }));
  const botao = h('button', { class: 'btn btn-primario', type: 'submit' }, 'Enviar respostas');
  const form = h('form', { class: 'form' },
    h('label', { class: 'campo' }, h('span', {}, 'Seu nome'), nome),
    q.perguntas.map((p, i) => h('label', { class: 'campo' }, h('span', {}, `${i + 1}. ${p}`), campos[i])),
    h('small', { class: 'sub' }, 'Se não souber alguma, pode deixar em branco ou escrever "não sei".'),
    erro,
    h('div', { class: 'form-acoes' }, botao));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    erro.textContent = '';
    botao.disabled = true;
    try {
      await api.post(`/perguntas/${encodeURIComponent(token)}`, { nome: nome.value, respostas: campos.map((c) => c.value) });
      obrigado('Recebemos as suas respostas. A equipe já vai continuar o trabalho com essas informações.');
    } catch (err) {
      erro.textContent = err.message;
      botao.disabled = false;
    }
  });
  caixa.replaceChildren(...topo(),
    h('h1', { class: 'responder-titulo' }, 'Precisamos de algumas informações'),
    h('p', { class: 'sub' }, `Sobre: ${q.titulo}. Responda o que souber; leva poucos minutos.`),
    form);
}
