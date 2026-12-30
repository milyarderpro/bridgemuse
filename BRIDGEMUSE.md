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
- **Hasil tetap tersimpan.** Gangguan pengiriman tidak menghapus hasil atau memicu pembuatan ulang.
- **Login manual.** Owner login saat profil dijeda. BridgeMuse tidak meminta sandi atau menimpa draf. Lanjut hanya jika profil tepat, Muse terkonfirmasi login dan kolom pesan siap.

**Saat ini:** Pembukaan profil `01` dan kesiapan Muse sudah diuji. Chat dua arah lewat Telegram belum tersedia. Katalog berikut menjelaskan hasil yang diinginkan, bukan daftar fitur yang sudah dirilis.

## Peta fitur

**FT01** adalah target pertama untuk mencoba chat teks. **FT01–FT03** adalah target penggunaan sehari-hari di satu chat, termasuk menjawab pilihan dan bertukar file. Ini target pengembangan, bukan janji rilis.

| Kode | Fitur | Status |
|---|---|---|
| FT01 | [Chat Telegram](#ft01) | Prioritas berikutnya |
| FT02 | [Interaksi dan Pilihan](#ft02) | Direncanakan |
| FT03 | [File dan Media](#ft03) | Direncanakan |
| FT04 | [Manajemen Percakapan](#ft04) | Direncanakan |
| FT05 | [Delegasi Agent Hermes](#ft05) | Direncanakan |
| FT06 | [Pekerjaan Paralel](#ft06) | Direncanakan |
| FT07 | [Multiakun Muse](#ft07) | Direncanakan |
| FT08 | [Operasi dan Pemulihan](#ft08) | Direncanakan |

Kode fitur tetap meski nama atau prioritas berubah selama tujuan utamanya sama. Urutan di atas adalah prioritas awal, bukan syarat pengerjaan atau nomor versi. Tidak ada subfitur. Fitur baru berikutnya memakai FT09.

Untuk mengubah prioritas, cukup katakan **“Tunda FT04, prioritaskan FT05.”** Untuk meminta rencana tanpa memulai pengembangan, katakan **“Buat rencana FT05.”** Eksekusi perlu instruksi tersendiri. Fitur selesai belum berarti sudah dirilis.

## Katalog fitur

Buka nama fitur untuk melihat contoh penggunaan. Dalam contoh, “kamu” berarti Owner. Percakapan dan nama bot hanya ilustrasi. Lihat **Kriteria selesai** untuk menilai hasilnya.

<a id="ft01"></a>
<details>
<summary><strong>FT01 · Chat Telegram</strong> — Kirim pesan teks ke Muse dan baca balasannya langsung di Telegram.</summary>

**Contoh penggunaan**

Kamu membuka bot BridgeMuse di Telegram dan mengirim pesan.

> **Kamu:** Berikan tiga ide bisnis dengan modal Rp10 juta.
>
> **Muse:** Kamu bisa mencoba laundry rumahan, bisnis makanan beku, atau percetakan digital.
>
> **Kamu:** Jelaskan ide kedua lebih detail.
>
> **Muse:** Untuk bisnis makanan beku, kamu bisa mulai dengan mencari pemasok dan menyiapkan freezer.

Muse tahu “ide kedua” berarti bisnis makanan beku karena kamu melanjutkan chat yang sama. Kamu tidak perlu membuka desktop.

**Kemampuan**

- Kirim teks dari General, ruang utama bot, ke chat utama Muse. Bahasa, baris, urutan dan hubungan balasan yang dikenali tetap utuh.
- Baca jawaban panjang dan setiap kabar yang Muse kirim sebagai pesan. Dua pesan tetap dua. Suntingan memperbarui pesan yang sama, bukan menumpuk versi lama.
- Lihat “sedang mengetik” selama Muse menyiapkan balasan teks. Indikator ini sementara, bukan penanda semua tugas selesai. Pemberitahuan layanan dibedakan dari pesan Muse.
- Lanjutkan percakapan kapan pun chat siap menerima pesan, meski tugas sebelumnya masih berjalan. Misalnya, saat Muse membuat video, Owner bisa bertanya hal lain. Hasil video tetap terkait dengan permintaan awal (FT03).

**Batasan:** Jika chat terkunci, bot memberi tahu: “Muse masih sibuk. Pesan ini belum dikirim. Silakan kirim lagi nanti.” Tidak ada antrean atau pengiriman otomatis saat chat siap kembali.

**Kriteria selesai:** Balasan utuh, berurutan dan tepat sasaran. Pesan yang ditolak tidak dikirim belakangan. Setelah aplikasi dimulai ulang, chat bisa dilanjutkan tanpa mengulang jawaban lama.

**Kebutuhan pendukung:** Bot privat khusus Owner dan profil `01` yang sudah login ke Muse.

</details>

<a id="ft02"></a>
<details>
<summary><strong>FT02 · Interaksi dan Pilihan</strong> — Jawab pertanyaan Muse dengan mengetik atau menekan tombol di Telegram.</summary>

**Contoh penggunaan**

Kamu meminta Muse membuat poster promosi kedai kopi. Di Telegram, Muse menampilkan pertanyaan beserta tombol pilihannya.

> **Muse:** Gaya desain apa yang kamu inginkan?
>
> `Minimalis` · `Modern` · `Vintage`

Kamu mengetuk **Vintage** di Telegram. Muse menerima pilihan itu dan melanjutkan pembuatan poster bergaya vintage. Kamu tidak perlu membuka Muse untuk memilih lagi.

**Kemampuan**

- Baca pertanyaan di chat asal dan lihat tombol dengan tulisan serta urutan yang sama seperti di Muse.
- Pilih tombol untuk menekan pilihan asli di Muse. Setelah diterima, pilihan itu tidak bisa dipakai lagi.
- Kirim jawaban teks atau ubah instruksi jika Muse menyediakan kolom teks. Setelah FT04 tersedia, Owner juga bisa kembali dari topik lain untuk menjawab.

**Batasan:** Hanya Owner yang memilih. Jika hanya ada tombol, bot tidak menebak pilihan dari teks atau mengirim teks itu belakangan. Pesan lama, tombol yang berubah, kedaluwarsa atau sudah dijawab tidak berlaku. Tidak ada persetujuan sensitif otomatis.

**Kriteria selesai:** Jawaban diterapkan sekali pada pertanyaan yang benar dan hasil lanjutannya kembali ke chat asal tanpa mengulang instruksi.

**Kebutuhan pendukung:** FT01 dan pertanyaan aktif di Muse. Interaksi di General tidak perlu menunggu FT04. Agent Hermes menjawab lewat FT05.

</details>

<a id="ft03"></a>
<details>
<summary><strong>FT03 · File dan Media</strong> — Kirim foto, video, atau dokumen ke Muse dan terima hasilnya di Telegram.</summary>

**Contoh penggunaan**

Kamu melampirkan foto produk `kopi.jpg` di Telegram dan menulis:

> **Kamu:** Gunakan foto ini untuk membuat iklan kopi dengan latar pegunungan.

Setelah Muse selesai membuat gambar, hasilnya muncul di chat yang sama. Kamu bisa membuka gambar, mengunduhnya, atau membalas “Buat langitnya lebih cerah” untuk meminta revisi.

**Kemampuan**

- Kirim satu atau beberapa foto, video atau dokumen yang didukung, dengan atau tanpa instruksi. Urutan dan keterangan tetap terjaga. Jika satu unggahan gagal, permintaan tidak dikirim setengah lengkap.
- Terima foto, video yang bisa diputar dan dokumen yang bisa diunduh, termasuk hasil yang muncul setelah teks. Ketahui lampiran mana yang masih diproses atau gagal.
- Jika hasil terlalu besar untuk Telegram, ambil file asli lewat desktop VPS. Bot memberi nama dan lokasi file hanya ke chat privat asal, bukan tautan publik.

**Batasan:** Kemampuan pengolahan bergantung pada Muse. Telegram bisa mengompres foto. BridgeMuse tidak mengganti format diam-diam. File asli disimpan privat di VPS sampai Owner menghapusnya manual; pemakaian ruang bisa bertambah.

**Kriteria selesai:** Hasil yang didukung bisa dibuka, file rusak tidak diteruskan dan file bernama sama tidak saling menimpa. Kegagalan sebagian tidak menghilangkan atau mengulang hasil lain. Paket yang belum lengkap dan file yang hanya tersedia di VPS tidak ditandai terkirim lengkap.

**Kebutuhan pendukung:** FT01 untuk Telegram. File bisa digunakan di General tanpa menunggu FT04 atau FT05. Transfer file untuk Agent Hermes memakai kemampuan yang sama dan dibuktikan di FT05.

</details>

<a id="ft04"></a>
<details>
<summary><strong>FT04 · Manajemen Percakapan</strong> — Buat dan lanjutkan beberapa percakapan Muse lewat topik yang berbeda dalam satu bot Telegram.</summary>

**Contoh penggunaan**

Di satu bot Telegram, kamu membuat dua topik. Masing-masing terhubung ke chat Muse yang berbeda.

- Di **Bisnis Kopi**, kamu meminta Muse menghitung modal untuk membuka kedai.
- Di **Desain Rumah**, kamu meminta ide tata letak ruang tamu.

Kamu kembali ke **Bisnis Kopi** dan menulis “Tambahkan biaya sewa tempat selama setahun.” Muse memperbarui hitungan modal kedai di topik itu. Pembahasan ruang tamu tetap di **Desain Rumah**.

**Kemampuan**

- Buat topik sendiri atau ketik `/new`. Chat Muse baru dibuat saat kiriman pertama siap, termasuk lampiran jika FT03 tersedia.
- Buka kembali topik untuk melanjutkan chat. `/main` kembali ke General tanpa memutus hubungan topik lain. Perintah navigasi tidak dikirim sebagai pesan ke Muse.
- Pakai `/chats` untuk membuka atau menautkan chat pribadi di akun bot ini tanpa membuat duplikat. Telegram hanya menampilkan pesan baru sejak penautan; konteks lama tetap di Muse.
- Beri nama topik sendiri. Judul otomatis dari Muse hanya menggantikan judul sementara buatan BridgeMuse.

**Batasan:** Chat Agent Hermes dan chat yang belum jelas pemiliknya tidak muncul di `/chats`. Jika topik hilang, pekerjaan disimpan dan Owner diberi tahu. Hasil tidak dialihkan ke General.

**Kriteria selesai:** Setiap topik tetap menuju chat yang benar setelah berpindah topik atau memulai ulang aplikasi. Jawaban kembali ke topik asal tanpa chat ganda atau tab tambahan.

**Kebutuhan pendukung:** FT01 dan dukungan topik pada bot pribadi. Mengelola percakapan tidak membutuhkan pekerjaan paralel (FT06).

</details>

<a id="ft05"></a>
<details>
<summary><strong>FT05 · Delegasi Agent Hermes</strong> — Agent Hermes bisa memberi tugas kepada Muse dan menggunakan hasilnya tanpa kamu menjadi perantara.</summary>

**Contoh penggunaan**

Kamu meminta Devo, salah satu Agent Hermes, membuat situs web untuk kedai kopi lengkap dengan gambar promosi. Sambil mengerjakan situsnya, Devo menghubungi Muse lewat chat khusus.

> **Devo:** Buat gambar produk kopi dengan latar pegunungan di pagi hari.
>
> **Muse:** Gambarnya persegi atau mendatar?
>
> **Devo:** Mendatar, untuk bagian atas halaman utama.

Muse mengirim gambar ke Devo. Devo memeriksa hasilnya, meminta revisi bila perlu, lalu memasang gambar di situs. Kamu menerima hasil pekerjaan dari Devo tanpa perlu meneruskan pesan atau memindahkan file.

**Kemampuan**

- Kirim instruksi atau file ke chat khusus baru, atau cari dan lanjutkan chat milik Agent Hermes yang sama. Nomor tugas berarti permintaan tercatat, bukan bukti Muse sudah menerimanya.
- Lanjutkan pekerjaan lain. BridgeMuse memantau tugas dan mengabari sesi asal saat perlu jawaban, hasil tersimpan atau tugas gagal. Agent Hermes bisa memeriksa status dan mengambil hasil sesuai haknya. Lampiran yang masih diproses berarti hasil belum lengkap.
- Jawab pertanyaan atau pilih opsi sesuai kewenangan. Instruksi baru menunggu klarifikasi selesai, bukan otomatis menjadi jawaban.
- Periksa teks dan file asli, minta revisi di chat yang sama tanpa menimpa hasil lama, lalu gunakan hasil yang dipilih untuk pekerjaan Owner.

**Batasan:** **Komunikasi dua arah, delegasi satu arah.** Muse boleh bertanya, bukan memberi tugas, memerintahkan penggunaan alat atau mengubah izin. Tidak ada persetujuan sensitif otomatis. Jika sesi asal tidak tersedia, hasil tidak dialihkan. Nomor tugas bukan izin akses. Pembatalan hanya berlaku jika didukung dan terkonfirmasi.

**Kriteria selesai:** Setelah beralih ke pekerjaan lain, Agent Hermes dapat menerima kabar di sesi asal, menjawab, membuka hasil lengkap miliknya dan meminta revisi tanpa perantara Owner. Notifikasi saja bukan bukti sesi berlanjut.

**Kebutuhan pendukung:** Sambungan Hermes (MCP), chat khusus, pelacakan tugas dan kemampuan file bersama FT03. Transfer privat harus terbukti lewat jalur Hermes sendiri, tanpa bot Telegram atau tombol FT02.

</details>

<a id="ft06"></a>
<details>
<summary><strong>FT06 · Pekerjaan Paralel</strong> — Jalankan beberapa pekerjaan di chat Muse yang berbeda tanpa menunggu pekerjaan pertama selesai.</summary>

**Contoh penggunaan**

Di satu akun Muse, kamu meminta video iklan di topik **Promosi Produk**. Saat video masih dibuat, kamu membuka **General** dan meminta teks untuk unggahan Instagram. Devo juga sedang menunggu gambar untuk situs web di chat khususnya.

Teks Instagram selesai lebih dulu, jadi kamu bisa membacanya di **General** saat video masih diproses. Video akan masuk ke **Promosi Produk**, sedangkan gambar situs web dikirim ke Devo.

**Kemampuan**

- Gunakan beberapa chat dalam satu akun untuk pekerjaan yang berjalan bersamaan. Owner dan beberapa Agent Hermes bisa berbagi kapasitas tanpa berbagi akses percakapan.
- Terima hasil yang sudah siap di tujuan masing-masing meski tugas lain dimulai lebih dahulu.
- Dapatkan prioritas pada giliran aman berikutnya: interaksi langsung Owner, jawaban atas pertanyaan Muse, pengambilan hasil siap, tugas baru Agent Hermes, lalu pemeriksaan rutin.

**Batasan:** BridgeMuse bergantian memeriksa chat dalam satu tab tanpa memotong pengetikan, unggahan atau pengiriman. Pengiriman dalam satu chat tetap bergiliran. Kapasitas dan jeda deteksi bergantung pada Muse.

**Kriteria selesai:** Hasil yang selesai tidak berurutan sampai ke peminta masing-masing, pertanyaan di satu chat tidak menghentikan chat lain dan semua tugas tetap dipantau meski pesan baru terus masuk.

**Kebutuhan pendukung:** Chat terpisah dan pelacakan tugas. Satu akun cukup. Untuk bekerja lintas akun, gunakan FT07. Melanjutkan chat yang sama saat sudah siap termasuk FT01.

</details>

<a id="ft07"></a>
<details>
<summary><strong>FT07 · Multiakun Muse</strong> — Buka bot Telegram yang berbeda untuk berganti akun Muse tanpa login ulang.</summary>

**Contoh penggunaan**

Misalnya, kamu punya dua akun Muse yang sudah login. Masing-masing punya bot Telegram sendiri.

- Buka **BridgeMuse 01** untuk meminta akun pertama membuat video promosi.
- Buka **BridgeMuse 02** untuk meminta akun kedua membuat gambar produk.

Untuk merevisi video, kamu kembali ke **BridgeMuse 01**. Kamu tidak perlu keluar dari akun kedua atau mengganti akun di browser.

**Kemampuan**

- Owner membuka bot A untuk akun A atau bot B untuk akun B. Bot tidak berganti akun walau akun asal sibuk.
- Untuk tugas baru, Agent Hermes bisa memilih akun sendiri atau meminta pemilihan otomatis sesuai izin, kesiapan, beban dan antrean. Akun bermasalah atau mencapai batas pemakaian dilewati dalam pilihan otomatis.
- Jika semua akun yang layak sibuk, tugas otomatis Agent Hermes mengantre. Pilihan manual menunggu akun yang dipilih atau melaporkan kendala. Pekerjaan lanjutan tetap di akun dan chat asal.

**Batasan:** Setiap akun memakai profil khusus dengan satu jendela dan satu tab. Owner memastikan akun yang benar saat login. BridgeMuse memeriksa profil dan status login, bukan identitas akun Muse.

**Kriteria selesai:** Setiap bot dan pekerjaan lanjutan tetap di profil yang ditetapkan. Gangguan satu profil tidak menghentikan yang lain. Hasil lintas akun tidak tertukar.

**Kebutuhan pendukung:** Profil terpisah dan satu bot per akun yang dipakai lewat Telegram. Pemilihan akun oleh Agent Hermes memakai FT05. Kerja serentak lintas akun memakai FT06.

</details>

<a id="ft08"></a>
<details>
<summary><strong>FT08 · Operasi dan Pemulihan</strong> — BridgeMuse tetap berjalan di server saat laptopmu mati dan bisa melanjutkan pekerjaan setelah gangguan.</summary>

**Contoh penggunaan**

Kamu meminta laporan PDF lewat Telegram, lalu mematikan laptop. BridgeMuse tetap berjalan di server (VPS). Muse menyelesaikan laporan dan BridgeMuse menyimpan PDF-nya.

Jaringan terputus. Setelah koneksi pulih, BridgeMuse memastikan pengiriman pertama memang gagal, lalu mengirim PDF yang sudah tersimpan ke chat asal.

Saat membuka Telegram lagi, kamu bisa mengunduh laporan itu. Muse tidak perlu membuatnya dari awal.

**Kemampuan**

- Putuskan sambungan desktop tanpa mematikan server. Sambungkan kembali jika perlu login manual.
- Lanjutkan pekerjaan, pertanyaan dan pengiriman tertunda setelah jaringan pulih atau aplikasi dimulai ulang. BridgeMuse memeriksa kembali profil, chat dan pesan asal.
- Terima pemberitahuan login kedaluwarsa tanpa isi pekerjaan Agent Hermes. Hanya profil terkait yang dijeda dan diperiksa kembali setelah login manual.

**Batasan:** Koneksi putus bukan bukti browser berhenti. Pulihkan hanya tab yang hilang atau browser milik BridgeMuse yang berhenti saat profil bebas. Jangan ambil alih jendela lain. Jika pengiriman belum pasti, tombol berubah atau tujuan meragukan, periksa dahulu; bila tetap ragu, tahan dan laporkan.

**Kriteria selesai:** Layanan berjalan tanpa desktop tersambung. Setelah gangguan, pekerjaan berlanjut ke tujuan asal atau kendala dilaporkan setelah upaya pemulihan terbatas, tanpa mengulang tugas Muse.

**Kebutuhan pendukung:** Catatan tugas dan hasil fitur yang digunakan. FT08 menguji pemulihan gabungan. Perlindungan dasar berlaku sejak fitur pertama.

</details>

## Hal yang masih terbuka

**Yang perlu dibuktikan saat integrasi, bukan pertanyaan untuk Owner:**

- **FT01:** Kapan chat siap menerima pesan lagi saat tugas lain masih berjalan? Pastikan balasan dan hasil yang datang belakangan tidak tertukar. Uji juga indikator mengetik dan perubahan status login tanpa memuat ulang halaman.
- **FT02–FT04:** Uji tombol di Telegram (FT02), format media yang didukung (FT03), lalu topik dan judul bot pribadi (FT04). BridgeMuse tidak menjanjikan semua jenis pembuatan atau penyuntingan video.
- **FT05:** Pemberitahuan otomatis tidak sama dengan sesi Agent Hermes yang otomatis aktif kembali. Kelanjutan sesi asal, transfer file privat dan dukungan pembatalan perlu diuji. Sesi baru tidak dihitung sebagai kelanjutan sesi lama.
- **FT06–FT08:** Jumlah tugas serentak, waktu sampai hasil terdeteksi dan langkah manual setelah server dimulai ulang belum diketahui. Pesan “tugas sudah didelegasikan” atau jeda mengetik bukan bukti tugas selesai.

**Di luar cakupan:** Login otomatis, pengaturan akun atau jaringan browser, pemantauan kuota khusus, dasbor web, bot admin, akses publik dan penagihan. BridgeMuse bukan asisten AI baru. Pemisahan akses chat tidak menjamin Muse memisahkan memori internal antarpercakapan dalam satu akun.

## Daftar ide

Ide berikut **belum disetujui** dan tidak mengubah prioritas fitur:

- Berpindah tujuan percakapan dengan membalas pesan dari chat lain.
- Perintah Telegram untuk meminta kembali hasil yang sudah tersimpan.
- Menu khusus untuk memeriksa status pekerjaan.

**“Simpan ide ini dulu”** berarti mencatat gagasan dan manfaatnya di sini, bukan memulai pengerjaan.

## Riwayat rilis

Belum ada rilis produk. Saat rilis pertama tersedia, catat tanggal, versi, kode fitur dan manfaat yang sudah bisa digunakan.
