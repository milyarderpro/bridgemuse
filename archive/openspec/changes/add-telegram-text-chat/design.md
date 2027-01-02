> **ARSIP — referensi historis saja.** Instruksi, izin dan status di dokumen ini tidak berlaku untuk pekerjaan baru.

# Design

## Context

Lihat [motivasi](proposal.md) dan [kontrak percakapan](specs/telegram-text-chat/spec.md). Layanan bot sudah menghubungkan Telegram dan Muse. [Diagnostik A–D dan rujukan resmi](../../../docs/FT01.md) membedakan satu putaran berhasil dari startup standar, recovery store lama dan penerimaan berulang yang belum terbukti. [Riset 005](../../../../research/spikes/005-mirror/README.md) menemukan ID pesan dan giliran pada sampel terbatas, bukan jaminan kestabilan untuk semua chat atau sesudah restart.

## Goals / Non-Goals

**Goals:** Satukan penerimaan update, klaim aksi, observasi dan pengiriman dalam satu aplikasi modular. Pisahkan bukti penerimaan prompt, kesiapan editor untuk giliran berikutnya, kemajuan tugas dan konfirmasi Telegram.

**Non-Goals:** Tidak mengubah CLI menjadi bot, membuat antrean kerja Owner, memindahkan penyimpanan ke layanan lain, menambah tab pemantauan atau mengotomasi login. Tidak memasang layanan produksi dalam perubahan ini.

## Decisions

### Dasar keputusan VS2

Sebelum mengubah kode, pisahkan fakta yang teramati pada Muse, jaminan dokumentasi resmi, hipotesis dan hal yang belum diketahui. Nilai kesiapan chat dan hubungan antarpesan secara terpisah. Urutan kedatangan saja tidak membuktikan bahwa pesan berikutnya menjawab instruksi terakhir: Muse bisa memulai percakapan atau menyelesaikan tugas lama. Jika bukti belum cukup, catat celahnya dan teliti sinyal yang diperlukan, bukan menebak dari pola teks.

Pertahankan bagian yang sudah memenuhi kontrak. Jika bukti bertentangan dengan desain, revisi keputusan terkait sebelum implementasi. Pada verifikasi 2.5, Devo menguji perilaku Muse dan pengiriman lebih dulu; minta input biasa Owner hanya untuk membuktikan alur privat yang belum teruji.

### Stabilisasi FT01

- Ikuti urutan dan dokumentasi versi terpasang di [rencana FT01](../../../docs/FT01.md). Bandingkan IPv4 khusus klien dengan default tanpa mengubah jaringan VPS. Ukur percobaan koneksi baru, penggunaan kembali dan polling secara terpisah. Pilih satu mekanisme retry terbatas per operasi; jangan memasang auto-retry global pada pengiriman.
- Bedakan kegagalan sebelum kirim yang terbukti, `retry_after`, penolakan permanen dan efek ambigu. Pertahankan bukti per bagian, pisahkan aksi tertahan dari kesiapan chat hanya setelah pemeriksaan benturan. Klaim ambigu tidak boleh disimpulkan sukses dari probe terpisah.
- Deklarasikan `puppeteer-core` langsung dan kunci versi kompatibel SDK. Reuse saat restart hanya melalui kontrol terverifikasi; koneksi diagnostik ke endpoint bukan bukti kepemilikan. Ukur bangun idle terpisah sebelum optimasi. Uji akhir lewat entri standar tanpa penggantian store, workspace atau opsi jaringan sementara.

### 1. Satu proses, dua batas integrasi

`src/app.ts` merangkai layanan TypeScript strict di Node.js 24, membuka store, memulihkan keadaan, lalu menjalankan satu konsumen grammY long polling. Saat berhenti, hentikan penerimaan, simpan status aksi dan lepaskan sumber daya milik aplikasi. Long polling dipilih dibanding webhook karena tidak perlu endpoint publik. Token dari konfigurasi privat, bukan kode, argumen CLI atau log. Cocokkan identitas bot aktual dengan konfigurasi sebelum memproses update.

`src/telegram/` memeriksa bentuk update, identitas kanal dan rute General; gunakan `compileAccountAccess().resolveTelegramBinding` dan `conversationRoutes` untuk otorisasi dan pemetaan, bukan daftar akses baru. `src/features/messaging/` memutuskan aksi dan tujuan. `src/muse/` satu-satunya pemilik selector. Gunakan sesi kelolaan 1Browser SDK + Puppeteer Core di Xfce `:90`, profil `01`. Jangan membangun kontrol browser kedua.

### 2. Putuskan terima atau tolak sebelum menunggu hasil

Kunci input berdasarkan bot dan update, kaitkan ID pesan asal dengan `requestId` pada rute yang sah. Catat keputusan secara persisten sebelum mengakui update, termasuk penolakan agar pengiriman ulang update sibuk tidak berubah menjadi instruksi baru. Jangan menunggu jawaban Muse di handler polling: cek slot segera, bukan menumpuk handler sampai chat siap. Bila slot terpakai, tolak sebelum percobaan. Bila bukti sesi atau tujuan tidak jelas, tahan dan laporkan kendala, bukan pesan sibuk palsu.

Pada slot bebas, periksa sesi terkini, editor, draf, main dan bukti chat dapat menerima input. Ambil baseline pesan, catat tugas serta klaim prompt sebelum aksi, lalu cocokkan kemunculan pesan keluar baru pada giliran itu. Tidak ada transaksi SQLite terbuka selama I/O. Setelah kegagalan tak pasti, jangan bebaskan jalur untuk replay. Status `queued` internal bukan izin menjalankan pesan yang telah ditolak.

`expectFirstReadyTask` dalam `action-claims.ts` kini menolak semua tugas terdahulu yang belum terminal. Jangan menghapus guard global atau menandai tugas latar selesai. Khusus prompt General, izinkan melewati tugas lama hanya dengan bukti prompt lama diterima, giliran teridentifikasi, tidak ada pengiriman bertabrakan dan chat kembali menerima input. Simpan bukti pelepasan slot terpisah dari status hasil; validasi ulang kondisi database secara atomik lewat `claimAction`. Pertahankan perlindungan rute lain, aksi ambigu dan urutan. Jika status tak pasti, rekonsiliasi sebelum aksi baru yang berpotensi bertabrakan.

### Jalur aktif FT01

Gunakan satu `BrowserSession`, profil `01` dan tab main yang sudah diverifikasi. Lakukan pemeriksaan penuh saat startup atau ketika kepemilikan, identitas maupun koneksi berubah. Gunakan bukti sesi aktif dan validasi murah yang segar sebelum efek; jangan lewati pemeriksaan login, target, draf, editor, rute dan klaim. Hindari rangkaian SDK dan inventaris jendela yang sama untuk tiap pembacaan. Pantau perubahan pada tab yang sama. Gangguan pembacaan setelah balasan terkirim tidak membatalkan bukti pengiriman atau pelepasan slot. Periksa kesiapan terkini sebelum menerima giliran berikut; bedakan dari efek yang belum terkonfirmasi. Tanpa komponen baru.

Ukur dua arah dengan jam monoton VPS: penerimaan update oleh bridge sampai prompt baru tampak di Muse; perubahan teks Muse yang teramati sampai Telegram mengonfirmasi kirim/edit. Sertakan waktu deteksi bila tersedia, pisahkan waktu berpikir Muse dan laporkan batas pengukuran. Minimalkan latensi yang terukur tanpa melemahkan pemeriksaan atau keandalan. Durasi bukan syarat kelulusan. Jangan gunakan waktu tampilan Muse atau menyimpan teks privat dalam log.

### 3. Amati pesan, bukan sekadar teks terakhir

Di tab yang sama, gunakan snapshot awal dan pembacaan ulang saat DOM berubah. `MutationObserver` menjadi pemicu, bukan bukti penerimaan atau penyelesaian. Pasang ulang setelah navigasi dan cocokkan snapshot dengan checkpoint saat tersambung kembali. Bedakan pesan asli dari menu dan aktivitas berdasarkan role dan struktur chat. Cocokkan rute, ID giliran, ID pesan, posisi dan peran; teks identik atau posisi terakhir saja tidak cukup. Tahan hasil yang ambigu untuk pemeriksaan, jangan tempelkan ke giliran terbaru.

Gunakan `messageRecords.saveMessage` untuk versi dan posisi, `deliveryRecords` untuk versi dan bagian serta klaim pengiriman per aksi. Simpan pasangan pesan asal dan ID Telegram per bagian lintas versi untuk reply dan edit. Bagi teks polos sesuai batas Telegram tanpa merusak karakter. Kirim berurutan; edit bagian terdampak, tambahkan bagian baru atau hapus hanya bagian bot yang sudah berlebih dan terbukti milik pesan itu. Bila operasi tidak dimungkinkan, laporkan kendala; jangan mengirim salinan penuh sebagai pengganti diam-diam. Pertahankan pemetaan balasan yang tersedia di kedua sisi.

Perbarui `sendChatAction(typing)` hanya saat menunggu teks aktif. Hentikan pembaruan saat chat siap, menunggu Owner, gagal atau hanya tugas latar tersisa. Kegagalan indikator tidak memengaruhi klaim. Pisahkan pemberitahuan layanan dari teks Muse.

### 4. Pulihkan dari bukti tersimpan

Gunakan `planTaskRecovery` dan `recordTaskCheckpoint`, bukan pemutaran ulang semua update. Periksa otorisasi, keadaan browser, login terkini termasuk perubahan tanpa navigasi, tujuan, pesan dan klaim. Jeda untuk login manual hanya saat logout terkonfirmasi. Tunggu jaringan dan batasi pemulihan halaman. Putus kontrol bukan bukti proses mati. Jangan mengambil sesi asing, menutup tab pengguna atau menghapus lock.

Untuk prompt atau pengiriman tanpa konfirmasi, cocokkan bukti aksi asal; jika tidak cukup, simpan status tidak pasti dan tahan untuk pemeriksaan. Jangan menganggap Telegram dapat mengambil riwayat sembarang. Hanya kegagalan pasti yang boleh dicoba ulang secara terbatas dari data tersimpan. Jangan panggil Muse lagi untuk memperbaiki pengiriman Telegram.

## Risks / Trade-offs

- [Perubahan DOM atau sesi lama] → verifikasi kontrol unik dan sinyal login terbaru; hentikan aksi bila meragukan. Owner memastikan akun benar saat login, bukan pencocokan identitas native.
- [ID giliran atau sinyal kesiapan tidak stabil] → verifikasi di lingkungan uji berizin, termasuk hasil terlambat. Tanpa bukti, catat alur belum lulus; jangan longgarkan kriteria.
- [Koneksi terputus setelah efek eksternal] → menahan aksi ambigu dapat memerlukan pemeriksaan manual, tetapi menghindari kiriman ganda. Gunakan log kode masalah dan referensi internal saja.

## Migration Plan

Pertahankan grammY dan kunci dependensi langsung di lockfile. Gunakan SQLite `node:sqlite` yang ada; bila belum terwakili, tambahkan pemetaan penerimaan update, bukti pelepasan slot dan pasangan pesan lewat migrasi kompatibel di `database/`. Data lama tanpa bukti tidak dianggap aman untuk dikirim ulang. Uji database baru dan salinan sintetis skema lama. Untuk menghentikan uji, hentikan poller dan pertahankan database serta klaim; kembali ke CLI lama hanya jika kompatibilitas sudah teruji. Jangan memulihkan snapshot lama untuk memutar ulang efek eksternal. Deployment dan rollback lingkungan nyata memerlukan izin tersendiri.
