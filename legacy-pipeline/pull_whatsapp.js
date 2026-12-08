/*
 * pull_whatsapp.js - سكربت السحب من صفحة واتساب ويب (قراءة فقط).
 *
 * بيتنفذ جوه الصفحة نفسها (page.evaluate / execute-js)، مش من الطرفية.
 * بيرجع مصفوفة الرسائل: [{id, pre, txt}] من الأحدث للأقدم.
 *
 * الخطوات اللي قبله في المتصفح:
 *   1) افتح https://web.whatsapp.com/ واستنى لحد ما تظهر قائمة المحادثات (#pane-side).
 *   2) اقفل أي نافذة "الجديد في واتساب" لو ظهرت.
 *   3) افتح شات "Legacy Modem" بالضغط على منتصف الصف اللي فيه الاسم
 *      (الصفوف عندها data-testid="cell-frame-container"، ومفيهاش refs).
 *   4) خلي الشاشة طويلة: 1400x2000، عشان الرسائل تترندر أكتر في كل شاشة.
 *   5) شغّل السكربت ده مرة كل ما تعمل سكرول، وكل مرة احفظ الناتج على الديسك
 *      (لو الصفحة عملت reload في النص، اللي في الذاكرة بيضيع).
 *   6) وقّف لما تشوف id موجود في ملف الـids القديم، أو لما السكرول يوصل لفوق.
 *   7) بعدها: python3 append_pull.py  (بيضيف الجديد بس للتصدير ويحدّث ملف الـids).
 *
 * ملاحظات مهمة:
 *   - فتح الشات بيسجّله "مقروء" على تليفون صاحبه. مفيش وضع قراءة فقط في واتساب.
 *   - ممنوع أي إرسال أو رد أو حذف أو رياكشن. السكربت ده بيقرأ الـDOM بس.
 *   - خد نص الرسالة من أول .selectable-text (مش innerText للصف) عشان الردود المقتبسة
 *     بتلزق اسم صاحب الرسالة الأصلية في أول النص.
 */
(async () => {
  var out = [], seen = {}, stable = 0;
  for (var k = 0; k < 16; k++) {
    document.querySelectorAll("#main [data-pre-plain-text]").forEach(function (el) {
      var row = el.closest("[data-id]");
      var id = row ? row.getAttribute("data-id") : null;
      if (!id || seen[id]) return;
      seen[id] = 1;
      var t = el.querySelector(".selectable-text");
      out.push({
        id: id,
        pre: el.getAttribute("data-pre-plain-text"),
        txt: t ? t.innerText : (el.innerText || "")
      });
    });

    // أطول عنصر قابل للسكرول جوه #main (واتساب بيغيّره لما يحمّل جزء جديد)
    var best = null;
    document.querySelectorAll("#main div").forEach(function (d) {
      if (d.scrollHeight > d.clientHeight + 100) {
        if (!best || d.scrollHeight > best.scrollHeight) best = d;
      }
    });
    if (!best) break;

    var before = best.scrollTop;
    best.scrollTop = Math.max(0, before - 1500);   // أقل من ارتفاع الشاشة عشان مفيش رسائل تتخطى
    await new Promise(function (r) { setTimeout(r, 450); });
    if (best.scrollTop === before) { stable++; if (stable >= 2) break; } else { stable = 0; }
  }
  return out;
})()
