# Sardoba — QR menyu sayti

Mijoz stoldagi QR kodni skanerlaydi → menyuni ko‘radi → ofitsiantga aytadi.
Tepada kategoriyalar (Burger, Ichimliklar…), admin panel orqali taom, narx va rasmlarni o‘zingiz boshqarasiz.

Hosting: **Cloudflare Workers + D1** (bepul, uxlab qolmaydi, ma’lumot saqlanib turadi).

## Joylash (bir marta, ~10 daqiqa)

Kerak: kompyuter, [Node.js](https://nodejs.org) (LTS) va bepul [Cloudflare akkaunti](https://dash.cloudflare.com/sign-up).
Terminalni shu papkada oching:

1. `npm install`
2. `npx wrangler login` — brauzer ochiladi, ruxsat bering.
3. `npx wrangler d1 create sardoba-menu`
   Chiqqan `database_id` qiymatini nusxalab, `wrangler.jsonc` faylidagi
   `BU-YERGA-DATABASE-ID-NI-QOYING` o‘rniga qo‘ying. (Wrangler „konfigga o‘zim qo‘shaymi?“ deb so‘rasa — **n** deng.)
4. `npx wrangler deploy`
   Oxirida manzil chiqadi: `https://sardoba-menu.<nom>.workers.dev` — bu sizning saytingiz.
   (Birinchi marta workers.dev uchun nom tanlashni so‘rashi mumkin.)
5. `npx wrangler secret put ADMIN_PASSWORD` — admin parolini yozing (kamida 8 belgi, murakkab bo‘lsin).
6. `https://…workers.dev/admin` ga kiring, parolni yozing.

## Ishlatish
1. **Kategoriya** bo‘limida kategoriyalarni qo‘shing (▲▼ bilan tartibini o‘zgartiring).
2. **Menyu** bo‘limida „＋ Taom“: nomi, narxi, tavsif, rasm. „Menyuda ko‘rinsin“ni o‘chirsangiz taom vaqtincha yashiriladi (tugab qolganda qulay). Ichida taom bo‘lmagan kategoriya mijozga ko‘rinmaydi.
3. **QR kod** bo‘limida stollar sonini yozing → „Chop etish varag‘i“ → A4 ga 6 tadan chiqadi. Raqamli QR skanerlanganda menyu tepasida „Stol 5“ chiqadi.
4. **Sozlamalar**: restoran nomi, telefon, pastdagi izoh (masalan „Xizmat haqi 10%“).
Ruscha nom/tavsif ixtiyoriy: kiritsangiz menyuda UZ/RU tugmasi paydo bo‘ladi.

**Muhim:** QR kod manzilning o‘zini saqlaydi. QR larni chop etishdan oldin yakuniy manzilni hal qiling.
O‘z domeningiz bo‘lsa: Cloudflare → Workers → sardoba-menu → Settings → Domains → Custom domain, so‘ng QR bo‘limidagi manzilni o‘zgartiring.

## Bepul limitlar (Cloudflare, 2026-dekabr holati)
- Workers: 100 000 so‘rov/kun. Har bir mijoz ~10–20 so‘rov qiladi (menyu + ko‘ringan rasmlar; rasmlar brauzerda keshlanadi) → kuniga taxminan 5 000+ mijoz.
- D1: 5 mln qator o‘qish va 100 000 yozish/kun, 5 GB.
- Limit oshsa sayt o‘sha kun (UTC 00:00 gacha, Toshkent 05:00) vaqtincha ochilmaydi; ma’lumot o‘chmaydi.
Rasmlar avtomatik kichraytiriladi (~50–150 KB).

## Parolni almashtirish
`npx wrangler secret put ADMIN_PASSWORD` ni qayta bajaring (eski sessiyalar avtomatik tugaydi).

## Kodni yangilash
Fayllarni o‘zgartirib, `npx wrangler deploy` qiling. Ma’lumotlar (menyu, rasmlar) saqlanib qoladi.

## Kompyuterda sinash
`.dev.vars.example` ni `.dev.vars` ga nusxalab parol yozing, so‘ng `npx wrangler dev` → http://localhost:8787 (baza kompyuterning o‘zida, haqiqiy menyuga tegmaydi).

## Xavfsizlik
Admin API faqat parol bilan ochiladi (HttpOnly cookie, 30 kun). 5 ta noto‘g‘ri urinishdan keyin 10 daqiqaga bloklanadi. Barcha matnlar HTML dan tozalanadi.
