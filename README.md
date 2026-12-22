# rov-academy — RoV Queue Dashboard

## รันบน Termux
```sh
pkg update && pkg install nodejs-lts python make clang git
cd ~ && git clone https://github.com/getlamlukka-oss/rov-academy.git
cd rov-academy
mkdir -p ~/.gyp && echo "{'variables':{'android_ndk_path':''}}" > ~/.gyp/include.gypi
npm install                               # better-sqlite3 ต้องคอมไพล์ อาจใช้เวลาหลายนาที
# ถ้าขึ้น "Could not locate the bindings file" (npm ข้ามการคอมไพล์) ให้รันบรรทัดนี้
(cd node_modules/better-sqlite3 && npm run build-release)
cp .env.example .env
termux-wake-lock                          # กัน Android พักโปรเซส
npm start
```
เปิดลิงก์ `http://127.0.0.1:3000/?key=...` ที่แสดงในเทอร์มินัลด้วยเบราว์เซอร์ของเครื่องเดียวกัน (ครั้งเดียว เบราว์เซอร์จะจำไว้)
รหัสอยู่ใน `.env` (`DASHBOARD_KEY`) เพื่อกันแอปอื่นบนเครื่องสั่งงานคิว
อย่าวางโปรเจกต์ไว้ใน `/sdcard` (npm และ SQLite ทำงานไม่ได้ถูกต้อง)
ถ้ามี `~/.gyp/include.gypi` อยู่แล้ว ให้เพิ่มค่าเอง แทนการเขียนทับ

## หน้าเว็บ
- `/` ห้องฝึก (บัญชีทดลองสูงสุด 10) — แต้มและรางวัลเป็นค่าสมมติ
- `/queue.html` จัดการคิวทั้งหมด: Retry, อัปเดต Token, เลือกคำตอบ, Log
- `/planner.html` คิดแผนแลกรางวัลจากแต้มที่มี (คำนวณในเบราว์เซอร์ ไม่เชื่อมกับเว็บใด)

## ทดสอบโหมด Mock
ใส่คำเหล่านี้ในช่อง Token: `expired`, `verify`, `captcha`, `fail`, `redeemtimeout`, `newquiz`
ส่วนค่าอื่นจะสำเร็จ

## แจ้งเตือนผ่าน Telegram
```sh
npm run telegram   # ใส่ Token จาก @BotFather (กด Start ในแชทกับบอตก่อน) แล้วเปิดเซิร์ฟเวอร์ใหม่
```
แจ้งเมื่องานสำเร็จ ล้มเหลว หรือหยุดรอ โดยส่งแค่เลขงาน ชื่อบัญชีที่ปิดบังบางส่วน และเหตุผล ไม่ส่ง Token ของบัญชี

## โหมดจำลองผ่าน HTTP
```sh
npm run sim    # API จำลองที่พอร์ต 4000 + Dashboard ที่พอร์ต 3000 (ปิด npm start ก่อน)
```
ใช้ดูการรับส่งจริง: header, สถานะ HTTP, rate limit ฝั่งเซิร์ฟเวอร์ (ดูบรรทัด `[MOCK API]` ในเทอร์มินัล)
คำใน Token เพิ่มเติม: `flaky` (ล้มครั้งแรกแล้วสำเร็จ), `slow` (ตอบช้า ใช้ลองลัดคิว/หยุดคิว)

งานของแต่ละโหมด (MOCK / SIM / LIVE) จะไม่รันข้ามโหมดกัน

## รันชุดทดสอบ
```sh
npm test      # ใช้สำเนาชั่วคราว ไม่แตะข้อมูลจริง และไม่ส่งคำขอออกนอกเครื่อง
```

## รันเป็น service (ยังไม่ได้ทดสอบบนเครื่องจริง)
```sh
pkg install termux-services    # แล้วปิดและเปิด Termux ใหม่
mkdir -p $PREFIX/var/service/rov-queue
cat > $PREFIX/var/service/rov-queue/run <<'RUN'
#!/data/data/com.termux/files/usr/bin/sh
cd /data/data/com.termux/files/home/rov-academy
exec node server.js 2>&1
RUN
chmod +x $PREFIX/var/service/rov-queue/run
sv-enable rov-queue            # ปิด: sv-disable rov-queue
```

## ก่อนใช้โหมดจริง: ต้องได้รับอนุญาต
[กฎของ Garena RoV Thailand](https://www.rov.in.th/informations/rule) ข้อ 4 ห้ามใช้สคริปต์และระบบอัตโนมัติ
โทษถึงขั้นแบนไอดีถาวร ขออนุญาตและขอเอกสาร API จาก Garena เป็นลายลักษณ์อักษรก่อน

## สลับไปใช้ Endpoint จริง
1. แก้ `ENDPOINTS` ใน `src/workers/rov_client.js` และแก้การแปลงข้อมูลใน `createHttpAdapter` ให้ตรงกับ API จริง
2. ตั้ง `ENDPOINTS_CONFIGURED = true`
3. ตั้ง `MOCK_MODE=false` ใน `.env` แล้วรันใหม่
4. ลองด้วยบัญชีเดียว โหมด `QUIZ_ONLY` ก่อน

## ข้อควรรู้
- ใช้เฉพาะบัญชีของคุณหรือที่ได้รับอนุญาต และตรวจกติกากิจกรรมว่าอนุญาตระบบอัตโนมัติหรือไม่
- Token เข้ารหัสใน `src/db/database.sqlite` และถูกล้างเมื่องานสำเร็จ กุญแจ (`TOKEN_KEY`) อยู่ใน `.env`
  จึงกันได้เฉพาะกรณีไฟล์ฐานข้อมูลหลุดไปเดี่ยวๆ ถ้าสำรองข้อมูลให้เก็บ `.env` แยกต่างหาก ถ้ากุญแจหายต้องใส่ Token ใหม่
