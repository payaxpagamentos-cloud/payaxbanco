// Aplica o tema antes do primeiro desenho (evita piscar a cor errada). O claro é o padrão; o escuro só se a pessoa escolher.
try { if (localStorage.getItem('managercob.tema') !== 'escuro') document.documentElement.dataset.tema = 'claro'; } catch (e) { document.documentElement.dataset.tema = 'claro'; }
