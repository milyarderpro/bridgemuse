# BridgeMuse

[Pilih fitur](#peta-fitur) · [Lihat contoh](#katalog-fitur) · [Daftar ide](#daftar-ide) · [Riwayat rilis](#riwayat-rilis)

## Mengenal BridgeMuse

BridgeMuse menghubungkan **Telegram dan agen Hermes dengan Muse**. Tujuannya, kamu bisa mengobrol dengan Muse dari ponsel atau meminta agen seperti Devo menitipkan pekerjaan ke Muse tanpa perlu bolak-balik membuka browser.

```text
Kamu lewat Telegram  ↔  BridgeMuse  ↔  Chat pribadi di Muse
Agen Hermes          ↔  BridgeMuse  ↔  Chat khusus agen di Muse
```

Kedua jalur terpisah. Percakapan pribadi tidak dibagikan kepada agen. Pekerjaan agen juga tidak muncul di bot Telegram pribadimu.

**Kondisi saat ini:** BridgeMuse sudah bisa membuka profil `01` dan memeriksa kesiapan Muse. Chat dua arah dari Telegram belum tersedia.

## Peta fitur

Pilih nama fitur untuk melihat cara pakainya. **Kode fitur tetap, urutan pengerjaan bisa berubah.** Nomor versi baru ditentukan saat menyiapkan rilis.

| Kode | Fitur | Status |
|---|---|---|
| FT01 | [Chat teks lewat Telegram](#ft01) | Prioritas berikutnya |
| FT02 | [Banyak percakapan](#ft02) | Direncanakan |
| FT03 | [File dan media](#ft03) | Direncanakan |
| FT04 | [Pertanyaan dan pilihan](#ft04) | Direncanakan |
| FT05 | [Delegasi dari Hermes](#ft05) | Direncanakan |
| FT06 | [Beberapa akun Muse](#ft06) | Direncanakan |
| FT07 | [Pekerjaan bersamaan](#ft07) | Direncanakan |
| FT08 | [Operasi harian dan pemulihan](#ft08) | Direncanakan |

**Cara memberi arahan kepada Devo**

- **“Tunda FT04, prioritaskan FT05.”** Ubah prioritas dan jelaskan dampaknya. Jangan ikut mengerjakan fitur yang ditunda.
- **“Buat rencana lengkap FT05.”** Susun langkah dari permintaan pertama sampai hasil diterima, termasuk kebutuhan yang belum tersedia dan cara mengujinya. Tunggu persetujuan sebelum coding.
- **“Rencana FT05 disetujui, eksekusi.”** Kerjakan sampai hasil yang disepakati bisa diperiksa. Fitur selesai belum berarti sudah dirilis.

## Katalog fitur

Contoh berikut menggambarkan hasil yang dituju, bukan laporan bahwa fitur sudah tersedia.

<a id="ft01"></a>
### FT01 · Chat teks lewat Telegram

**Tujuan:** Mengobrol dengan Muse dari satu bot pribadi tanpa membuka browser setiap kali.

**Cara kerja:** Tulis di General, ruang utama bot. Pesan masuk ke chat utama Muse. Jawaban kembali ke General dalam urutan aslinya. Saat masih sibuk, bot memberi tahu kamu dan tidak memulai permintaan kedua.

> **Contoh:** “Beri tiga ide usaha rumahan.” Setelah Muse menjawab, ketik “Berapa modal untuk ide kedua?” tanpa menyalin jawaban sebelumnya.

**Selesai jika:** Tanya jawab berlanjut di chat yang sama setelah aplikasi dimulai ulang. Jika perlu login, kamu diberi tahu. Pesan yang belum jelas terkirim tidak dikirim ulang sembarangan.

**Perlu:** Satu bot privat, profil `01` dan akun Muse yang sudah kamu masuki.

<a id="ft02"></a>
### FT02 · Banyak percakapan

**Tujuan:** Memisahkan pembahasan tanpa berganti bot.

**Cara kerja:** Buat topik sendiri atau gunakan `/new`. Chat baru di Muse dibuat saat pesan pertama dikirim. Gunakan `/chats` untuk membuka kembali chat pribadi yang dikenali dan `/main` untuk kembali ke General.

> **Contoh:** Bahas modal di topik **Bisnis**, lalu pindah ke **Rumah** untuk membahas dapur. Saat kembali ke **Bisnis**, kamu bisa langsung melanjutkan hitungan modal.

**Selesai jika:** Setiap topik tetap terhubung ke chat yang tepat setelah aplikasi dimulai ulang. Topik kosong tidak membuat chat baru. Semua memakai satu tab Muse.

**Perlu:** Chat teks FT01 dan dukungan topik pada bot pribadi.

<a id="ft03"></a>
### FT03 · File dan media

**Tujuan:** Mengirim bahan dan menerima hasil langsung di Telegram.

**Cara kerja:** Kirim foto, video atau dokumen, sendiri atau sekaligus, dengan atau tanpa keterangan. Jika satu lampiran gagal, kamu diberi tahu sebelum permintaan dikirim setengah lengkap.

> **Contoh:** Kirim dua foto produk dan tulis “Bandingkan kemasannya.” Jika Muse memberikan laporan PDF, kamu bisa mengunduhnya dari chat yang sama.

**Selesai jika:** Lampiran dan keterangannya tetap berpasangan. Foto tampil sebagai foto, video yang didukung bisa diputar, dan dokumen bisa dibuka, bukan sekadar dilihat pratinjaunya.

**Perlu:** Jalur pesan FT01. FT02 diperlukan untuk penggunaan di beberapa topik. Jenis hasil mengikuti kemampuan Muse dan batas Telegram.

<a id="ft04"></a>
### FT04 · Pertanyaan dan pilihan

**Tujuan:** Menjawab pertanyaan Muse tanpa meninggalkan Telegram.

**Cara kerja:** Pertanyaan dan pilihan dari Muse muncul di chat asal dengan tulisan dan urutan yang sama. Kamu bisa mengetik jika Muse mengizinkannya. Jika hanya tersedia tombol, BridgeMuse tidak menebak pilihanmu.

> **Contoh:** Muse bertanya “Gaya tulisan?” dan menawarkan **Formal** atau **Santai**. Kamu memilih **Santai**. Muse melanjutkan tugas tadi tanpa meminta instruksi awal lagi.

**Selesai jika:** Jawabanmu diterapkan sekali, pada pertanyaan yang benar. Pesan lama yang masih menunggu tidak dianggap sebagai jawaban.

**Perlu:** Jalur pesan FT01 dan cara mengenali pertanyaan yang masih aktif.

<a id="ft05"></a>
### FT05 · Delegasi dari Hermes

**Tujuan:** Agen seperti Devo bisa bekerja dengan Muse tanpa kamu menjadi perantara.

**Cara kerja:** Agen menitipkan tugas di chat khusus, menerima nomor tugas, lalu bisa mengerjakan hal lain. BridgeMuse memberi kabar ke sesi agen asal saat ada pertanyaan, hasil atau kegagalan.

> **Contoh:** Devo meminta Muse membandingkan tiga layanan. Muse menanyakan batas anggaran. Devo menjawab berdasarkan arahanmu, mengambil hasil, lalu meminta revisi di chat yang sama.

**Selesai jika:** Agen bisa menangani pertanyaan, mengambil hasil dan meminta revisi. Jika pemberitahuan gagal, hasil tetap bisa diambil oleh agen yang berhak lewat nomor tugas.

**Perlu:** Sambungan Hermes ke BridgeMuse (MCP), chat khusus agen dan pelacakan tugas. Tidak perlu bot atau tombol Telegram. Untuk lampiran, perlu kemampuan transfer file seperti FT03.

<a id="ft06"></a>
### FT06 · Beberapa akun Muse

**Tujuan:** Menggunakan beberapa akun tanpa keluar dan masuk bergantian.

**Cara kerja:** Satu bot terhubung ke satu akun melalui profil browser khusus. Kamu memilih akun dengan membuka botnya. Untuk tugas baru, agen bisa memilih akun yang diizinkan atau meminta BridgeMuse memilih yang siap.

> **Contoh:** Akun A perlu login ulang. Kamu tetap bisa memakai bot B. Pekerjaan lama di A menunggu, bukan dipindahkan ke B.

**Selesai jika:** Pesan, lanjutan dan hasil tetap pada akun asal. Setiap profil aktif hanya memakai satu jendela dan satu tab Muse.

**Perlu:** Profil terpisah dan satu bot per akun yang dipakai lewat Telegram. Kamu memastikan akun yang benar saat login; BridgeMuse tidak mengenali jika kamu masuk ke akun yang keliru.

<a id="ft07"></a>
### FT07 · Pekerjaan bersamaan

**Tujuan:** Tetap bisa memakai Muse saat pekerjaan lain belum selesai.

**Cara kerja:** Beberapa tugas bisa menunggu hasil bersamaan. Dalam satu profil, BridgeMuse memakai tab yang sama secara bergantian. Pesanmu mendapat giliran aman berikutnya tanpa memotong pengiriman yang sedang berlangsung.

> **Contoh:** Riset A lebih dulu dimulai, tetapi ringkasan B lebih dulu selesai. Hasil B langsung kembali ke pemintanya tanpa menunggu A.

**Selesai jika:** Hasil tidak tertukar meski urutan selesainya berbeda. Pesan dalam satu chat tetap berurutan dan tugas lain tetap dipantau.

**Perlu:** Pemisahan percakapan dan pelacakan tugas. FT06 diperlukan untuk membagi pekerjaan lintas akun.

<a id="ft08"></a>
### FT08 · Operasi harian dan pemulihan

**Tujuan:** BridgeMuse tetap bekerja di server saat kamu tidak membuka desktop dan bisa pulih dari gangguan.

**Cara kerja:** Setelah koneksi pulih, BridgeMuse memeriksa posisi terakhir. Jika hasil sudah tersedia, gunakan hasil itu. Jika status kiriman belum jelas, tahan dan periksa dulu.

> **Contoh:** Muse sudah membuat laporan, tetapi pengiriman ke Telegram gagal. Setelah kegagalan dipastikan, BridgeMuse mengirim laporan yang tersimpan tanpa menyuruh Muse membuatnya lagi.

**Selesai jika:** Layanan tetap berjalan saat desktop ditutup dari sisi pengguna. Setelah gangguan, pekerjaan kembali ke tujuan semula atau kamu mendapat penjelasan tentang tindakan yang diperlukan.

**Perlu:** Catatan tugas dan hasil dari fitur yang dipakai. Perlindungan terhadap pesan ganda dan kehilangan draf berlaku sejak fitur pertama.

## Daftar ide

Belum ada ide tambahan yang dicatat. **“Simpan ide ini dulu”** berarti mencatat gagasan dan manfaatnya di sini, tanpa mengubah prioritas atau memulai pengerjaan.

## Riwayat rilis

Belum ada rilis produk. Saat rilis pertama tersedia, catat tanggal, versi, kode fitur dan manfaat yang sudah bisa digunakan.
