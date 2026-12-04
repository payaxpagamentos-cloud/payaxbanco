import { api, setToken } from '../api.js';
import { h, limpar, toast } from '../ui.js';

export function telaLogin(aoEntrar) {
  const raiz = document.getElementById('raiz');
  limpar(raiz);
  const erro = h('div', { class: 'aviso-legal oculto', style: 'margin-bottom:14px' });
  const email = h('input', { type: 'email', name: 'email', autocomplete: 'username', required: true, placeholder: 'voce@empresa.com' });
  const senha = h('input', { type: 'password', name: 'senha', autocomplete: 'current-password', required: true, placeholder: '••••••••' });
  const botao = h('button', { class: 'btn ouro', type: 'submit', style: 'width:100%', text: 'Entrar' });

  const form = h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      erro.classList.add('oculto');
      botao.disabled = true; botao.textContent = 'Entrando…';
      try {
        const r = await api.post('auth/login', { email: email.value.trim(), senha: senha.value }, { semRedirecionar: true });
        setToken(r.token);
        toast(`Bem-vindo, ${r.usuario.nome.split(' ')[0]}.`, 'ok');
        aoEntrar(r.usuario);
      } catch (ex) {
        erro.textContent = ex.message || 'Não foi possível entrar.';
        erro.classList.remove('oculto');
        botao.disabled = false; botao.textContent = 'Entrar';
      }
    },
  }, [
    erro,
    h('label', { class: 'campo' }, ['E-mail', email]),
    h('label', { class: 'campo' }, ['Senha', senha]),
    botao,
  ]);

  raiz.append(h('div', { class: 'login' }, [
    h('div', { class: 'login-cartao' }, [
      h('div', { class: 'marca' }, [
        h('img', { src: 'img/logo.svg', alt: '' }),
        h('div', {}, [h('b', { text: 'Manager' }), h('small', { text: 'SECURITY' })]),
      ]),
      h('p', { class: 'sub', text: 'Encontre, prove e corrija vulnerabilidades — com autorização.' }),
      form,
    ]),
  ]));
  email.focus();
}
