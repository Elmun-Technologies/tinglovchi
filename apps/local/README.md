# SUHBAT Lokal

Bitta **START** tugmasi: suhbat to‘liq yozib olinadi, tugagach — prezentatsiya ko‘rinishidagi tahlil chiqadi.
Hammasi sizning kompyuteringizda ishlaydi, server kerak emas.

```
START → suhbat (3–5 soat bo‘lsa ham) → STOP → bir necha daqiqa → PREZENTATSIYA
```

## Natijada nima chiqadi

Har bir suhbat uchun slaydlar (strelkalar bilan varaqlanadi, «PDF» tugmasi bilan PDF qilib saqlanadi):

| Slayd                        | Mazmuni                                                                  |
| ---------------------------- | ------------------------------------------------------------------------ |
| Suhbatdan nima anglashildi   | Qisqa xulosa va eng muhim 4–8 ta fikr                                    |
| Suhbat raqamlarda            | Nechta talab, vazifa, qaror, risk; aytilgan byudjet, sana, hajmlar       |
| Ishtirokchilar               | Kim «biz» tomonda, kim mijoz tomonda                                     |
| **Mind map**                 | Suhbat mavzulari xaritasi                                                |
| Nimalar muhokama qilindi     | Har bir mavzu bo‘yicha qisqacha                                          |
| **Talablar**                 | Kim tarafdan qanday talab qo‘yildi, muhimligi (P1/P2/P3)                 |
| **Kim nimani yuboradi**      | Kim → kimga → nimani → qachongacha                                       |
| **Kim nimani ko‘rib beradi** | Kim nimani tekshirishi/tasdiqlashi kerak                                 |
| **Vazifalar**                | Muhimlik bo‘yicha tartiblangan, egasi va muddati bilan; odamlar kesimida |
| Qarorlar, ochiq savollar     | Nimaga kelishildi, nima ochiq qoldi                                      |
| Risklar                      | Nimaga e’tibor berish kerak va nima qilish kerak                         |
| **Road map**                 | Bosqichlar va vaqt oralig‘i                                              |
| Keyingi qadamlar             | Yaqin 1–2 haftada qilinadigan ishlar                                     |

Prezentatsiya standart holda **qisqa** (4–5 slayd: xulosa, kim nima qiladi, qarorlar, keyingi qadamlar). Qaysi bo‘limlar chiqishini **Kompaniya** oynasida tanlash mumkin; barcha bo‘limli **to‘liq versiya** alohida havolada (`?full=1`).

**Mijozga KP** — suhbatdan avtomatik tayyorlanadigan bir sahifali tijorat taklifi: mijozning vazifasi, taklifimiz, muddatlar, narx, shartlar, keyingi qadamlar. Yuborishdan oldin tahrirlanadi, PDF qilinadi yoki kirishsiz havola (`/s/…`) bilan yuboriladi. KP’ga risklar, ichki vazifalar va transkript tushmaydi; havolani istalgan payt o‘chirish mumkin.

Qo‘shimcha: to‘liq **transkript** (vaqt belgilari bilan) va Telegram/pochtaga yopishtirish uchun **matnli xulosa**.

### Kompaniyalar va tariflar (server rejimi)

Har bir ro‘yxatdan o‘tgan hisob — alohida kompaniya. Tarif, bepul limit va soatlar kompaniyaga umumiy.

| Tarif | O‘rinlar | Analitika | KP’da «Tinglovchi» yozuvisiz |
| ----- | -------- | --------- | ---------------------------- |
| Bepul | 1        | —         | —                            |
| Mini  | 1        | —         | —                            |
| Start | 1        | —         | —                            |
| Pro   | 3        | ✓         | ✓                            |
| Jamoa | 5        | ✓         | ✓                            |

Kompaniya egasi a’zolarni qo‘shadi va o‘chiradi. Egasi kompaniyaning barcha suhbatlarini ko‘radi, a’zo faqat o‘zinikini (egasi «suhbatlarni ulashish»ni yoqsa — hammasini). Suhbatni faqat muallifi yoki egasi o‘chiradi va qayta tahlil qiladi. Boshqa kompaniyalar hech narsani ko‘rmaydi.

Namuna prezentatsiyani dastur ichida ko‘rish mumkin: **Suhbatlar → Namuna prezentatsiya**.

> Serverga (Hetzner) o‘rnatish — **[HETZNER.md](HETZNER.md)**. Jamoa butun internet orqali, parol bilan kiradi.
>
> Sizdan kerak bo‘lgan narsalar (kalitlar, balans, birinchi sinov) — **[ULASH.md](ULASH.md)** da.

## Suhbat paytida boshqa oyna/brauzerga o‘tsangiz

Yozuv to‘xtamaydi. Brauzer sahifasi orqa fonda ham mikrofonni yozishda davom etadi va audio har 5 soniyada
diskka saqlanadi. Faqat quyidagilarni qilmang: sahifa (tab) yoki qora oynani yopmang, kompyuterni uyquga
yubormang, mikrofonni boshqa dasturga **eksklyuziv** rejimda bermang (Zoom’ni oddiy ishlatish muammo emas).

## Ishga tushirish

1. [Node.js](https://nodejs.org) (LTS) o‘rnatilgan bo‘lishi kerak — bir marta.
2. Loyiha papkasining boshidagi faylni ikki marta bosing:
   - Windows: **`SUHBAT-Windows.bat`**
   - macOS: **`SUHBAT-Mac.command`**
3. Qora oyna ochiladi (yopmang) va brauzerda `http://localhost:4780` sahifasi chiqadi.
4. Birinchi safar: **⚙ Sozlamalar** → ikkita kalitni kiriting → **Saqlash va tekshirish**. Ikkalasi yashil ✓ bo‘lsa — tayyor.

Terminaldan: `npm run local` (loyiha ildizidan) yoki `cd apps/local && npm install && npm start`.

## Foydalanish

- Suhbatdoshlardan ruxsat oling → **START**. Brauzer mikrofonga ruxsat so‘rasa — «Ruxsat berish».
- Suhbat davomida hech narsa qilish shart emas. Ekranda vaqt va ovoz darajasi ko‘rinib turadi.
- **Pauza** — yozilmasligi kerak bo‘lgan qism uchun.
- Tugagach **STOP** → tahlil boshlanadi → **Prezentatsiyani ochish**.
- Oldingi suhbatlar: yuqoridagi **Suhbatlar** tugmasi. U yerda tayyor audio faylni (telefon diktofoni va h.k.) ham tahlilga yuklash mumkin.

### Uzun suhbat (3–5 soat) uchun muhim

- Noutbukni **zaryadga ulang**, qopqog‘ini **yopmang**. Dastur ekranni o‘chirmaslikka harakat qiladi, lekin
  kompyuter «uyqu»ga ketsa yozuv to‘xtaydi.
- Brauzer oynasini va qora oynani yopmang (boshqa oynaga o‘tish mumkin).
- Katta xonada noutbuk mikrofoni uzoqdagi odamni yomon eshitadi — iloji bo‘lsa stol o‘rtasiga qo‘yiladigan
  tashqi mikrofon / spikerfon ishlating. Transkripsiya sifati to‘g‘ridan-to‘g‘ri ovoz sifatiga bog‘liq.
- Internet suhbat paytida shart emas: audio diskka yoziladi, tahlil internet bo‘lganda qilinadi.

## Ishonchlilik

- Audio **har 5 soniyada** diskka yoziladi. Brauzer yoki kompyuter o‘chib qolsa ham shu paytgacha yozilgani
  saqlanadi — dasturni qayta ochsangiz «Saqlangan qismni tahlil qilish» tugmasi chiqadi.
- Yozuv har 20 daqiqada alohida faylga bo‘linadi va suhbat davom etayotganda transkripsiya qilinib boradi,
  shuning uchun STOP’dan keyin kutish qisqa bo‘ladi.
- Tahlil paytida internet uzilsa yoki xizmat xato bersa — **Qayta urinish** tugmasi; bajarilgan qismlar
  qaytadan qilinmaydi (ortiqcha pul sarflanmaydi).
- Mikrofon uzilsa (quloqchin chiqarilsa) — dastur boshqa mikrofonga o‘zi o‘tadi yoki ogohlantiradi.

## Vazifalarni Telegram’ga yuborish

Tahlil tayyor bo‘lgach, **Vazifalarni Telegram’ga yuborish** tugmasi har bir ishtirokchiga faqat o‘z vazifalarini
yuboradi (bot orqali, ro‘yxat ko‘rinishida). Tugma serverda `TELEGRAM_BOT_TOKEN` berilganda chiqadi; mijoz hech
qanday kalit kiritmaydi.

- Telegram boti odamga birinchi bo‘lib yoza olmaydi. Odam botni oldin ochgan bo‘lsa — xabar darhol yetadi.
  Ochmagan bo‘lsa — shu odam uchun shaxsiy havola chiqadi: uni odamga yuborasiz, u **Start** bosishi bilan
  vazifalari yetadi va keyingi safar to‘g‘ridan-to‘g‘ri boradi. Username’i yo‘q odamga ham havola ishlaydi.
- Havola 14 kun amal qiladi va bir marta ishlatiladi. Odam `/stop` bilan xabarlarni o‘chira oladi.
- Server rejimida bot webhook orqali ishlaydi (`<SUHBAT_PUBLIC_URL>/api/telegram/webhook`, ishga tushganda
  avtomatik o‘rnatiladi), lokal rejimda — o‘zi so‘rab turadi (getUpdates).

## Telegram botga audio

Xuddi shu bot orqali yozuvni saytga kirmasdan tahlil qilish mumkin: **Profil → Telegram’ni ulash** havolasini
ochib **Start** bosasiz, chat hisobingizga ulanadi. Shundan keyin botga ovozli xabar yoki diktofon yozuvini
(mp3, m4a, ogg, wav va h.k.) yuborsangiz, u hisobingizda oddiy suhbat bo‘lib tahlil qilinadi va tayyor
bo‘lgach shu chatga qisqa xulosa, qarorlar va vazifalar ro‘yxati («bajarildi» tugmalari bilan) hamda saytdagi
to‘liq natija havolasi keladi. Suhbat saytdagi ro‘yxatda ham «Telegram’dan» belgisi bilan chiqadi.

- Telegram Bot API cheklovi: bot 20 MB gacha faylni yuklab oladi. Kattaroq yozuv saytda yuklanadi.
- Tarif limiti va daqiqalar saytdagidek hisoblanadi. Bir hisobdan soatiga 10 tagacha yozuv
  (`TELEGRAM_AUDIO_HOURLY_LIMIT`).
- Ulash havolasi 30 daqiqa amal qiladi va bir marta ishlatiladi. Hisobni Profil’da **Uzish** yoki botda
  `/stop` bilan uzish mumkin. Ulanmagan chatdan kelgan audio qabul qilinmaydi.
- Server yozuv tahlil qilinayotganda qayta ishga tushsa ham, natija tayyor bo‘lgach chatga yuboriladi.

## Haftalik rahbar hisoboti

Har dushanba soat 9:00 da (Toshkent vaqti) kompaniya egasining Telegram’iga qisqa hisobot keladi:
oxirgi 7 kunda nechta suhbat bo‘lgani, nechta vazifa ochiq va nechtasi **kechikkan**, kim nechta ochiq
vazifani ushlab turibdi, shu hafta nechta vazifa bajarilgani va shu hafta **kelishilgan** yangi qarorlar.
Pastida vazifalar nazoratini ochadigan havola bor.

- Hisobot Telegram hisobi ulangan kompaniya egasiga (mahalliy rejimda — administratorga) boradi. Jamoa
  a’zolariga yuborilmaydi.
- Saqlangan tahlillar va vazifa holatlaridan yig‘iladi, Claude chaqirilmaydi — qo‘shimcha xarajat yo‘q.
  Aytadigan narsa bo‘lmasa (suhbat ham, ochiq vazifa ham yo‘q) xabar yuborilmaydi.
- Profil oynasidagi **Haftalik hisobot** belgisi yoki botdagi `/hisobot_off` va `/hisobot_on` bilan
  o‘chirib-yoqiladi. `/hisobot` — hisobotni hozir olish.
- Kun va soat `WEEKLY_REPORT_DAY` (0 — yakshanba … 6 — shanba) va `WEEKLY_REPORT_HOUR` bilan o‘zgartiriladi;
  `WEEKLY_REPORT=0` — butunlay o‘chiq. Bir kunda ikki marta yuborilmaydi, server qayta ishga tushsa ham.

## Uchrashuv oldidan eslatma

Bosh sahifadagi **Uchrashuvga tayyorlanish** blokida mijozni tanlaysiz va shu mijoz bilan oldingi barcha
suhbatlardan yig‘ilgan eslatma chiqadi: oxirgi uchrashuv qachon bo‘lgani va uning qisqa xulosasi,
**kelishilgan** qarorlar, **kim nima va’da qilgan** (bajarilmagan vazifalar va yuborishlar, kechikkani
birinchi) va **ochiq qolgan** savollar hamda kelishilmagan takliflar. Har bir band yonida qaysi suhbatdan
olingani ko‘rsatiladi.

- Mijozlar tahlildagi mijoz nomi bo‘yicha guruhlanadi: katta-kichik harf, qo‘shtirnoq va yuridik shakl
  (MChJ, OOO, LLC va h.k.) farq qilmaydi. Nomi aniqlanmagan suhbatlar ro‘yxatga kirmaydi.
- Eslatma saqlangan tahlillardan yig‘iladi, Claude qayta chaqirilmaydi — qo‘shimcha xarajat yo‘q.
- Har kim faqat o‘zi ko‘ra oladigan suhbatlar bo‘yicha eslatma oladi (kompaniya egasi — butun jamoanikini).
- Telegram’da (hisob ulangan chatda): `/eslatma Namuna Savdo` — shu mijoz bo‘yicha eslatma; nomsiz
  `/eslatma` — oxirgi mijozlar tugma bilan chiqadi. Xabar ostidagi havola saytda shu mijozni ochadi.

## Vazifa holatini kuzatish

Natija ekranida suhbatdagi vazifalar ro‘yxati turadi: kim, nima, qachongacha va holati (**Ochiq**, **Muddat
yaqin**, **Muddati o‘tdi**, **Bajarildi**). Bosh sahifadagi **Vazifalar nazorati** barcha suhbatlardagi
ochiq va muddati o‘tgan vazifalarni bir joyda ko‘rsatadi (kompaniya egasi butun jamoanikini ko‘radi).

- Tahlildagi muddat matni («Juma», «kelasi hafta boshi», «25-dekabr», «3 kun ichida») suhbat kuniga
  nisbatan sanaga aylantiriladi. Tushunarsiz bo‘lsa («keyingi uchrashuvgacha») — muddatsiz qoladi; sanani
  bosib qo‘lda qo‘yish mumkin.
- Vazifa Telegram’ga yuborilganda xabar ostida raqamli tugmalar chiqadi: egasi bajarganda o‘z raqamini
  bosadi, rahbar ekranida darhol **Bajarildi** bo‘ladi. Tugmani faqat shu vazifa yuborilgan odam bosa oladi.
- Muddatga bir kun qolganda (Toshkent vaqti bilan soat 9:00 dan keyin) bot vazifa egasiga bir marta eslatadi.
  Muddat o‘zgarsa — yangi muddat uchun yana eslatadi.

## Vaqt belgisi va audio

Tahlildagi har bir vazifa, qaror, savol va mijoz talabi yonida suhbatdagi vaqt turadi («▶ 00:06:12»). Uni
bossangiz, yozuv aynan shu joydan ochiladi: alohida sahifada pleyer va transkript, hozir eshitilayotgan qator
belgilanib boradi, istalgan qatorni bosib o‘sha joyga o‘tish mumkin. Natija ekranida — **Yozuvni eshitish**.

- Suhbat bir necha qismdan iborat bo‘lsa (tanaffus, qayta ulanish), kerakli qism o‘zi tanlanadi va keyingisiga
  o‘zi o‘tadi.
- Brauzer yozgan webm faylni o‘rtasidan ochib bo‘lmaydi, shuning uchun birinchi eshitishda server uni ffmpeg
  bilan qayta kodlamasdan izlanadigan nusxaga aylantiradi (`audio/.play/`). Yuklab olishda asl fayl beriladi.
- Havolalar faqat tizimga kirgan va suhbatni ko‘ra oladigan odamda ishlaydi; mijozga yuborilgan KP’da audio yo‘q.

## Suhbatga savol berish

Natija ekranida **Suhbatga savol bering** maydoni bor: «Mijoz narx haqida nima dedi?», «Kim nimani va’da qildi?»
kabi savol yozasiz, Claude faqat shu suhbat transkriptidan javob beradi va har bir dalil yonida vaqt turadi
(«▶ 00:06:12»), bosilsa yozuv o‘sha joydan ochiladi. Suhbatda bunday gap bo‘lmagan bo‘lsa, shuni aytadi —
o‘zidan qo‘shmaydi.

- **Pro va Jamoa** tariflarida bor. Mini, Start va bepul hisobda maydon o‘rniga tarif haqida izoh chiqadi,
  server ham savolni qabul qilmaydi (402). Mahalliy rejimda va administrator qo‘shgan cheklovsiz hisoblarda
  ochiq.
- Javobdagi vaqtlar transkriptdagi haqiqiy qatorlarga tekshiriladi; mos qatori yo‘q vaqt ro‘yxatga chiqmaydi.
- Transkript so‘rovlar orasida keshda turadi, shuning uchun bitta suhbatga ketma-ket savollar arzon tushadi.
  Savollar narxi suhbat narxi yonida alohida ko‘rinadi.
- Oxirgi 30 ta savol-javob suhbat bilan birga saqlanadi va shu suhbatni ko‘ra oladigan hammaga ko‘rinadi.
- Bir foydalanuvchi soatiga 30 tagacha savol bera oladi (`ASK_HOURLY_LIMIT`). Model — `SUHBAT_ASK_MODEL`
  (berilmasa tahlil modeli).

## Ma’lumotlar qayerda

Hammasi uy papkangizdagi **`Suhbat-AI`** papkasida (Sozlamalar oynasida to‘liq yo‘li ko‘rsatiladi):

```
Suhbat-AI/
  sozlamalar.json                  ← kalitlar va sozlamalar (faqat shu kompyuterda)
  suhbatlar/2026-11-24_15-30_ab12cd/
    audio/seg-001.webm …           ← asl audio (har 20 daqiqa — bitta fayl)
    transcript.txt                 ← transkript
    analysis.json                  ← tahlil (tuzilgan ma’lumot)
    presentation.html              ← prezentatsiya (internetisiz ochiladi, yuborish mumkin)
    xulosa.md                      ← matnli xulosa
    kp.json                        ← tahrirlangan KP (bo‘lsa)
```

`presentation.html` — mustaqil fayl: uni mijozga yoki jamoaga shundayligicha yuborish mumkin.

## Maxfiylik

- Dastur faqat sizning kompyuteringizda ishlaydi (`127.0.0.1`), tashqaridan unga kirib bo‘lmaydi.
- Tahlil uchun audio **ElevenLabs**ga, transkript matni **Anthropic (Claude)**ga yuboriladi — boshqa hech
  qayerga. Shuning uchun yozib olishdan oldin suhbatdoshlar roziligini oling.
- Kalitlar `sozlamalar.json` faylida saqlanadi va brauzerga qaytarilmaydi.

## Muammo bo‘lsa

| Holat                                     | Nima qilish kerak                                                                       |
| ----------------------------------------- | --------------------------------------------------------------------------------------- |
| «Mikrofonga ruxsat berilmadi»             | Manzil satridagi qulf belgisi → Mikrofon → Ruxsat berish. Sahifani yangilang.           |
| «Mikrofondan ovoz kelmayapti»             | Windows/macOS ovoz sozlamalarida to‘g‘ri mikrofon tanlanganini tekshiring.              |
| Sozlamalarda qizil ✕                      | Yonidagi matn sababni aytadi: kalit noto‘g‘ri, balans yo‘q yoki internet yo‘q.          |
| «Dastur bilan aloqa yo‘q»                 | Qora oyna yopilgan. Ishga tushirish faylini qayta bosing — yozilganlar saqlangan.       |
| Tahlil «Xato» bilan tugadi                | **Qayta urinish**. Audio joyida, hech narsa yo‘qolmaydi.                                |
| macOS «noma’lum dasturchi» deb ochmayapti | Faylni o‘ng tugma bilan bosing → **Open** → **Open**.                                   |
| Ismlar yoki atamalar noto‘g‘ri yozilgan   | Sozlamalarda «Jamoa a’zolari»ni to‘ldiring — tahlil ismlarni shunga qarab to‘g‘rilaydi. |

## Texnik ma’lumot

- `server.mjs` — Node.js’ning o‘zidagi HTTP server (framework yo‘q). Bitta tashqi kutubxona: `@anthropic-ai/sdk`.
- `public/` — sahifa (dizayn: Outfit shrifti — `public/fonts/`, SIL OFL litsenziyasi): `MediaRecorder` (Opus, 48 kbit/s ≈ 20 MB/soat), bo‘laklarni ketma-ket yuklash navbati.
- `lib/stt.mjs` — ElevenLabs Scribe (spikerlarni ajratish bilan). `lib/analyze.mjs` — Claude (`claude-opus-5-5`,
  tuzilgan JSON javob; 10+ soatlik suhbatlar uchun qismlab o‘qish). `lib/presentation.mjs` — slaydlar, mind map (SVG).
- Sinov rejimi (kalitlarsiz, namuna ma’lumot bilan): `SUHBAT_DEMO=1 npm start`.
- Testlar: `npm test` (16 ta: to‘liq oqim, uzilishdan tiklanish, xavfsizlik, soxta ElevenLabs/Claude serverlari bilan
  haqiqiy zanjir).
- Sozlash uchun muhit o‘zgaruvchilari: `.env.example` ga qarang.
