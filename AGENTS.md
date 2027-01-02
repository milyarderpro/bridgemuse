# BridgeMuse · Aturan kerja agent

## 1. Prinsip engineering

**Programmer junior harus bisa menemukan fitur, menelusuri input sampai hasil atau kegagalan, lalu menemukan tesnya tanpa penjelasan lisan.** Kode yang berfungsi tetapi sulit dipahami atau diubah belum layak diterima.

Pilih solusi langsung yang memenuhi kebutuhan saat ini. Hemat langkah kerja, bukan kejelasan kode. Pertahankan pola proyek kecuali ada masalah nyata yang perlu diperbaiki.

## 2. Struktur dan batas modul

Gunakan arsitektur Hybrid Feature-Based. `app.ts` merangkai layanan dan mengatur siklus hidupnya. `telegram/` dan `mcp/` menangani kanal, `config/` memvalidasi konfigurasi dan akses, `recovery/` memulihkan pekerjaan, dan `cli/` memuat perintah operasional.

- Mulai dari alur pengguna di `src/features/<domain>/`. Gunakan nama domain, bukan nomor fitur, versi atau nama pembuat. Tambah folder hanya bersama implementasi yang memerlukannya.
- Fitur menentukan tindakan dan tujuan. Adaptor menerjemahkan input dan menjalankan operasi kanal. Jangan salin aturan antaradaptor atau biarkan satu kanal memanggil kanal lain.
- Batasi Puppeteer di `browser/` dan `muse/`, selector Muse di `muse/`, SQL di `database/`. Jangan letakkan detail ini di fitur. Hindari `utils.ts` serba guna.
- Sebelum mengubah integrasi atau dependensi, baca dan ikuti dokumentasi resmi sesuai versi terpasang. Bila tidak jelas, cek sumber resmi pada revisi terkunci. Utamakan API bawaan dan plugin resmi yang memenuhi kontrak sebelum menulis penanganan khusus.
- Sebelum membuat fungsi, cari perilaku yang sama di modul terkait dan tesnya, bukan hanya nama yang mirip. Gunakan kembali fungsi yang sesuai. Jika belum cukup, pertimbangkan memperluasnya di modul pemilik aturan sebelum membuat fungsi baru.
- `tests/` mengikuti `src/`, termasuk `tests/features/<domain>/`. Contoh: [account-bindings.ts](src/config/account-bindings.ts) → [account-bindings.test.ts](tests/config/account-bindings.test.ts). Tes lintas modul dinamai sesuai alur.
- `archive/` dan `research/` hanya untuk referensi historis. Jangan mengambil mandat, izin atau persyaratan aktif dari sana. `storage/` untuk data runtime privat, bukan Git.

## 3. Penamaan

Gunakan bahasa Inggris dan istilah domain yang sama di kode, tipe dan tes. Pertahankan ejaan API eksternal di batas adaptor.

| Elemen | Aturan | Contoh |
|---|---|---|
| Folder, file, tes | `kebab-case`, tes `<modul>.test.ts` | `browser/browser-session.ts`, `browser-session.test.ts` |
| Class, interface, type | `PascalCase` | `BrowserSession`, `AccountBinding` |
| Fungsi | `camelCase`, kata kerja + objek | `validateAccountBindings` |
| Variabel dan konstanta lokal | `camelCase`, jelaskan objek dan satuan | `telegramTopicId`, `retryDelayMs`, `fileSizeBytes` |
| Boolean | Pertanyaan positif: `is`, `has`, `can`, `should` | `isProfileReady`, `hasPendingFiles` |
| Konstanta kebijakan tetap | `UPPER_SNAKE_CASE` | `MAX_RETRY_ATTEMPTS` |

Hindari `tid`, `data2` atau `processData()` bila nama bisa menjelaskan maksudnya. Bedakan ID akun, percakapan, pesan dan tugas.

## 4. Keterbacaan dan desain

- Satu fungsi punya satu tujuan, satu modul punya satu tanggung jawab utama. Pisahkan keputusan dari akses browser, jaringan dan disk agar bisa diuji.
- Tulis alur utama sesuai urutan kerja: validasi → tentukan tujuan → jalankan aksi → simpan hasil → kembalikan respons. Tangani kasus gagal lebih awal.
- Beri nama pada kondisi rumit. Hindari percabangan dalam, ternary bertingkat dan parameter yang mudah tertukar. Gunakan objek bernama bila membantu.
- Jika satu perubahan sederhana menyentuh banyak tempat, tinjau batas modul dan duplikasi. Satukan aturan yang sama, bukan sekadar kode yang mirip.
- Jangan membuat abstraksi untuk kebutuhan hipotetis atau memecah fungsi hanya demi jumlah baris. Komentar menjelaskan alasan, batasan atau efek samping yang tidak jelas dari kode.

## 5. TypeScript dan kegagalan

- Pertahankan `strict`. Validasi input luar sebagai `unknown` di batas modul. Jangan memakai `any`, `as`, `!` atau `@ts-ignore` untuk membungkam kesalahan tipe.
- Nyatakan status yang saling eksklusif dengan tipe yang jelas. Bedakan input salah, akses ditolak, kegagalan sementara, kegagalan pasti dan hasil yang belum diketahui.
- Tunggu, kembalikan atau tangani setiap Promise. Jangan telan error atau laporkan sukses palsu. Pertahankan penyebab dan lepaskan sumber daya yang dimiliki operasi pada jalur sukses maupun gagal.
- Batasi percobaan ulang. Jika hasil aksi belum pasti, periksa aksi asal sebelum mengulang. Log cukup berisi operasi, kode masalah dan referensi internal, tanpa rahasia, URL sesi, isi chat atau file privat.

## 6. Pengujian dan review

- Periksa diff dan file baru. Untuk dokumen, cek isi dan tautan. Untuk kode, jalankan `npm run typecheck` dan tes terkait dengan data sintetis. Uji jalur sukses dan kegagalan yang relevan; gunakan kembali bukti yang masih berlaku.
- Saat review, telusuri alur yang berubah dari input sampai hasil dan tesnya. Bandingkan perubahan dengan modul terkait dan rapikan duplikasi aturan sebelum menyatakan fitur selesai. Jika fungsi bersama berubah, uji juga alur lain yang terdampak.
- Risiko tinggi seperti akses tanpa izin, salah tujuan, kehilangan data atau aksi ganda wajib mendapat review independen. Simulasi tidak menggantikan integrasi yang disyaratkan.

**Izin uji nyata FT01:** Owner mengizinkan agen pelaksana FT01 menggunakan profil browser Muse asli dan bot Telegram privat yang dikonfigurasi di nonproduksi. Lakukan tindakan yang diperlukan untuk riset dan pengujian FT01, termasuk uji berulang, tanpa meminta izin ulang dalam lingkup ini sampai izin dicabut.

- **Jangan logout dari Muse atau melakukan tindakan yang dapat menghapus sesi login**, termasuk menghapus cookie autentikasi atau mereset profil. Jika sesi kedaluwarsa sendiri, minta Owner login manual.
- Pastikan profil, bot dan chat privat tujuan benar serta hanya satu pelaksana memakai sesi. Patuhi batas §7. Catat hasil uji nyata terpisah dari simulasi, termasuk kegagalan dan skenario yang belum terbukti, tanpa data privat.

## 7. Alur kerja Matt Pocock

[BRIDGEMUSE.md](BRIDGEMUSE.md) adalah satu-satunya dokumen yang perlu dibaca Owner. Catat keputusan produk yang disepakati, status fitur dan batas yang berdampak pada Owner di sana. Gunakan GitHub Issues untuk spesifikasi yang siap diterbitkan, tiket, dependensi dan status pekerjaan teknis. Ikuti cakupan permintaan Owner. Pilih jalur sesuai pekerjaan:

- **Ide atau fitur:** gunakan `/grill-with-docs` untuk memperjelas keputusan terbuka, `/to-spec` untuk menerbitkan spesifikasi dan `/to-tickets` untuk membaginya menjadi tiket yang masing-masing bisa diuji dari ujung ke ujung.
- **Issue masuk:** gunakan `/triage` untuk memeriksa laporan, meminta informasi dan menentukan kesiapan. Bedakan pekerjaan agen dan manusia sesuai [label triage](docs/agents/triage-labels.md).
- **Tugas terarah:** gunakan `/implement` untuk spesifikasi atau tiket yang dipilih. Baca tiket beserta spesifikasi induknya, gunakan `/tdd` sebelum mengubah perilaku, jalankan seluruh rangkaian tes di akhir, commit di branch kerja dan tinjau dengan `/code-review`. Commit perbaikan secara terpisah.
- **Seluruh spesifikasi bertiket:** gunakan `/implement-spec`. Kerjakan tiket tanpa penghambat secara paralel dengan subagen, branch dan worktree terpisah per tiket. Gunakan `/tdd`, gabungkan hasil ke branch integrasi, lalu jalankan `/code-review` atas keseluruhan perubahan. Bersihkan worktree buatan sendiri setelah hasilnya aman.

Permintaan menjalankan skill mencakup operasi Git lokal dan GitHub yang diperlukan skill itu. Verifikasi tujuan, periksa diff dan sertakan hanya perubahan terkait. Minta izin khusus untuk merge ke branch utama, rilis, deploy, perubahan destruktif, instalasi sensitif, perubahan keamanan dan biaya baru. Jaga data privat; uji sesi nyata hanya di nonproduksi dengan izin eksplisit untuk pelaksana dan lingkup uji.

## 8. Kriteria selesai

Terima perubahan hanya jika semua syarat yang relevan terpenuhi. Gunakan daftar ini saat review, tanpa membuat laporan kedua.

- [ ] Hasil memenuhi kriteria penerimaan tugas, termasuk penanganan kegagalan. Laporkan konflik dengan [katalog](BRIDGEMUSE.md#peta-fitur) kepada Owner.
- [ ] Struktur, nama dan batas modul konsisten. Alur dan tesnya bisa ditelusuri sesuai prinsip §1.
- [ ] Tidak ada duplikasi aturan, kerumitan yang tidak diperlukan, error tersembunyi atau kebocoran data.
- [ ] Pemeriksaan, tes dan review wajib lulus. Integrasi yang belum terbukti tidak ditandai selesai.
- [ ] Perbarui dokumen yang terdampak. Catat hasil, bukti dan batas implementasi di tiket atau PR terkait. Untuk `/implement-spec`, gunakan referensi penutup di PR atau tutup tiket yang terpenuhi bila tanpa PR.

## Agent skills

### Issue tracker

Kelola issue BridgeMuse di GitHub Issues. Lihat [panduan tracker](docs/agents/issue-tracker.md).

### Triage labels

Gunakan lima label standar untuk triage. Lihat [pemetaan label](docs/agents/triage-labels.md).

### Domain docs

BridgeMuse memakai satu konteks (single-context). Sebelum eksplorasi, baca [panduan domain](docs/agents/domain.md).
