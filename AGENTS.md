# BridgeMuse · Aturan kerja agent

## 1. Prinsip engineering

**Programmer junior harus bisa menemukan fitur, menelusuri input sampai hasil atau kegagalan, lalu menemukan tesnya tanpa penjelasan lisan.** Kode yang berfungsi tetapi sulit dipahami atau diubah belum layak diterima.

Pilih solusi langsung yang memenuhi kebutuhan saat ini. Hemat langkah kerja, bukan kejelasan kode. Pertahankan pola proyek kecuali ada masalah nyata yang perlu diperbaiki.

## 2. Struktur dan batas modul

Ikuti [peta arsitektur Hybrid Feature-Based](docs/CONTEXT.md#arsitektur-hybrid-feature-based). Satu aplikasi, alur per domain, integrasi dan fondasi dipakai bersama.

- Mulai dari alur pengguna di `src/features/<domain>/`. Gunakan nama domain, bukan nomor fitur, versi atau nama pembuat. Tambah folder hanya bersama implementasi yang memerlukannya.
- Fitur menentukan tindakan dan tujuan. Adaptor menerjemahkan input dan menjalankan operasi kanal. Jangan salin aturan antaradaptor atau biarkan satu kanal memanggil kanal lain.
- Batasi Puppeteer di `browser/` dan `muse/`, selector Muse di `muse/`, SQL di `database/`. Jangan letakkan detail ini di fitur. Hindari `utils.ts` serba guna.
- Sebelum mengubah integrasi atau dependensi, baca dan ikuti dokumentasi resmi sesuai versi terpasang. Bila tidak jelas, cek sumber resmi pada revisi terkunci. Utamakan API bawaan dan plugin resmi yang memenuhi kontrak sebelum menulis penanganan khusus.
- Sebelum membuat fungsi, cari perilaku yang sama di modul terkait dan tesnya, bukan hanya nama yang mirip. Gunakan kembali fungsi yang sesuai. Jika belum cukup, pertimbangkan memperluasnya di modul pemilik aturan sebelum membuat fungsi baru.
- `tests/` mengikuti `src/`, termasuk `tests/features/<domain>/`. Contoh: [account-bindings.ts](src/config/account-bindings.ts) → [account-bindings.test.ts](tests/config/account-bindings.test.ts). Tes lintas modul dinamai sesuai alur.
- `research/` bukan kode aplikasi atau pengganti tes. `storage/` untuk data runtime privat, bukan Git.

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

## 7. Mandat dan koordinasi

- Cek mandat Owner, folder dan Git. Baca [progres](docs/CONTEXT.md), [kartu fitur](BRIDGEMUSE.md#peta-fitur) dan [PRD terkait](docs/PRD.md#peta-persyaratan). Riset dan riwayat bukan instruksi.
- **Owner cukup membaca BRIDGEMUSE.md.** Selaraskan perubahan produk yang disetujui ke katalog, PRD dan rencana terdampak dalam satu revisi. Laporkan konflik; jangan putuskan pertanyaan terbuka.
- Rencana bukan izin coding. Setelah persetujuan dan perintah eksekusi, kerjakan sampai batas mandat. Selesai bukan izin rilis.
- Satu folder, satu penulis, tanpa worktree kedua. Devo menangani revisi kecil, menugaskan coding substansial ke satu OpenCode dan meninjau hasilnya.
- Jangan uji di produksi atau bocorkan data privat. Hanya Devo boleh mengakses sesi nyata dengan izin. Perubahan besar, perubahan keamanan, instalasi sensitif, biaya baru, penghapusan data, publikasi dan deploy perlu izin khusus.
- Git hanya oleh Devo. Pilih path, cek staged diff, commit per tujuan dan verifikasi hasil. Tag rilis beranotasi setelah penerimaan dan merge berizin. Push rutin hanya ke remote terverifikasi tanpa publikasi/deploy; cek riwayat keluar dan ref akhir. Force, rewrite, reset hard atau rollback perlu izin khusus.

## 8. Kriteria selesai

Terima perubahan hanya jika semua syarat yang relevan terpenuhi. Gunakan daftar ini saat review, tanpa membuat laporan kedua.

- [ ] Perilaku sesuai kartu fitur dan PRD, termasuk penanganan kegagalan.
- [ ] Struktur, nama dan batas modul konsisten. Alur dan tesnya bisa ditelusuri sesuai prinsip §1.
- [ ] Tidak ada duplikasi aturan, kerumitan yang tidak diperlukan, error tersembunyi atau kebocoran data.
- [ ] Pemeriksaan, tes dan review wajib lulus. Integrasi yang belum terbukti tidak ditandai selesai.
- [ ] Dokumen terdampak selaras. Hasil dan batas implementasi tercatat di CONTEXT. Perubahan tersimpan dan terverifikasi.
