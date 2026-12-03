/* Country flags as local SVG images: emoji flags do not render on Linux / Jetson
   (no colour-emoji font), and everything must work offline. */
(function () {
  const FILES = { '🇮🇳': 'in', '🇩🇪': 'de', '🇺🇸': 'us', '🇦🇪': 'ae',
    india: 'in', germany: 'de', usa: 'us', uae: 'ae' };
  const esc = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  /** <img> for a flag emoji or a country key ('' if unknown). */
  function html(flag, cls) {
    const f = FILES[flag] || FILES[String(flag || '').toLowerCase()];
    return f ? `<img class="flag-img${cls ? ' ' + cls : ''}" src="assets/flags/${f}.svg" alt="" draggable="false">` : '';
  }
  /** Put "<flag> text" into an element. */
  function fill(el, flag, text) {
    if (el) el.innerHTML = html(flag) + (text != null ? ' <span class="flag-text">' + esc(text) + '</span>' : '');
  }
  window.Flags = { html, fill, esc };
  const css = document.createElement('style');
  css.textContent = '.flag-img{display:inline-block;width:1.45em;height:auto;aspect-ratio:3/2;object-fit:cover;vertical-align:-0.22em;border-radius:2px;'
    + 'box-shadow:0 0 0 .5px rgba(0,0,0,.25);flex:none}';
  document.head.appendChild(css);
})();
