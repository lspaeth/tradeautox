/* TradeAutoX — photo picker previews.
 *
 * Shows thumbnails of the photos chosen in the exterior/interior file
 * inputs (listing create, auction create, add-photos) so dealers can see
 * their pictures actually load into the form before submitting.
 * Purely visual: the inputs themselves are untouched, and the pages'
 * own counters keep working off the same change events.
 */
(function () {
  'use strict';
  if (typeof document === 'undefined') return;

  function bind(input) {
    if (!input) return;
    var box = document.createElement('div');
    box.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;margin-top:6px';
    box.setAttribute('aria-live', 'polite');
    // Sit right after the input, inside its label if wrapped in one.
    if (input.parentNode) input.parentNode.insertBefore(box, input.nextSibling);
    var urls = [];
    input.addEventListener('change', function () {
      urls.forEach(function (u) { try { URL.revokeObjectURL(u); } catch (e) { /* ignore */ } });
      urls = [];
      box.innerHTML = '';
      if (!input.files) return;
      Array.prototype.forEach.call(input.files, function (f) {
        if (!f.type || f.type.indexOf('image/') !== 0) return;
        var url = URL.createObjectURL(f);
        urls.push(url);
        var img = document.createElement('img');
        img.alt = '';
        img.style.cssText = 'width:84px;height:63px;object-fit:cover;border-radius:6px';
        img.src = url;
        box.appendChild(img);
      });
    });
  }

  function init() {
    bind(document.getElementById('photos-exterior'));
    bind(document.getElementById('photos-interior'));
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
