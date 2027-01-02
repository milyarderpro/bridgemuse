# BridgeMuse

[Pilih fitur](#peta-fitur) · [Lihat contoh](#katalog-fitur) · [Hal yang masih terbuka](#hal-yang-masih-terbuka) · [Daftar ide](#daftar-ide) · [Riwayat rilis](#riwayat-rilis)

## Mengenal BridgeMuse

**Owner** adalah pemilik dan pengguna BridgeMuse. Owner bisa mengobrol langsung dengan Muse lewat bot Telegram pribadi tanpa melalui **Agent Hermes**. Untuk tugas dari Owner, Agent Hermes seperti Devo bisa meminta bantuan Muse lewat chat khusus. BridgeMuse menghubungkan kedua jalur ini dengan Muse.

```text
Owner lewat Telegram  ↔  BridgeMuse  ↔  Chat pribadi di Muse
Agent Hermes          ↔  BridgeMuse  ↔  Chat khusus Agent Hermes di Muse
```

**Aturan sejak fitur pertama**

- **Privat.** Bot hanya untuk Owner, bukan grup atau pengirim lain. Agent Hermes hanya bisa membuka chat dan file miliknya. Pekerjaan Agent Hermes tidak muncul di bot Owner.
- **Tepat tujuan.** Hasil kembali ke asal permintaan, bukan chat terakhir. Jika tujuan meragukan, BridgeMuse menahan pengiriman dan melaporkan kendalanya.
- **Tidak terkirim ganda.** Jika koneksi putus saat pengiriman, BridgeMuse memeriksa dulu apakah pesan sudah masuk. Dua pesan identik yang dikirim terpisah bukan duplikat.
- **Hasil tetap tersimpan.** Gangguan pengiriman tidak menghapus hasil atau memicu pembuatan ulang.
- **Login manual.** Owner login saat profil dijeda. BridgeMuse tidak meminta sandi atau menimpa draf. Pengiriman ke Muse memerlukan profil yang tepat, sesi login terkonfirmasi dan editor siap. Bot Telegram tetap dapat memberi tahu Owner saat Muse belum siap.

**Saat ini:** Skrip uji relay teks tanpa database berhasil dalam uji nyata. Versi harian tanpa batas 30 menit belum tersedia. Katalog berikut menjelaskan target fitur, bukan daftar rilis.

## Peta fitur

**FT01** adalah target pertama untuk mencoba chat teks. **FT01–FT03** adalah target penggunaan sehari-hari di satu chat, termasuk menjawab pilihan dan bertukar file. Ini target pengembangan, bukan janji rilis.

| Kode | Fitur | Status |
|---|---|---|
| FT01 | [Chat Telegram](#ft01) | Relay teks lulus uji · [versi harian belum siap](https://github.com/milyarderpro/bridgemuse/issues/15) |
| FT02 | [Interaksi dan Pilihan](#ft02) | Direncanakan |
| FT03 | [File dan Media](#ft03) | Direncanakan |
| FT04 | [Manajemen Percakapan](#ft04) | Direncanakan |
| FT05 | [Delegasi Agent Hermes](#ft05) | Direncanakan |
| FT06 | [Pekerjaan Paralel](#ft06) | Direncanakan |
| FT07 | [Multiakun Muse](#ft07) | Direncanakan |
| FT08 | [Operasi dan Pemulihan](#ft08) | Direncanakan |

Kode fitur tetap meski nama atau prioritas berubah selama tujuan utamanya sama. Urutan di atas adalah prioritas awal, bukan syarat pengerjaan atau nomor versi. Tidak ada subfitur. Fitur baru berikutnya memakai FT09.

Owner bisa mengubah prioritas dengan mengatakan **“Tunda FT04, prioritaskan FT05.”**

## Katalog fitur

Setiap fitur diawali dengan contoh penggunaan. Percakapan dan nama bot hanya ilustrasi. Owner bisa menilai hasilnya lewat **Kriteria selesai**.

<a id="ft01"></a>
<details>
<summary><strong>FT01 · Chat Telegram</strong> — Owner mengirim pesan teks ke Muse dan membaca balasannya langsung di Telegram.</summary>

**Keputusan Owner, 3 Januari 2027:** Relay harian meneruskan teks dua arah tanpa membuka SQLite. Kamu bisa mengobrol dengan Muse memakai bahasa sehari-hari, termasuk saat riset berjalan. **Hasil yang muncul saat bot mati boleh terlewat di Telegram.**

**Hasil uji:** Relay meneruskan obrolan biasa dan laporan 12.997 karakter dalam empat bagian. Dalam uji terpisah, bot membangunkan Muse dari idle. Saat riset berjalan, Muse juga menerima pertanyaan baru dan menjawabnya sebelum hasil riset menyusul. [Skrip pembanding](https://github.com/milyarderpro/bridgemuse/tree/60742e7/research/spikes/007-text-relay) berjalan selama 30 menit per sesi.

**Status:** Perbaikan kesiapan bot [#2](https://github.com/milyarderpro/bridgemuse/issues/2) sudah dipasang di VPS uji. Setelah restart, riwayat lama sempat menahan pesan baru. [#15](https://github.com/milyarderpro/bridgemuse/issues/15) menggantikan tiket desain lama #3–#11. Versi harian belum dipasang.

**Contoh penggunaan**

Owner membuka bot BridgeMuse di Telegram dan mengirim pesan.

> **Owner:** Berikan tiga ide bisnis dengan modal Rp10 juta.
>
> **Muse:** Kamu bisa mencoba laundry rumahan, bisnis makanan beku, atau percetakan digital.
>
> **Owner:** Jelaskan ide kedua lebih detail.
>
> **Muse:** Untuk bisnis makanan beku, kamu bisa mulai dengan mencari pemasok dan menyiapkan freezer.

Dalam chat yang sama, Muse memahami bahwa “ide kedua” merujuk pada bisnis makanan beku. Owner bisa melanjutkan percakapan tanpa mengulang penjelasan atau membuka desktop.

**Cakupan FT01:** Satu Owner, satu bot Telegram privat dan satu profil Muse. General terhubung ke chat utama Muse untuk percakapan teks. Tombol dan pilihan masuk FT02, transfer media FT03, pengelolaan percakapan FT04, akses Agent Hermes melalui MCP FT05 dan multiakun FT07.

**Cara kerja yang disepakati**

- Telegram → Muse: kirim teks saat editor siap, meski pekerjaan sebelumnya masih berjalan. Kalau Muse tidur, bot mencoba membangunkannya. Draf yang sudah ada tetap utuh.
- **Sedang mengetik:** Setelah pesanmu terkirim ke Muse dan Muse mulai merespons, Telegram menampilkan indikator sampai teks pertama muncul atau respons berhenti.
- Muse → Telegram: teruskan teks baru yang terlihat selama bot aktif, termasuk progres dan hasil yang menyusul. Perbarui jawaban yang bertambah. Kamu nggak perlu menulis penanda atau memakai Reply.
- **Jawaban panjang:** Kalau perlu tiga kiriman, baris terakhir masing-masing berisi `[1/3]`, `[2/3]`, `[3/3]`. Bot memperbarui label kalau jumlah bagian berubah. Jawaban yang muat dalam satu kiriman tidak diberi label.
- Kalau Telegram sudah menerima balasan, kamu bisa membacanya saat HP kembali online. Kalau kiriman pasti gagal sebelum sampai ke Telegram, bot mencoba sekali lagi selama masih aktif. Kalau hasilnya belum pasti, bot tidak mengulang kiriman.
- Saat mulai atau restart, bot melewati riwayat yang sudah terlihat. Bot tidak mengejar hasil yang terlewat, mengantrekan prompt atau mengirim ulang pesan lama. Kamu tetap bisa membaca hasilnya di Muse.
- Kalau bot memastikan pesan belum terkirim, bot membalas **⚠️ Muse not ready. Silakan coba lagi nanti.** Kalau hasilnya belum pasti, bot memberi tahu tanpa meminta kamu mengirim ulang.

**Kriteria selesai:** Jalur aplikasi harian berjalan tanpa batas 30 menit, meneruskan teks tanpa mengulang riwayat, menampilkan indikator mengetik dan memberi label pada setiap bagian jawaban panjang. Bot tetap merespons kalau Muse belum siap sejak startup. Setelah Muse siap, satu pesan baru harus sampai ke Muse dan jawabannya kembali ke Telegram tanpa restart.

**Kebutuhan pendukung:** Bot privat khusus Owner dan profil `01` yang sudah login ke Muse.

**Versi #2 di VPS uji** (sebelum relay harian)

Bot uji sedang berhenti. Versi #2 masih membuka database lama saat dijalankan. [Pemasangan #2](https://github.com/milyarderpro/bridgemuse/issues/2#issuecomment-8308772843) memperbarui database dari v15 ke v17 setelah cadangan v15 diverifikasi. Versi lama tidak bisa membuka v17.

```sh
cd /home/admin/Workspace/Projects/bridgemuse
export PATH="$PWD/.tools/node24/bin:$PATH"
BRIDGEMUSE_PREFLIGHT=1 npm start
```

- Tunggu `Telegram admission ready (startup queue empty)` dan `UI ready` sebelum mengirim pesan ke bot privat. Urutannya bisa berbeda. Bot mulai menerima pesan selama pemeriksaan dan bisa menolak pesan yang masuk sebelum siap. Jangan jalankan dua salinan atau `open-profile` bersamaan.
- Untuk berhenti, tekan `Ctrl+C` sekali dan tunggu proses selesai. Untuk restart, jalankan perintah yang sama. Biarkan tab Muse terbuka; jangan logout atau mengirim ulang tugas lama.
- Jika diminta login, lakukan sendiri di profil `01`, bukan lewat Telegram. Bila pemulihan belum selesai, jangan kirim pesan baru. Jika proses sudah berhenti, mulai lagi setelah sesi siap.
- Kalau pengiriman tidak pasti, cek percakapan asal dan bukti pengiriman sebelum mencoba lagi. Bila masih tertahan, laporkan tahap terakhir tanpa kredensial atau isi percakapan. Jangan hapus database, draf atau lock.

</details>

<a id="ft02"></a>
<details>
<summary><strong>FT02 · Interaksi dan Pilihan</strong> — Owner menjawab pertanyaan Muse dengan mengetik atau menekan tombol di Telegram.</summary>

**Contoh penggunaan**

Owner meminta Muse membuat poster promosi kedai kopi. Bot Telegram menampilkan pertanyaan dari Muse beserta tombol pilihannya.

> **Muse:** Gaya desain apa yang kamu inginkan?
>
> `Minimalis` · `Modern` · `Vintage`

Owner mengetuk **Vintage** di Telegram. BridgeMuse meneruskan pilihan itu ke Muse. Muse melanjutkan pembuatan poster bergaya vintage. Owner tidak perlu memilih lagi di desktop.

**Kemampuan**

- Bot Telegram menampilkan pertanyaan Muse di chat asal. Tulisan dan urutan tombol sama seperti di Muse.
- Saat Owner memilih tombol di Telegram, BridgeMuse menekan pilihan yang sama di Muse. Setelah Muse menerima pilihan itu, tombolnya tidak bisa dipakai lagi.
- Owner bisa mengirim jawaban teks atau mengubah instruksi jika Muse menyediakan kolom teks. Setelah FT04 tersedia, Owner juga bisa kembali dari topik lain untuk menjawab.

**Batasan:** Hanya Owner yang memilih. Jika hanya ada tombol, bot tidak menebak pilihan dari teks atau mengirim teks itu belakangan. Pesan lama, tombol yang berubah, kedaluwarsa atau sudah dijawab tidak berlaku. Tidak ada persetujuan sensitif otomatis.

**Kriteria selesai:** Jawaban diterapkan sekali pada pertanyaan yang benar dan hasil lanjutannya kembali ke chat asal tanpa mengulang instruksi.

**Kebutuhan pendukung:** FT01 dan pertanyaan aktif di Muse. Interaksi di General tidak perlu menunggu FT04. Agent Hermes menjawab lewat FT05.

</details>

<a id="ft03"></a>
<details>
<summary><strong>FT03 · File dan Media</strong> — Owner mengirim foto, video, atau dokumen ke Muse dan menerima hasilnya di Telegram.</summary>

**Contoh penggunaan**

Owner melampirkan foto produk `kopi.jpg` di Telegram dan menulis:

> **Owner:** Gunakan foto ini untuk membuat iklan kopi dengan latar pegunungan.

Setelah Muse selesai membuat gambar, hasilnya muncul di chat yang sama. Owner bisa membuka gambar, mengunduhnya, atau membalas “Buat langitnya lebih cerah” untuk meminta revisi.

**Kemampuan**

- Owner bisa mengirim satu atau beberapa foto, video atau dokumen yang didukung, dengan atau tanpa instruksi. Urutan dan keterangan tetap terjaga. Jika satu unggahan gagal, permintaan tidak dikirim setengah lengkap.
- Owner menerima foto, video yang bisa diputar dan dokumen yang bisa diunduh, termasuk hasil yang muncul setelah teks. Bot memberi tahu Owner jika ada lampiran yang masih diproses atau gagal.
- Jika hasil terlalu besar untuk Telegram, Owner bisa mengambil file asli lewat desktop VPS. Bot memberi nama dan lokasi file hanya ke chat privat asal, bukan tautan publik.

**Batasan:** Kemampuan pengolahan bergantung pada Muse. Telegram bisa mengompres foto. BridgeMuse tidak mengganti format diam-diam. File asli disimpan privat di VPS sampai Owner menghapusnya manual; pemakaian ruang bisa bertambah.

**Kriteria selesai:** Hasil yang didukung bisa dibuka, file rusak tidak diteruskan dan file bernama sama tidak saling menimpa. Kegagalan sebagian tidak menghilangkan atau mengulang hasil lain. Paket yang belum lengkap dan file yang hanya tersedia di VPS tidak ditandai terkirim lengkap.

**Kebutuhan pendukung:** FT01 untuk Telegram. File bisa digunakan di General tanpa menunggu FT04 atau FT05. Transfer file untuk Agent Hermes memakai kemampuan yang sama dan dibuktikan di FT05.

</details>

<a id="ft04"></a>
<details>
<summary><strong>FT04 · Manajemen Percakapan</strong> — Owner membuat dan melanjutkan beberapa percakapan Muse lewat topik yang berbeda dalam satu bot Telegram.</summary>

**Contoh penggunaan**

Owner membuat dua topik dalam satu bot Telegram. Masing-masing terhubung ke chat Muse yang berbeda.

- **Bisnis Kopi:** Owner meminta Muse menghitung modal untuk membuka kedai.
- **Desain Rumah:** Owner meminta ide tata letak ruang tamu.

Owner kembali ke **Bisnis Kopi** dan menulis “Tambahkan biaya sewa tempat selama setahun.” Muse memperbarui hitungan modal kedai di topik itu. Pembahasan ruang tamu tetap di **Desain Rumah**.

**Kemampuan**

- Owner bisa membuat topik sendiri atau mengetik `/new`. Chat Muse baru dibuat saat kiriman pertama siap, termasuk lampiran jika FT03 tersedia.
- Owner membuka kembali topik untuk melanjutkan chat. `/main` kembali ke General tanpa memutus hubungan topik lain. Perintah navigasi tidak dikirim sebagai pesan ke Muse.
- Owner memakai `/chats` untuk membuka atau menautkan chat pribadi di akun bot ini tanpa membuat duplikat. Telegram hanya menampilkan pesan baru sejak penautan; konteks lama tetap di Muse.
- Owner bisa memberi nama topik sendiri. Judul otomatis dari Muse hanya menggantikan judul sementara buatan BridgeMuse.

**Batasan:** Chat Agent Hermes dan chat yang belum jelas pemiliknya tidak muncul di `/chats`. Jika topik hilang, pekerjaan disimpan dan Owner diberi tahu. Hasil tidak dialihkan ke General.

**Kriteria selesai:** Setiap topik tetap menuju chat yang benar setelah berpindah topik atau memulai ulang aplikasi. Jawaban kembali ke topik asal tanpa chat ganda atau tab tambahan.

**Kebutuhan pendukung:** FT01 dan dukungan topik pada bot pribadi. Mengelola percakapan tidak membutuhkan pekerjaan paralel (FT06).

</details>

<a id="ft05"></a>
<details>
<summary><strong>FT05 · Delegasi Agent Hermes</strong> — Agent Hermes memberi tugas kepada Muse dan menggunakan hasilnya tanpa perantara Owner.</summary>

**Contoh penggunaan**

Owner meminta Devo, salah satu Agent Hermes, membuat situs web untuk kedai kopi lengkap dengan gambar promosi. Sambil mengerjakan situsnya, Devo menghubungi Muse lewat chat khusus.

> **Devo:** Buat gambar produk kopi dengan latar pegunungan di pagi hari.
>
> **Muse:** Gambarnya persegi atau mendatar?
>
> **Devo:** Mendatar, untuk bagian atas halaman utama.

Muse mengirim gambar ke Devo. Devo memeriksa hasilnya, meminta revisi bila perlu, lalu memasang gambar di situs. Owner menerima hasil pekerjaan dari Devo tanpa perlu meneruskan pesan atau memindahkan file.

**Kemampuan**

- Agent Hermes bisa mengirim instruksi atau file ke chat khusus baru, atau mencari dan melanjutkan chat miliknya. Nomor tugas berarti permintaan tercatat, bukan bukti Muse sudah menerimanya.
- Agent Hermes bisa melanjutkan pekerjaan lain. BridgeMuse memantau tugas dan mengabari sesi asal saat perlu jawaban, hasil tersimpan atau tugas gagal. Agent Hermes bisa memeriksa status dan mengambil hasil sesuai haknya. Lampiran yang masih diproses berarti hasil belum lengkap.
- Agent Hermes menjawab pertanyaan Muse atau memilih opsi sesuai kewenangannya. Instruksi baru menunggu klarifikasi selesai, bukan otomatis menjadi jawaban.
- Agent Hermes bisa memeriksa teks dan file asli, meminta revisi di chat yang sama tanpa menimpa hasil lama, lalu menggunakan hasil yang dipilih untuk pekerjaan Owner.

**Batasan:** **Komunikasi dua arah, delegasi satu arah.** Muse boleh bertanya, bukan memberi tugas, memerintahkan penggunaan alat atau mengubah izin. Tidak ada persetujuan sensitif otomatis. Jika sesi asal tidak tersedia, hasil tidak dialihkan. Nomor tugas bukan izin akses. Pembatalan hanya berlaku jika didukung dan terkonfirmasi.

**Kriteria selesai:** Setelah beralih ke pekerjaan lain, Agent Hermes dapat menerima kabar di sesi asal, menjawab, membuka hasil lengkap miliknya dan meminta revisi tanpa perantara Owner. Notifikasi saja bukan bukti sesi berlanjut.

**Kebutuhan pendukung:** Sambungan Hermes (MCP), chat khusus, pelacakan tugas dan kemampuan file bersama FT03. Transfer privat harus terbukti lewat jalur Hermes sendiri, tanpa bot Telegram atau tombol FT02.

</details>

<a id="ft06"></a>
<details>
<summary><strong>FT06 · Pekerjaan Paralel</strong> — Owner dan Agent Hermes bisa menjalankan beberapa pekerjaan di chat Muse yang berbeda tanpa menunggu pekerjaan pertama selesai.</summary>

**Contoh penggunaan**

Owner meminta Muse membuat video iklan di topik **Promosi Produk**. Saat video masih dibuat, Owner membuka **General** dan meminta teks untuk unggahan Instagram. Di akun Muse yang sama, Devo menunggu gambar untuk situs web di chat khususnya.

Teks Instagram selesai lebih dulu. Owner bisa membacanya di **General** saat video masih diproses. BridgeMuse mengirim video ke **Promosi Produk** dan gambar situs web ke Devo.

**Kemampuan**

- Owner dan beberapa Agent Hermes bisa menjalankan pekerjaan bersamaan di beberapa chat dalam satu akun. Mereka berbagi kapasitas, bukan akses ke percakapan masing-masing.
- BridgeMuse mengirim setiap hasil yang sudah siap ke peminta masing-masing meski tugas lain dimulai lebih dahulu.
- Pada giliran aman berikutnya, BridgeMuse memakai urutan prioritas ini: interaksi langsung Owner, jawaban atas pertanyaan Muse, pengambilan hasil siap, tugas baru Agent Hermes, lalu pemeriksaan rutin.

**Batasan:** BridgeMuse bergantian memeriksa chat dalam satu tab tanpa memotong pengetikan, unggahan atau pengiriman. Pengiriman dalam satu chat tetap bergiliran. Kapasitas dan jeda deteksi bergantung pada Muse.

**Kriteria selesai:** Hasil yang selesai tidak berurutan sampai ke peminta masing-masing, pertanyaan di satu chat tidak menghentikan chat lain dan semua tugas tetap dipantau meski pesan baru terus masuk.

**Kebutuhan pendukung:** Chat terpisah dan pelacakan tugas. Satu akun cukup. Untuk bekerja lintas akun, gunakan FT07. Melanjutkan chat yang sama saat sudah siap termasuk FT01.

</details>

<a id="ft07"></a>
<details>
<summary><strong>FT07 · Multiakun Muse</strong> — Owner berganti akun Muse dengan membuka bot Telegram yang berbeda tanpa login ulang.</summary>

**Contoh penggunaan**

Dalam contoh ini, Owner sudah login ke dua akun Muse. Setiap akun terhubung ke bot Telegram yang berbeda.

- Lewat **BridgeMuse 01**, Owner meminta Muse membuat video promosi di akun pertama.
- Lewat **BridgeMuse 02**, Owner meminta Muse membuat gambar produk di akun kedua.

Untuk merevisi video, Owner cukup kembali ke **BridgeMuse 01** tanpa keluar dari akun kedua atau mengganti akun di browser.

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
<summary><strong>FT08 · Operasi dan Pemulihan</strong> — BridgeMuse tetap berjalan di server saat laptop Owner mati dan bisa melanjutkan pekerjaan setelah gangguan.</summary>

**Contoh penggunaan**

Owner meminta laporan PDF lewat Telegram, lalu mematikan laptop. BridgeMuse tetap berjalan di server (VPS). Muse menyelesaikan laporan dan BridgeMuse menyimpan PDF-nya.

Jaringan terputus. Setelah koneksi pulih, BridgeMuse memastikan pengiriman pertama memang gagal, lalu mengirim PDF yang sudah tersimpan ke chat asal.

Saat membuka Telegram lagi, Owner bisa mengunduh laporan itu. Muse tidak perlu membuatnya dari awal.

**Kemampuan**

- Owner bisa memutus sambungan desktop tanpa mematikan server dan menyambungkannya kembali jika perlu login manual.
- Setelah jaringan pulih atau aplikasi dimulai ulang, BridgeMuse memeriksa kembali profil, chat dan pesan asal sebelum melanjutkan pekerjaan, pertanyaan dan pengiriman yang tertunda.
- Owner menerima pemberitahuan login kedaluwarsa tanpa isi pekerjaan Agent Hermes. Hanya profil terkait yang dijeda dan diperiksa kembali setelah login manual.

**Batasan:** Koneksi putus bukan bukti browser berhenti. BridgeMuse hanya memulihkan tab yang hilang atau membuka kembali browser miliknya jika proses berhenti dan profil bebas. BridgeMuse tidak mengambil alih jendela lain. Jika pengiriman belum pasti, tombol berubah atau tujuan meragukan, BridgeMuse memeriksa dulu. Jika masih ragu, BridgeMuse menahan tindakan dan melaporkan kendalanya.

**Kriteria selesai:** Layanan berjalan tanpa desktop tersambung. Setelah gangguan, pekerjaan berlanjut ke tujuan asal atau kendala dilaporkan setelah upaya pemulihan terbatas, tanpa mengulang tugas Muse.

**Kebutuhan pendukung:** Catatan tugas dan hasil fitur yang digunakan. FT08 menguji pemulihan gabungan. Perlindungan dasar berlaku sejak fitur pertama.

</details>

## Hal yang masih terbuka

**Yang perlu dibuktikan saat integrasi, bukan pertanyaan untuk Owner:**

- **FT01:** Uji indikator mengetik, label bagian dan pemulihan tanpa restart di jalur aplikasi harian. Bandingkan penerusan teks dengan skrip uji yang sudah berhasil.
- **FT02–FT04:** Tombol di Telegram (FT02), format media (FT03), serta topik dan judul bot pribadi (FT04) perlu diuji. BridgeMuse tidak menjanjikan semua jenis pembuatan atau penyuntingan video.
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

Belum ada rilis produk. Riwayat rilis akan memuat tanggal, versi, kode fitur dan manfaat yang sudah bisa digunakan.
