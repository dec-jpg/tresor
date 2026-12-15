/* Signature pad: SignaturePad(canvas, clearButton) gives { signed(), image() }. */
(function (root) {
  'use strict';
  root.SignaturePad = function (pad, clear) {
    var ctx = pad.getContext('2d'), drawing = false, ink = false, last = null, width = 0;
    function size() {
      var r = pad.getBoundingClientRect(), d = window.devicePixelRatio || 1;
      if (!r.width || r.width === width) return; // phones fire resize when the address bar hides
      var old = ink ? pad.toDataURL() : null; width = r.width;
      pad.width = Math.round(r.width * d); pad.height = Math.round(r.height * d);
      ctx.setTransform(d, 0, 0, d, 0, 0); ctx.lineWidth = 2.4; ctx.lineCap = ctx.lineJoin = 'round'; ctx.strokeStyle = ctx.fillStyle = '#111a2e';
      if (old) { var im = new Image(); im.onload = function () { ctx.drawImage(im, 0, 0, r.width, r.height); }; im.src = old; }
    }
    size(); window.addEventListener('resize', size);
    function pos(e) { var r = pad.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
    pad.addEventListener('pointerdown', function (e) { e.preventDefault(); pad.setPointerCapture(e.pointerId); drawing = true; last = pos(e); ctx.beginPath(); ctx.arc(last.x, last.y, 1.1, 0, 6.3); ctx.fill(); ink = true; });
    pad.addEventListener('pointermove', function (e) { if (!drawing) return; var p = pos(e); ctx.beginPath(); ctx.moveTo(last.x, last.y); ctx.lineTo(p.x, p.y); ctx.stroke(); last = p; });
    ['pointerup', 'pointercancel'].forEach(function (n) { pad.addEventListener(n, function () { drawing = false; }); });
    clear.addEventListener('click', function () { ctx.clearRect(0, 0, pad.width, pad.height); ink = false; });
    return {
      signed: function () { return ink; },
      image: function () { // on white, keeping the shape it was drawn in
        var c = document.createElement('canvas'); c.width = 780; c.height = Math.round(780 * pad.height / pad.width);
        var x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(pad, 0, 0, c.width, c.height);
        return { data: c.toDataURL('image/png'), ratio: c.height / c.width };
      }
    };
  };
})(window);
