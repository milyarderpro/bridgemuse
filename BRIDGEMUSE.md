# BridgeMuse

[Pilih fitur](#peta-fitur) · [Lihat contoh](#katalog-fitur) · [Daftar ide](#daftar-ide) · [Riwayat rilis](#riwayat-rilis)

## Mengenal BridgeMuse

BridgeMuse menghubungkan **Owner** dan **Agent Hermes** dengan Muse. Owner bisa mengobrol langsung lewat Telegram atau meminta Agent Hermes mendelegasikan pekerjaan ke Muse tanpa harus bolak-balik membuka browser.

```text
Owner lewat Telegram  ↔  BridgeMuse  ↔  Chat pribadi di Muse
Agent Hermes          ↔  BridgeMuse  ↔  Chat khusus Agent Hermes di Muse
```

Kedua jalur terpisah. Agent Hermes tidak bisa membaca chat pribadi Owner. Pekerjaan Agent Hermes juga tidak muncul di bot Telegram pribadi Owner.

**Kondisi saat ini:** BridgeMuse sudah bisa membuka profil `01` dan memeriksa kesiapan Muse. Chat dua arah dari Telegram belum tersedia.

## Peta fitur

Pilih nama fitur untuk melihat cara pakainya. **Kode fitur tetap, urutan pengerjaan bisa berubah.** Nomor versi baru ditentukan saat menyiapkan rilis.

| Kode | Fitur | Status |
|---|---|---|
| FT01 | [Chat teks lewat Telegram](#ft01) | Prioritas berikutnya |
| FT02 | [Banyak percakapan](#ft02) | Direncanakan |
| FT03 | [File dan media](#ft03) | Direncanakan |
| FT04 | [Pertanyaan dan pilihan](#ft04) | Direncanakan |
| FT05 | [Delegasi dari Agent Hermes](#ft05) | Direncanakan |
| FT06 | [Beberapa akun Muse](#ft06) | Direncanakan |
| FT07 | [Pekerjaan bersamaan](#ft07) | Direncanakan |
| FT08 | [Operasi harian dan pemulihan](#ft08) | Direncanakan |

**Contoh arahan Owner kepada Agent Hermes**

- **“Tunda FT04, prioritaskan FT05.”** Ubah prioritas dan jelaskan dampaknya. Jangan ikut mengerjakan fitur yang ditunda.
- **“Buat rencana lengkap FT05.”** Susun langkah dari permintaan pertama sampai hasil diterima, termasuk kebutuhan yang belum tersedia dan cara mengujinya. Tunggu persetujuan Owner sebelum mulai mengembangkan fitur.
- **“Rencana FT05 disetujui, eksekusi.”** Kerjakan sampai hasil yang disepakati bisa diperiksa. Fitur selesai belum berarti sudah dirilis.

## Katalog fitur

Pilih fitur di tabel, lalu buka judulnya. Semua contoh di bawah menggambarkan **hasil yang dituju**, bukan fitur yang sudah dirilis.

<a id="ft01"></a>
<details>
<summary><strong>FT01 · Chat teks lewat Telegram</strong> — Tanya hari ini, lanjutkan besok</summary>

**Tujuan:** Mengobrol langsung dengan Muse dari ponsel tanpa membuka desktop setiap kali.

**Yang bisa dilakukan Owner**

- Kirim teks lewat General, ruang utama bot pribadi. Bahasa, urutan dan baris pesan tetap sesuai tulisan asli Owner.
- Terima jawaban lengkap di tempat yang sama. Kalau Muse memperbarui satu pesan, isi pesan itu ikut berubah, bukan muncul salinan baru setiap kali.
- Lanjutkan pembahasan sebelumnya tanpa menyalin ulang jawaban Muse.
- Ketahui kapan bot masih sibuk, perlu login ulang atau belum bisa memastikan pesan terkirim.

**Cara kerja:** General selalu terhubung ke chat utama Muse. BridgeMuse mencocokkan setiap balasan dengan pesan asalnya.

> **Contoh** · Pagi hari, Owner menulis “Beri tiga ide usaha rumahan.” Besoknya, Owner bertanya “Berapa modal untuk ide kedua?” Pertanyaan itu masuk ke percakapan yang sama, meski BridgeMuse sempat dimulai ulang.

**Batasan:** Satu permintaan aktif. Saat sibuk, bot memberi tahu Owner, bukan diam-diam memulai tugas kedua. File dan topik terpisah punya fitur sendiri.

**Selesai jika:** Owner bisa tanya jawab beberapa kali di General, melanjutkan setelah aplikasi dimulai ulang, dan tidak menerima kembali jawaban lama sebagai jawaban baru.

**Perlu:** Satu bot privat khusus Owner dan profil `01` yang sudah login ke Muse.

</details>

<a id="ft02"></a>
<details>
<summary><strong>FT02 · Banyak percakapan</strong> — Satu topik untuk setiap pembahasan</summary>

**Tujuan:** Memisahkan urusan bisnis, rumah dan proyek lain tanpa berganti bot.

**Yang bisa dilakukan Owner**

- Buat topik sendiri atau ketik `/new`. Percakapan di Muse baru dibuat saat Owner mengirim pesan pertama.
- Buka lagi topik untuk melanjutkan chat tersebut. Gunakan `/main` untuk kembali ke General.
- Pilih chat pribadi lama melalui `/chats`. Jika belum punya topik, BridgeMuse membuat topik untuk chat lama itu, bukan menggandakan percakapannya.
- Beri nama topik sendiri. Judul otomatis dari Muse hanya boleh menggantikan judul sementara buatan BridgeMuse.

**Cara kerja:** General tetap menuju chat utama. Setiap topik lain punya pasangan chat tersendiri di Muse. Semuanya memakai satu tab browser secara bergantian.

> **Contoh** · Owner membahas modal di topik **Bisnis** dan desain dapur di **Rumah**. Saat Owner kembali ke **Bisnis** dan menulis “Tambahkan biaya sewa”, pesan itu masuk ke pembahasan modal.

**Batasan:** `/chats` tidak menampilkan pekerjaan Agent Hermes atau chat yang asalnya belum jelas. Menautkan chat lama tidak berarti menyalin seluruh riwayatnya.

**Selesai jika:** Owner bisa berpindah topik dan memulai ulang aplikasi tanpa kehilangan pasangan chat, menerima jawaban di topik yang salah, atau menambah tab browser.

**Perlu:** Chat teks FT01 dan dukungan topik pada bot pribadi.

</details>

<a id="ft03"></a>
<details>
<summary><strong>FT03 · File dan media</strong> — Kirim bahan, terima hasil yang bisa dibuka</summary>

**Tujuan:** Mengolah dokumen, foto atau video bersama Muse tanpa memindahkan file lewat desktop.

**Yang bisa dilakukan Owner**

- Kirim satu atau beberapa lampiran yang didukung, dengan atau tanpa instruksi. Keterangan dan urutannya tetap terjaga.
- Lihat foto di Telegram, putar video yang didukung dan unduh dokumen. Owner menerima hasilnya, bukan sekadar tangkapan layar atau tautan pratinjau.
- Terima lampiran yang selesai belakangan, meski jawaban teks sudah muncul.
- Ketahui file mana yang gagal, misalnya karena terlalu besar untuk Telegram.

**Cara kerja:** BridgeMuse menunggu semua bahan siap sebelum mengirim permintaan. Setiap hasil dikembalikan ke chat asal setelah file selesai diambil dan bisa dibuka.

> **Contoh** · Owner mengirim dua foto kemasan dengan pesan “Bandingkan keduanya dan buat laporan.” Jika Muse menghasilkan PDF, Owner bisa mengunduhnya di chat yang sama. Jika foto kedua gagal diunggah, permintaan tidak diteruskan setengah lengkap.

**Batasan:** Jenis hasil bergantung pada kemampuan Muse dan batas Telegram. File yang ditolak tidak diam-diam diubah jenisnya atau dibagikan lewat tautan publik.

**Selesai jika:** Owner bisa membuka hasil yang sesuai dengan permintaan awal dan mengetahui lampiran mana yang belum berhasil dikirim.

**Perlu:** Jalur pesan FT01. FT02 hanya diperlukan untuk penggunaan di beberapa topik.

</details>

<a id="ft04"></a>
<details>
<summary><strong>FT04 · Pertanyaan dan pilihan</strong> — Jawab Muse tanpa meninggalkan Telegram</summary>

**Tujuan:** Memberi keputusan saat Muse membutuhkan arahan sebelum melanjutkan pekerjaan.

**Yang bisa dilakukan Owner**

- Baca pertanyaan lanjutan di chat asal tugas.
- Pilih tombol dengan tulisan dan urutan yang sama seperti di Muse.
- Ketik jawaban atau ubah instruksi jika Muse menyediakan kolom teks.
- Kembali dari topik lain dan menjawab pertanyaan yang masih aktif.

**Cara kerja:** Saat Owner memilih di Telegram, BridgeMuse menekan pilihan asli pada pertanyaan yang tepat di Muse. Setelah pilihan diterima, tombol itu tidak bisa dipakai lagi.

> **Contoh** · Owner meminta Muse membuat undangan. Muse menawarkan **Formal** atau **Santai**. Meski Owner tidak sengaja mengetuk **Santai** dua kali, Muse menerima satu pilihan dan melanjutkan penulisan undangan.

**Batasan:** Jika Muse hanya menyediakan tombol, BridgeMuse tidak menebak pilihan dari teks. Pesan lama dalam antrean bukan jawaban. Pilihan yang berubah atau kedaluwarsa tidak dijalankan.

**Selesai jika:** Jawaban Owner diterapkan sekali pada pertanyaan yang benar dan kelanjutan pekerjaan kembali ke chat asal tanpa mengulang instruksi.

**Perlu:** Jalur pesan FT01 dan cara mengenali pertanyaan yang masih aktif.

</details>

<a id="ft05"></a>
<details>
<summary><strong>FT05 · Delegasi dari Agent Hermes</strong> — Memberi tugas, menerima hasil dan meminta revisi</summary>

**Tujuan:** Agent Hermes bisa menugaskan pekerjaan kepada Muse tanpa perlu Owner meneruskan pesan atau memindahkan file di antara keduanya.

**Yang bisa dilakukan Agent Hermes**

**Memberi tugas dan melanjutkan pekerjaan lain**

- Beri instruksi dengan bahasa sehari-hari, sertakan bahan bila perlu, lalu buka chat baru atau lanjutkan chat milik Agent Hermes yang sama.
- Dapatkan nomor tugas dan lanjutkan pekerjaan lain tanpa menunggu atau mengecek Muse terus-menerus.
- Periksa status kapan saja. Dapatkan kabar ketika Muse butuh jawaban, hasil sudah siap atau pekerjaan gagal.

**Berdiskusi dan memperbaiki hasil**

- Jawab pertanyaan Muse atau pilih opsi yang tersedia sesuai arahan dan kewenangan Agent Hermes.
- Baca teks, ambil foto, gambar, video dan dokumen yang didukung, lalu nilai hasilnya sesuai kemampuan Agent Hermes.
- Minta revisi di percakapan yang sama, lalu gunakan hasilnya untuk menyelesaikan tugas utama dari Owner.

**Cara kerja:** BridgeMuse memantau tugas dan memberi kabar ke sesi Agent Hermes yang mengirimnya. Jika pemberitahuan gagal, hasil tetap bisa diambil melalui nomor tugas oleh Agent Hermes yang berhak.

> **Contoh** · Owner meminta Agent Hermes membuat halaman promosi kopi. Sambil menyusun halaman, Agent Hermes meminta Muse membuat foto produk. Muse bertanya, “Kotak atau mendatar?” Agent Hermes memilih mendatar, memeriksa gambar, lalu meminta versi tanpa tulisan. Setelah revisi sesuai, gambar dipasang di halaman.

**Batasan:** Komunikasi dua arah, tetapi kewenangan satu arah. **Muse boleh bertanya, bukan memberi tugas kepada Agent Hermes.** Pesan Muse tidak bisa memerintahkan Agent Hermes menjalankan alat, membuka data pribadi atau mengirim hasil ke pihak lain.

**Selesai jika:** Agent Hermes bisa melanjutkan pekerjaan lain, menerima kabar, menjawab pertanyaan, membuka hasil dan meminta revisi tanpa perantara Owner. Hasil tidak dialihkan ke Agent Hermes atau sesi lain.

**Perlu:** Sambungan Hermes ke BridgeMuse (MCP), chat khusus Agent Hermes dan pelacakan tugas. Lampiran membutuhkan kemampuan transfer file seperti FT03. Jalur ini tidak memerlukan bot atau tombol Telegram.

</details>

<a id="ft06"></a>
<details>
<summary><strong>FT06 · Beberapa akun Muse</strong> — Ganti akun cukup dengan membuka bot lain</summary>

**Tujuan:** Memakai beberapa akun tanpa keluar dan masuk bergantian.

**Yang bisa dilakukan Owner**

- Buka bot A untuk akun A atau bot B untuk akun B. Tidak perlu menu pemilih akun.
- Tetap gunakan akun B saat akun A perlu login ulang.
- Untuk tugas baru, Agent Hermes bisa menentukan akun atau meminta BridgeMuse memilih akun yang diizinkan, siap dan tidak terlalu sibuk.

**Cara kerja:** Setiap akun memakai profil browser sendiri, dengan satu jendela dan satu tab. Pilihan otomatis hanya berlaku untuk tugas baru Agent Hermes. Percakapan lanjutan tetap memakai akun asal.

> **Contoh** · Akun A meminta login saat laporan sedang dibuat. Owner tetap bisa mengobrol lewat bot B. Setelah Owner login kembali ke A, laporan tadi tetap ditangani di A.

**Batasan:** Owner memastikan akun yang benar saat login. BridgeMuse memeriksa profil dan status login, tetapi tidak mendeteksi jika akun yang digunakan keliru.

**Selesai jika:** Masing-masing bot selalu menuju akun yang ditetapkan dan gangguan satu profil tidak menghentikan profil lain yang siap.

**Perlu:** Profil terpisah dan satu bot per akun yang dipakai lewat Telegram. Pilihan akun oleh Agent Hermes memakai jalur FT05.

</details>

<a id="ft07"></a>
<details>
<summary><strong>FT07 · Pekerjaan bersamaan</strong> — Tugas singkat tidak perlu menunggu tugas panjang</summary>

**Tujuan:** Owner tetap bisa memakai Muse saat pekerjaan lain masih berjalan.

**Yang bisa dilakukan Owner**

- Jalankan beberapa pekerjaan di percakapan terpisah, termasuk saat Agent Hermes juga memakai Muse.
- Terima hasil yang sudah siap meski tugas yang dimulai lebih dulu belum selesai.
- Kirim pesan pribadi tanpa harus menunggu seluruh antrean Agent Hermes habis.

**Cara kerja:** BridgeMuse memeriksa chat aktif secara bergantian dalam satu tab per profil. Pesan Owner mendapat giliran aman berikutnya tanpa memotong unggahan atau pengiriman yang sedang berlangsung.

> **Contoh** · Agent Hermes menunggu hasil riset dari Muse. Owner meminta ringkasan singkat di General. Jika ringkasan selesai lebih dulu, Owner langsung menerimanya. Riset tetap dipantau dan hasilnya kembali ke Agent Hermes.

**Batasan:** Pesan di chat yang sama tetap diproses berurutan. Jumlah pekerjaan yang benar-benar bisa berjalan bersamaan bergantung pada Muse.

**Selesai jika:** Tugas yang selesai tidak berurutan tetap sampai ke peminta masing-masing, tanpa ada tugas lain yang luput dipantau.

**Perlu:** Percakapan terpisah dan pelacakan tugas. FT06 diperlukan hanya untuk membagi pekerjaan lintas akun.

</details>

<a id="ft08"></a>
<details>
<summary><strong>FT08 · Operasi harian dan pemulihan</strong> — Lanjut setelah gangguan tanpa mengulang tugas</summary>

**Tujuan:** BridgeMuse tetap bekerja meski Owner tidak membuka desktop server dan bisa melanjutkan pekerjaan setelah gangguan.

**Yang bisa dilakukan Owner**

- Tutup tampilan desktop tanpa menghentikan pekerjaan di server.
- Lanjutkan pekerjaan, pertanyaan dan pengiriman yang tertunda setelah koneksi kembali atau aplikasi dimulai ulang.
- Ketahui kapan Owner perlu login manual atau memeriksa masalah yang tidak dapat dipulihkan otomatis.

**Cara kerja:** BridgeMuse memeriksa apa tindakan yang sudah berhasil sebelum bertindak. Kalau hanya pengiriman hasil yang gagal, yang dipulihkan adalah pengirimannya, bukan seluruh pekerjaan Muse.

> **Contoh** · Muse sudah membuat laporan, tetapi Telegram menolak kirimannya. Setelah penyebabnya teratasi, BridgeMuse mengirim PDF yang tersimpan. Owner tidak perlu meminta laporan baru.

**Batasan:** Jika tanda terima hilang, BridgeMuse tidak langsung mengirim ulang. Koneksi terputus juga bukan alasan membuka browser kedua atau menutup draf Owner.

**Selesai jika:** Setelah gangguan, pekerjaan berlanjut ke tujuan asal atau Owner mendapat penjelasan tentang bagian yang tertahan dan tindakan yang diperlukan.

**Perlu:** Catatan tugas dan hasil dari fitur yang dipakai. Perlindungan draf dan pencegahan kiriman ganda sudah berlaku sejak fitur pertama.

</details>

## Daftar ide

Belum ada ide tambahan yang dicatat. **“Simpan ide ini dulu”** berarti mencatat gagasan dan manfaatnya di sini, tanpa mengubah prioritas atau memulai pengerjaan.

## Riwayat rilis

Belum ada rilis produk. Saat rilis pertama tersedia, catat tanggal, versi, kode fitur dan manfaat yang sudah bisa digunakan.
