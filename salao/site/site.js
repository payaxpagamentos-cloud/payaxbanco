// Carrossel do topo: troca de cena a cada 7 s (pausa ao passar o mouse ou focar), setas e bolinhas.
// Sem JavaScript, a primeira cena fica visível normalmente.
(() => {
  const hero = document.querySelector('.hero');
  if (!hero) return;
  const slides = [...hero.querySelectorAll('.slide')];
  const pontos = [...hero.querySelectorAll('.pontos button')];
  if (slides.length < 2) return;
  let atual = 0;
  let timer = null;
  const reduzir = matchMedia('(prefers-reduced-motion: reduce)').matches;

  function mostrar(i) {
    atual = (i + slides.length) % slides.length;
    slides.forEach((s, k) => {
      const ativo = k === atual;
      s.classList.toggle('ativo', ativo);
      s.setAttribute('aria-hidden', ativo ? 'false' : 'true');
      s.querySelectorAll('a, button').forEach((el) => { el.tabIndex = ativo ? 0 : -1; });
    });
    pontos.forEach((p, k) => p.setAttribute('aria-selected', k === atual ? 'true' : 'false'));
  }
  const parar = () => { clearInterval(timer); timer = null; };
  const iniciar = () => { if (!reduzir && !timer) timer = setInterval(() => mostrar(atual + 1), 7000); };

  hero.querySelectorAll('[data-ir]').forEach((b) => b.addEventListener('click', () => { mostrar(atual + Number(b.dataset.ir)); parar(); iniciar(); }));
  pontos.forEach((p) => p.addEventListener('click', () => { mostrar(Number(p.dataset.cena)); parar(); iniciar(); }));
  hero.addEventListener('mouseenter', parar);
  hero.addEventListener('mouseleave', iniciar);
  hero.addEventListener('focusin', parar);
  hero.addEventListener('focusout', iniciar);
  // Arrastar com o dedo no celular.
  let x0 = null;
  hero.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; }, { passive: true });
  hero.addEventListener('touchend', (e) => {
    if (x0 === null) return;
    const dx = e.changedTouches[0].clientX - x0;
    if (Math.abs(dx) > 50) { mostrar(atual + (dx < 0 ? 1 : -1)); parar(); iniciar(); }
    x0 = null;
  });
  document.addEventListener('visibilitychange', () => (document.hidden ? parar() : iniciar()));
  mostrar(0);
  iniciar();
})();
