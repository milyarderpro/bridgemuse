> **ARSIP — referensi historis saja.** Instruksi, izin dan status di dokumen ini tidak berlaku untuk pekerjaan baru.

# Tasks

> **Referensi historis FT01.** Checklist ini menyimpan bukti dan batas pengujian sebelumnya. Kelola pekerjaan lanjutan di [GitHub Issues](https://github.com/milyarderpro/bridgemuse/issues) sesuai [alur kerja](../../../../AGENTS.md#7-alur-kerja-matt-pocock).

## 1. VS1 — Pesan pertama dari General ke Muse dan kembali

Urutan aktif sesuai [rencana FT01](../../../docs/FT01.md). Ikuti rujukan resmi per versi sebelum tiap perubahan. Gunakan hasil lama yang masih sah. Untuk risiko akses, data atau duplikasi, review independen sebelum aksi live. Uji nyata hanya Devo di nonproduksi berizin, tanpa logout.

- [x] 1.1 Tambahkan grammY dan lockfile, rangkai `src/app.ts` dengan satu poller dan konfigurasi privat; uji start/stop dengan transport sintetis, penolakan konfigurasi salah tanpa bocor token dan `npm run typecheck`.
- [x] 1.2 Hubungkan adaptor Telegram ke `compileAccountAccess`, rute main dan `features/messaging/`. Uji bot dan Owner sah, grup, topik, pengirim asing, perintah, suntingan dan echo; pastikan input tak sah tidak menyentuh Muse.
- [x] 1.3 Pakai store yang ada untuk keputusan per update, tugas dan klaim. Uji penerimaan ganda dari dua handler, slot sibuk tanpa antrean dan restart sesudah penolakan. Jika menambah skema, uji database baru serta migrasi sintetis tanpa kehilangan rute atau klaim lama.
- [x] 1.4 Gunakan `BrowserSession` dan perluas adaptor Muse untuk memeriksa profil `01`, login, draf, editor dan main, mencatat baseline lalu mengirim sekali setelah klaim. Uji kontrol ambigu, draf, login tidak pasti dan konfirmasi hilang tanpa klik atau replay yang tidak sah.
- [x] 1.5 Cocokkan pesan keluar, giliran serta balasan baru, simpan versi dan kirim ke General lewat klaim pengiriman. Uji lintas modul dengan riwayat lama, progres, hasil dan elemen nonpesan; pastikan hanya pesan Muse baru sampai sekali dan berurutan.
- [x] 1.6 Periksa diff untuk duplikasi aturan akses, rute dan klaim; jalankan regresi pemakai bersama termasuk CLI, config, browser dan database. Minta review independen untuk akses, salah tujuan dan efek ganda; selesaikan temuan berisiko sebelum uji nyata.
- [x] P0.1 Terapkan IPv4 khusus klien grammY dengan keep-alive berdasarkan [perbandingan getMe dan reuse](../../../docs/CONTEXT.md). Verifikasi polling, pengiriman berkonfirmasi dan pemulihan gangguan sementara. Hindari retry berlapis.
- [x] P0.2 Perbaiki klasifikasi dan recovery per aksi. Uji putus sebelum kirim, 429, penolakan pasti, receipt hilang dan kelanjutan aman. Periksa store asli tanpa replay; verifikasi pemulihan riil setelah startup tersedia.
- [x] P0.3 Verifikasi startup dingin dan restart dengan browser aktif memakai dependensi langsung. Buktikan kepemilikan, profil, tab, sesi dan draf; jangan mengambil alih sesi lain. Verifikasi P0.2 pada store lama, lalu lanjut A–D di bawah.
- [x] 1.7 Dokumentasikan cara memulai dan menghentikan bot uji tanpa rahasia. Hanya Devo dengan izin eksplisit di nonproduksi: buktikan satu pesan Owner diterima Muse dan jawaban baru kembali tepat sekali ke General. Gunakan `npm start` standar saat input asli tahap D; diagnostik dengan store/tab pengganti tidak memenuhi syarat. Catat bukti dan batas VS1 di `docs/CONTEXT.md`; tanpa bukti biarkan belum lulus.

## 2. VS2 — Percakapan berlanjut

**Ditutup atas penerimaan Owner, 1 Januari 2027 WIB.** Centang 2.1, 2.3 dan 2.5 menandai penerimaan milestone dengan pengecualian, bukan bukti semua skenario lulus. Native Reply dari Muse ke Telegram dan atribusi otomatis hasil terlambat ke tugas asal belum terverifikasi. Tanpa bukti asal, teruskan teks yang terverifikasi sebagai percakapan biasa tanpa membuat hubungan balasan. Lihat [bukti manual](../../../docs/CONTEXT.md#vs2--uji-manual-owner--1-januari-2027-general-nonproduksi).

Prioritas P1 setelah P0 (bagian dari 2.3 dan 2.5; bukan penutupan seluruh VS2). Huruf berikut adalah langkah penerimaan, bukan label tes diagnostik historis:

- [x] A Ukur jalur aktif dan bangun idle secara terpisah, kurangi hanya pemeriksaan berulang yang terbukti menghambat dan pisahkan gangguan pengamatan dari status kirim. Verifikasi pemulihan riil giliran tertahan tanpa replay sebelum probe C.
- [x] B Uji lokal pesan berurutan, sibuk, kegagalan sementara, klaim ambigu, duplikasi, login/tujuan, restart dan regresi pemakai bersama. Periksa duplikasi, typecheck dan review independen sebelum aksi live.
- [x] C Devo saja, nonproduksi tanpa logout: verifikasi startup, lima putaran Inggris berurutan termasuk konteks, teks panjang dan perubahan jawaban, diam 10 menit, lanjutkan lalu restart tanpa replay. Cocokkan Muse dan Telegram, ukur kedua arah pada sesi aktif dan optimalkan hambatan yang terbukti tanpa batas waktu kelulusan, catat keterbatasan dan bedakan probe dari input Owner. Perbaiki dan uji ulang kegagalan.
- [x] D Uji akhir dari chat privat Telegram Owner: pesan pendek/panjang, lanjutan, jeda dan lanjut lagi. Pastikan waktu terukur, isi dan urutan benar, tanpa pesan hilang, ganda, notifikasi palsu atau penguncian sesudah berhasil. Catat bukti di docs/CONTEXT.md.

- [x] 2.0 Riset live sebelum mengubah kode untuk 2.1, 2.3 dan 2.4. Gunakan kembali bukti VS1 yang masih berlaku. Hanya Devo dengan izin di nonproduksi, tanpa logout: amati rute General (chat privat Telegram Owner ↔ tab main Muse profil `01`). Periksa identitas pesan dan target reply, status mengetik, chat terkunci atau siap saat tugas A berjalan, hasil A setelah B dan pesan spontan. Bandingkan temuan dengan dokumentasi resmi dan kode yang ada. Catat bukti tanpa data privat, keterbatasan dan keputusan di `docs/CONTEXT.md` sebelum coding. Riset tidak menggantikan verifikasi 2.5.
- [x] 2.1 Pertahankan konteks dan hubungan reply kedua arah. Uji pertanyaan lanjutan, target tak dikenal, teks multibaris, bahasa asli serta dua instruksi identik dengan ID berbeda pada chat siap.
- [x] 2.2 Lengkapi observasi perubahan, pemetaan ID Telegram per bagian dan edit. Uji dua pesan terpisah, koreksi tengah, pemanjangan dan pemendekan lintas batas Telegram; bandingkan urutan dan teks akhir tanpa versi lama. Uji migrasi pemetaan jika diperlukan.
- [x] 2.3 Pisahkan kesiapan chat dari tugas latar dalam alur messaging dan guard `claimAction`. Uji pelepasan slot hanya dengan bukti, penolakan persis sesuai spesifikasi, tidak ada replay, hasil A setelah B dan klaim ambigu. Jalankan regresi rute lain, klaim bersamaan dan pemulihan; periksa tidak ada aturan ganda atau pelemahan guard lewat review independen.
- [x] 2.4 Kelola indikator `typing` dan pemberitahuan layanan. Uji mulai, pembaruan, penghentian ketika siap, menunggu Owner, gagal atau hanya ada tugas latar, serta kegagalan indikator tanpa dampak pada prompt.
- [x] 2.5 Hanya Devo dengan izin di nonproduksi: buktikan lanjutan konteks, edit, reply, indikator, chat terkunci, chat siap saat tugas latar berjalan dan korelasi hasil terlambat di satu tab. Perbarui bukti VS2 di `docs/CONTEXT.md`; catat kondisi yang tidak teramati sebagai batas penerimaan.

## 3. VS3 — Pemakaian harian dan pemulihan

- [x] 3.1 Hubungkan `planTaskRecovery` dan checkpoint ke startup serta sambung ulang. Uji restart dengan riwayat, pertanyaan aktif, pengiriman tertunda dan aksi ambigu; pastikan tidak ada prompt ganda, pengiriman riwayat atau peralihan tujuan.
- [x] 3.2 Pulihkan pengiriman per bagian dari hasil tersimpan. Simulasikan kegagalan pasti, hilangnya konfirmasi setelah pengiriman dan batas percobaan; hanya kegagalan pasti yang dicoba ulang tanpa menjalankan Muse lagi.
- [x] 3.3 Tangani logout tanpa navigasi, jeda untuk login manual, draf, jaringan putus dan hilangnya kontrol. Uji sesi tidak pasti, tab hilang, lock aktif dan pemulihan terbatas tanpa proses kedua; periksa log sintetis bebas data privat.
- [x] 3.4 Tinjau kembali pemakaian fungsi bersama dan duplikasi aturan pemulihan. Jalankan `npm run typecheck` dan `npm test` dengan Node 24 pada data terisolasi; minta review independen atas risiko kehilangan data, aksi ganda dan akses saat pemulihan. Selesaikan temuan sebelum integrasi.
- [ ] 3.5 Lengkapi panduan singkat mulai, berhenti, restart dan pemulihan. Tinjau bukti 3.1–3.4 yang masih berlaku setelah VS2. Verifikasi dahulu; ubah kode hanya jika ditemukan masalah nyata.
  - Hanya Devo di nonproduksi berizin: gunakan aplikasi standar pada General privat ↔ tab main profil `01`. Buktikan restart saat percakapan biasa dan saat tugas latar berjalan. Sesi tetap login, tab dan tujuan tetap sama, percakapan bisa berlanjut dan hasil tugas diterima sekali tanpa mengulang riwayat atau instruksi. Minta input asli Owner hanya untuk bukti yang masih kurang setelah uji operator.
  - Jangan logout atau memaksa login ulang di sesi nyata. Untuk logout tanpa navigasi, jeda, pemberitahuan dan kelanjutan setelah login manual, gunakan bukti simulasi terisolasi yang masih valid. Tidak perlu menunggu sesi kedaluwarsa.
  - Cocokkan dengan kartu FT01. Catat bukti live dan simulasi secara terpisah, batas serta referensi commit di `docs/CONTEXT.md`. Tutup FT01 hanya setelah semua kriteria wajib terpenuhi.
