# BridgeMuse — Blueprint MVP

**Status: Acuan keputusan MVP · [PRD](PRD.md) dan [rencana MVP](MVP_IMPLEMENTATION_PLAN.md) · [progres aktif](CONTEXT.md)**
**Pembaruan terakhir: 29 Desember 2026 · Revisi 25**

BridgeMuse menghubungkan pemilik lewat Telegram dan para agen Hermes lewat MCP langsung ke Meta Muse AI. Pemilik menyiapkan akun di 1Browser. Bridge mengirim instruksi, memantau pekerjaan, lalu mengembalikan jawaban dan file ke pihak yang meminta.

**Keputusan utama: satu agen Hermes bisa memberi tugas ke beberapa akun Muse secara bersamaan.** Setiap akun juga bisa melayani beberapa agen dan pemilik lewat side chat berbeda. Yang terikat ke akun adalah percakapannya, bukan agennya.

## Cara menjaga dokumen ini

- Ini acuan tunggal konsep produk. Baca bersama [konteks proyek](CONTEXT.md) saat melanjutkan diskusi.
- Setiap diskusi yang mengubah konsep, Devo memperbarui bagian terkait di file ini pada giliran yang sama, menyesuaikan pertanyaan terbuka, tanggal, dan riwayat keputusan. Jangan membuat blueprint baru per revisi.
- Bedakan **keputusan pemilik**, **usulan desain**, dan **hal yang belum teruji**. Jika ada koreksi, ganti aturan lama di bagian utama dan simpan alasan singkat di riwayat.
- Pisahkan riset dari implementasi. Ikuti batas eksekusi di konteks proyek. Blueprint bukan izin instalasi, akses akun atau perubahan layanan.

## 1. Batas MVP yang disepakati

| Pihak | Tanggung jawab |
|---|---|
| Pemilik | Menentukan dan memastikan akun Muse yang benar pada setiap profil tetap. Jeda otomasi profil sebelum login manual. Jangan berganti akun saat otomasi aktif. |
| Bot Telegram proyek | Satu bot terikat tetap ke satu akun Muse dan profil 1Browser. Khusus chat privat pemilik untuk menggunakan Muse tanpa membuka web, terpisah dari bot pribadi Devo. Pesan dan hasil tidak perlu melewati model Hermes. |
| Agen Hermes | Memberi tugas lewat MCP, menerima dan menilai hasil, lalu mengirim revisi bila perlu. |
| BridgeMuse | Memilih profil dan percakapan Muse, mengirim instruksi bebas beserta lampiran, memantau respons, menyimpan status dan mengembalikan hasil ke asalnya. |
| Meta Muse AI | Mengerjakan instruksi dengan kemampuan native, termasuk delegasi internal ke subagent sebagaimana diamati pemilik. Bridge tidak mengatur subagent tersebut. |

Aplikasi baru dibangun dari nol dengan **SDK 1Browser + Puppeteer Core**, tanpa Electron sebagai fondasi aplikasi. Muse4AI hanya inspirasi: tidak diubah, tidak di-fork, tidak dimigrasikan, dan bukan dependensi runtime. Target operasi di VPS sepanjang hari.

**Di luar MVP:** pengelolaan akun, proxy dan fingerprint, login otomatis, pemantauan kuota, AI Employee buatan sendiri, dashboard web, serta alat khusus per jenis konten. Instruksi bebas dan pertukaran file menjadi jalur utama.

## 2. Alur komunikasi

```text
Pemilik ⇄ Bot per akun Muse   ─┐
                               ├─ BridgeMuse ⇄ Adaptor browser ⇄ profil A, B, C …
Agen Hermes ── MCP ────────────┘       │                         └─ masing-masing: banyak side chat
Agen asal  ← notifikasi hasil ────────┘
```

1. Pemohon memilih side chat lama atau meminta percakapan baru. Pemilik di Telegram juga bisa memilih main chat. Bridge mencatat identitas pemohon, sesi asal dan ID tugas.
2. Untuk tugas baru Hermes, Bridge memilih profil tersedia atau mengikuti pilihan agen. Telegram selalu memakai profil tetap bot asal, tanpa pengalihan ke akun lain. Untuk percakapan lama, gunakan profil dan percakapan asal.
3. Bridge mengirim pesan dan lampiran. Hermes mendapat ID tugas tanpa perlu menunggu pekerjaan selesai.
4. Bridge memantau respons. Pesan bahwa Muse telah mendelegasikan pekerjaan **bukan** bukti pekerjaan selesai.
5. Saat hasil siap, Bridge menyimpan teks dan file sebelum memberi tahu pemohon. Pertanyaan lanjutan dikembalikan ke pemohon yang sama, bukan dijawab sembarang agen.
6. Pemohon bisa melanjutkan atau merevisi pekerjaan di percakapan yang sama.

### Pengamanan alur yang disepakati (R23–R25)

- **F01 — Profil dan sesi.** Pemilik menjaga pemetaan tetap (profil M1 → akun A, M2 → B, M3 → C). Bridge memilih profil yang ditetapkan dan memeriksa status login Muse serta kesiapan editor, bukan siapa yang login. Jika pemilik salah memasukkan akun, Bridge tidak mendeteksinya dan data dapat masuk ke akun itu. Hak akses pemohon dan tujuan percakapan tetap diperiksa.
- **F02 — Satu pelaksana per aksi.** Jika dua penangan menerima permintaan yang sama bersamaan, hanya satu boleh membuat chat, mengirim prompt, memilih atau mengirim hasil. Klaim lokal harus atomik. Konfirmasi eksternal yang hilang tetap perlu dicocokkan sebelum pengulangan.
- **F04 — Klarifikasi.** Telegram mengikuti kemampuan editor dan pilihan native tanpa AI penafsir. Hermes menjawab pertanyaan aktif secara eksplisit; tugas baru dan revisi tidak dihitung sebagai jawaban.
- **F05 — Berkas MCP.** Pertukaran dua arah memakai ID file privat dan pemeriksaan hak akses saat penyerahan, pemakaian serta pengambilan. Jangan memberi akses bebas ke filesystem VPS.
- **F06 — Sesi agen.** Bedakan pemilik tugas dari sesi dan tujuan notifikasi. Bila sesi asal tak tersedia, pertahankan hasil untuk pengambilan sah. Jangan mengalihkan ke sesi terakhir, sekalipun agennya sama.

### Navigasi Telegram pribadi

**1 bot = 1 akun Muse = 1 profil 1Browser.** Pemilik menyediakan bot untuk setiap akun. Satu layanan Bridge menangani semua bot. Untuk berpindah akun, buka bot lain, tanpa menu pemilih akun. Batas ini tidak berlaku untuk MCP Hermes.

- **F03 — Pembuatan saat pesan pertama.** General ↔ main chat Muse. Topik baru pemilik dicatat sebagai calon side chat. Topik kosong tidak memicu pembuatan chat Muse. Saat pesan atau lampiran pertama siap dikirim, buat satu side chat, kirim sekali lalu cocokkan pesan dan ID permanen. Simpan ikatan sementara sebelum bertindak; jika konfirmasi tidak jelas, jangan kirim ulang.
- `/new` — buat satu topik Telegram dan ikuti F03. Notifikasi pembuatan topik bukan pesan pertama. `/chats` yang menautkan chat lama tidak mengikuti jalur pembuatan baru.
- `/chats` — hanya tampilkan side chat pribadi pemilik yang teridentifikasi pada akun bot. Buka topik yang sudah ada atau tautkan ke chat pribadi lama tanpa membuat side chat Muse baru. Jangan tampilkan chat agen atau chat yang asalnya belum jelas.
- `/main` — arahkan ke chat utama, tanpa mengubah ikatan topik mana pun.

**Pemisahan percakapan:** Telegram hanya mencerminkan percakapan pemilik dengan Muse. Main chat khusus pemilik. Agen Hermes memakai side chat terpisah lewat MCP. Jangan tampilkan judul, riwayat, progres, tombol, hasil, atau file agen di Telegram, termasuk melalui `/chats`. Agen hanya menerima hasilnya sendiri dan tidak boleh melanjutkan chat pribadi pemilik. Catat asal percakapan saat dibuat; jangan menebak dari judul.

**Judul topik:** bila Muse menyediakan judul otomatis, pakai untuk menggantikan judul sementara buatan Bridge saja. Jangan menimpa judul yang dibuat atau diubah pemilik. Jika sumber judul tidak pasti, biarkan tetap.

Perintah di atas adalah navigasi lokal, bukan prompt Muse. Simpan relasi bot + chat privat + ID topik ↔ profil + percakapan secara persisten. Pesan, media, tombol dan hasil tertunda selalu kembali ke jalur asal, bukan topik terakhir dibuka. Jika rute tidak pasti, jangan meneruskan ke percakapan lain.

## 3. Paralelisme dan pemilihan profil

**Target:** pekerjaan berbeda dapat berlangsung serentak lintas profil dan lintas side chat dalam satu profil. Tidak ada jatah tetap satu akun per agen. Jumlah pekerjaan serentak yang benar-benar didukung belum diuji.

Contoh ilustratif, bukan batas kapasitas:

| Pemberi tugas | Profil / akun | Side chat | Pekerjaan |
|---|---|---|---|
| Devo | A | A1 | Riset kompetitor |
| Devo | A | A2 | Analisis teknologi |
| Devo | B | B1 | Riset pasar |
| Devo | C | C1 | Riset dokumentasi |
| Agen Hermes lain | C | C2 | Menulis artikel |
| Pemilik via Telegram | A | A3 | Membuat gambar |

**Pemilihan akun untuk agen Hermes saja:**

- **Auto:** untuk chat baru, pilih profil siap dan masih login berdasarkan pekerjaan aktif dan panjang antrean. Lewati profil yang sedang terganggu atau menunjukkan batas pemakaian di Muse, tanpa pemantauan kuota khusus. Antre bila seluruh kapasitas terpakai.
- **Manual:** gunakan profil pilihan. Jangan diam-diam menggantinya bila tidak tersedia.
- **Continue:** lanjutkan pada akun dan side chat asal meski akun lain kosong. Urutkan instruksi yang masuk ke chat yang sama agar jawaban tidak tertukar.

Berbagi kapasitas akun tidak berarti berbagi hak membaca semua chat. Bridge perlu membatasi akses berdasarkan pemohon. Pemisahan side chat juga belum membuktikan bahwa memori Muse terisolasi antarpercakapan dalam akun yang sama.

### Prioritas penggunaan tab per profil

Dahulukan (1) interaksi langsung pemilik, (2) jawaban atas pertanyaan Muse, (3) pengambilan hasil siap, (4) tugas baru agen, (5) pemantauan rutin. Prioritas berlaku saat memilih operasi berikutnya, bukan membatalkan pekerjaan Muse atau memotong pengiriman, unggahan, atau urutan pesan satu chat. Tetap beri giliran pada pemantauan agar hasil tidak tertahan terus.

## 4. Monitoring dan pengembalian hasil

**Keputusan:** Bridge memantau pekerjaan, bukan model Hermes yang terus memanggil alat untuk memeriksa status. Untuk Hermes, notifikasi otomatis menjadi jalur utama; status dan hasil tetap bisa diambil manual menggunakan ID tugas.

- **Hermes:** callback memberi tahu agen asal saat hasil siap, pekerjaan gagal, atau Muse meminta masukan. Webhook adalah kandidat, bukan pilihan final. Webhook Hermes secara default memulai sesi tersendiri; pengembalian konteks ke sesi asal masih perlu dibuktikan. Notifikasi bukan izin bagi Muse untuk memberi perintah ke Hermes.
- **Telegram: cermin dua arah dari main chat atau side chat Muse yang dipilih.** Teruskan pesan dan lampiran pemilik ke Muse tanpa menulis ulang. Tampilkan setiap balasan Muse sesuai urutan, bahasa, isi dan jenisnya, termasuk pesan progres yang benar-benar dikirim di chat, bukan status internal. Foto sebagai foto, video sebagai video yang bisa diputar, dokumen sebagai dokumen. Pertahankan caption dan hubungan balasan. Jangan menambahkan ringkasan, status buatan, tombol unduh atau menu aksi yang tidak diberikan Muse.
- **Pilihan interaktif:** tampilkan label dan urutan pilihan yang sama. Saat pemilik memilih, teruskan aksi ke tombol asli pada pesan, profil dan side chat asal tepat sekali, bukan mengetik ulang label. Cegah klik ulang dan pilihan kedaluwarsa. Teruskan respons berikutnya ke Telegram. Jangan membuat pilihan baru.
- **Batas teknis:** kesetaraan isi dan interaksi, bukan tampilan piksel. Jangan menyamarkan kendala pengiriman atau login sebagai ucapan Muse. Mekanisme penanganannya terpisah dari isi percakapan dan perlu diuji.
- **Usulan data minimum:** ID tugas, pemohon dan tujuan balasan, profil, ID side chat, referensi pesan, status, hasil atau error, dan status pengiriman. Bedakan pekerjaan selesai dari hasil berhasil diterima agar pengiriman ulang tidak mengulang tugas Muse.

| Usulan status | Arti |
|---|---|
| `QUEUED` | Menunggu kapasitas atau giliran di chat yang sama. |
| `RUNNING` | Muse sedang bekerja. |
| `WAITING_INPUT` | Pemohon perlu menjawab pertanyaan Muse. |
| `NEEDS_LOGIN` | Pemilik perlu memulihkan sesi. |
| `COMPLETED` | Jawaban akhir dan lampiran yang tersedia sudah diambil. |
| `FAILED` | Pekerjaan gagal; alasan perlu disampaikan. |
| `CANCELLED` | Pembatalan terkonfirmasi, bila didukung. |

### Rekomendasi untuk implementasi

- Satu tab per profil: kunjungi chat dengan pekerjaan aktif secara bergilir. Utamakan pesan pengguna, jangan pindah saat mengisi atau mengunggah. Verifikasi percakapan sebelum mengambil hasil. Sinyal di luar pesan hanya petunjuk. Ada jeda ketika chat lain sedang ditampilkan.
- Peta pesan per profil, percakapan dan ID pesan. Jika teks berubah, perbarui pesan Telegram yang sama dengan jeda antar-edit; pastikan isi akhir terkirim. Pesan baru tetap terpisah. Simpan status lampiran dan tombol secara mandiri.
- Hermes: notifikasi per tugas dengan referensi hasil dan identitas pemohon yang tersimpan. Bedakan pengiriman notifikasi dari melanjutkan sesi. Jangan mengirim ulang prompt saat status penerimaan belum pasti.

### Pemulihan, file dan perubahan tampilan Muse

- **Pemulihan otomatis:** pastikan tab benar-benar hilang sebelum membukanya kembali. Jalankan ulang hanya browser kelolaan Bridge yang berhenti dan direktori profilnya bebas. Tunggu koneksi pulih, batasi percobaan muat ulang, lalu cocokkan kembali percakapan dan pesan sebelum melanjutkan. Login kedaluwarsa menghentikan pekerjaan profil terkait saja; beri tahu pemilik untuk login manual.
- **File:** pisahkan masukan sementara, unduhan tidak lengkap, hasil belum terkirim, hasil terkirim dan file yang masih dibutuhkan agen. Unduhan gagal diulang dari sumber yang sama; pengiriman yang dipastikan gagal diulang dari salinan tersimpan, tanpa generasi ulang. Bila penerimaan tidak pasti, periksa dulu. Pertahankan hasil belum terkirim dan file yang masih dipakai. **Masa simpan dan penghapusan otomatis belum disetujui; jangan aktifkan penghapusan.**
- **Perubahan antarmuka:** pusatkan navigasi, percakapan, pesan, interaksi, media dan monitoring dalam satu adaptor Muse. Jika kontrol hilang, ambigu atau identitas chat tidak cocok, hentikan operasi terkait dan catat penyebab tanpa isi privat. Jangan menebak target klik atau mengirim ke chat lain.

## 5. Validasi saat pengembangan — bukan prasyarat riset

1. **Hasil akhir:** bagaimana membedakan laporan progres subagent, pertanyaan, hasil sementara, dan jawaban akhir dengan file yang mungkin menyusul?
2. **Asal percakapan dan akses:** validasi asal chat termasuk chat lama dari web. Jika belum jelas, jangan tampilkan atau tautkan otomatis. ID akun internal adalah kunci pemetaan, bukan bukti identitas native Muse.
3. **Callback Hermes:** bagaimana agen asal menerima kembali konteks setelah giliran berakhir? Perlu notifikasi per tugas, per kelompok, atau keduanya?
4. **Kapasitas:** berapa batas pekerjaan aktif yang andal per profil dan lintas profil? Uji prioritas, waktu tunggu pemantauan dan pembatalan.
5. **Pemulihan:** bagaimana melanjutkan pemantauan setelah restart, koneksi putus, atau login kedaluwarsa tanpa menggandakan instruksi maupun hasil? Berapa lama file disimpan?

## 6. Skenario penerimaan yang diusulkan — belum diuji

- Pastikan pesan pemilik didahulukan pada kesempatan aman berikutnya tanpa mengganggu unggahan, dan hasil agen tetap diambil. Uji pemilihan otomatis saat profil paling ringan tidak siap serta pengikatan akun manual.
- Pastikan chat agen tidak muncul di `/chats` dan tidak menghasilkan topik atau pesan Telegram, termasuk setelah restart atau jika judul sama dengan chat pribadi. Uji judul sementara, judul manual, dan Muse tanpa judul otomatis.
- Simulasikan tab hilang, direktori sedang dipakai, koneksi putus, kontrol ambigu serta unduhan dan pengiriman gagal. Pastikan tidak ada tab tambahan, salah klik, pengiriman prompt ganda, atau kehilangan file.
- Dengan dua bot dan beberapa topik, pastikan topik kosong tetap tanpa side chat, dan topik baru yang menerima pesan pertama menghasilkan tepat satu side chat meski restart. Uji penautan chat lama tanpa duplikasi dan hasil terlambat tetap kembali ke topik asal.
- Dari Telegram, mulai side chat, pilih side chat lama lalu kembali ke main chat. Periksa tujuan setiap pesan dan lampiran, termasuk saat perpindahan gagal. Perintah lokal tidak muncul di Muse.

- Bandingkan chat Muse dan Telegram pesan demi pesan: teks, urutan, caption, gambar, video, dokumen dan pilihan cocok, tanpa tambahan atau duplikasi. Klik pilihan di Telegram setelah berpindah side chat tetap menargetkan pesan asli jika masih valid. Uji sambung ulang tanpa klik atau pengiriman ganda.

- Satu agen mengirim pekerjaan ke beberapa akun sekaligus, termasuk dua chat di akun yang sama. Agen lain dan Telegram tetap dapat menggunakan chat berbeda pada akun bersama.
- Hasil selesai tidak berurutan. Teks, lampiran dan pertanyaan kembali ke pemohon yang tepat; Telegram hanya mencerminkan chat pribadi pemilik. Revisi masuk ke chat asal.
- Hermes dapat mengakhiri giliran tanpa memeriksa berulang, kemudian menerima konteks yang cukup untuk menilai hasil. Jika notifikasi gagal, ID tugas tetap dapat dipakai mengambil hasil.
- Sesi salah satu profil kedaluwarsa. Pemilik mendapat pemberitahuan, chat tidak dialihkan diam-diam, dan profil lain tetap melanjutkan pekerjaan.

## 7. Usulan stack MVP — belum final

Satu aplikasi modular di VPS, satu layanan Bridge. Pekerjaan berjalan paralel secara asinkron, bukan satu layanan per akun. Browser berjalan terpisah dari proses Bridge.

| Komponen | Pilihan awal dan alasan |
|---|---|
| Bahasa dan runtime | TypeScript + Node.js 24 LTS agar satu ekosistem dengan SDK. |
| Browser | Disepakati: SDK 1Browser resmi dari repositori dengan revisi terkunci, memakai `puppeteer-core` bawaan SDK untuk interaksi halaman Muse. |
| Hermes | SDK TypeScript resmi MCP lewat Streamable HTTP lokal. Kandidat callback: webhook Hermes bertanda tangan; kesinambungan sesi masih terbuka. |
| Telegram | grammY dengan long polling agar tidak perlu endpoint Telegram publik. |
| Antrean dan status | SQLite untuk tugas, rute balasan, referensi chat dan status pengiriman. Penjadwal di dalam aplikasi membatasi pekerjaan per profil dan mengurutkan pesan per chat. File disimpan di disk privat VPS, hanya referensinya di database. |
| Operasi dan tes | systemd pada Linux, log via journal, tes dengan `node:test`. Tidak perlu Redis, server database terpisah, Docker atau frontend untuk MVP. |

## 8. Integrasi browser — keputusan MVP

**SDK 1Browser + Puppeteer Core, tanpa extension atau hybrid.** Kontrol profil dan pembaruan logika browser terpusat di Bridge. Dukungan konkurensi SDK bukan jaminan side chat Muse berjalan paralel.

**Mode tampilan:** [Puppeteer](https://pptr.dev/guides/headless-modes) mendukung headless, tetapi [SDK 1Browser](https://github.com/the1browser/1browser/blob/main/docs/node-sdk.md) hanya menerima `headless` kosong (opsi tidak disertakan) atau `false`. Usulan: browser berjendela di desktop virtual Xfce `:90` yang sudah tersedia. Uji bahwa pekerjaan berjalan tanpa koneksi RDP/VNC aktif dan sesi dapat diakses kembali untuk login manual. Ini bukan headless native.

**Agar mudah dikembangkan:** pisahkan operasi Muse (daftar/buka chat, kirim pesan dan file, pantau respons, ambil hasil) dari antrean, penyimpanan, MCP dan Telegram. Jangan sebarkan objek Puppeteer atau API extension ke modul lain. Buat satu adaptor saja. Kedua pendekatan tetap perlu perawatan saat UI Muse berubah.

**Kriteria saat pengujian diizinkan:** wajib mempertahankan login, hasil dan file tepat tujuan meski selesai tidak berurutan, serta pulih setelah gangguan tanpa mengirim tugas ganda. Ukur langkah manual setelah reboot, waktu sampai hasil diterima, RAM/CPU dan kegagalan dengan beban setara. Tidak ada klaim performa sebelum pengukuran. Evaluasi ulang hanya bila ada hambatan nyata.

**Batas MVP:** satu jendela dan satu tab Muse per profil aktif. Gunakan tab yang sama untuk main chat, semua side chat dan pemantauan. Jangan membuka tab tambahan untuk pekerjaan paralel.

**Usulan perilaku:** Hubungkan tugas ke ID percakapan permanen dan pesan yang sesuai. Bedakan pekerjaan selesai, pertanyaan, dan lampiran yang belum siap. Pilihan Telegram harus terikat pada pemohon dan pesan yang masih aktif; jangan menyetujui tindakan sensitif otomatis.

## 9. Ide tambahan — belum disepakati

- **Balas untuk lanjut:** reply pada pesan hasil bot Telegram mengarah ke profil dan side chat asal tanpa memilih akun lagi. Validasi pengirim dan chat Telegram sebelum melanjutkan.
- **Ambil ulang hasil:** kirim kembali teks atau lampiran yang tersimpan berdasarkan ID tugas, bukan menjalankan ulang pekerjaan. Batasi ke pemohon asli dan masa simpan file.
- **Perlu diperiksa:** jika status akhir atau penerimaan prompt tidak jelas, tampilkan status terakhir dan opsi periksa, bukan mengirim ulang secara otomatis.

## Riwayat keputusan

- **29 Desember 2026 · R25** — Menggantikan verifikasi identitas native F01 pada R23–R24 dengan pemeriksaan sesi. Profil tetap dan login manual dipertahankan; pemilik bertanggung jawab atas ketepatan akun.

- **29 Desember 2026 · R24** — Satu profil untuk satu akun tetap. Pergantian akun saat otomasi aktif tidak didukung. Pisahkan login manual dari otomasi untuk mencegah penggunaan bukti sesi lama tanpa menuntut pemeriksaan berulang pada sesi yang tetap valid.

- **28 Desember 2026 · R23** — Pemilik menyetujui F01–F06 untuk mencegah salah akun, aksi ganda, chat kosong dan salah tujuan. Pembuatan side chat saat pesan pertama memperjelas R17. Persetujuan ini hanya untuk spesifikasi; kemampuan native tetap perlu dibuktikan.

- **28 Desember 2026 · R22** — Nama produk BridgeMuse, folder dan identitas teknis `bridgemuse`.

- **28 Desember 2026 · R21** — Menyederhanakan MVP: pisahkan chat pribadi dan pekerjaan agen. Menggantikan izin R20 untuk membuka chat agen melalui Telegram.

- **28 Desember 2026 · R20** — Pemilik menyetujui prioritas interaksi, pemulihan otomatis, pemilihan profil agen, judul topik bersyarat, pengelolaan file, deteksi perubahan UI dan akses pemilik ke chat agen. Tujuan: menjaga Telegram tetap responsif tanpa menambah langkah manual.

- **28 Desember 2026 · R19** — Tetapkan batas riset dan pengembangan. Tidak perlu bot khusus riset. Pengujian Telegram nyata memakai bot Muse pertama saat pengembangan terisolasi.

- **28 Desember 2026 · R18** — Satu tab Muse per profil aktif. Keandalan monitoring lintas percakapan dengan batas ini masih perlu diuji.

- **28 Desember 2026 · R17** — Satu bot per akun. Topik pribadi memisahkan side chat, menggantikan konsep percakapan aktif global R16.

- **28 Desember 2026 · R16** — Telegram pribadi: menu `/` untuk navigasi main chat dan side chat, terpisah dari isi balasan Muse.

- **28 Desember 2026 · R15** — Pemilik menetapkan Telegram sebagai cermin dua arah chat Muse, bukan bot pelaporan tugas. Tidak ada tombol atau pesan tambahan buatan Bridge.

- **28 Desember 2026 · R14** — Dokumen ini hanya untuk konsep, kebutuhan dan keputusan produk. Catatan eksperimen R05–R13 dipindahkan ke [buku kerja riset](../research/README.md).

- **28 Desember 2026 · R04** — Pemilik memilih SDK 1Browser + Puppeteer Core. Extension di luar MVP. Desktop virtual diusulkan karena SDK tidak mendukung headless native.

- **28 Desember 2026 · R03** — Membuka kembali pilihan integrasi browser. SDK + Puppeteer menjadi rekomendasi bersyarat, bukan keputusan final. Batas adaptor menjaga agar perubahan browser tidak memaksa penulisan ulang seluruh Bridge.

- **28 Desember 2026 · R02** — Mencatat kandidat stack sederhana dan pertanyaan kompatibilitas profil manual. Belum ada persetujuan final atau uji runtime.

- **28 Desember 2026 · R01** — Menetapkan aplikasi mandiri, profil siap pakai yang dikelola pemilik, hubungan banyak agen dengan banyak akun dan side chat, Telegram langsung, MCP, serta monitoring oleh Bridge dengan callback dan pengecekan manual cadangan. Implementasi ditunda sampai konsep matang.