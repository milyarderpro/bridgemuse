# BridgeMuse

[Pilih fitur](#peta-fitur) · [Lihat contoh](#katalog-fitur) · [Hal yang masih terbuka](#hal-yang-masih-terbuka) · [Daftar ide](#daftar-ide) · [Riwayat rilis](#riwayat-rilis)

## Mengenal BridgeMuse

BridgeMuse menghubungkan **Owner** dan **Agent Hermes** dengan Muse. Owner bisa mengobrol langsung lewat bot Telegram pribadi tanpa melalui Agent Hermes. Untuk pekerjaan yang didelegasikan, Agent Hermes berhubungan langsung dengan Muse lewat BridgeMuse.

```text
Owner lewat Telegram  ↔  BridgeMuse  ↔  Chat pribadi di Muse
Agent Hermes          ↔  BridgeMuse  ↔  Chat khusus Agent Hermes di Muse
```

**Aturan sejak fitur pertama**

- **Privat.** Bot hanya untuk Owner, bukan grup atau pengirim lain. Agent Hermes hanya bisa membuka chat dan file miliknya. Pekerjaan Agent Hermes tidak muncul di bot Owner.
- **Tepat tujuan.** Hasil kembali ke asal permintaan, bukan chat terakhir. Jika tujuan meragukan, pengiriman ditahan dan kendala dilaporkan.
- **Tidak terkirim ganda.** Jika koneksi putus saat mengirim, periksa dulu apakah pesan sudah masuk. Dua pesan identik yang dikirim terpisah bukan duplikat.
- **Login manual.** Owner login saat profil dijeda. BridgeMuse tidak meminta sandi atau menimpa draf. Lanjut hanya jika profil tepat, Muse terkonfirmasi login dan kolom pesan siap.

**Saat ini:** Pembukaan profil `01` dan kesiapan Muse sudah diuji. Chat dua arah lewat Telegram belum tersedia. Katalog berikut menjelaskan hasil yang diinginkan, bukan daftar fitur yang sudah dirilis.

## Peta fitur

Pilih nama fitur, lalu buka judulnya. **Kode fitur tetap, urutan pengerjaan bisa berubah.** Versi ditentukan saat menyiapkan rilis. Untuk meminta revisi, cukup sebut kode fitur dan perilaku yang diinginkan.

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

Baca **Contoh** untuk membayangkan pemakaian dan **Selesai jika** untuk menilai hasil. Bagian **Perlu** menyebut kemampuan pendukung, bukan kewajiban mengerjakan semua fitur secara berurutan.

<a id="ft01"></a>
<details>
<summary><strong>FT01 · Chat teks lewat Telegram</strong> — Tanya hari ini, lanjutkan besok</summary>

**Tujuan:** Mengobrol langsung dengan Muse dari ponsel tanpa membuka desktop setiap kali.

**Yang bisa dilakukan Owner**

- Kirim teks lewat General, ruang utama bot. BridgeMuse mempertahankan bahasa, baris dan urutan tanpa menerjemahkan atau menulis ulang. Balasan tetap terhubung ke pesan asal jika pasangannya diketahui.
- Terima setiap pesan Muse, termasuk kabar perkembangan di chat. Dua pesan tetap dua. Jika satu pesan disunting, salinannya ikut berubah tanpa menumpuk versi lama.
- Tutup Telegram lalu kembali untuk membaca jawaban utuh, termasuk teks panjang, dan melanjutkan pembahasan.
- Lihat indikator **“sedang mengetik”** di Telegram saat Muse menyiapkan balasan teks. Status ini sementara. Hilangnya indikator bukan bukti semua tugas selesai.

**Cara kerja:** General selalu menuju chat utama Muse. Kabar seperti “Generate video” diteruskan jika Muse mengirimnya sebagai pesan, bukan jika hanya berupa label aktivitas. Pemberitahuan layanan dibedakan dari ucapan Muse.

> **Contoh** · Pagi hari, Owner menulis “Beri tiga ide usaha rumahan.” Besoknya, Owner bertanya “Berapa modal untuk ide kedua?” Pertanyaan itu masuk ke percakapan yang sama, meski BridgeMuse sempat dimulai ulang.

**Batasan:** Saat Owner mengirim pesan berikutnya, yang menentukan adalah kesiapan chat, bukan jumlah tugas yang belum selesai.

- **Chat belum bisa menerima pesan:** bot memberi tahu, “Muse masih sibuk. Pesan ini belum dikirim. Silakan kirim lagi nanti.” Pesan tidak masuk antrean dan tidak dikirim otomatis setelah chat siap.
- **Chat sudah bisa menerima pesan:** Owner bisa melanjutkan obrolan meski tugas sebelumnya masih berjalan di latar belakang. Contohnya, saat Muse membuat video, Owner bisa menanyakan hal lain. Hasil video tetap terkait dengan permintaan awal (FT03).

**Selesai jika:** Jawaban utuh dan berurutan. Pesan yang ditolak tidak terkirim belakangan. Setelah aplikasi dimulai ulang, Owner bisa melanjutkan chat tanpa menerima ulang jawaban lama.

**Perlu:** Satu bot privat khusus Owner dan profil `01` yang sudah login ke Muse.

</details>

<a id="ft02"></a>
<details>
<summary><strong>FT02 · Banyak percakapan</strong> — Satu topik untuk setiap pembahasan</summary>

**Tujuan:** Memisahkan urusan bisnis, rumah dan proyek lain tanpa berganti bot.

**Yang bisa dilakukan Owner**

- Buat topik sendiri atau ketik `/new`. Topik kosong tidak membuat chat di Muse. Chat baru dibuat saat kiriman pertama siap, termasuk jika berupa lampiran setelah FT03 tersedia.
- Buka lagi topik untuk melanjutkan chat. `/main` kembali ke General tanpa memutus hubungan topik lain. Perintah navigasi tidak dikirim ke Muse sebagai pesan.
- Gunakan `/chats` untuk membuka chat pribadi di akun bot ini. Jika chat lama baru ditautkan, Telegram hanya menampilkan **pesan baru sejak penautan**. Riwayat dan konteks di Muse tetap utuh.
- Beri nama topik sendiri. Judul otomatis dari Muse hanya boleh menggantikan judul sementara buatan BridgeMuse.

**Cara kerja:** General tetap menuju chat utama. `/chats` membuka topik yang sudah ada atau menautkan topik baru tanpa menggandakan chat Muse. Setiap topik yang dipakai punya chat sendiri. Semua memakai satu tab bergantian.

> **Contoh** · Owner membahas modal di topik **Bisnis** dan desain dapur di **Rumah**. Saat Owner kembali ke **Bisnis** dan menulis “Tambahkan biaya sewa”, pesan itu masuk ke pembahasan modal.

**Batasan:** `/chats` tidak menampilkan chat Agent Hermes atau chat yang asalnya belum jelas. Jika topik hilang, BridgeMuse menyimpan pekerjaan dan memberi tahu Owner, bukan mengalihkan pesan ke General.

**Selesai jika:** Setelah Owner berpindah topik atau memulai ulang aplikasi, setiap jawaban tetap sampai ke topik asal. Tidak ada chat ganda atau tab browser tambahan.

**Perlu:** Chat teks FT01 dan dukungan topik pada bot pribadi.

</details>

<a id="ft03"></a>
<details>
<summary><strong>FT03 · File dan media</strong> — Kirim bahan, terima hasil yang bisa dibuka</summary>

**Tujuan:** Mengirim bahan dan menerima hasil yang bisa dibuka, baik untuk Owner di Telegram maupun Agent Hermes lewat jalurnya sendiri.

**Yang bisa dilakukan Owner dan Agent Hermes**

- Kirim satu atau beberapa lampiran yang didukung, dengan atau tanpa instruksi. Keterangan dan urutannya tetap terjaga.
- Minta Muse mengolah dokumen, membuat gambar atau melanjutkan gambar menjadi video dalam chat yang sama, sesuai kemampuan Muse.
- Terima hasil yang muncul setelah teks. Di Telegram, foto tampil sebagai foto, video yang didukung bisa diputar, dan dokumen bisa diunduh. Pratinjau saja belum dianggap berhasil.
- Ketahui lampiran mana yang masih diproses atau gagal. Hasil yang sudah berhasil tidak dibuat ulang. Agent Hermes hanya bisa membuka file miliknya, meski nama filenya sama.
- Jika file hasil untuk Owner terlalu besar untuk Telegram, bot memberi tahu **nama dan lokasi file di VPS**. Owner bisa mengambil file asli lewat desktop VPS tanpa tautan publik.

**Cara kerja:** BridgeMuse menunggu semua bahan siap sebelum mengirim permintaan. Hasil asli disimpan secara privat. BridgeMuse memeriksa setiap file dan tidak meneruskan file rusak. Nama file yang sama tidak membuat hasil saling menimpa.

> **Contoh** · Owner mengirim dua foto kemasan dengan pesan “Bandingkan keduanya dan buat laporan.” Jika Muse menghasilkan PDF, Owner bisa mengunduhnya di chat yang sama. Jika foto kedua gagal diunggah, permintaan tidak diteruskan setengah lengkap.

**Batasan:** Salinan file di VPS tetap tersimpan sampai Owner menghapusnya secara manual. Tidak ada penghapusan otomatis, jadi pemakaian ruang bisa terus bertambah. Telegram bisa mengompres foto. BridgeMuse tidak diam-diam mengganti format. Kualitas hasil bergantung pada Muse.

**Selesai jika:** Penerima yang berhak bisa membuka hasil tugasnya. File terlalu besar bisa ditemukan di VPS dan tidak ditandai terkirim lewat Telegram. Jika satu lampiran gagal, hasil lain tidak hilang dan paket tidak dinyatakan lengkap.

**Perlu:** FT01 untuk Telegram dan FT02 jika memakai topik. Kemampuan file yang sama dipakai di FT05 tanpa bot Telegram.

</details>

<a id="ft04"></a>
<details>
<summary><strong>FT04 · Pertanyaan dan pilihan</strong> — Jawab Muse tanpa meninggalkan Telegram</summary>

**Tujuan:** Memberi keputusan saat Muse membutuhkan arahan sebelum melanjutkan pekerjaan.

**Yang bisa dilakukan Owner**

- Baca pertanyaan lanjutan di chat asal tugas.
- Pilih tombol dengan tulisan dan urutan yang sama seperti di Muse.
- Ketik jawaban atau ubah instruksi jika Muse menyediakan kolom teks.
- Kembali dari topik lain untuk menjawab pertanyaan yang masih aktif. Jawaban dan hasil berikutnya tetap masuk ke topik asal.

**Cara kerja:** Saat Owner memilih di Telegram, BridgeMuse menekan pilihan asli pada pertanyaan yang tepat di Muse. Setelah pilihan diterima, tombol itu tidak bisa dipakai lagi.

> **Contoh** · Owner meminta Muse membuat undangan. Muse menawarkan **Formal** atau **Santai**. Meski Owner tidak sengaja mengetuk **Santai** dua kali, Muse menerima satu pilihan dan melanjutkan penulisan undangan.

**Batasan:** Hanya Owner yang memilih di Telegram. Jika hanya ada tombol, BridgeMuse tidak menebak jawaban dari teks atau mengirimnya belakangan. Pesan lama bukan jawaban. Pilihan yang kedaluwarsa, berubah atau sudah dijawab diabaikan. Tidak ada persetujuan sensitif otomatis.

**Selesai jika:** Jawaban Owner diterapkan sekali pada pertanyaan yang benar dan kelanjutan pekerjaan kembali ke chat asal tanpa mengulang instruksi.

**Perlu:** FT01 dan pertanyaan aktif dari Muse. Berpindah topik membutuhkan FT02. Pertanyaan untuk Agent Hermes ditangani lewat FT05.

</details>

<a id="ft05"></a>
<details>
<summary><strong>FT05 · Delegasi dari Agent Hermes</strong> — Memberi tugas, menerima hasil dan meminta revisi</summary>

**Tujuan:** Agent Hermes bisa menugaskan pekerjaan kepada Muse tanpa perlu Owner meneruskan pesan atau memindahkan file di antara keduanya.

**Yang bisa dilakukan Agent Hermes**

**Memberi tugas dan melanjutkan pekerjaan lain**

- Kirim instruksi dengan atau tanpa file ke chat khusus baru, atau cari dan lanjutkan percakapan milik Agent Hermes yang sama.
- Dapatkan nomor tugas dan lanjutkan pekerjaan lain tanpa memantau Muse. Nomor berarti permintaan tercatat, **bukan** berarti Muse sudah menerima atau menyelesaikannya.
- Periksa status: tercatat, diterima Muse, didelegasikan, sedang dikerjakan, menunggu jawaban atau file, selesai, atau gagal. Pembatalan harus didukung dan terkonfirmasi; berhenti memantau bukan berarti batal.

**Berdiskusi dan memperbaiki hasil**

- Jawab pertanyaan aktif atau pilih opsi sesuai kewenangan. Instruksi baru menunggu klarifikasi selesai, bukan otomatis menjadi jawaban. Tindakan sensitif tidak disetujui otomatis.
- Terima kabar saat perlu menjawab, hasil tersimpan atau tugas gagal. Baca teks dan buka foto, gambar, video atau dokumen yang didukung untuk dinilai. Jika lampiran masih diproses, hasil belum lengkap.
- Minta revisi di chat yang sama tanpa menimpa hasil sebelumnya. Gunakan hasil yang dipilih untuk tugas utama Owner.

**Cara kerja:** BridgeMuse memantau tugas dan mengabari sesi asal. Jika sesi A tidak tersedia, hasil tidak dialihkan ke sesi B meski keduanya milik Agent Hermes yang sama. Nomor tugas bisa dipakai untuk mengambil hasil, tetapi bukan pengganti izin akses.

> **Contoh** · Owner meminta halaman promosi kopi. Agent Hermes mengerjakan halaman sambil meminta gambar produk dari Muse. Saat Muse bertanya “Kotak atau mendatar?”, Agent Hermes memilih mendatar, memeriksa gambar, meminta versi tanpa tulisan, lalu memasang hasil revisi.

**Batasan:** Komunikasi dua arah, tetapi kewenangan satu arah. **Muse boleh bertanya, bukan memberi tugas kepada Agent Hermes.** Pesan Muse tidak bisa memerintahkan Agent Hermes menjalankan alat, membuka data pribadi atau mengirim hasil ke pihak lain.

**Selesai jika:** Tanpa perantara Owner, Agent Hermes bisa menerima kabar setelah meninggalkan tugas, menjawab pertanyaan, membuka hasil dan meminta revisi.

**Perlu:** Sambungan Hermes (MCP), chat khusus dan pelacakan tugas. Tidak memerlukan bot Telegram atau tombol FT04. Lampiran memakai kemampuan file FT03. [Kelanjutan otomatis sesi perlu dibuktikan.](#hal-yang-masih-terbuka)

</details>

<a id="ft06"></a>
<details>
<summary><strong>FT06 · Beberapa akun Muse</strong> — Ganti akun cukup dengan membuka bot lain</summary>

**Tujuan:** Memakai beberapa akun tanpa keluar dan masuk bergantian.

**Cara memilih akun**

- **Owner:** Buka bot A untuk akun A atau bot B untuk akun B. Tidak ada menu ganti akun. Bot A tidak memakai B meski A sibuk.
- **Agent Hermes — otomatis:** Untuk tugas baru, BridgeMuse memilih akun yang diizinkan, sudah login dan siap berdasarkan beban dan panjang antrean. Akun yang terganggu atau mencapai batas pemakaian dilewati.
- **Agent Hermes — manual:** Pakai akun pilihan. Jika sibuk, tunggu. Jika terhambat, jelaskan alasannya.
- **Lanjutkan:** Tetap di akun dan chat asal meski akun lain kosong.

**Cara kerja:** Tiap akun memakai profil khusus dengan satu jendela dan satu tab. Jika semua akun yang memenuhi syarat sibuk, tugas dengan pilihan otomatis masuk antrean, bukan membuka sesi tambahan.

> **Contoh** · Akun A meminta login saat laporan sedang dibuat. Owner tetap bisa mengobrol lewat bot B. Setelah Owner login kembali ke A, laporan tadi tetap ditangani di A.

**Batasan:** Owner memastikan akun yang benar saat login. BridgeMuse memeriksa profil dan status login, tetapi tidak mendeteksi jika akun yang digunakan keliru.

**Selesai jika:** Bot dan tugas lanjutan tetap di profil yang ditetapkan. Gangguan satu profil tidak menghentikan profil lain yang siap.

**Perlu:** Profil terpisah dan satu bot per akun yang dipakai lewat Telegram. Pilihan akun oleh Agent Hermes memakai jalur FT05.

</details>

<a id="ft07"></a>
<details>
<summary><strong>FT07 · Pekerjaan bersamaan</strong> — Hasil yang siap bisa diterima lebih dulu</summary>

**Tujuan:** Owner tetap bisa memakai Muse saat pekerjaan lain masih berjalan.

**Yang bisa dilakukan Owner dan Agent Hermes**

- Jalankan beberapa pekerjaan di chat terpisah dalam satu akun. Dengan FT06, satu Agent Hermes juga bisa bekerja di beberapa akun sekaligus.
- Berbagi kapasitas dengan Agent Hermes lain tanpa berbagi hak membaca percakapan.
- Terima hasil yang siap lebih dulu tanpa harus menunggu semua tugas sebelumnya selesai.

**Urutan giliran saat satu profil sibuk**

1. Interaksi langsung Owner.
2. Jawaban atas pertanyaan Muse.
3. Pengambilan hasil yang sudah siap.
4. Tugas baru Agent Hermes.
5. Pemeriksaan rutin pekerjaan yang masih berjalan.

**Cara kerja:** Prioritas berlaku pada giliran aman berikutnya, bukan memotong pengetikan, unggahan atau pengiriman. BridgeMuse tetap bergantian memeriksa chat aktif dalam satu tab, bahkan saat pesan baru terus masuk.

> **Contoh** · Agent Hermes menunggu riset dari Muse. Owner meminta ringkasan di General. Jika ringkasan siap lebih dulu, Owner bisa menerimanya tanpa menunggu riset. Hasil riset tetap kembali ke Agent Hermes.

**Batasan:** Pengiriman dalam satu chat tetap bergiliran. Tugas latar belakang tidak mengunci chat yang sudah siap menerima pesan. Menunggu klarifikasi di satu chat tidak menghentikan chat lain. Kapasitas dan jeda deteksi bergantung pada Muse.

**Selesai jika:** Hasil yang selesai tidak berurutan tetap sampai ke peminta masing-masing, tanpa ada tugas lain yang luput dipantau.

**Perlu:** Percakapan terpisah dan pelacakan tugas. FT06 diperlukan hanya untuk membagi pekerjaan lintas akun.

</details>

<a id="ft08"></a>
<details>
<summary><strong>FT08 · Operasi harian dan pemulihan</strong> — Lanjut setelah gangguan tanpa mengulang tugas</summary>

**Tujuan:** BridgeMuse bekerja sepanjang hari di server tanpa Owner harus terus membuka desktop. Ini target, bukan jaminan bebas gangguan.

**Yang bisa dilakukan Owner**

- Tutup tampilan desktop di perangkat Owner tanpa mematikan server. Sambungkan kembali jika perlu login manual.
- Lanjutkan pekerjaan, pertanyaan dan pengiriman yang tertunda setelah jaringan pulih atau aplikasi dimulai ulang. BridgeMuse memeriksa kembali profil, percakapan dan pesan asal.
- Saat login kedaluwarsa, terima pemberitahuan tanpa isi pekerjaan Agent Hermes. Hanya profil terkait yang dijeda. Setelah login manual, status diperiksa ulang sebelum tugas dilanjutkan.

**Cara kerja:** Koneksi putus tidak berarti browser berhenti. Pulihkan tab hanya jika benar-benar hilang. Buka kembali browser milik BridgeMuse hanya jika prosesnya berhenti dan profilnya bebas. Jangan ambil alih jendela lain atau tutup draf Owner.

> **Contoh** · Pengiriman laporan gagal karena gangguan Telegram yang sudah terkonfirmasi. Setelah pulih, BridgeMuse mengirim PDF yang tersimpan, bukan meminta Muse membuat laporan baru. Jika PDF terlalu besar, gunakan cara pengambilan di FT03.

**Batasan:** Kirim ulang dari hasil tersimpan hanya jika pengiriman sebelumnya dipastikan gagal. Jika tanda terima hilang, tombol berubah atau tujuan meragukan, periksa dulu. Bila tetap tidak jelas, tahan tindakan dan laporkan kendala tanpa membocorkan data pribadi.

**Selesai jika:** Layanan tetap bekerja tanpa desktop tersambung. Setelah gangguan, pekerjaan berlanjut ke tujuan asal atau kendala dilaporkan setelah upaya pemulihan terbatas, tanpa mengulang tugas Muse.

**Perlu:** Catatan tugas dan hasil dari fitur yang dipakai. FT08 menguji pemulihan secara menyeluruh. Perlindungan draf dan pencegahan kiriman ganda berlaku sejak fitur pertama.

</details>

## Hal yang masih terbuka

**Yang perlu dibuktikan saat integrasi, bukan pertanyaan untuk Owner:**

- **FT01:** Kapan chat siap menerima pesan lagi saat tugas lain masih berjalan? Pastikan balasan dan hasil yang datang belakangan tidak tertukar. Uji juga indikator mengetik dan perubahan status login tanpa memuat ulang halaman.
- **FT02–FT04:** Dukungan topik dan judul bot pribadi, tombol serta format media yang benar-benar bisa digunakan. BridgeMuse tidak menjanjikan semua jenis pembuatan atau penyuntingan video.
- **FT05:** Pemberitahuan otomatis tidak sama dengan sesi Agent Hermes yang otomatis aktif kembali. Kelanjutan sesi asal, transfer file privat dan dukungan pembatalan perlu diuji. Sesi baru tidak dihitung sebagai kelanjutan sesi lama.
- **FT07–FT08:** Jumlah tugas serentak, waktu sampai hasil terdeteksi dan langkah manual setelah server dimulai ulang belum diketahui. Pesan “tugas sudah didelegasikan” atau jeda mengetik bukan bukti tugas selesai.

**Di luar cakupan:** Login otomatis, pengaturan akun atau jaringan browser, pemantauan kuota khusus, dasbor web, bot admin, akses publik dan penagihan. BridgeMuse bukan asisten AI baru. Pemisahan akses chat tidak menjamin Muse memisahkan memori internal antarpercakapan dalam satu akun.

## Daftar ide

Ide berikut **belum disetujui** dan tidak mengubah prioritas fitur:

- Berpindah tujuan percakapan dengan membalas pesan dari chat lain.
- Perintah Telegram untuk meminta kembali hasil yang sudah tersimpan.
- Menu khusus untuk memeriksa status pekerjaan.

**“Simpan ide ini dulu”** berarti mencatat gagasan dan manfaatnya di sini, bukan memulai pengerjaan.

## Riwayat rilis

Belum ada rilis produk. Saat rilis pertama tersedia, catat tanggal, versi, kode fitur dan manfaat yang sudah bisa digunakan.
