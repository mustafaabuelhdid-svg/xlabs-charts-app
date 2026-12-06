'use strict';
/* UI language: Arabic (default, RTL) / English (LTR). The app is written in Arabic; English is applied by replacing known texts after every render. */
(function () {
  const D = {
    'شاشة العداد لا تعمل': 'Meter screen not working', 'سلك العداد': 'Meter cable', 'لا يوجد عداد': 'No meter', 'الشريحة مش مطابقة للسيستم': 'SIM does not match the system', 'اختار نوع المشكلة': 'Choose problem type', 'لسه جاري العمل': 'Still in progress', 'لم يتم حلها': 'Not solved', 'تم الحل': 'Solved', 'ارفع صورة': 'Upload photo', 'تغيير الصورة': 'Change photo', 'شيل الصورة': 'Remove photo', 'اتحفظت صورتك': 'Photo saved', 'صورة البروفايل': 'Profile photo', '✓ المشكلة اتحلت وتفاصيلها محفوظة.': '✓ Problem solved, details saved.', 'نوع المشكلة (تم الحل بواسطة)': 'Problem type (solved by)', 'اختار نوع المشكلة جنب كل شحنة لم يتم حلها': 'Choose a problem type for every unsolved charge', 'الصورة كبيرة قوي': 'Image too large', 'رجّع العداد للشغل': 'Move meter back to work', 'اتراجع': 'Reverted',
    'إجمالي الشحنات': 'Total charges', 'إجمالي العدادات': 'Total meters', 'إجمالي شحناتها': 'Their charges', 'إضافة': 'Add', 'إغلاق': 'Close', 'إنشاء مفتاح جديد': 'Create new key', 'إنشاء مفتاح': 'Create key',
    'ابحث برقم العداد أو الوحدة أو المشكلة': 'Search by meter, unit or problem', 'ابحث: رقم شحنة، عداد، وحدة...': 'Search: charge, meter, unit...', 'اتجاه أكتر ٣ مشاكل عبر الأيام': 'Top 3 problems trend over days',
    'اتحفظ': 'Saved', '✓ اتحفظ': '✓ Saved', 'اتحلت': 'Solved', 'اتحلت؟': 'Solved?', 'اتغير': 'Changed', 'اتنقل لـ Field Water': 'Moved to Field Water', 'اتنقل لـ Success Water': 'Moved to Success Water',
    'اختار الحالة': 'Choose status', 'اختار اليوم': 'Choose day', 'اختار باسورد جديد': 'Choose a new password', 'اختار حالة الشحنة الأول': 'Choose the charge status first', 'اختار نوع المشكلة': 'Choose problem type',
    'اشتغلنا على كام كل يوم': 'Meters worked on per day', 'اضغط لتحميل كل الشحنات CSV': 'Click to download all charges (CSV)', 'اضغط لعرض التفاصيل': 'Click for details', 'اضغط لعرض شحنات العمارة': 'Click to see the building charges',
    'اكتب المشكلة التانية': 'Write the other problem', 'اكتب المشكلة': 'Write the problem', 'اكتبه تاني للتأكيد': 'Type it again to confirm', 'الإجمالي': 'Total', 'الإيميل': 'Email', 'الاسم (بيدخل بيه)': 'Name (used to sign in)',
    'الاسم أو الإيميل': 'Name or email', 'الاسم الجديد': 'New name', 'الاسم': 'Name', 'الباسورد 8 حروف على الأقل': 'Password must be at least 8 characters', 'الباسورد الجديد (8 حروف على الأقل)': 'New password (at least 8 characters)',
    'الباسورد': 'Password', 'الباسوردين مش زي بعض': 'Passwords do not match', 'التاريخ': 'Date', 'التالي': 'Next', 'التقارير المحفوظة': 'Saved reports', 'الحالة': 'Status', 'السابق': 'Previous', 'الشحنات المكتملة': 'Completed charges',
    'الشحنات': 'Charges', 'الصلاحية': 'Role', 'العداد': 'Meter', 'العدادات التي بها مشاكل': 'Meters with problems', 'العدادات اللي جاري العمل عليها': 'Meters in progress', 'العدادات': 'Meters', 'العنصر': 'Item', 'القيمة': 'Amount',
    'الكل': 'All', 'اللي اتحدد يدويًا': 'Set manually', 'المبلغ': 'Amount', 'المبنى': 'Building', 'المستخدمين': 'Users', 'المشكلة (الأصل)': 'Problem (original)', 'المشكلة الأصلية': 'Original problem', 'المشكلة التانية': 'Other problem',
    'المشكلة': 'Problem', 'المعنى': 'Meaning', 'النتيجة': 'Result', 'النسبة': 'Share', 'النهاردة': 'Today', 'الوحدة': 'Unit', 'اليوم': 'Day', 'بحث': 'Search', 'بدون حالة': 'No status', 'بيتحمّل الملف': 'Downloading the file', 'بيدوّر...': 'Searching...',
    'تاريخ التقرير': 'Report date', 'تاريخ الحل': 'Solved on', 'تاريخ الزيارة': 'Visit date', 'تاريخ الشحنة': 'Charge date', 'تحليل الشحنات المكتملة · تم الحل بواسطة': 'Completed charges analysis · solved by', 'تحليل مشاكل العدادات والشحنات': 'Meter and charge problems analysis',
    'تراجع': 'Undo', 'تصدير CSV': 'Export CSV', 'تصدير Excel (العدادات بشحناتها)': 'Export Excel (meters with their charges)', 'تغيير الاسم': 'Change name', 'تغيير الباسورد': 'Change password', 'تقرير': 'Report', 'تم التراجع': 'Undone',
    'عداد حالة الشحنات': 'Charge status counter', 'مع نوع المشكلة': 'With problem type', 'لم يُحل': 'Not solved', 'بدون حالة': 'No status', 'بدون نوع': 'No type', 'لا يوجد': 'None', 'اختار حالة الشحنة: تم الحل أو لم يُحل': 'Choose the charge status: solved or not solved',
    'تم الحل بواسطة': 'Solved by', 'تم الحل': 'Solved', 'تنزيل CSV': 'Download CSV', 'تنزيل القائمة (Excel)': 'Download list (Excel)', 'تنزيل القائمة': 'Download list', 'تنزيل شيت عدادات المشاكل CSV': 'Download problem meters sheet (CSV)', 'تنزيل': 'Download',
    'جاري الدخول…': 'Signing in…', 'جاري العمل عليها': 'In progress', 'جاري العمل': 'In progress', 'حالة الشحنة': 'Charge status', 'حصل خطأ': 'Something went wrong', 'حصلت مشكلة في التحميل': 'Loading failed', 'حفظ ودخول': 'Save and sign in', 'حفظ ونقل العداد': 'Save and move meter', 'حفظ': 'Save',
    'خروج': 'Sign out', 'خليه أدمن': 'Make admin', 'خليه مشاهد': 'Make viewer', 'دخول': 'Sign in', 'ده أول دخول، لازم تغيّر الباسورد المؤقت قبل ما تكمل': 'First sign-in: change the temporary password to continue', 'دوّر على عداد أو مبنى': 'Look up a meter or building',
    'رقم الشحنة': 'Charge ID', 'رقم العداد': 'Meter number', 'رقم المبنى (مثال: 1 أو 100)': 'Building number (e.g. 1 or 100)', 'رقم المبنى': 'Building number', 'زيارات الفنيين': 'Technician visits', 'سجل التقارير': 'Reports history', 'شحنة النهاردة': 'Today\'s charges',
    'شيت عدادات المشاكل': 'Problem meters sheet', 'عدادات المشاكل': 'Problem meters', 'عدادات جاري العمل عليها': 'Meters in progress', 'عدادات نزل لها فني': 'Meters visited by a technician', 'عدد الشحنات': 'Charges', 'عدد العدادات': 'Meters', 'عرض المزيد': 'Show more',
    'عرض شحنات العداد': 'Show meter charges', 'عرض شحنات المبنى': 'Show building charges', 'غير محدد': 'Unspecified', 'فتح العداد': 'Open meter', 'فتح': 'Open', 'فيه مفتاح شغال.': 'A key is active.', 'كل الأيام': 'All days', 'لسه جاري العمل': 'Still in progress',
    'لسه ما اتحلتش': 'Not solved yet', 'لسه مفيش شحنات مكتملة متسجلة.': 'No completed charges recorded yet.', 'لم يتم الحل': 'Not solved', 'لم يتم حلها': 'Not solved', 'مستخدم جديد': 'New user', 'مسح': 'Delete', 'مشاهد': 'Viewer', 'أدمن': 'Admin',
    'مشكلة تانية': 'Other problem', 'مشكلة توصيلات': 'Wiring problem', 'مشكلة مودم': 'Modem problem', 'مفتاح رفع التفاصيل (للتحديث اليومي)': 'Details upload key (daily update)', 'مفيش بيانات': 'No data', 'مفيش تقارير لسه.': 'No reports yet.', 'مفيش شارتس لسه.': 'No charts yet.',
    'مفيش مفتاح لسه.': 'No key yet.', 'مفيش نتايج': 'No results', 'ملخص العدادات والشحنات': 'Meters and charges summary', 'موجود في': 'Found in', 'نوع المشكلة (تم الحل بواسطة)': 'Problem type (solved by)', 'نوع المشكلة': 'Problem type', 'يتمسح بعد': 'Deleted after',
    'أكتر العمارات': 'Top buildings', 'إجمالي الشحنات لهذه العدادات': 'Total charges for these meters', 'إجمالي العدادات التي بها مشاكل': 'Total meters with problems', 'إجمالي العدادات لهذه الشحنات': 'Total meters for these charges', 'الشحنات على مدار اليوم': 'Charges across the day', 'نسبة المشاكل يوم بيوم': 'Problem rate day by day', 'لا يوجد عداد': 'No meter', 'مشاكل سلك': 'Wire problems', 'مشكلة في الكابل': 'Cable problem',
    'إجراءات': 'Actions', 'الشحنات المكتملة · ': 'Completed charges · ', 'النهارده · ': 'Today · ', 'الوحدة: ': 'Unit: ', 'تقرير يوم ': 'Report of ', 'شحنات يوم ': 'Charges of ', 'العداد ': 'Meter ', 'المبنى ': 'Building ',
    'ده هيلغي المفتاح القديم. تكمل؟': 'This cancels the old key. Continue?', 'تنشئ مفتاح رفع جديد؟': 'Create a new upload key?', 'لسه': 'Not yet', 'الخط بيظهر لما يبقى فيه يومين أو أكتر.': 'The line shows once there are two days or more.',
    'تفاصيل اليوم ده لسه مش متاحة.': 'Details for this day are not available yet.', 'تفاصيل الشحنات لسه ما اترفعتش لليوم ده، فمفيش قايمة عدادات.': 'Charge details were not uploaded for this day yet, so there is no meters list.',
    'كل عداد مرة واحدة بدون تكرار، مع عدد شحناته': 'Each meter once, with its charge count', 'نزّلها الأول من الزرار "تنزيل" قبل ما تتمسح.': 'Download them first with the "Download" button before they are deleted.',
    'تراكمي (مش يومي): كل عداد نزل له فني، مشكلته، شحناته، وهل اتحل.': 'Cumulative (not daily): every meter a technician visited, its problem, its charges and whether it was solved.',
    'العداد بيروح Success Water بس لما كل شحناته "تم الحل" وكل شحنة ليها نوع المشكلة. غير كده يفضل هنا في In Progress.': 'A meter moves to Success Water only when all its charges are "Solved", each with a problem type. Otherwise it stays here in In Progress.',
    'شاشة العداد لا تعمل': 'Meter screen not working', 'انتهت مهلة الاتصال بالعداد': 'Meter connection timed out', 'لا يوجد عداد في الوحدة': 'No meter in the unit', 'مشاكل في الكابل / السلك': 'Cable / wire problems', 'العداد قطع الاتصال': 'Meter dropped the connection',
    'فشلت عملية الشحن (DLMS)': 'Charge operation failed (DLMS)', 'الموديم مطفأ': 'Modem is off', 'البطارية مطفأة': 'Battery is off', 'بدون حالة (غير موجود في شيت المشاكل)': 'No status (not in the problems sheet)', 'بيسحب...': 'Syncing...', 'تعديل السلك': 'Wire fix', 'إعادة تشغيل الموديم': 'Modem restart',
  };
  const P = [ // [regex, replacer] for texts with numbers
    [/^تقرير يوم (.+)$/, (m, a) => `Report of ${a}`], [/^شحنات يوم (.+)$/, (m, a) => `Charges of ${a}`],
    [/^(.+) شحنة · (.+) عداد · تقرير (.+)$/, (m, a, b, c) => `${a} charges · ${b} meters · report ${c}`], [/^([\d,]+) شحنة$/, (m, a) => `${a} charges`], [/^([\d,]+) عداد$/, (m, a) => `${a} meters`],
    [/^(.+) شحنة · (.+) عداد$/, (m, a, b) => `${a} charges · ${b} meters`], [/^([\d,]+) تم الحل من ([\d,]+)$/, (m, a, b) => `${a} solved of ${b}`], [/^([\d,]+) نتيجة من ([\d,]+)$/, (m, a, b) => `${a} results of ${b}`],
    [/^عرض ([\d,]+) كمان \(باقي ([\d,]+)\)$/, (m, a, b) => `Show ${a} more (${b} left)`], [/^(\d+) يوم · عدد الشحنات$/, (m, a) => `${a} days · charges`], [/^(\d+) يوم$/, (m, a) => `${a} days`], [/^باقي (\d+) يوم$/, (m, a) => `${a} days left`],
    [/^آخر (\d+) يوم، وبعدها بتتمسح تلقائي$/, (m, a) => `Last ${a} days, then deleted automatically`], [/^عدادات المشاكل: (.+)\s+\|\s+شحناتها: (.+?)\s*⬇$/, (m, a, b) => `Problem meters: ${a} | their charges: ${b} ⬇`],
    [/^اتحفظت\. العداد لسه في In Progress \((.+) من (.+) اتحلت\)$/, (m, a, b) => `Saved. The meter is still In Progress (${a} of ${b} solved)`], [/^(.+) شحنة · دلوقتي في (.+)$/, (m, a, b) => `${a} charges · now in ${b}`],
    [/^تنبيه: (\d+) (?:تقارير|تقرير) \(من (.+) إلى (.+)\) هتتمسح (.+)\.$/, (m, a, f, t, w) => `Warning: ${a} report(s) (${f} to ${t}) will be deleted ${w}.`],
    [/^الشحنات المكتملة · (.+)$/, (m, a) => `Completed charges · ${a}`], [/^الجدول فيه (.+) شحنة من (.+)، باقي التفاصيل لسه مش مرفوعة\.?$/, (m, a, b) => `The table has ${a} of ${b} charges, the rest of the details are not uploaded yet.`],
  ];
  Object.assign(D, { 'مفيش عدادات Failed.': 'No Failed meters.', 'التحليل': 'Analysis', 'لوحة التحكم': 'Dashboard', 'عدادات المشاكل': 'Problem Meters', 'زيارات الفنيين': 'Technician Visits', 'السجل': 'History', 'المستخدمين': 'Users', 'قاعدة البيانات': 'Database', 'سجل السحب': 'Pull log', 'وقت السحب (القاهرة)': 'Pull time (Cairo)', 'المصدر': 'Source', 'آخر سحب: ': 'Last pull: ', 'تسجيل الخروج': 'Sign out', 'المشاريع': 'Projects', 'كل المشاريع': 'All projects', 'لم يُحل': 'Not solved', 'جاري العمل': 'In Progress', 'تم الحل': 'Solved', 'المشروع': 'Project', 'اللغة': 'Language', 'عربي': 'Arabic', 'اتحفظت اللغة': 'Language saved', 'اختر الحالة': 'Choose status', 'اختر السبب': 'Choose reason', 'الحالة': 'Status', 'السبب': 'Reason', 'اكتب رقم العداد': 'Enter the meter number', 'اتنقل لـ تم الحل': 'Moved to Solved', 'اتنقل لـ لم يُحل': 'Moved to Not solved' });
  Object.assign(D, { 'تحليل العدادات المكتملة · سبب الحل': 'Completed meters analysis · solved by', 'عداد حالة العدادات': 'Meter status count', 'تسجيل حالة عداد': 'Record meter status', 'إدارة الأسباب (للأدمن)': 'Manage reasons (admin)', 'العدادات اللي ليها مشكلة / اتحلت': 'Meters with a problem / solved', 'بواسطة': 'By', 'آخر تحديث': 'Last update', 'السجل (مين / إمتى / قبل / بعد)': 'History (who / when / before / after)', 'رقم العداد': 'Meter number', 'بحث': 'Search', 'حفظ': 'Save', 'إضافة': 'Add', 'تعديل': 'Edit', 'إخفاء': 'Hide', 'العداد': 'Meter', 'سبب المشكلة': 'Problem reason', 'سبب الحل': 'Solved by', 'تاريخ الحل': 'Solved on', 'العدادات': 'Meters', 'حسب سبب الحل': 'By solution', 'العدادات اللي اتحلت': 'Solved meters', 'العدادات المكتملة': 'Completed meters', 'جاري العمل عليها': 'In progress', 'عدادات جاري العمل عليها': 'Meters in progress', 'تنزيل': 'Download', 'مين': 'Who', 'إمتى': 'When', 'مفيش مشاكل متسجلة لسه': 'No problems recorded yet', 'اتسجل': 'Recorded', 'اختر الحالة': 'Choose status', 'اختر السبب': 'Choose reason', 'اكتب رقم العداد': 'Enter the meter number', 'الشحنات': 'Charges', 'الوحدة': 'Unit', 'المكان': 'Location', 'آخر سحب': 'Last pull', 'الزيارات': 'Visits', 'قبل': 'Before', 'بعد': 'After', 'الوقت': 'Time', 'القيمة': 'Value', 'الشحنة': 'Charge', 'رد الشحن': 'Charge reply', 'السبب': 'Reason', 'فاضي.': 'Empty.', 'تاريخ التقرير': 'Report date', 'السابق': 'Previous', 'لسه مفيش بيانات للمشروع ده. هتظهر هنا أول ما الـpuller يسحب.': 'No data for this project yet. It will appear after the first pull.' });
  P.push([/^عداد · ([\d,]+) شحنة$/, (m, a) => `meters · ${a} charges`], [/^([\d,]+) عداد اتحل$/, (m, a) => `${a} meters solved`], [/^([\d,]+) عداد · ([\d,]+) شحنة \(من غير حالة مسجلة\)$/, (m, a, b) => `${a} meters · ${b} charges (no status recorded)`], [/^عداد (\d+)$/, (m, a) => `Meter ${a}`], [/^الشحنات \((\d+)\)$/, (m, a) => `Charges (${a})`], [/^(.+) · عدادات جاري العمل عليها$/, (m, a) => `${a} · Meters in progress`], [/^(.+) · العدادات المكتملة$/, (m, a) => `${a} · Completed meters`], [/^العدادات اللي اتحلت \((\d+)\)$/, (m, a) => `Solved meters (${a})`]);
  Object.assign(D, { 'مياه': 'Water', 'كهرباء': 'Electricity', 'إجمالي المشاريع الخمسة': 'Total of the five projects', 'توزيع الشحنات حسب المشروع': 'Charges by project', 'العدادات اللي بها مشاكل حسب المشروع': 'Meters with problems by project', 'حسب المشروع': 'By project', '· تقرير': '· report', 'تراكمي (مش يومي): كل عداد نزل له فني، مشكلته، شحناته، وهل اتحلت': 'Cumulative (not daily): every meter a technician visited, its problem, its charges and whether it was solved', '% مشاكل': '% problems', 'دايمًا': 'Always', '8 حروف على الأقل': 'At least 8 characters', 'اسحب دلوقتي': 'Pull now', '(توقيت القاهرة)': '(Cairo time)', 'شحنات': 'Charges', 'عدادات': 'Meters', 'جديد': 'New', 'اختفى': 'Disappeared', 'تم': 'Done', 'تنزيل Excel (كل الجداول)': 'Download Excel (all tables)', 'نسخة SQLite': 'SQLite copy', 'تاريخ عداد': 'Meter history', 'عرض': 'View' });
  P.push([/^([\d,]+) صف$/, (m, a) => `${a} rows`], [/^(\w+): ([\d,]+) صف$/, (m, a, b) => `${a}: ${b} rows`], [/^من (\d+) دقيقة$/, (m, a) => `${a} min ago`], [/^كل تعديل \(مين\/إمتى\/قبل\/بعد\) وكل ردود الشحن بتتخزن هنا\. حجم القاعدة: (.+)$/, (m, a) => `Every change (who / when / before / after) and every charge reply is stored here. Database size: ${a}`]);
  Object.assign(D, { 'اكتب رقم المبنى': 'Enter the building number', 'مفيش بيانات للمشروع ده': 'No data for this project' });
  /* ---- Legacy Modem section (2026-12-06) ---- */
  Object.assign(D, {
    'ملفات المودمات': 'Modem files', 'آخر بناء: ': 'Last build: ', 'لسه مفيش نسخة مرفوعة': 'No build uploaded yet',
    'لسه مفيش نسخة مرفوعة. أول ما البايبلاين يرفع الملفات هتظهر هنا.': 'No build uploaded yet. The files will appear here once the pipeline uploads them.',
    'ملف المودمات الكامل': 'Full modems workbook', 'تنزيل الوركبوك (Excel)': 'Download workbook (Excel)',
    'مش مرفوع': 'Not uploaded', 'البناء اليومي ٥:٤٥ مساءً (توقيت القاهرة)': 'Daily build at 5:45 PM (Cairo time)', 'التقرير اليومي': 'Daily Report',
    'اطلب بناء جديد': 'Request a new build', 'بتبعت…': 'Sending…', 'اتبعت طلب البناء': 'Build request sent',
    'فيه طلب بناء في الانتظار بالفعل': 'A build request is already pending', 'طلب بناء في الانتظار': 'Build request pending',
    'آخر طلب بناء اتنفذ': 'Last build request completed', 'آخر طلب بناء فشل': 'Last build request failed',
    'آخر طلب بناء انتهت مهلته': 'Last build request expired', 'طلب البناء للأدمن بس': 'Only admins can request a build',
    'قديمة': 'Stale', 'آخر بناء بقاله أكتر من ٣٦ ساعة. اطلب بناء جديد لو محتاج النسخة الأخيرة.': 'The last build is over 36 hours old. Request a new build if you need the latest one.',
    'تاريخ البناء': 'Build date', 'اليوم ده مش مرفوع. اختار يوم تاني من القائمة.': 'This day was not uploaded. Pick another day from the list.',
    'الفترة': 'Period', 'من': 'From', 'إلى': 'To', 'مسح الفترة': 'Clear period',
    'ملف الفترة الكامل': 'Full period workbook', 'تنزيل ملف الفترة (Excel)': 'Download period workbook (Excel)',
    'فترة: ': 'Period: ', 'من نسخة ': 'from build ', 'كامل': 'full',
    'الفترة غلط: "من" لازم تبقى قبل "إلى".': 'Bad period: "From" must be before "To".',
    'Modified و New مفلترين على الفترة، و Meter Details و Customer Publish كاملين كمرجع.': 'Modified and New are filtered to the period; Meter Details and Customer Publish are included in full as reference.',
    'اختار الفترة صح (من - إلى)': 'Choose a valid period (From - To)',
  });
  P.push([/^من إجمالي (.+)$/, 'of $1 total']);
  P.push([/^(\d{2}\/\d{2}\/\d{4}) · (.+)$/, (m, a, w) => `${a} · ${({ 'الأحد': 'Sunday', 'الاثنين': 'Monday', 'الثلاثاء': 'Tuesday', 'الأربعاء': 'Wednesday', 'الخميس': 'Thursday', 'الجمعة': 'Friday', 'السبت': 'Saturday' })[w] || w}`]);
  P.push([/^· ([\d,]+) عداد · ([\d,]+) شحنة$/, (m, a, b) => `· ${a} meters · ${b} charges`], [/^مفيش شحنات للمبنى (.+) في آخر سحب$/, (m, a) => `No charges for building ${a} in the latest pull`]);
  Object.assign(D, { 'المكان:': 'Location:', 'المشكلة والحالة:': 'Problem and status:', 'مفيش مشكلة متسجلة': 'No problem recorded', 'مفيش تعديلات متسجلة': 'No changes recorded', 'أسباب المشكلة (لم يُحل)': 'Problem reasons (not solved)', 'أسباب الحل (تم الحل)': 'Solved reasons (solved)', 'حالة العداد المسجلة': 'Recorded meter status', 'مفيش حالة متسجلة للعداد ده.': 'No status recorded for this meter.', 'مفيش سجل للعداد ده.': 'No history for this meter.', 'بحث برقم العداد': 'Search by meter number', 'العداد ده مش في آخر سحب للمشروع': 'This meter is not in the latest pull of the project' });
  P.push([/^عدد الشحنات: (\d+) · حالة العداد: (.+)$/, (m, a, b) => `Charges: ${a} · Meter status: ${({ 'تم الحل': 'Solved', 'لم يُحل': 'Not solved', 'جاري العمل': 'In progress' })[b] || b}`]);
  Object.assign(D, { 'حالة العداد': 'Meter status', 'اتسجل. اختر سبب العداد واحفظه': 'Saved. Choose the meter reason and save it' });
  /* ---- polish pass: English gaps ---- */
  Object.assign(D, {
    'عن': 'vs', 'الصورة مش مقروءة': 'The image could not be read', 'الصورة كبيرة قوي': 'The image is too large',
    '(توقيت القاهرة) ·': '(Cairo time) ·', 'شحنة ·': 'charges ·', 'عداد': 'meters', 'جديدة': 'new', 'اختفت': 'disappeared',
    'لسه مفيش سحب مسجّل': 'No pulls recorded yet', 'مرفوض': 'Rejected', 'وقت السحب': 'Pull time', 'وقت السحب (القاهرة)': 'Pull time (Cairo)',
    'اسم السبب': 'Reason name', 'تخفي السبب ده من القايمة؟ العدادات اللي عليه بتفضل زي ما هي.': 'Hide this reason from the list? Meters that already use it stay unchanged.',
    'أسباب لم يُحل': 'Not-solved reasons', 'أسباب تم الحل': 'Solved reasons', 'ابحث برقم العداد': 'Search by meter number',
    'اتنقل لـ': 'Moved to', 'ترجّع العداد للشغل؟': 'Move this meter back to work?', 'اتحلت قبل كده ومقفولة': 'Already solved and locked',
    'العداد ده رجعله شحنة جديدة: جرّب عليها تاني. الشحنات القديمة (🔒) مقفولة.': 'This meter has a new charge: try it again. Older charges (🔒) are locked.',
    'ابحث برقم العداد، اختار حالته ونوع المشكلة واضغط حفظ. العداد بيروح تم الحل أو لم يُحل.': 'Search by meter number, choose its status and problem type, then click Save. The meter moves to Solved or Not solved.',
    'نزّلها الأول من الزرار "تنزيل" قبل ما تتمسح.': 'Download them first with the "Download" button before they are deleted.',
    'ابحث برقم العداد عشان يظهر': 'Search by meter number to display it', 'صف': 'rows', 'يوم': 'day', 'دقيقة': 'minutes', 'ساعة': 'hours',
    'لسه مفيش زيارات متسجلة. البيانات بتتضاف من الـ API (ingest-visits) أو من ملف الفنيين.': 'No visits recorded yet. Data is added through the API (ingest-visits) or from the technicians file.',
    'آخر طلب سحب اتنفذ': 'Last pull request completed', 'آخر طلب سحب انتهى من غير ما الـpuller يرد': 'Last pull request expired without a response from the puller',
    'اتبعت طلب السحب': 'Pull request sent', 'مفيش سحوبات.': 'No pulls.', 'اسحب دلوقتي': 'Pull now',
    'المفتاح بيظهر مرة واحدة بس. انسخه وخزّنه في الـ vault، ماتبعتوش في شات:': 'The key is shown only once. Copy it and store it in the vault. Do not send it in chat:',
    'ده هيلغي المفتاح القديم. تكمل؟': 'This will revoke the old key. Continue?',
    'عداد اتحل': 'meters solved', 'مشروع كهرباء': 'Electricity project', 'مشروع مياه': 'Water project', 'ملاحظة': 'Note', 'رجعت': 'Reopened', 'اتحلت (UTC)': 'Solved at (UTC)',
    'حسب السبب': 'By reason', 'لم يُحل ·': 'Not solved ·', 'لم يُحل': 'Not solved', 'رد الشحن': 'Meter Recharged',
    'عدادات المفروض نشتغل عليها (لم تُحل)': 'Meters to work on (not solved)', 'شحنات العدادات اللي نشتغل عليها': 'Charges of meters in progress',
    'اتحلت': 'Solved', 'لسه': 'Not yet', 'اتحلت؟': 'Solved?', 'لسه ما اتحلتش': 'Not solved yet', 'عدادات نزل لها فني': 'Meters visited by a technician',
    'مفيش تعديلات لسه.': 'No changes yet.', 'لسه مفيش.': 'None yet.', 'مفيش عدادات اتحلت لسه.': 'No solved meters yet.', 'مفيش تقارير لسه.': 'No reports yet.',
    'مفيش عدادات بمشاكل متسجلة. بتتسجل من صفحة المشروع.': 'No meters with recorded problems. They are recorded from the project page.',
    'فاضي لحد ما الفني يسجل عدادات اتحلت.': 'Empty until the technician records solved meters.', 'مفيش شحنات في آخر سحب': 'No charges in the latest pull',
    'زيارات الفنيين ·': 'Technician visits ·', 'السجل ·': 'History ·', 'عدادات المشاكل ·': 'Problem meters ·', 'مين / إمتى / قبل / بعد': 'Who / When / Before / After',
    'تعديلات العدادات': 'Meter changes', 'لسه مفيش بيانات للمشروع ده. هتظهر هنا أول ما تتضاف.': 'No data for this project yet. It will appear once added.',
    'مفيش مشاكل متسجلة لسه': 'No problems recorded yet',
    'محاولات كتير، جرب بعد شوية': 'Too many attempts. Please try again shortly.', 'اليوزر أو الباسورد غلط': 'Incorrect username or password.',
    'الصورة لازم تكون JPG/PNG/WebP وأقل من 100 كيلو': 'The image must be JPG, PNG or WebP and under 100 KB.', 'اختار باسورد جديد مختلف': 'Choose a different new password.',
    'لازم تغيّر الباسورد الأول': 'You must change your password first.', 'اختار المشروع ورقم العداد': 'Choose the project and enter the meter number.',
    'اختار الحالة: لم يُحل أو تم الحل': 'Choose a status: Not solved or Solved.', 'اختار الحالة: تم الحل أو لم يُحل': 'Choose a status: Solved or Not solved.',
    'اختار السبب': 'Choose a reason.', 'اختار الشحنة': 'Choose a charge.', 'الشحنة دي مش في آخر سحب للعداد ده': 'This charge is not in the latest pull for this meter.',
    'مشروع غلط': 'Invalid project.', 'رقم الشحنة مطلوب': 'Charge ID is required.', 'الشحنة دي مش في التقرير': 'This charge is not in the report.',
    'الشحنة دي اتحلت قبل كده ومقفولة': 'This charge was already solved and is locked.', 'رقم العداد مطلوب': 'Meter number is required.',
    'اختار حالة الشحنة: تم الحل أو لم يُحل': 'Choose the charge status: Solved or Not solved.', 'العداد ده اتحل قبل كده ومقفول': 'This meter was already solved and is locked.',
    'اكتب "تم الحل بواسطة" جنب كل شحنة': 'Enter "Solved by" for each charge.', 'اختار نوع المشكلة جنب كل شحنة لم يتم حلها': 'Choose a problem type for every unsolved charge.',
    'تفاصيل الشحنات مش موجودة للتاريخ ده': 'Charge details are not available for this date.', 'اختار سبب الحل': 'Choose the solved-by reason.',
    'مفيش تقرير بالتاريخ ده': 'There is no report for this date.', 'اكتب السبب': 'Enter the reason.', 'اكتب اسم السبب بالإنجليزي': 'Enter the reason name in English.',
    'السبب ده موجود': 'This reason already exists.', 'اكتب الاسم الجديد': 'Enter the new name.', 'الاسم ده موجود': 'This name already exists.',
    'الاسم (حرفين على الأقل) وباسورد 8 حروف على الأقل': 'Name (at least 2 characters) and password (at least 8 characters) are required.',
    'الإيميل مش صحيح (أو سيبه فاضي)': 'Invalid email (or leave it empty).', 'الاسم ده مستخدم': 'This name is already in use.', 'الاسم حرفين على الأقل': 'Name must be at least 2 characters.',
    'لغة غلط': 'Invalid language.', 'مينفعش تشيل الأدمن من نفسك': 'You cannot remove your own admin role.', 'مينفعش تمسح نفسك': 'You cannot delete yourself.',
    'اكتب رقم المبنى': 'Enter the building number.', 'اكتب رقم العداد': 'Enter the meter number.', 'مفيش تعديل يدوي للعداد ده': 'No manual change for this meter.',
    'العداد ده مش في تقرير النهارده': "This meter is not in today's report.", 'فني ميداني': 'Field technician', 'مفيش بيانات': 'No data', 'بيدوّر...': 'Searching…', 'جاري الدخول…': 'Signing in…',
    '(محدد يدويًا)': '(set manually)', 'عليها': '', 'شحنات اختفت من السحب (اتحلت)': 'Charges that disappeared from the pull (solved)', 'لم يتم الحل (محدد يدويًا)': 'Not solved (set manually)', 'لم يتم الحل': 'Not solved', 'تم الانتهاء': 'Done',
    'اتحفظت اللغة': 'Language saved', 'اتحفظت صورتك': 'Your photo was saved', 'بيتحمّل الملف': 'Downloading the file…',
  });
  const wd = (n) => (n === '1' ? '' : 's');
  P.push(
    [/^عرض (\S+) كمان \(باقي (\S+)\)$/, 'Show $1 more ($2 remaining)'],
    [/^\(توقيت القاهرة\) · (\S+) شحنة · (\S+) عداد$/, (m, a, c) => `(Cairo time) · ${a} charge${a === '1' ? '' : 's'} · ${c} meter${c === '1' ? '' : 's'}`], [/^· \+(\S+) جديدة$/, '· +$1 new'], [/^· -(\S+) اختفت$/, '· -$1 disappeared'],
    [/^النهارده · (.+)$/, 'Today · $1'], [/^(عدادات المشاكل|زيارات الفنيين|السجل) · (.+)$/, (m, a, c) => ({ 'عدادات المشاكل': 'Problem meters', 'زيارات الفنيين': 'Technician visits', 'السجل': 'History' })[a] + ' · ' + c],
    [/^(تم الحل|لم يُحل|جاري العمل) · (.+)$/, (m, a, c) => ({ 'تم الحل': 'Solved', 'لم يُحل': 'Not solved', 'جاري العمل': 'In progress' })[a] + ' · ' + c],
    [/^(\S+) شحنة$/, (m, a) => `${a} charge${wd(a)}`], [/^(\S+) عداد$/, (m, a) => `${a} meter${wd(a)}`],
    [/^(\S+) يوم · عدد الشحنات$/, '$1 days · charge count'],
    [/^(\S+) عداد · (\S+) شحنة$/, (m, a, b) => `${a} meter${wd(a)} · ${b} charge${wd(b)}`],
    [/^(\S+) عداد · (\S+) شحنة \(من غير حالة مسجلة\)$/, '$1 meters · $2 charges (no status recorded)'],
    [/^اتحفظت\. العداد لسه في جاري العمل \((\S+) من (\S+) اتحلت\)$/, 'Saved. The meter is still in progress ($1 of $2 solved).'],
    [/^(\S+) شحنة · تم الحل$/, '$1 charges · Solved'], [/^(\S+) شحنة · دلوقتي في (.+)$/, '$1 charges · now in $2'],
    [/^آخر (\d+) يوم، وبعدها بتتمسح تلقائي$/, 'Last $1 days, then deleted automatically'],
    [/^تنبيه: (\d+) (تقارير|تقرير) \(من (\S+) إلى (\S+)\) هتتمسح (.+)\.$/, (m, n, w, a, b, c) => `Warning: ${n} report${n === '1' ? '' : 's'} (from ${a} to ${b}) will be deleted ${c === 'النهاردة' ? 'today' : c.replace(/^يوم /, 'on ')}.`],
    [/^باقي (\d+) يوم$/, '$1 days left'], [/^(\d+) يوم$/, '$1 days'], [/^(\S+) صف$/, '$1 rows'], [/^(.+): (\S+) صف$/, '$1: $2 rows'],
    [/^من (\d+) دقيقة$/, '$1 min ago'], [/^من (\d+) ساعة$/, '$1 h ago'], [/^من (\d+) يوم$/, '$1 d ago'],
    [/^مرفوض: (.+)$/, 'Rejected: $1'], [/^آخر طلب سحب فشل(.*)$/, 'Last pull request failed$1'],
    [/^طلب السحب اتبعت \((\S+) UTC\) وبانتظار الـpuller\.\.\.$/, 'Pull request sent ($1 UTC), waiting for the puller…'],
    [/^ردود الشحن: (\d+) · أحداث: (\d+)$/, 'Meter Recharged records: $1 · events: $2'], [/^(.+) · اختفى$/, '$1 · disappeared'],
    [/^كل تعديل \(مين\/إمتى\/قبل\/بعد\) وكل ردود الشحن بتتخزن هنا\. حجم القاعدة: (.+)$/, 'Every change (who / when / before / after) and every Meter Recharged record is stored here. Database size: $1'],
    [/^الجدول فيه (\S+) شحنة من (\S+)، باقي التفاصيل لسه مش متاحة\.$/, 'The table lists $1 of $2 charges. The remaining details are not available yet.'],
    [/^ملحوظة: الشارت فيه (\S+) شحنة والجدول فيه (\S+)، الفرق شحنات على عدادات اتنقلت لـ "تم الانتهاء"\.$/, 'Note: the chart shows $1 charges and the table shows $2. The difference is charges on meters moved to "Done".'],
    [/^تمسح (.+)؟$/, 'Delete $1?'], [/^مفيش بيانات للعداد (.+) في المشروع ده$/, 'No data for meter $1 in this project'],
    [/^مفيش شحنات للمبنى (.+) في آخر سحب$/, 'No charges for building $1 in the latest pull'],
    [/^العداد ده مش موجود في تقرير (.+)$/, 'This meter is not in the report of $1'], [/^(\S+) عداد لسه لم يُحل$/, '$1 meters not solved yet'],
    [/^(\S+) عداد اتحل$/, '$1 meters solved'], [/^آخر بيانات: (.+)$/, 'Latest data: $1'], [/^مفيش عدادات (.+)\.$/, 'No $1 meters.'],
  );
  P.unshift([/^\(توقيت القاهرة\) · (\S+) شحنة · (\S+) عداد$/, (m, a2, c2) => `(Cairo time) · ${a2} charge${a2 === '1' ? '' : 's'} · ${c2} meter${c2 === '1' ? '' : 's'}`], [/^\(توقيت القاهرة\)$/, '(Cairo time)']);
  /* ---- polish pass: formal Arabic (applied in Arabic mode) ---- */
  const AX = {
    'مفيش بيانات': 'لا توجد بيانات', 'الصورة مش مقروءة': 'تعذّرت قراءة الصورة', 'الصورة كبيرة قوي': 'حجم الصورة كبير جدًا', 'اتحفظت صورتك': 'تم حفظ صورتك',
    'بيتحمّل الملف': 'جارٍ تنزيل الملف…', 'تفاصيل اليوم ده لسه مش متاحة.': 'تفاصيل هذا اليوم غير متاحة بعد.', 'مفيش نتايج': 'لا توجد نتائج',
    'لسه مفيش سحب مسجّل': 'لا توجد عمليات سحب مسجلة بعد', 'النهارده ·': 'اليوم ·', 'النهارده': 'اليوم', 'اختار اليوم': 'اختر اليوم',
    'لسه مفيش شحنات مكتملة متسجلة.': 'لا توجد شحنات مكتملة مسجلة بعد.', 'مفيش مشاكل متسجلة لسه': 'لا توجد مشكلات مسجلة بعد',
    'اتجاه أكتر ٣ مشاكل عبر الأيام': 'اتجاه أكثر ٣ مشكلات عبر الأيام', 'الخط بيظهر لما يبقى فيه يومين أو أكتر.': 'يظهر الخط عند توفر يومين أو أكثر.',
    'جاري الدخول…': 'جارٍ تسجيل الدخول…', 'الباسورد': 'كلمة المرور', 'الباسورد الجديد (8 حروف على الأقل)': 'كلمة المرور الجديدة (8 أحرف على الأقل)',
    'اكتبه تاني للتأكيد': 'أعد كتابتها للتأكيد', 'الباسورد 8 حروف على الأقل': 'يجب ألا تقل كلمة المرور عن 8 أحرف', 'الباسوردين مش زي بعض': 'كلمتا المرور غير متطابقتين',
    'اختار باسورد جديد': 'اختر كلمة مرور جديدة', 'ده أول دخول، لازم تغيّر الباسورد المؤقت قبل ما تكمل': 'هذا أول تسجيل دخول. يجب تغيير كلمة المرور المؤقتة قبل المتابعة',
    'المستخدمين': 'المستخدمون', 'تخفي السبب ده من القايمة؟ العدادات اللي عليه بتفضل زي ما هي.': 'هل تريد إخفاء هذا السبب من القائمة؟ تبقى العدادات المرتبطة به كما هي.',
    'مفيش عدادات Failed.': 'لا توجد عدادات بحالة Failed.', 'بيدوّر...': 'جارٍ البحث…', 'اتنقل لـ تم الحل': 'تم النقل إلى «تم الحل»', 'اتنقل لـ لم يُحل': 'تم النقل إلى «لم يُحل»',
    'اتنقل لـ': 'تم النقل إلى', '✓ المشكلة اتحلت وتفاصيلها محفوظة.': '✓ تم حل المشكلة وحُفظت تفاصيلها.', 'اتراجع': 'تم التراجع', 'اختار الحالة': 'اختر الحالة',
    'اتحلت قبل كده ومقفولة': 'سبق حلها وهي مقفلة', 'اختار حالة الشحنة الأول': 'اختر حالة الشحنة أولًا', '✓ اتحفظ': '✓ تم الحفظ', 'اتحفظ': 'تم الحفظ',
    'العداد ده رجعله شحنة جديدة: جرّب عليها تاني. الشحنات القديمة (🔒) مقفولة.': 'عادت لهذا العداد شحنة جديدة، يمكنك تجربتها مرة أخرى. الشحنات القديمة (🔒) مقفلة.',
    'العدادات اللي جاري العمل عليها': 'العدادات الجاري العمل عليها', 'ترجّع العداد للشغل؟': 'هل تريد إعادة العداد إلى قيد العمل؟',
    'ابحث برقم العداد، اختار حالته ونوع المشكلة واضغط حفظ. العداد بيروح تم الحل أو لم يُحل.': 'ابحث برقم العداد، ثم اختر حالته ونوع المشكلة واضغط «حفظ». ينتقل العداد إلى «تم الحل» أو «لم يُحل».',
    'اللي اتحدد يدويًا': 'ما تم تحديده يدويًا', 'نزّلها الأول من الزرار "تنزيل" قبل ما تتمسح.': 'نزّلها أولًا بزر «تنزيل» قبل حذفها.', 'يتمسح بعد': 'تُحذف بعد',
    'مفيش تقارير لسه.': 'لا توجد تقارير بعد.', 'الشريحة مش مطابقة للسيستم': 'الشريحة غير مطابقة للنظام', 'اختار نوع المشكلة': 'اختر نوع المشكلة',
    'ابحث برقم العداد عشان يظهر': 'ابحث برقم العداد لعرضه', 'تفاصيل الشحنات لسه ما اترفعتش لليوم ده، فمفيش قايمة عدادات.': 'لم تُرفع تفاصيل الشحنات لهذا اليوم بعد، لذلك لا توجد قائمة عدادات.',
    'تراكمي (مش يومي): كل عداد نزل له فني، مشكلته، شحناته، وهل اتحلت': 'تراكمي (غير يومي): كل عداد زاره فني، ومشكلته، وشحناته، وهل تم حلها',
    'لسه مفيش زيارات متسجلة. البيانات بتتضاف من الـ API (ingest-visits) أو من ملف الفنيين.': 'لا توجد زيارات مسجلة بعد. تُضاف البيانات عبر واجهة البرمجة (ingest-visits) أو من ملف الفنيين.',
    'اتحلت': 'تم حلها', 'لسه': 'لم تُحل بعد', 'اتحلت؟': 'هل تم حلها؟', 'لسه ما اتحلتش': 'لم تُحل بعد', 'عدادات نزل لها فني': 'عدادات زارها فني',
    'آخر طلب سحب اتنفذ': 'تم تنفيذ آخر طلب سحب', 'آخر طلب سحب انتهى من غير ما الـpuller يرد': 'انتهت مهلة آخر طلب سحب دون رد من أداة السحب', 'اتبعت طلب السحب': 'تم إرسال طلب السحب',
    'اسحب دلوقتي': 'اسحب الآن', 'مفيش سحوبات.': 'لا توجد عمليات سحب.', 'ده هيلغي المفتاح القديم. تكمل؟': 'سيؤدي هذا إلى إلغاء المفتاح القديم. هل تريد المتابعة؟',
    'المفتاح بيظهر مرة واحدة بس. انسخه وخزّنه في الـ vault، ماتبعتوش في شات:': 'يظهر المفتاح مرة واحدة فقط. انسخه واحفظه في خزنة آمنة، ولا ترسله في المحادثة:',
    'الاسم (بيدخل بيه)': 'الاسم (يُستخدم لتسجيل الدخول)', 'اتحفظت اللغة': 'تم حفظ اللغة', 'اتغير': 'تم التغيير', 'تغيير الباسورد': 'تغيير كلمة المرور',
    'باسورد جديد (8 حروف على الأقل)': 'كلمة مرور جديدة (8 أحرف على الأقل)', 'مفيش مفتاح لسه.': 'لا يوجد مفتاح بعد.', 'مفيش تعديلات مسجلة': 'لا توجد تعديلات مسجلة',
    'مفيش تعديلات متسجلة': 'لا توجد تعديلات مسجلة', 'مفيش تعديلات لسه.': 'لا توجد تعديلات بعد.',
    'لسه مفيش بيانات للمشروع ده. هتظهر هنا أول ما الـpuller يسحب.': 'لا توجد بيانات لهذا المشروع بعد. ستظهر هنا فور أول عملية سحب.',
    'فاضي.': 'لا توجد بيانات.', 'فاضي لحد ما الفني يسجل عدادات اتحلت.': 'فارغ إلى أن يسجل الفني عدادات تم حلها.', 'العدادات اللي اتحلت': 'العدادات التي تم حلها',
    'شحنات العدادات اللي نشتغل عليها': 'شحنات العدادات قيد العمل', 'لسه مفيش بيانات للمشروع ده. هتظهر هنا أول ما تتضاف.': 'لا توجد بيانات لهذا المشروع بعد. ستظهر هنا فور إضافتها.',
    'العدادات اللي بها مشاكل حسب المشروع': 'العدادات ذات المشكلات حسب المشروع', 'مفيش حالة متسجلة للعداد ده.': 'لا توجد حالة مسجلة لهذا العداد.',
    'السجل (مين / إمتى / قبل / بعد)': 'السجل (من / متى / قبل / بعد)', 'مين': 'من', 'مفيش سجل للعداد ده.': 'لا يوجد سجل لهذا العداد.',
    'العداد ده مش في آخر سحب للمشروع': 'هذا العداد غير موجود في آخر سحب للمشروع', 'اتسجل': 'تم التسجيل', 'اتسجل. اختر سبب العداد واحفظه': 'تم التسجيل. اختر سبب العداد ثم احفظه',
    'مفيش مشكلة متسجلة': 'لا توجد مشكلة مسجلة', 'مفيش شحنات في آخر سحب': 'لا توجد شحنات في آخر سحب', 'اتحلت (UTC)': 'وقت الحل (UTC)',
    'مفيش عدادات بمشاكل متسجلة. بتتسجل من صفحة المشروع.': 'لا توجد عدادات بمشكلات مسجلة. تُسجَّل من صفحة المشروع.', 'مفيش عدادات اتحلت لسه.': 'لا توجد عدادات تم حلها بعد.',
    'مين / إمتى / قبل / بعد': 'من / متى / قبل / بعد', 'لسه مفيش.': 'لا يوجد بعد.', 'نسبة المشاكل يوم بيوم': 'نسبة المشكلات يومًا بيوم', 'مش موجود': 'غير موجود',
    'العداد ده مش في تقرير النهارده': 'هذا العداد غير موجود في تقرير اليوم', 'مفيش تعديل يدوي للعداد ده': 'لا يوجد تعديل يدوي لهذا العداد',
    'محاولات كتير، جرب بعد شوية': 'محاولات كثيرة، حاول مرة أخرى بعد قليل', 'اليوزر أو الباسورد غلط': 'اسم المستخدم أو كلمة المرور غير صحيحة',
    'اختار باسورد جديد مختلف': 'اختر كلمة مرور جديدة مختلفة', 'لازم تغيّر الباسورد الأول': 'يجب تغيير كلمة المرور أولًا', 'اكتب رقم المبنى': 'أدخل رقم المبنى', 'اكتب رقم العداد': 'أدخل رقم العداد',
    'مفيش بيانات للمشروع ده': 'لا توجد بيانات لهذا المشروع', 'اختار المشروع ورقم العداد': 'اختر المشروع وأدخل رقم العداد', 'اختار الحالة: لم يُحل أو تم الحل': 'اختر الحالة: لم يُحل أو تم الحل',
    'اختار السبب': 'اختر السبب', 'اختار الشحنة': 'اختر الشحنة', 'الشحنة دي مش في آخر سحب للعداد ده': 'هذه الشحنة غير موجودة في آخر سحب لهذا العداد',
    'اختار حالة الشحنة: تم الحل أو لم يُحل': 'اختر حالة الشحنة: تم الحل أو لم يُحل', 'الشحنة دي مش في التقرير': 'هذه الشحنة غير موجودة في التقرير',
    'الشحنة دي اتحلت قبل كده ومقفولة': 'سبق حل هذه الشحنة وهي مقفلة', 'اختار الحالة: تم الحل أو لم يُحل': 'اختر الحالة: تم الحل أو لم يُحل', 'العداد ده اتحل قبل كده ومقفول': 'سبق حل هذا العداد وهو مقفل',
    'اكتب "تم الحل بواسطة" جنب كل شحنة': 'أدخل «تم الحل بواسطة» بجانب كل شحنة', 'اختار نوع المشكلة جنب كل شحنة لم يتم حلها': 'اختر نوع المشكلة بجانب كل شحنة لم يتم حلها',
    'تفاصيل الشحنات مش موجودة للتاريخ ده': 'تفاصيل الشحنات غير متوفرة لهذا التاريخ', 'لسه جاري العمل': 'لا يزال قيد العمل', 'اختار سبب الحل': 'اختر سبب الحل',
    'مفيش تقرير بالتاريخ ده': 'لا يوجد تقرير بهذا التاريخ', 'اكتب السبب': 'أدخل السبب', 'اكتب اسم السبب بالإنجليزي': 'أدخل اسم السبب بالإنجليزية', 'السبب ده موجود': 'هذا السبب موجود مسبقًا',
    'اكتب الاسم الجديد': 'أدخل الاسم الجديد', 'الاسم ده موجود': 'هذا الاسم موجود مسبقًا', 'الاسم (حرفين على الأقل) وباسورد 8 حروف على الأقل': 'الاسم (حرفان على الأقل) وكلمة مرور (8 أحرف على الأقل)',
    'الإيميل مش صحيح (أو سيبه فاضي)': 'البريد الإلكتروني غير صحيح (أو اتركه فارغًا)', 'الاسم ده مستخدم': 'هذا الاسم مستخدم', 'الاسم حرفين على الأقل': 'يجب أن يتكون الاسم من حرفين على الأقل',
    'مينفعش تشيل الأدمن من نفسك': 'لا يمكنك إزالة صلاحية المدير من نفسك', 'مينفعش تمسح نفسك': 'لا يمكنك حذف حسابك الحالي', 'الإيميل': 'البريد الإلكتروني',
    'ابحث برقم العداد': 'ابحث برقم العداد', 'دوّر على عداد أو مبنى': 'البحث عن عداد أو مبنى', 'عن': 'مقارنة بـ', 'شيل الصورة': 'إزالة الصورة', 'اشتغلنا على كام كل يوم': 'عدد العدادات المعالَجة يوميًا', 'أكتر العمارات': 'أكثر المباني', 'عدادات المفروض نشتغل عليها (لم تُحل)': 'العدادات المطلوب العمل عليها (لم تُحل)', 'شحنات اختفت من السحب (اتحلت)': 'شحنات اختفت من السحب (تم حلها)', 'رد الشحن': 'حالة شحن العداد', 'ردود الشحن': 'سجلات شحن العداد',
  };
  /* ---- Legacy Modem section (2026-12-06): formal Arabic ---- */
  Object.assign(AX, {
    'لسه مفيش نسخة مرفوعة': 'لم تُرفع نسخة بعد',
    'لسه مفيش نسخة مرفوعة. أول ما البايبلاين يرفع الملفات هتظهر هنا.': 'لم تُرفع نسخة بعد. ستظهر هنا فور رفع الملفات.',
    'مش مرفوع': 'غير مرفوع', 'ملف المودمات الكامل': 'ملف المودمات الكامل',
    'تنزيل الوركبوك (Excel)': 'تنزيل ملف العمل (Excel)',
    'البناء اليومي ٥:٤٥ مساءً (توقيت القاهرة)': 'البناء اليومي الساعة ٥:٤٥ مساءً (توقيت القاهرة)',
    'اطلب بناء جديد': 'اطلب بناءً جديدًا', 'بتبعت…': 'جارٍ الإرسال…',
    'اتبعت طلب البناء': 'تم إرسال طلب البناء', 'فيه طلب بناء في الانتظار بالفعل': 'يوجد طلب بناء قيد الانتظار بالفعل',
    'طلب بناء في الانتظار': 'طلب بناء قيد الانتظار', 'آخر طلب بناء اتنفذ': 'تم تنفيذ آخر طلب بناء',
    'آخر طلب بناء فشل': 'فشل آخر طلب بناء', 'آخر طلب بناء انتهت مهلته': 'انتهت مهلة آخر طلب بناء',
    'طلب البناء للأدمن بس': 'طلب البناء للمدير فقط',
    'آخر بناء بقاله أكتر من ٣٦ ساعة. اطلب بناء جديد لو محتاج النسخة الأخيرة.': 'مرّ على آخر بناء أكثر من ٣٦ ساعة. اطلب بناءً جديدًا إذا كنت تحتاج النسخة الأخيرة.',
    'اليوم ده مش مرفوع. اختار يوم تاني من القائمة.': 'هذا اليوم غير مرفوع. اختر يومًا آخر من القائمة.',
    'الفترة': 'الفترة', 'من': 'من', 'إلى': 'إلى', 'مسح الفترة': 'مسح الفترة',
    'ملف الفترة الكامل': 'ملف الفترة الكامل', 'تنزيل ملف الفترة (Excel)': 'تنزيل ملف الفترة (Excel)',
    'فترة: ': 'الفترة: ', 'من نسخة ': 'من نسخة ', 'كامل': 'كامل',
    'الفترة غلط: "من" لازم تبقى قبل "إلى".': 'الفترة غير صحيحة: يجب أن يكون «من» قبل «إلى».',
    'Modified و New مفلترين على الفترة، و Meter Details و Customer Publish كاملين كمرجع.': 'Modified و New مفلتران على الفترة، و Meter Details و Customer Publish كاملان كمرجع.',
    'اختار الفترة صح (من - إلى)': 'اختر فترة صحيحة (من - إلى)',
  });
  const AP = [
    [/^اتحفظت\. العداد لسه في جاري العمل \((\S+) من (\S+) اتحلت\)$/, 'تم الحفظ. لا يزال العداد قيد العمل (تم حل $1 من $2)'],
    [/^(\S+) شحنة · دلوقتي في (.+)$/, '$1 شحنة · الحالة الحالية: $2'],
    [/^آخر (\d+) يوم، وبعدها بتتمسح تلقائي$/, 'آخر $1 يومًا، وبعدها تُحذف تلقائيًا'],
    [/^تنبيه: (\d+) (تقارير|تقرير) \(من (\S+) إلى (\S+)\) هتتمسح (.+)\.$/, (m, n, w, a, b, c) => `تنبيه: ${n} ${w} (من ${a} إلى ${b}) ستُحذف ${c === 'النهاردة' ? 'اليوم' : c}.`],
    [/^طلب السحب اتبعت \((\S+) UTC\) وبانتظار الـpuller\.\.\.$/, 'تم إرسال طلب السحب ($1 UTC) وبانتظار أداة السحب…'],
    [/^آخر طلب سحب فشل(.*)$/, 'فشل آخر طلب سحب$1'],
    [/^ردود الشحن: (\d+) · أحداث: (\d+)$/, 'سجلات شحن العداد: $1 · الأحداث: $2'],
    [/^كل تعديل \(مين\/إمتى\/قبل\/بعد\) وكل ردود الشحن بتتخزن هنا\. حجم القاعدة: (.+)$/, 'يُخزَّن هنا كل تعديل (من / متى / قبل / بعد) وكل سجلات شحن العداد. حجم قاعدة البيانات: $1'],
    [/^الجدول فيه (\S+) شحنة من (\S+)، باقي التفاصيل لسه مش متاحة\.$/, 'يعرض الجدول $1 شحنة من $2. باقي التفاصيل غير متاح بعد.'],
    [/^ملحوظة: الشارت فيه (\S+) شحنة والجدول فيه (\S+)، الفرق شحنات على عدادات اتنقلت لـ "تم الانتهاء"\.$/, 'ملاحظة: يعرض الرسم $1 شحنة ويعرض الجدول $2. الفرق شحنات تخص عدادات انتقلت إلى «تم الانتهاء».'],
    [/^عرض (\S+) كمان \(باقي (\S+)\)$/, 'عرض $1 إضافية (المتبقي $2)'], [/^تمسح (.+)؟$/, 'هل تريد حذف $1؟'],
    [/^مفيش بيانات للعداد (.+) في المشروع ده$/, 'لا توجد بيانات للعداد $1 في هذا المشروع'], [/^مفيش شحنات للمبنى (.+) في آخر سحب$/, 'لا توجد شحنات للمبنى $1 في آخر سحب'],
    [/^العداد ده مش موجود في تقرير (.+)$/, 'هذا العداد غير موجود في تقرير $1'], [/^(\S+) عداد لسه لم يُحل$/, '$1 عداد لم يُحل بعد'], [/^(\S+) عداد اتحل$/, '$1 عداد تم حله'],
    [/^من (\d+) دقيقة$/, 'منذ $1 دقيقة'], [/^من (\d+) ساعة$/, 'منذ $1 ساعة'], [/^من (\d+) يوم$/, 'منذ $1 يوم'], [/^مفيش عدادات (.+)\.$/, 'لا توجد عدادات $1.'],
  ];
  const AW = [[/الباسورد/g, 'كلمة المرور'], [/الإيميل/g, 'البريد الإلكتروني'], [/النهارده/g, 'اليوم'], [/مفيش/g, 'لا يوجد']];
  const trAr0 = (s) => { const k = s.trim(); if (!AR.test(k)) return null; let v = AX[k]; if (v == null) for (const [re, f] of AP) { if (re.test(k)) { v = k.replace(re, f); break; } } if (v == null) { let w = k; for (const [re, f] of AW) w = w.replace(re, f); if (w !== k) v = w; } return v == null ? null : s.replace(k, v); };
  for (const k of Object.keys(D)) { const t = k.trim(); if (t !== k && !(t in D)) D[t] = D[k].trim(); }
  const AR = /[\u0600-\u06FF]/; const tr0 = (s) => { const k = s.trim(); if (!AR.test(k)) return null; let v = D[k]; if (v == null) for (const [re, f] of P) { if (re.test(k)) { v = k.replace(re, f); break; } } return v == null ? null : s.replace(k, v); };
  Object.assign(AX, { 'عداد حالة العدادات': 'إحصاء حالة العدادات', 'مشكلة مودم': 'مشكلة في المودم', 'مشكلة توصيلات': 'مشكلة في التوصيلات', 'الشريحة مش مطابقة للسيستم': 'الشريحة غير مطابقة للنظام' }); // display-only formal Arabic for the stored water reasons
  // "meter" -> "meter serial" everywhere (user request 42640711). English: Meter(s) -> Meter Serial(s). Arabic: العداد/العدادات -> رقم العداد/أرقام العدادات. Display only; stored data and CSV schema are untouched. Idempotent.
  const mE = (t) => t.replace(/\b([Mm])eter (numbers?)\b/g, '$1eter serial $2').replace(/\b([Mm])eter(s?)\b(?!\s+(?:serial|screen|cable|in the unit))/g, (m, c, pl, off, str) => (!pl && /\b[Nn]o $/.test(str.slice(0, off))) ? m : (c === 'M' ? 'Meter Serial' : 'meter serial') + (pl ? 's' : '')).replace(/،/g, ',');
  const AB = '(?<![\\u0600-\\u06FF])'; const NA = '(?![\\u0600-\\u06FF])';
  const AMR = [[/للعدادات/g, 'لأرقام العدادات'], [/للعداد/g, 'لرقم العداد'], [/(?<!رقم |أرقام )العدادات/g, 'أرقام العدادات'], [/(?<!رقم |أرقام )العداد(?!ات)/g, 'رقم العداد'], [new RegExp('(?<!رقم |أرقام )' + AB + 'عدادات' + NA, 'g'), 'أرقام عدادات'], [new RegExp('(?<!رقم |أرقام )' + AB + 'عداد' + NA, 'g'), 'رقم عداد']];
  const KEEP = ['شاشة العداد', 'سلك العداد', 'لا يوجد عداد', 'عداد في الوحدة']; // stored water reasons that mean the physical meter, not its serial
  const mA = (t) => { let w = t; const hold = []; for (const k of KEEP) w = w.split(k).join('\uE000' + (hold.push(k) - 1) + '\uE001'); for (const [re, f] of AMR) w = w.replace(re, f); return w.replace(/\uE000(\d+)\uE001/g, (m, i) => hold[+i]); };
  const trAr = (s) => { const r = trAr0(s); if (r == null) return AR.test(s) ? mA(s) : null; return mA(r); };
  const tr = (s) => { const r = tr0(s); if (r != null) return mE(r); return /،/.test(s) && !/[\u0621-\u064A\u066E-\u06D3]/.test(s) ? s.replace(/،/g, ',') : null; };
  const ATTR = ['placeholder', 'title', 'aria-label'];
  function pass(root) {
    const T = lang() === 'en' ? tr : trAr; const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); const nodes = []; for (let n = w.nextNode(); n; n = w.nextNode()) nodes.push(n);
    for (const n of nodes) { const v = AR.test(n.nodeValue) && T(n.nodeValue); if (v && v !== n.nodeValue) n.nodeValue = v; }
    if (lang() === 'en') for (const n of nodes) { const t = n.nodeValue; if (t && /(^|[^\d,.])1 (charges|meters|meter serials)\b/.test(t)) n.nodeValue = t.replace(/(^|[^\d,.])1 (charge|meter serial|meter)s\b/g, '$11 $2'); }
    for (const el of (root.querySelectorAll ? root.querySelectorAll('[placeholder],[title],[aria-label]') : [])) for (const a of ATTR) { const cur = el.getAttribute(a); if (cur && AR.test(cur)) { const v = (lang() === 'en' ? tr : trAr)(cur); if (v && v !== cur) el.setAttribute(a, v); } }
  }
  const lang = () => { try { return localStorage.getItem('xl-lang') === 'ar' ? 'ar' : 'en'; } catch { return 'en'; } };
  function apply() { const l = lang(); document.documentElement.lang = l; document.documentElement.dir = l === 'en' ? 'ltr' : 'rtl'; }
  let q = false; const obs = new MutationObserver(() => { if (q) return; q = true; requestAnimationFrame(() => { q = false; pass(document.body); }); });
  apply(); document.addEventListener('DOMContentLoaded', () => { pass(document.body); obs.observe(document.body, { childList: true, subtree: true, characterData: true }); });
  window.xlLang = { get: lang, set(l) { try { localStorage.setItem('xl-lang', l); } catch {} apply(); }, addDict(o) { Object.assign(D, o); }, tr: (s) => (lang() === 'en' ? (tr(s) || s) : (trAr(s) || s)) };
})();
