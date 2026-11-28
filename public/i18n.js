'use strict';
/* UI language: Arabic (default, RTL) / English (LTR). The app is written in Arabic; English is applied by replacing known texts after every render. */
(function () {
  const D = {
    'إجمالي الشحنات': 'Total shipments', 'إجمالي العدادات': 'Total meters', 'إجمالي شحناتها': 'Their shipments', 'إضافة': 'Add', 'إغلاق': 'Close', 'إنشاء مفتاح جديد': 'Create new key', 'إنشاء مفتاح': 'Create key',
    'ابحث برقم العداد أو الوحدة أو المشكلة': 'Search by meter, unit or problem', 'ابحث: رقم شحنة، عداد، وحدة...': 'Search: shipment, meter, unit...', 'اتجاه أكتر ٣ مشاكل عبر الأيام': 'Top 3 problems trend over days',
    'اتحفظ': 'Saved', '✓ اتحفظ': '✓ Saved', 'اتحلت': 'Solved', 'اتحلت؟': 'Solved?', 'اتغير': 'Changed', 'اتنقل لـ Field Water': 'Moved to Field Water', 'اتنقل لـ Success Water': 'Moved to Success Water',
    'اختار الحالة': 'Choose status', 'اختار اليوم': 'Choose day', 'اختار باسورد جديد': 'Choose a new password', 'اختار حالة الشحنة الأول': 'Choose the shipment status first', 'اختار نوع المشكلة': 'Choose problem type',
    'اشتغلنا على كام كل يوم': 'Worked on each day', 'اضغط لتحميل كل الشحنات CSV': 'Click to download all shipments (CSV)', 'اضغط لعرض التفاصيل': 'Click for details', 'اضغط لعرض شحنات العمارة': 'Click to see the building shipments',
    'اكتب المشكلة التانية': 'Write the other problem', 'اكتب المشكلة': 'Write the problem', 'اكتبه تاني للتأكيد': 'Type it again to confirm', 'الإجمالي': 'Total', 'الإيميل': 'Email', 'الاسم (بيدخل بيه)': 'Name (used to sign in)',
    'الاسم أو الإيميل': 'Name or email', 'الاسم الجديد': 'New name', 'الاسم': 'Name', 'الباسورد 8 حروف على الأقل': 'Password must be at least 8 characters', 'الباسورد الجديد (8 حروف على الأقل)': 'New password (at least 8 characters)',
    'الباسورد': 'Password', 'الباسوردين مش زي بعض': 'Passwords do not match', 'التاريخ': 'Date', 'التالي': 'Next', 'التقارير المحفوظة': 'Saved reports', 'الحالة': 'Status', 'السابق': 'Previous', 'الشحنات المكتملة': 'Completed shipments',
    'الشحنات': 'Shipments', 'الصلاحية': 'Role', 'العداد': 'Meter', 'العدادات التي بها مشاكل': 'Meters with problems', 'العدادات اللي جاري العمل عليها': 'Meters in progress', 'العدادات': 'Meters', 'العنصر': 'Item', 'القيمة': 'Amount',
    'الكل': 'All', 'اللي اتحدد يدويًا': 'Set manually', 'المبلغ': 'Amount', 'المبنى': 'Building', 'المستخدمين': 'Users', 'المشكلة (الأصل)': 'Problem (original)', 'المشكلة الأصلية': 'Original problem', 'المشكلة التانية': 'Other problem',
    'المشكلة': 'Problem', 'المعنى': 'Meaning', 'النتيجة': 'Result', 'النسبة': 'Share', 'النهاردة': 'Today', 'الوحدة': 'Unit', 'اليوم': 'Day', 'بحث': 'Search', 'بدون حالة': 'No status', 'بيتحمّل الملف': 'Downloading the file', 'بيدوّر...': 'Searching...',
    'تاريخ التقرير': 'Report date', 'تاريخ الحل': 'Solved on', 'تاريخ الزيارة': 'Visit date', 'تاريخ الشحنة': 'Shipment date', 'تحليل الشحنات المكتملة · تم الحل بواسطة': 'Completed shipments analysis · solved by', 'تحليل مشاكل العدادات والشحنات': 'Meter and shipment problems analysis',
    'تراجع': 'Undo', 'تصدير CSV': 'Export CSV', 'تصدير Excel (العدادات بشحناتها)': 'Export Excel (meters with their shipments)', 'تغيير الاسم': 'Change name', 'تغيير الباسورد': 'Change password', 'تقرير': 'Report', 'تم التراجع': 'Undone',
    'تم الحل بواسطة': 'Solved by', 'تم الحل': 'Solved', 'تنزيل CSV': 'Download CSV', 'تنزيل القائمة (Excel)': 'Download list (Excel)', 'تنزيل القائمة': 'Download list', 'تنزيل شيت عدادات المشاكل CSV': 'Download problem meters sheet (CSV)', 'تنزيل': 'Download',
    'جاري الدخول…': 'Signing in…', 'جاري العمل عليها': 'In progress', 'جاري العمل': 'In progress', 'حالة الشحنة': 'Shipment status', 'حصل خطأ': 'Something went wrong', 'حصلت مشكلة في التحميل': 'Loading failed', 'حفظ ودخول': 'Save and sign in', 'حفظ ونقل العداد': 'Save and move meter', 'حفظ': 'Save',
    'خروج': 'Sign out', 'خليه أدمن': 'Make admin', 'خليه مشاهد': 'Make viewer', 'دخول': 'Sign in', 'ده أول دخول، لازم تغيّر الباسورد المؤقت قبل ما تكمل': 'First sign-in: change the temporary password to continue', 'دوّر على عداد أو مبنى': 'Look up a meter or building',
    'رقم الشحنة': 'Shipment ID', 'رقم العداد': 'Meter number', 'رقم المبنى (مثال: 1 أو 100)': 'Building number (e.g. 1 or 100)', 'رقم المبنى': 'Building number', 'زيارات الفنيين': 'Technician visits', 'سجل التقارير': 'Reports history', 'شحنة النهاردة': 'Today\'s shipments',
    'شيت عدادات المشاكل': 'Problem meters sheet', 'عدادات المشاكل': 'Problem meters', 'عدادات جاري العمل عليها': 'Meters in progress', 'عدادات نزل لها فني': 'Meters visited by a technician', 'عدد الشحنات': 'Shipments', 'عدد العدادات': 'Meters', 'عرض المزيد': 'Show more',
    'عرض شحنات العداد': 'Show meter shipments', 'عرض شحنات المبنى': 'Show building shipments', 'غير محدد': 'Unspecified', 'فتح العداد': 'Open meter', 'فتح': 'Open', 'فيه مفتاح شغال.': 'A key is active.', 'كل الأيام': 'All days', 'لسه جاري العمل': 'Still in progress',
    'لسه ما اتحلتش': 'Not solved yet', 'لسه مفيش شحنات مكتملة متسجلة.': 'No completed shipments recorded yet.', 'لم يتم الحل': 'Not solved', 'لم يتم حلها': 'Not solved', 'مستخدم جديد': 'New user', 'مسح': 'Delete', 'مشاهد': 'Viewer', 'أدمن': 'Admin',
    'مشكلة تانية': 'Other problem', 'مشكلة توصيلات': 'Wiring problem', 'مشكلة مودم': 'Modem problem', 'مفتاح رفع التفاصيل (للتحديث اليومي)': 'Details upload key (daily update)', 'مفيش بيانات': 'No data', 'مفيش تقارير لسه.': 'No reports yet.', 'مفيش شارتس لسه.': 'No charts yet.',
    'مفيش مفتاح لسه.': 'No key yet.', 'مفيش نتايج': 'No results', 'ملخص العدادات والشحنات': 'Meters and shipments summary', 'موجود في': 'Found in', 'نوع المشكلة (تم الحل بواسطة)': 'Problem type (solved by)', 'نوع المشكلة': 'Problem type', 'يتمسح بعد': 'Deleted after',
    'أكتر العمارات': 'Top buildings', 'إجمالي الشحنات لهذه العدادات': 'Total shipments for these meters', 'إجمالي العدادات التي بها مشاكل': 'Total meters with problems', 'إجمالي العدادات لهذه الشحنات': 'Total meters for these shipments', 'الشحنات على مدار اليوم': 'Shipments across the day', 'نسبة المشاكل يوم بيوم': 'Problem rate day by day', 'لا يوجد عداد': 'No meter', 'مشاكل سلك': 'Wire problems', 'مشكلة في الكابل': 'Cable problem',
    'إجراءات': 'Actions', 'الشحنات المكتملة · ': 'Completed shipments · ', 'النهارده · ': 'Today · ', 'الوحدة: ': 'Unit: ', 'تقرير يوم ': 'Report of ', 'شحنات يوم ': 'Shipments of ', 'العداد ': 'Meter ', 'المبنى ': 'Building ',
    'ده هيلغي المفتاح القديم. تكمل؟': 'This cancels the old key. Continue?', 'تنشئ مفتاح رفع جديد؟': 'Create a new upload key?', 'لسه': 'Not yet', 'الخط بيظهر لما يبقى فيه يومين أو أكتر.': 'The line shows once there are two days or more.',
    'تفاصيل اليوم ده لسه مش متاحة.': 'Details for this day are not available yet.', 'تفاصيل الشحنات لسه ما اترفعتش لليوم ده، فمفيش قايمة عدادات.': 'Shipment details were not uploaded for this day yet, so there is no meters list.',
    'كل عداد مرة واحدة بدون تكرار، مع عدد شحناته': 'Each meter once, with its shipment count', 'نزّلها الأول من الزرار "تنزيل" قبل ما تتمسح.': 'Download them first with the "Download" button before they are deleted.',
    'تراكمي (مش يومي): كل عداد نزل له فني، مشكلته، شحناته، وهل اتحل.': 'Cumulative (not daily): every meter a technician visited, its problem, its shipments and whether it was solved.',
    'العداد بيروح Success Water بس لما كل شحناته "تم الحل" وكل شحنة ليها نوع المشكلة. غير كده يفضل هنا في In Progress.': 'A meter moves to Success Water only when all its shipments are "Solved", each with a problem type. Otherwise it stays here in In Progress.',
    'شاشة العداد لا تعمل': 'Meter screen not working', 'انتهت مهلة الاتصال بالعداد': 'Meter connection timed out', 'لا يوجد عداد في الوحدة': 'No meter in the unit', 'مشاكل في الكابل / السلك': 'Cable / wire problems', 'العداد قطع الاتصال': 'Meter dropped the connection',
    'فشلت عملية الشحن (DLMS)': 'Charge operation failed (DLMS)', 'الموديم مطفأ': 'Modem is off', 'البطارية مطفأة': 'Battery is off', 'بدون حالة (غير موجود في شيت المشاكل)': 'No status (not in the problems sheet)', 'بيسحب...': 'Syncing...', 'تعديل السلك': 'Wire fix', 'إعادة تشغيل الموديم': 'Modem restart',
  };
  const P = [ // [regex, replacer] for texts with numbers
    [/^تقرير يوم (.+)$/, (m, a) => `Report of ${a}`], [/^شحنات يوم (.+)$/, (m, a) => `Shipments of ${a}`],
    [/^(.+) شحنة · (.+) عداد · تقرير (.+)$/, (m, a, b, c) => `${a} shipments · ${b} meters · report ${c}`], [/^([\d,]+) شحنة$/, (m, a) => `${a} shipments`], [/^([\d,]+) عداد$/, (m, a) => `${a} meters`],
    [/^(.+) شحنة · (.+) عداد$/, (m, a, b) => `${a} shipments · ${b} meters`], [/^([\d,]+) تم الحل من ([\d,]+)$/, (m, a, b) => `${a} solved of ${b}`], [/^([\d,]+) نتيجة من ([\d,]+)$/, (m, a, b) => `${a} results of ${b}`],
    [/^عرض ([\d,]+) كمان \(باقي ([\d,]+)\)$/, (m, a, b) => `Show ${a} more (${b} left)`], [/^(\d+) يوم · عدد الشحنات$/, (m, a) => `${a} days · shipments`], [/^(\d+) يوم$/, (m, a) => `${a} days`], [/^باقي (\d+) يوم$/, (m, a) => `${a} days left`],
    [/^آخر (\d+) يوم، وبعدها بتتمسح تلقائي$/, (m, a) => `Last ${a} days, then deleted automatically`], [/^عدادات المشاكل: (.+)\s+\|\s+شحناتها: (.+?)\s*⬇$/, (m, a, b) => `Problem meters: ${a} | their shipments: ${b} ⬇`],
    [/^اتحفظت\. العداد لسه في In Progress \((.+) من (.+) اتحلت\)$/, (m, a, b) => `Saved. The meter is still In Progress (${a} of ${b} solved)`], [/^(.+) شحنة · دلوقتي في (.+)$/, (m, a, b) => `${a} shipments · now in ${b}`],
    [/^تنبيه: (\d+) (?:تقارير|تقرير) \(من (.+) إلى (.+)\) هتتمسح (.+)\.$/, (m, a, f, t, w) => `Warning: ${a} report(s) (${f} to ${t}) will be deleted ${w}.`],
    [/^الشحنات المكتملة · (.+)$/, (m, a) => `Completed shipments · ${a}`], [/^الجدول فيه (.+) شحنة من (.+)، باقي التفاصيل لسه مش مرفوعة\.?$/, (m, a, b) => `The table has ${a} of ${b} shipments, the rest of the details are not uploaded yet.`],
  ];
  for (const k of Object.keys(D)) { const t = k.trim(); if (t !== k && !(t in D)) D[t] = D[k].trim(); }
  const AR = /[\u0600-\u06FF]/; const tr = (s) => { const k = s.trim(); if (!AR.test(k)) return null; let v = D[k]; if (v == null) for (const [re, f] of P) { if (re.test(k)) { v = k.replace(re, f); break; } } return v == null ? null : s.replace(k, v); };
  const ATTR = ['placeholder', 'title', 'aria-label'];
  function pass(root) {
    if (lang() !== 'en') return; const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); const nodes = []; for (let n = w.nextNode(); n; n = w.nextNode()) nodes.push(n);
    for (const n of nodes) { const v = AR.test(n.nodeValue) && tr(n.nodeValue); if (v) n.nodeValue = v; }
    for (const el of (root.querySelectorAll ? root.querySelectorAll('[placeholder],[title],[aria-label]') : [])) for (const a of ATTR) { const cur = el.getAttribute(a); if (cur && AR.test(cur)) { const v = tr(cur); if (v) el.setAttribute(a, v); } }
  }
  const lang = () => { try { return localStorage.getItem('xl-lang') === 'en' ? 'en' : 'ar'; } catch { return 'ar'; } };
  function apply() { const l = lang(); document.documentElement.lang = l; document.documentElement.dir = l === 'en' ? 'ltr' : 'rtl'; }
  let q = false; const obs = new MutationObserver(() => { if (q || lang() !== 'en') return; q = true; requestAnimationFrame(() => { q = false; pass(document.body); }); });
  apply(); document.addEventListener('DOMContentLoaded', () => { if (lang() === 'en') { pass(document.body); } obs.observe(document.body, { childList: true, subtree: true, characterData: true }); });
  window.xlLang = { get: lang, set(l) { try { localStorage.setItem('xl-lang', l); } catch {} apply(); }, tr: (s) => (lang() === 'en' ? (tr(s) || s) : s) };
})();
