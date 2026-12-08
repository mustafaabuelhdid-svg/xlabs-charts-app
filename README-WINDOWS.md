# حزمة مشروع xLabs: الكود + ربط البروكر والسيرفر

الحزمة دي هي نسخة مصطفى المعدّلة (فيها survey وnightly وfleet-state وlegacy-pipeline) بعد إصلاحين
اتعملوا عليها في 2026-12-08: قراءة قايمة العدادات الفاضية، وأولويات الجدول وسقوف الرنات.
ومعاها إعدادات الربط بالبروكر والسيرفر وملفات تشغيل لويندوز وملف الأسطول الشغال الحقيقي.
مفيش جواها أي باسورد ولا مفتاح: القيم كلها متغيرات بيئة وليها مثال في `env.example.bat`.

## اللي جوه الحزمة

| المسار | إيه ده |
|---|---|
| `server.js` | السيرفر (Node، من غير أي npm dependencies) وفيه كل endpoints التشغيل الليلي تحت `/api/night/*` |
| `nightjob/xlabs_night_job.py` | الـjob (Python) وفيه **الربط بالبروكر نفسه** |
| `nightjob/xlabs_night_job_config.json` | إعدادات الربط: البروكر، البورت، التوبيك، المسارات (الباسورد فاضي عن قصد) |
| `nightjob/xlabs_night_job_requirements.txt` | المكتبة الوحيدة المطلوبة: paho-mqtt |
| `nightjob/fleet-ids.txt` | **ملف الأسطول الشغال الحقيقي: 1518 id** |
| `nightjob/README-night-job.md` | شرح الـjob الأصلي |
| `public/`, `seed/`, `docs/`, `tests/`, `gen_report.py` | الواجهة والبيانات والاختبارات |
| `Dockerfile`, `railway.json`, `package.json` | التشغيل على Railway |
| `run-night-job.bat`, `run-server.bat`, `env.example.bat` | تشغيل على ويندوز |

## المتطلبات على ويندوز

    python --version      (3.11 أو أحدث)
    node --version        (22 أو أحدث)
    pip install -r nightjob\xlabs_night_job_requirements.txt

## الإعداد مرة واحدة

    copy env.example.bat env.bat

افتح `env.bat` واملا القيم. الملف ده هو الوحيد اللي فيه أسرار، ومش بيتشحن مع الكود.

## تشغيل الـjob

    run-night-job.bat daily
    run-night-job.bat readout --report out.json

الأوضاع: `daily`, `field`, `fleet`, `scan`, `readout`, `pull`, `probe`, `summary`, `selftest`.
`--only-gateways XL00001_4GR4` يجرب مودم واحد بس.

## تشغيل السيرفر

    run-server.bat

بعدها افتح `http://localhost:8080` (أو البورت اللي في `PORT`).

## اللي اتغير في النسخة دي (2026-12-08)

1. **قايمة عدادات فاضية مبقتش تمسح حاجة** — في `read_meter_list` كان أي رد فيه `meters: []` صريحة
   بيمسح كل `device_meters` بتاع المودم. دلوقتي الفاضي = مش معروف: المسح بيحصل بس لما القايمة ترجع
   فيها عدادات فعلًا، والرد الفاضي بيتسجل كحدث `meter_list` بنص "empty meter list, nothing deleted".
   الاختبارات: `nightjob/test_meter_list.py` (4 حالات).

2. **الجدول بقى بأولويات وسقوف** — الترتيب: القراءة اليومية (17:45 و20:00) أعلى أولوية، بعدها المسح
   الكامل لما يبقى مستحق (23:00 كل 48 ساعة)، بعدها إعادة المحاولة (21:00)، وأخيرًا رنات الـfield.
   - أي سلوت أقل أولوية يتصادم مع رن شغال أعلى منه (أو مساوي) بيتخطى، مش بيستنى ومش بيتزاحم.
   - سلوت أعلى أولوية بيوقف الرن الأقل منه لو كان شغال، ويبدأ هو.
   - سقف كل رن = ميعاد أول سلوت أعلى أو مساوي له ناقص دقيقتين.
   - المسح الكامل مش بيتقطع بسلوت field: بيمشي لحد سقفه (12 ساعة كحد أقصى للحماية).
   - سلوت field اللي مبقى فيه وقت كافي (أقل من 60 دقيقة) قبل أطول رن أعلى منه بيتخطى.
   الجدول كله متاح للقراءة من `GET /api/night/schedule-plan` (وللوقت اللي تحبه: `?at=21:00`).

سقوف كل مود (محسوبة من نفس الـendpoint):

| الوقت | القراءة اليومية | المسح الكامل | إعادة المحاولة | الـfield |
|---|---|---|---|---|
| 17:45 | 19:58 | 19:58 | 18:58 | 18:58 |
| 19:00 | 19:58 | 19:58 | 19:58 | 19:58 |
| 21:00 | 17:43 (بكرة) | 22:58 | 21:58 | 21:58 |
| 22:00 | 17:43 (بكرة) | 22:58 | 22:58 | 22:58 |
| 23:00 | 17:43 (بكرة) | 11:00 (حد الـ12 ساعة) | 00:58 | 00:58 |
| 01:00 | 17:43 | 13:00 | 03:58 | 03:58 |
| 04:00 | 17:43 | 16:00 | 06:58 | 06:58 |

على الورق ليلة المسح: 22:00 بيتخطى (المسح على بعد 60 دقيقة)، والمسح ياخد من 23:00 لحد 04:00 أو أطول،
و01:00 و04:00 بيتخطوا لأن المسح شغال. وإعادة المحاولة سقفها 21:58 (مش 21:55: القاعدة دقيقتين).

الاختبارات: `npm test` (24 اختبار، كلهم ناجحين) + `python3 nightjob/test_meter_list.py` (4 ناجحين)
+ اختبارات legacy-pipeline (`test_append_pull.py`, `test_wa_snapshot.py`, `test_wa_normalize.js`).

## الربط بالبروكر جوه الكود

كله في `nightjob/xlabs_night_job.py`:

- **الاتصال**: دالة `Job.connect` — البروكر والبورت من الكونفيج (`mqtt.xlabstechnology.com:1883`)،
  والـclient id من `client_id_prefix`، واليوزر والباسورد من `MQTT_USER` / `MQTT_PASS`
  أو من حقلي `username` / `password` في الكونفيج.
- **الاشتراك في الردود**: `prefix + '/+/reply'` (الـprefix افتراضيًا `xlabs/gw`).
- **شكل التوبيك**: `xlabs/gw/<gwid>/<leaf>`، والـleaf للقراءة: `info`, `config`, `cmd`.
- **بوابة القراءة فقط**: كل نشر بيمر على `check_publish()`، وأي أمر مش قراءة بيترفض
  بـ`ReadOnlyViolation` قبل ما يطلع للبروكر. مفيش كتابة على الأجهزة من الـjob.
- **قراءة قايمة عدادات المودم**: `build_meter_list_read()` — رسالة `read` فيها `config: {meters: []}`.
- **قراءة عداد**: `build_meter_read()` — `{msr: <serial>, mt: <model>}`.
- **الإرسال والانتظار**: `Job.request(gwid, leaf, payload, timeout)`.

## الربط بالسيرفر

- `server.js` بيشغّل الـjob كـprocess: `spawn('python3', ['xlabs_night_job.py', <mode>])`
  من مجلد `DATA_DIR/nightjob`.
- endpoints التشغيل: `/api/night/status`, `/api/night/targets`, `/api/night/run`, `/api/night/stop`,
  `/api/night/log`, `/api/night/fleet`, `/api/night/fleet-ids`, `/api/night/fleet-sheet`,
  `/api/night/fleet-from-scan`, `/api/night/new-modems`, `/api/night/probe`, `/api/night/summary`,
  `/api/night/run-report`, `/api/night/scan`, `/api/night/broker-seen`, `/api/night/pull`.
- قاعدة الحالة: `DATA_DIR/nightjob/xlabs_night_job_state.db` (بتتعمل لوحدها أول تشغيل).
- `POST /api/night/check` مش قراءة بريئة: بيشغّل run كامل ويبني قايمة الأسطول.

## متغيرات البيئة

| المتغير | لمين | إيه |
|---|---|---|
| `MQTT_USER` | job | يوزر البروكر (فاضي في الكونفيج) |
| `MQTT_PASS` | job | باسورد البروكر (فاضي في الكونفيج) |
| `DATA_DIR` | server | مكان قاعدة البيانات وملفات الـjob (الافتراضي `/data`) |
| `PORT` | server | بورت السيرفر (الافتراضي 8080) |
| `INGEST_TOKEN` | server | مفتاح إدخال البيانات من الآلة |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | server | أول أدمن، بيتعمل مرة واحدة عند أول تشغيل |

## ملاحظات لازم تعرفها

- مفيش باسورد ولا مفتاح ولا token جوه أي ملف من ملفات الكود.
- على ويندوز غيّر المسارات اللي بتبدأ بـ `/data` في الكونفيج (`state_db`, `fleet_scan_file`,
  `fleet_new_modems_dir`) لمسارات محلية.
- `nightjob/fleet-ids.txt` جوه الحزمة هو **الأسطول الشغال الحقيقي** اللي الـjob بيقرأ منه على
  السيرفر: 1518 id، مبني من نتيجة السكان (1499 مودم ردوا) + 109 مودم جديد، بتاريخ 2026-12-07.
  الملف اللي في الريبو (1481) اتحل محلّه هنا عن قصد.
- الـjob read-only بالكامل: مفيش أي كتابة على المودمات أو العدادات.
