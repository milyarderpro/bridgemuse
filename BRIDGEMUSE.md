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

Pilih fitur di tabel, lalu buka judulnya. Semua contoh di bawah menggambarkan **hasil yang dituju**, bukan fitur yang sudah dirilis.

<a id="ft01"></a>
<details>
<summary><strong>FT01 · Chat teks lewat Telegram</strong> — Tanya hari ini, lanjutkan besok</summary>

**Tujuan:** Mengobrol langsung dengan Muse dari ponsel tanpa membuka desktop setiap kali.

**Yang bisa kamu lakukan**

- Kirim teks lewat General, ruang utama bot pribadi. Bahasa, urutan dan baris pesan tetap seperti yang kamu tulis.
- Terima jawaban lengkap di tempat yang sama. Kalau Muse memperbarui satu pesan, isi pesan itu ikut berubah, bukan muncul salinan baru setiap kali.
- Lanjutkan pembahasan sebelumnya tanpa menyalin ulang jawaban Muse.
- Ketahui kapan bot masih sibuk, perlu login ulang atau belum bisa memastikan pesan terkirim.

**Cara kerja:** General selalu terhubung ke chat utama Muse. BridgeMuse mencocokkan setiap balasan dengan pesan yang kamu kirim.

> **Contoh** · Pagi: “Beri tiga ide usaha rumahan.” Besoknya: “Berapa modal untuk ide kedua?” Pertanyaan itu masuk ke percakapan yang sama, meski BridgeMuse sempat dimulai ulang.

**Batasan:** Satu permintaan aktif. Saat sibuk, bot memberi tahu kamu, bukan diam-diam memulai tugas kedua. File dan topik terpisah punya fitur sendiri.

**Selesai jika:** Kamu bisa tanya jawab beberapa kali di General, melanjutkan setelah aplikasi dimulai ulang, dan tidak menerima kembali jawaban lama sebagai jawaban baru.

**Perlu:** Satu bot privat khusus pemilik dan profil `01` yang sudah login ke Muse.

</details>

<a id="ft02"></a>
<details>
<summary><strong>FT02 · Banyak percakapan</strong> — Satu topik untuk setiap pembahasan</summary>

**Tujuan:** Memisahkan urusan bisnis, rumah dan proyek lain tanpa berganti bot.

**Yang bisa kamu lakukan**

- Buat topik sendiri atau ketik `/new`. Percakapan di Muse baru dibuat saat kamu mengirim pesan pertama.
- Buka lagi topik untuk melanjutkan chat tersebut. Gunakan `/main` untuk kembali ke General.
- Pilih chat pribadi lama melalui `/chats`. Jika belum punya topik, BridgeMuse membuat topik untuk chat lama itu, bukan menggandakan percakapannya.
- Beri nama topik sendiri. Judul otomatis dari Muse hanya boleh menggantikan judul sementara buatan BridgeMuse.

**Cara kerja:** General tetap menuju chat utama. Setiap topik lain punya pasangan chat tersendiri di Muse. Semuanya memakai satu tab browser secara bergantian.

> **Contoh** · Di **Bisnis**, kamu menghitung modal. Di **Rumah**, kamu membahas dapur. Buka kembali **Bisnis** dan tulis “Tambahkan biaya sewa.” Pesan itu tidak masuk ke pembahasan dapur.

**Batasan:** `/chats` tidak menampilkan pekerjaan agen atau chat yang asalnya belum jelas. Menautkan chat lama tidak berarti menyalin seluruh riwayatnya.

**Selesai jika:** Kamu bisa berpindah topik dan memulai ulang aplikasi tanpa kehilangan pasangan chat, menerima jawaban di topik yang salah, atau menambah tab browser.

**Perlu:** Chat teks FT01 dan dukungan topik pada bot pribadi.

</details>

<a id="ft03"></a>
<details>
<summary><strong>FT03 · File dan media</strong> — Kirim bahan, terima hasil yang bisa dibuka</summary>

**Tujuan:** Mengolah dokumen, foto atau video bersama Muse tanpa memindahkan file lewat desktop.

**Yang bisa kamu lakukan**

- Kirim satu atau beberapa lampiran yang didukung, dengan atau tanpa instruksi. Keterangan dan urutannya tetap terjaga.
- Lihat foto di Telegram, putar video yang didukung dan unduh dokumen. Kamu menerima hasilnya, bukan sekadar tangkapan layar atau tautan pratinjau.
- Terima lampiran yang selesai belakangan, meski jawaban teks sudah muncul.
- Ketahui file mana yang gagal, misalnya karena terlalu besar untuk Telegram.

**Cara kerja:** BridgeMuse menunggu semua bahan siap sebelum mengirim permintaan. Setiap hasil dikembalikan ke chat asal setelah file selesai diambil dan bisa dibuka.

> **Contoh** · Kirim dua foto kemasan dengan pesan “Bandingkan keduanya dan buat laporan.” Kalau Muse menghasilkan PDF, kamu bisa mengunduhnya di chat yang sama. Kalau foto kedua gagal diunggah, Muse tidak diminta membandingkan satu foto saja.

**Batasan:** Jenis hasil bergantung pada kemampuan Muse dan batas Telegram. File yang ditolak tidak diam-diam diubah jenisnya atau dibagikan lewat tautan publik.

**Selesai jika:** Kamu bisa membuka hasil yang sesuai dengan permintaanmu dan mengetahui jika ada lampiran yang belum berhasil dikirim.

**Perlu:** Jalur pesan FT01. FT02 hanya diperlukan untuk penggunaan di beberapa topik.

</details>

<a id="ft04"></a>
<details>
<summary><strong>FT04 · Pertanyaan dan pilihan</strong> — Jawab Muse tanpa meninggalkan Telegram</summary>

**Tujuan:** Memberi keputusan saat Muse membutuhkan arahan sebelum melanjutkan pekerjaan.

**Yang bisa kamu lakukan**

- Baca pertanyaan lanjutan di chat tempat kamu memberi tugas.
- Pilih tombol dengan tulisan dan urutan yang sama seperti di Muse.
- Ketik jawaban atau ubah instruksi jika Muse menyediakan kolom teks.
- Kembali dari topik lain dan menjawab pertanyaan yang masih aktif.

**Cara kerja:** Saat kamu memilih di Telegram, BridgeMuse menekan pilihan asli pada pertanyaan yang tepat di Muse. Setelah pilihan diterima, tombol itu tidak bisa dipakai lagi.

> **Contoh** · Kamu minta dibuatkan undangan. Muse menawarkan **Formal** atau **Santai**. Kamu mengetuk **Santai** dua kali tanpa sengaja. Muse menerima satu pilihan dan melanjutkan penulisan undangan.

**Batasan:** Jika Muse hanya menyediakan tombol, BridgeMuse tidak menebak pilihan dari teks. Pesan lama dalam antrean bukan jawaban. Pilihan yang berubah atau kedaluwarsa tidak dijalankan.

**Selesai jika:** Jawabanmu diterapkan sekali pada pertanyaan yang benar dan kelanjutan pekerjaan kembali ke chat asal tanpa mengulang instruksi.

**Perlu:** Jalur pesan FT01 dan cara mengenali pertanyaan yang masih aktif.

</details>

<a id="ft05"></a>
<details>
<summary><strong>FT05 · Delegasi dari Hermes</strong> — Agen memberi tugas, menerima hasil dan meminta revisi</summary>

**Tujuan:** Agen Hermes seperti Devo bisa menugaskan pekerjaan kepada Muse seperti meminta bantuan rekan kerja. Kamu tidak perlu menyalin pesan atau file di antara keduanya.

**Yang bisa dilakukan agen**

**Memberi tugas dan melanjutkan pekerjaan lain**

- Beri instruksi dengan bahasa sehari-hari, sertakan bahan bila perlu, lalu pilih chat baru atau lanjutkan chat milik agen itu sendiri.
- Dapatkan nomor tugas dan lanjutkan pekerjaan lain tanpa menunggu atau mengecek Muse terus-menerus.
- Periksa status kapan saja. Dapatkan kabar ketika Muse butuh jawaban, hasil sudah siap atau pekerjaan gagal.

**Berdiskusi dan memperbaiki hasil**

- Jawab pertanyaan Muse atau pilih opsi yang tersedia sesuai arahan dan kewenangan agen.
- Baca teks serta ambil foto, gambar, video dan dokumen yang didukung. Agen bisa membuka dan menilai hasil sesuai kemampuannya, bukan hanya menerima pesan “selesai”.
- Minta revisi di percakapan yang sama, lalu gunakan hasilnya untuk menyelesaikan tugas utama darimu.

**Cara kerja:** BridgeMuse memantau tugas dan memberi kabar ke sesi agen yang menugaskannya. Jika pemberitahuan gagal, agen yang berhak tetap bisa mengambil hasil lewat nomor tugas.

> **Contoh** · Kamu meminta Devo membuat halaman promosi kopi. Devo meminta Muse membuat foto produk sambil mengerjakan halaman. Muse bertanya, “Kotak atau mendatar?” Devo memilih mendatar, memeriksa gambar, lalu meminta versi tanpa tulisan. Setelah revisi cocok, Devo memasangnya di halaman.

**Batasan:** Komunikasi dua arah, tetapi kewenangan satu arah. **Muse boleh bertanya, bukan memberi tugas kepada Hermes.** Pesan Muse tidak bisa memerintahkan agen menjalankan alat, membuka data pribadi atau mengirim hasil ke pihak lain.

**Selesai jika:** Agen bisa meninggalkan tugas, menerima kabar, menjawab pertanyaan, membuka hasil dan meminta revisi tanpa kamu menjadi kurir. Hasil tidak berpindah ke agen atau sesi lain.

**Perlu:** Sambungan Hermes ke BridgeMuse (MCP), chat khusus agen dan pelacakan tugas. Lampiran membutuhkan kemampuan transfer file seperti FT03. Jalur ini tidak memerlukan bot atau tombol Telegram.

</details>

<a id="ft06"></a>
<details>
<summary><strong>FT06 · Beberapa akun Muse</strong> — Ganti akun cukup dengan membuka bot lain</summary>

**Tujuan:** Memakai beberapa akun tanpa keluar dan masuk bergantian.

**Yang bisa kamu lakukan**

- Buka bot A untuk akun A atau bot B untuk akun B. Tidak perlu menu pemilih akun.
- Tetap gunakan akun B saat akun A perlu login ulang.
- Untuk tugas baru, agen bisa menentukan akun atau meminta BridgeMuse memilih akun yang diizinkan, siap dan tidak terlalu sibuk.

**Cara kerja:** Setiap akun memakai profil browser sendiri, dengan satu jendela dan satu tab. Pilihan otomatis hanya berlaku untuk tugas baru agen. Percakapan lanjutan tetap memakai akun asal.

> **Contoh** · Akun A meminta login saat laporan sedang dibuat. Kamu bisa mengobrol lewat bot B. Setelah kamu login kembali ke A, laporan tadi tetap ditangani di A, bukan dipindahkan ke B.

**Batasan:** Kamu bertanggung jawab memastikan akun yang benar saat login. BridgeMuse mengecek profil dan status login, tetapi tidak mendeteksi jika kamu masuk ke akun yang keliru.

**Selesai jika:** Masing-masing bot selalu menuju akun yang ditetapkan dan gangguan satu profil tidak menghentikan profil lain yang siap.

**Perlu:** Profil terpisah dan satu bot per akun yang dipakai lewat Telegram. Pilihan akun oleh agen memakai jalur FT05.

</details>

<a id="ft07"></a>
<details>
<summary><strong>FT07 · Pekerjaan bersamaan</strong> — Tugas singkat tidak perlu menunggu tugas panjang</summary>

**Tujuan:** Kamu tetap bisa memakai Muse saat pekerjaan lain masih berjalan.

**Yang bisa kamu lakukan**

- Jalankan beberapa pekerjaan di percakapan terpisah, termasuk saat agen juga memakai Muse.
- Terima hasil yang sudah siap meski tugas yang dimulai lebih dulu belum selesai.
- Kirim pesan pribadi tanpa harus menunggu seluruh antrean agen habis.

**Cara kerja:** BridgeMuse memeriksa chat aktif secara bergantian dalam satu tab per profil. Pesanmu mendapat giliran aman berikutnya tanpa memotong unggahan atau pengiriman yang sedang berlangsung.

> **Contoh** · Devo menunggu riset panjang dari Muse. Kamu meminta ringkasan singkat di General. Jika ringkasan selesai duluan, kamu langsung menerimanya. Riset tetap dipantau dan hasilnya kembali ke Devo.

**Batasan:** Pesan di chat yang sama tetap diproses berurutan. Jumlah pekerjaan yang benar-benar bisa berjalan bersamaan bergantung pada Muse.

**Selesai jika:** Tugas yang selesai tidak berurutan tetap sampai ke peminta masing-masing, tanpa ada tugas lain yang luput dipantau.

**Perlu:** Percakapan terpisah dan pelacakan tugas. FT06 diperlukan hanya untuk membagi pekerjaan lintas akun.

</details>

<a id="ft08"></a>
<details>
<summary><strong>FT08 · Operasi harian dan pemulihan</strong> — Lanjut setelah gangguan tanpa mengulang tugas</summary>

**Tujuan:** BridgeMuse tetap bekerja saat kamu tidak membuka desktop server, dan tahu apa yang perlu dilanjutkan setelah gangguan.

**Yang bisa kamu lakukan**

- Tutup tampilan desktop dari perangkatmu tanpa menghentikan pekerjaan di server.
- Lanjutkan pekerjaan, pertanyaan dan pengiriman yang tertunda setelah koneksi kembali atau aplikasi dimulai ulang.
- Ketahui kapan kamu perlu login manual atau memeriksa masalah yang tidak dapat dipulihkan otomatis.

**Cara kerja:** BridgeMuse memeriksa apa tindakan yang sudah berhasil sebelum bertindak. Kalau hanya pengiriman hasil yang gagal, yang dipulihkan adalah pengirimannya, bukan seluruh pekerjaan Muse.

> **Contoh** · Muse sudah membuat laporan, tetapi Telegram menolak kirimannya. Setelah penyebabnya teratasi, BridgeMuse mengirim PDF yang tersimpan. Kamu tidak perlu meminta laporan baru.

**Batasan:** Jika tanda terima hilang, BridgeMuse tidak langsung mengirim ulang. Koneksi terputus juga bukan alasan membuka browser kedua atau menutup drafmu.

**Selesai jika:** Pekerjaan bisa berlanjut ke tujuan asal setelah gangguan, atau kamu mendapat penjelasan yang jelas tentang bagian yang tertahan dan tindakan yang diperlukan.

**Perlu:** Catatan tugas dan hasil dari fitur yang dipakai. Perlindungan draf dan pencegahan kiriman ganda sudah berlaku sejak fitur pertama.

</details>

## Daftar ide

Belum ada ide tambahan yang dicatat. **“Simpan ide ini dulu”** berarti mencatat gagasan dan manfaatnya di sini, tanpa mengubah prioritas atau memulai pengerjaan.

## Riwayat rilis

Belum ada rilis produk. Saat rilis pertama tersedia, catat tanggal, versi, kode fitur dan manfaat yang sudah bisa digunakan.
