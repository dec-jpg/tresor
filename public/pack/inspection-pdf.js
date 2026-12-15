/* The signed Work Equipment Inspection PDF. rec: { company, ref, inspected_by, date, site, items }, sign: { image, ratio, at (Date) } */
(function (root) {
  'use strict';
  var F = root.InspectionForm;
  var two = function (n) { return (n < 10 ? '0' : '') + n; };
  var uk = function (iso) { return iso ? iso.split('-').reverse().join('/') : ''; };
  root.inspectionPDF = function (jsPDF, rec, sign) {
    var doc = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
    var W = 210, H = 297, M = 18, CW = W - 2 * M, y = 0, KW = 46;
    function font(b, s, g) { doc.setFont('helvetica', b ? 'bold' : 'normal'); doc.setFontSize(s); doc.setTextColor(g == null ? 25 : g); }
    function ensure(h) { if (y + h > H - 20) { doc.addPage(); y = 20; } }
    function heading(t, keep) { ensure(keep || 24); y += 4; doc.setFont('helvetica', 'bold'); doc.setFontSize(12); doc.setTextColor(31, 42, 68); doc.text(t, M, y + 4); y += 8; }
    function rows(list) {
      list.forEach(function (r) {
        font(false, 9.5); var lines = doc.splitTextToSize(String(r[1]), CW - KW - 6), h = lines.length * 4.3 + 3;
        ensure(h); doc.setDrawColor(215); doc.setLineWidth(.2); doc.setFillColor(243, 245, 248);
        doc.rect(M, y, KW, h, 'FD'); doc.rect(M + KW, y, CW - KW, h);
        font(true, 8.5, 80); doc.text(r[0], M + 3, y + 4.6);
        if (r[2]) { doc.setFont('helvetica', 'bold'); doc.setTextColor(r[2][0], r[2][1], r[2][2]); doc.setFontSize(9.5); } else font(false, 9.5);
        doc.text(lines, M + KW + 3, y + 4.6); y += h;
      });
    }
    var GREEN = [30, 110, 70], RED = [179, 38, 30];

    doc.setFillColor(31, 42, 68); doc.rect(0, 0, W, 34, 'F'); doc.setTextColor(255);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(11); doc.text(doc.splitTextToSize(rec.company, CW - 50)[0], M, 14);
    doc.setFontSize(9); doc.text('Ref ' + rec.ref, W - M, 14, { align: 'right' }); doc.text('PUWER 1998', W - M, 25, { align: 'right' });
    doc.setFont('helvetica', 'bold'); doc.setFontSize(18); doc.text('Work Equipment Inspection', M, 25);
    y = 38;
    var bad = rec.items.filter(function (i) { return i.result !== F.FIT; }).length;
    heading('Inspection details');
    rows([['Inspected by', rec.inspected_by], ['Date of inspection', uk(rec.date)], ['Site or location', rec.site],
      ['Items inspected', rec.items.length + (bad ? ', ' + bad + ' defective and removed from use' : ', all fit for use')]]);

    rec.items.forEach(function (it, n) {
      heading('Item ' + (n + 1) + ': ' + it.type, 112); // an item stays on one page unless its notes are long
      rows([['Make, model and ID', it.make]].concat(it.pat ? [['PAT test date', uk(it.pat)]] : []));
      F.CHECKS.forEach(function (c) {
        var v = it.checks[c.id], h = 5.4; ensure(h); doc.setDrawColor(215); doc.setLineWidth(.2); doc.rect(M, y, CW, h);
        font(false, 9, v === 'N/A' ? 130 : 25); doc.text(c.t, M + 3, y + 3.8);
        doc.setFont('helvetica', v === 'N/A' ? 'normal' : 'bold');
        if (v === 'Pass') doc.setTextColor(GREEN[0], GREEN[1], GREEN[2]); if (v === 'Defect') doc.setTextColor(RED[0], RED[1], RED[2]);
        doc.text(v, W - M - 3, y + 3.8, { align: 'right' }); y += h;
      });
      rows([['Result', it.result, it.result === F.FIT ? GREEN : RED], ['Action taken', it.action]]
        .concat(it.defects ? [['Defect details', it.defects]] : [], it.comments ? [['Comments', it.comments]] : []));
      y += 2;
    });

    heading('Sign-off', 62);
    font(false, 10); var d = doc.splitTextToSize(F.DECLARATION, CW); doc.text(d, M, y + 3); y += d.length * 4.6 + 3;
    var h = Math.min(26, 70 * sign.ratio), w = h / sign.ratio;
    doc.addImage(sign.image, 'PNG', M, y, w, h, 'signature', 'FAST'); y += h + 2;
    doc.setDrawColor(120); doc.line(M, y, M + 80, y); y += 5;
    font(true, 10); doc.text(rec.inspected_by, M, y); y += 5;
    font(false, 9, 90); doc.text('Signed ' + two(sign.at.getDate()) + '/' + two(sign.at.getMonth() + 1) + '/' + sign.at.getFullYear() + ' at ' + two(sign.at.getHours()) + ':' + two(sign.at.getMinutes()), M, y);

    for (var i = 1, total = doc.getNumberOfPages(); i <= total; i++) {
      doc.setPage(i); font(false, 8, 110);
      doc.text('Prepared for ' + rec.company + ' by Safety Simplified Ltd', M, H - 10); doc.text(i + '/' + total, W - M, H - 10, { align: 'right' });
    }
    return doc;
  };
})(window);
