// Aplica o tema antes de a página aparecer (evita piscar). Escolha salva em localStorage: dark, light ou system.
(function () {
  var dark = true;
  try {
    var t = localStorage.getItem('siart.theme') || 'dark';
    dark = t === 'dark' || (t === 'system' && !window.matchMedia('(prefers-color-scheme: light)').matches);
  } catch (e) { /* sem armazenamento: escuro */ }
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  var m = document.querySelector('meta[name=theme-color]');
  if (m) m.setAttribute('content', dark ? '#262624' : '#faf9f5');
})();
