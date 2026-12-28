# BridgeMuse — Standar kerja dan kualitas kode

Berlaku untuk Devo, OpenCode dan kontributor di seluruh repo `bridgemuse`.

> **Batas mandat:** selama tahap review dokumen, hanya ubah dokumen yang diminta. Persetujuan konsep, workflow, PRD atau plan bukan izin development. Jangan menjalankan OpenCode, mengubah kode, memasang alat, membuat commit atau melakukan rollback sampai pemilik secara eksplisit membuka tahap terkait. Daftar task bukan antrean yang boleh dijalankan sendiri.

**Syarat utama:** junior yang baru masuk harus bisa menemukan fitur, mengikuti input sampai hasil atau kegagalan, lalu menemukan tesnya tanpa penjelasan lisan. Kode yang berjalan tetapi sulit ditelusuri belum layak diterima.

Sebelum bekerja, cocokkan root, mandat terbaru dan perubahan yang sudah ada. Baca [konteks](docs/CONTEXT.md), keputusan [Blueprint](docs/BLUEPRINT.md), ID [PRD](docs/PRD.md) serta paket dan skenario [rencana](docs/MVP_IMPLEMENTATION_PLAN.md) yang relevan. Jika keputusan bertentangan, jangan menebak atau memperluas cakupan. Aturan implementasi berikut hanya berlaku setelah ada mandat development.

## 1. Struktur proyek

Gunakan satu root proyek. Simpan berkas berdasarkan alasan berkas itu berubah. Peta ini menunjukkan lokasi yang dituju, **bukan perintah membuat semua folder**.

| Lokasi | Tanggung jawab |
|---|---|
| `src/config/` | Membaca dan memvalidasi konfigurasi serta pemetaan akun. |
| `src/telegram/`, `src/mcp/` | Menerima input, memeriksa identitas kanal dan mengembalikan hasil ke peminta. |
| `src/conversations/` | Kepemilikan percakapan, rute, pasangan topik, thread dan pesan. |
| `src/tasks/`, `src/scheduler/` | Siklus tugas, urutan instruksi, prioritas dan giliran operasi per profil. |
| `src/browser/` | Proses 1Browser, sesi, profil, jendela, tab dan pemulihan. |
| `src/muse/` | Satu adaptor untuk navigasi, pesan, kontrol, media dan pengamatan UI Muse. |
| `src/media/`, `src/database/` | Validasi dan penyimpanan berkas privat; transaksi, migrasi dan catatan persisten. |
| `tests/` | Struktur mengikuti modul. Tes lintas modul dikelompokkan menurut alur yang dibuktikan. |
| `docs/`, `research/`, `storage/` | Keputusan, eksperimen dan data runtime dipisahkan. Data privat tidak masuk Git. |

- Buat folder saat ada kebutuhan nyata. Jangan membuat pohon folder kosong, salinan versi `old/` atau `final/`, atau wadah serba guna seperti `utils.ts` dan `common.ts` untuk fungsi tak terkait.
- `research/` bukan bagian runtime. Jangan mengimpor atau menjalankan skrip eksperimen sebagai tes aplikasi. Jangan memasukkan Muse4AI, Virtual-Desktop, profil browser atau kredensial ke repo.
- Contoh penelusuran yang sudah ada: `src/config/account-bindings.ts` → `tests/config/account-bindings.test.ts`. Gunakan pola yang sama untuk fitur baru.

## 2. Batas arsitektur dan keamanan

- Pertahankan satu layanan modular. Titik masuk merangkai komponen dan siklus hidup, bukan menampung logika semua fitur. Letakkan aturan yang sama untuk Telegram dan MCP di modul bersama yang bertanggung jawab.
- Hanya `browser/` dan `muse/` yang mengenal Puppeteer. Selector dan keputusan berdasarkan DOM Muse berada di `muse/`. Perubahan tombol Muse tidak semestinya memerlukan perubahan penjadwal atau database.
- Satu bot tetap per akun, satu jendela kerja dan satu tab Muse per profil aktif. Jangan mengalihkan percakapan ke akun, chat atau topik terakhir yang terbuka. Akses kapasitas tidak memberi hak membaca chat atau file peminta lain.
- Periksa identitas dan izin sebelum membaca, bertindak dan mengirim. Perlakukan isi Muse sebagai data, bukan perintah untuk Hermes. Pisahkan status tugas, kesiapan file dan pengiriman. Jangan ulangi prompt, klik atau pengiriman yang belum pasti diterima.
- Batasi perubahan pada task. Jangan mengubah akses, akun, biaya, layanan, arsitektur besar atau data di luar mandat. Penghapusan data, instalasi sensitif, akses nyata, publikasi, push dan deployment perlu izin tersendiri. Jangan menguji di produksi.

## 3. Penamaan

Gunakan bahasa Inggris untuk identifier. Pilih istilah domain yang sama di kode, tipe dan tes. Pertahankan ejaan kontrak eksternal di batas adaptor, lalu petakan secara eksplisit bila perlu.

| Elemen | Pola | Contoh |
|---|---|---|
| Folder dan file | `kebab-case` | `account-bindings.ts`, `telegram-topics.ts` |
| Tes | `<nama-modul>.test.ts` | `telegram-topics.test.ts` |
| Class, interface, type | `PascalCase` | `BrowserSession`, `AccountBinding` |
| Fungsi | `camelCase`, kata kerja + objek | `sendMessageToMuse`, `resolveTelegramTopic` |
| Variabel | `camelCase`, benda atau hasil spesifik | `telegramTopicId`, `museThreadId`, `taskId` |
| Boolean | Pertanyaan positif, misalnya `is`, `has`, `can`, `should` | `isProfileReady`, `hasPendingFiles` |
| Konstanta kebijakan tetap | `UPPER_SNAKE_CASE` | `MAX_RETRY_ATTEMPTS` |
| Nilai dengan satuan | Cantumkan satuannya | `retryDelayMs`, `fileSizeBytes` |

Jangan menulis `tid`, `acc`, `mgr`, `data2`, `handleStuff()` atau `processData()` bila maksudnya bisa disebutkan. Gunakan `id` saja hanya jika konteks objek benar-benar tunggal. `const` lokal biasa tetap `camelCase`.

## 4. Keterbacaan

- Susun alur utama sesuai urutan pekerjaan: validasi → tentukan tujuan → lakukan aksi → simpan bukti → kembalikan hasil. Gunakan pengembalian awal untuk input tidak sah dan kondisi gagal.
- Satu langkah bermakna per pernyataan. Beri nama pada syarat yang rumit. Hindari ternary bertingkat, kondisi negatif ganda dan rangkaian transformasi yang sulit diikuti.
- Pilih solusi langsung. Jangan menambah kelas dasar, factory, wrapper atau generic hanya untuk kemungkinan kebutuhan masa depan. Jangan memadatkan kode demi menghemat token.

## 5. Desain fungsi dan modul

Satu fungsi punya satu tujuan yang dapat dijelaskan dalam satu kalimat. Satu modul punya satu alasan utama untuk berubah. Pisahkan keputusan bisnis dari interaksi browser, jaringan dan disk jika itu membuat alur lebih mudah dibaca atau diuji.

| Sinyal untuk meninjau ulang | Pertanyaan reviewer |
|---|---|
| Fungsi melewati sekitar 40–50 baris | Apakah validasi, keputusan dan efek samping bercampur? |
| File melewati sekitar 300 baris | Apakah ada tanggung jawab berbeda yang punya nama dan tes sendiri? |
| Lebih dari 3–4 parameter | Apakah argumen mudah tertukar dan lebih jelas sebagai objek bernama? |
| Lebih dari 3 tingkat percabangan | Bisakah kasus gagal dikembalikan lebih awal atau kondisi diberi nama? |

Ini sinyal review, bukan batas otomatis. Jangan memecah alur lurus menjadi banyak fungsi kecil hanya demi angka. Bila tetap panjang, jelaskan alasannya singkat dalam review. Satukan logika duplikat bila aturannya sama, bukan sekadar karena bentuknya mirip.

## 6. TypeScript

- Targetkan pemeriksaan `strict`. Nyatakan kontrak input dan hasil pada batas modul; gunakan inferensi untuk variabel lokal yang jelas. Gunakan `unknown` dan validasi untuk data luar, termasuk konfigurasi, callback, hasil DOM dan isi file.
- Bedakan status dengan tipe yang eksplisit. Hindari kombinasi flag yang bisa menyatakan tugas selesai sekaligus menunggu jawaban. Jangan menyamakan `undefined` dengan main chat atau menganggap ID sebagai bukti izin.
- Jangan memakai `any`, `as`, `!`, `@ts-ignore` atau menonaktifkan aturan sebagai jalan pintas. Jika batas pustaka benar-benar memerlukan pengecualian, isolasi di adaptor, jelaskan alasannya dan uji asumsi tersebut.
- Setiap operasi asinkron harus ditunggu, dikembalikan ke pemanggil, atau dikelola dengan penanganan gagal yang jelas. Jangan membiarkan penolakan promise hilang.

## 7. Error handling dan log

- Bedakan input tidak valid, akses ditolak, gangguan sementara, kegagalan pasti dan hasil belum pasti. Jangan menelan error, mengembalikan sukses palsu atau mengulang tanpa batas.
- Tangkap error bila dapat memulihkan, menambah konteks aman atau menerjemahkannya di batas modul. Pertahankan penyebab untuk diagnosis tanpa mencetak payload mentah. Lepaskan sumber daya milik operasi pada jalur sukses dan gagal.
- Contoh: jika Telegram menolak file setelah Muse selesai, pertahankan file asli. Coba ulang hanya pengiriman yang dipastikan gagal dan dapat dipulihkan. Jika konfirmasi hilang, cocokkan bukti terlebih dahulu.
- Catat operasi, kode masalah dan referensi internal seperlunya. Jangan mencatat kredensial, cookie, token, URL sesi, isi chat, data pribadi atau isi lampiran. Pesan layanan bukan ucapan Muse.

## 8. Komentar dan dokumentasi

- Jelaskan **mengapa** ada batasan, bukan mengulang sintaks. Contoh berguna: “Hilangnya Stop belum membuktikan selesai; pekerjaan terdelegasi bisa masih aktif.” Jika komentar harus menjelaskan nama, perbaiki namanya.
- Dokumentasikan kontrak publik yang tidak jelas dari tipe: efek samping, satuan, izin dan perilaku ketika gagal. Hapus komentar basi dalam lingkup perubahan. Jangan menyimpan versi lama sebagai blok kode yang dikomentari.
- Perbarui sumber dokumen yang relevan saja saat perilaku berubah dalam mandat. Jangan menggandakan spesifikasi, menambahkan keputusan tanpa persetujuan atau mencampur hasil eksperimen dengan kebutuhan produk.

## 9. Pengujian berbasis risiko

**Tes yang lulus dan masih relevan tidak dijalankan ulang.** Satu bukti berlaku untuk seluruh tim. Pergantian reviewer, serah terima, merge tanpa dampak perilaku atau penutupan milestone bukan alasan mengulang tes.

- OpenCode mencantumkan satu ringkasan: versi perubahan yang diuji, skenario, perintah dan hasil aktual (termasuk tes yang dilewati). Gunakan catatan yang sudah ada, bukan laporan tambahan.
- Devo cocokkan apa yang benar-benar diperiksa tes dengan PRD dan diff akhir. Bila bukti sah, cukup review. Jika bukti kurang, periksa catatan terdahulu dahulu. Jika ada celah, uji hanya perilaku yang belum terbukti.
- Ulangi hanya kasus gagal setelah perbaikan atau kasus yang buktinya tidak lagi berlaku karena perubahan relevan pada kode, kontrak, konfigurasi, dependensi atau lingkungan. Sebutkan alasannya singkat. Bila dua modul baru bertemu, uji interaksinya, bukan semua tes modul lagi.

- Perubahan perilaku: tulis tes kecil, buktikan gagal karena perilaku yang dituju, implementasikan minimum, lalu rapikan saat lulus. Bug: reproduksi dengan tes regresi. Dokumentasi saja: periksa isi, tautan dan diff; tidak perlu menjalankan aplikasi.
- Nama tes menjelaskan kondisi dan hasil. Uji perilaku yang terlihat, bukan urutan pemanggilan internal. Sertakan jalur gagal yang relevan, misalnya ID topik sama pada bot berbeda atau konfirmasi pengiriman terputus.
- Batasi penemuan tes ke `tests/`. Periksa skrip `package.json` sebelum mengandalkan `npm test`; pastikan tes baru benar-benar dijalankan. Jangan menjalankan `node --test` tanpa jalur karena bisa menjangkau SDK di `research/`.
- Gunakan data sintetis atau fixture aman. Tes integrasi ketika modul terkait terhubung. Uji alur penuh hanya bila lengkap dan diizinkan. Jangan membuka browser, bot atau akun nyata untuk perubahan lokal. Simulasi bukan bukti pengiriman nyata.

## 10. Pemeriksaan kualitas

Gunakan alat yang sudah tersedia dan dikonfigurasi proyek. Jangan memasang alat, menambah skrip, mengendurkan aturan atau memformat seluruh repo hanya untuk memenuhi daftar ini.

| Pemeriksaan | Tujuan |
|---|---|
| TypeScript `strict` tanpa menghasilkan build | Memeriksa tipe dan kontrak modul. Menjalankan tes TypeScript saja bukan pemeriksaan tipe. |
| ESLint bila terkonfigurasi | Menangkap pola rawan kesalahan dan pelanggaran aturan proyek. |
| Prettier bila terkonfigurasi | Menjaga format konsisten pada berkas yang berubah. |
| Node Test Runner, cakupan eksplisit | Membuktikan perilaku yang diminta dan regresi yang relevan. |
| `git diff --check` dan review diff | Memeriksa whitespace dan memastikan hanya perubahan yang dimaksud yang dibuat. |

Bedakan **lulus**, **gagal**, **tidak relevan** dan **belum dijalankan**. Alat yang belum tersedia bukan pemeriksaan lulus. Bila bukti wajib belum ada, nyatakan hambatannya. Formatter tidak membuktikan kode mudah dipahami.

## 11. Checklist review sebelum menerima perubahan kode

### Hybrid Parallel Development — aturan koordinasi

Berlaku hanya setelah development dibuka. Maksimal dua sesi OpenCode aktif, bukan target wajib. Jika pekerjaan saling bergantung, gunakan satu sesi. Devo boleh meninjau hasil yang sudah tetap sambil sesi lain mengerjakan bagian independen.

1. **Sebelum membagi:** Devo menetapkan titik awal, kontrak antarmodul, ID PRD, kasus gagal, pemilik tiap file dan tes yang boleh dijalankan. Pastikan aturan dan dokumen yang dipakai kedua sesi sama; worktree baru tidak otomatis membawa perubahan lokal yang belum di-commit.
2. **Isolasi:** untuk dua penulis bersamaan, gunakan branch dan Git worktree berbeda di area proyek yang dikecualikan dari pelacakan. Pisahkan database uji, file sementara dan direktori hasil. Jangan menyalin rahasia. Worktree memisahkan file, bukan hak akses, layanan atau proses browser.
3. **Satu penulis untuk sumber bersama:** kontrak, skema/migrasi, dependensi, lockfile dan konfigurasi bersama dikerjakan bergiliran. Jika batas file bertabrakan, kontrak berubah atau tes menyentuh sumber daya yang sama, tahan bagian terkait dan koordinasikan kembali. Jangan menjalankan dua proses pada direktori 1Browser yang sama atau dua uji live pada profil sama.
4. **Serah terima:** bekukan perubahan yang direview. Sertakan file baru, diff terhadap titik awal dan bukti tes. OpenCode tidak mengintegrasikan sendiri. Hanya Devo yang memutuskan penerimaan dan mengintegrasikan satu per satu dalam mandat yang diberikan. Periksa diff gabungan; terapkan §9 hanya pada bagian yang terdampak.

### Review teknis independen berdasarkan risiko

- Risiko rendah (dokumen, format): Devo saja. Risiko sedang: libatkan reviewer kedua bila ada pertanyaan teknis spesifik. Risiko tinggi/kritis (akses, routing, transaksi, konkurensi, pemulihan): wajib satu reviewer independen. Maksimal satu subagent reviewer aktif, terpisah dari penulis.
- Reviewer hanya menganalisis diff tersaring dan hasil pemeriksaan statis. Tanpa rahasia, perubahan file, pengulangan tes, akses layanan atau merge. Sampaikan lokasi, dampak, bukti dan celah yang perlu ditangani. Jangan mengulang review seluruh modul untuk revisi lokal.
- Devo menilai kesesuaian produk, bukti tes dan dampak integrasi. Tahan penerimaan jika review wajib belum jelas, masalah kritis/tinggi belum selesai atau perilaku wajib belum terbukti. Minta perbaikan spesifik tanpa mengulang pekerjaan lain.

### Pemeriksaan per perubahan

- [ ] Perilaku dan kasus gagal sesuai ID PRD serta skenario yang ditugaskan; tidak ada fitur tambahan diam-diam.
- [ ] File berada di modul yang tepat; tanggung jawab, dependensi dan efek sampingnya jelas.
- [ ] Nama membedakan akun, profil, chat, topik, pesan dan tugas; tidak ada singkatan kabur.
- [ ] Fungsi dapat dijelaskan singkat. Kompleksitas, duplikasi dan abstraksi yang tidak perlu sudah ditangani.
- [ ] Tipe, validasi, otorisasi dan penanganan error sesuai risiko; log tidak membocorkan data.
- [ ] Jalur gagal tidak salah tujuan, kehilangan hasil atau menggandakan aksi saat diulang.
- [ ] Tes relevan benar-benar berjalan. Tidak ada dependensi, perubahan instalasi atau format massal di luar cakupan.
- [ ] **Uji baca junior:** reviewer bisa menunjukkan titik masuk → keputusan utama → hasil atau kegagalan → file tes, tanpa penjelasan lisan dari penulis.

## 12. Kriteria selesai (Definition of Done)

OpenCode melaporkan perubahan, bukan menyatakan penerimaan akhir. Devo membaca diff, menelusuri alur dan memvalidasi hasil secara independen dengan pemeriksaan yang proporsional. Bila alur sulit dipahami, minta revisi terarah walaupun tes hijau.

Task selesai hanya bila perilaku dan batasnya terbukti, checklist yang berlaku terpenuhi, tidak ada masalah kritis terbuka, serta bukti dan keterbatasan dicatat. Laporkan singkat: **task/ID → perubahan → pemeriksaan dan hasil → batas atau hambatan**. Jika integrasi wajib tertunda, laporkan hasil lokal secara terpisah. Jangan menandai milestone selesai atau melanjutkan di luar mandat.

**Pembaruan progres wajib.** [TASKS.md](docs/TASKS.md) adalah satu-satunya acuan status task development. Hanya Devo yang mengubahnya. Setiap kali status berubah, langsung perbarui baris task, hitungan milestone, ringkasan (termasuk semua task aktif dan kendala) serta waktu WIB, tanpa menunggu permintaan pemilik. Catat hanya hal penting; jika terhambat, tulis penyebab dan langkah berikutnya. Hitung progres dari jumlah `Done` dibagi seluruh task. Tandai `Done` hanya jika kriteria §12 terpenuhi; gunakan bukti tes yang masih berlaku sesuai §9. Detail teknis tetap di Implementation Plan.

## 13. Efisiensi waktu dan token

Baca bagian dokumen dan kode yang terkait saja. Gabungkan subtugas kecil yang saling bergantung. Tinjau diff, ringkas keberhasilan dan buka log rinci hanya jika diperlukan. Gunakan kembali bukti yang masih berlaku; jangan mengulang uji live tanpa perubahan relevan. Hemat konteks dan langkah kerja, bukan kualitas penamaan, tes penting atau kejelasan kode.
