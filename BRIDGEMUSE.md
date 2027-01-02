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

**Saat ini:** VPS masih memakai penerus pesan versi sebelum desain ulang FT01. Pembukaan profil `01`, kesiapan Muse dan chat dua arah lewat Telegram pernah berhasil dalam uji terbatas. Versi ini belum siap dipakai sehari-hari. Katalog berikut menjelaskan hasil yang diinginkan, bukan daftar fitur yang sudah dirilis.

## Peta fitur

**FT01** adalah target pertama untuk mencoba chat teks. **FT01–FT03** adalah target penggunaan sehari-hari di satu chat, termasuk menjawab pilihan dan bertukar file. Ini target pengembangan, bukan janji rilis.

| Kode | Fitur | Status |
|---|---|---|
| FT01 | [Chat Telegram](#ft01) | Desain disetujui · integrasi tertahan · versi lama masih terpasang |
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

**Desain disetujui:** Telegram mencerminkan percakapan Muse. BridgeMuse menyinkronkan setiap pesan berdasarkan identitasnya. Muse mengelola pekerjaan internalnya sendiri.

**Status:** Perbaikan kesiapan bot (#2) sudah terpasang di VPS uji. Saat mulai, bot berhasil memeriksa akun Telegram, menyelesaikan pemeriksaan antrean awal dan membuka editor Muse. Database berhasil diperbarui dari v15 ke v17 setelah cadangan v15 diverifikasi. Versi lama tidak bisa membuka v17.

**Chat Mirror masih dalam pengembangan.** Aturan dan contoh di bawah adalah target desain. Tugas lama masih bisa menahan pesan baru meski editor siap. Pesan spontan atau hasil yang datang belakangan bisa terlewat. Stabilitas dan pemulihan pesan belum terbukti.

**Hasil uji dan batas integrasi**

- **Respons bot:** Dalam uji nyata dengan pengendali browser yang terpasang, bot menolak satu pesan saat ada draf dan mempertahankan draf itu. Setelah Owner menghapus draf, satu pesan baru masuk ke Muse dan balasannya sampai ke Telegram tanpa restart. Pesan yang ditolak tidak terkirim.
- **Koneksi browser:** Dalam uji terpisah dengan pengendali baru, Muse nyata dan Telegram simulasi, koneksi BridgeMuse ke browser diputus. Pesan pertama ditolak karena koneksi lama sudah tidak berlaku. Pesan berikutnya memulihkan koneksi ke editor yang sama tanpa restart. Uji berhenti sebelum mengirim teks ke Muse.
- **Pemulihan balasan:** Dalam simulasi SQLite, jika bot sempat mencatat pembatalan sebelum menghubungi Telegram, bot mengirim balasan penolakan sekali setelah restart. Jika proses terputus setelah bot mencatat rencana pengiriman dan hasilnya tidak diketahui, bot tidak mengulang balasan. Owner mungkin tidak menerima balasan itu. Pesan aman berikutnya tetap diproses.
- **Penautan:** Muse menampilkan ID pesan, tetapi belum ada bukti yang mengikat identitas chat utama dengan batas awal riwayatnya. Penautan, pencerminan dan pengiriman lewat desain baru masih ditahan agar riwayat lama tidak ikut tersalin dan pesan tidak salah tujuan.
- **Akhir pesan:** Dalam uji nyata, teks masih bertambah setelah penanda streaming berubah menjadi `false` dan kedua tombol Stop hilang. Verifikasi ditahan sampai ada bukti baru tentang akhir tiap pesan atau contoh pekerjaan latar yang bisa diulang. Kesiapan editor saat pekerjaan itu berlangsung belum terbukti. Mode pratinjau tidak disetujui.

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

**Aturan sinkronisasi yang disepakati**

- General di Telegram mencerminkan chat utama Muse sejak pertama kali ditautkan. Riwayat sebelumnya tetap di Muse. Setelah restart, BridgeMuse melanjutkan sinkronisasi dan mengejar pesan yang terlewat tanpa mengulang kiriman yang sudah diterima.
- Owner bisa mengirim teks begitu editor siap, meski pekerjaan sebelumnya masih berjalan.
- Jika asal pesan terbukti dari desktop Muse, bot menampilkan teks dengan awalan `Owner:`. Jika terbukti dari Telegram, bot tidak memantulkannya. Jika asalnya belum terbukti tetapi identitas pesan baru itu stabil, bot menampilkan teks biasa tanpa penanda Owner satu kali per identitas. Prompt bisa terlihat dua kali di Telegram, tetapi bot tidak mengirimnya lagi ke Muse. Kesamaan teks, waktu atau urutan tidak membuktikan asal pesan.
- Selama BridgeMuse berjalan dan chat terhubung, BridgeMuse tetap memantau pesan baru dengan penggunaan sumber daya yang rendah saat sepi. Tidak perlu ada pesan pembuka dari Owner atau pekerjaan aktif.
- Setiap pesan teks baru Muse muncul di Telegram, termasuk pesan spontan, progres, jawaban dan hasil pekerjaan lama. Identitas pesan menentukan apakah pesan itu baru, tanpa menafsirkan isinya. Dua pesan berbeda tetap terpisah meski teksnya sama.
- Telegram menampilkan “sedang mengetik” hanya saat Muse menunjukkan aktivitas merespons sebelum teks pertama muncul. BridgeMuse tidak menebak aktivitas dari waktu tunggu, isi pesan atau pekerjaan latar.
- Begitu teks pertama muncul, BridgeMuse berhenti memperbarui indikator dan menampilkan teks. Selama Muse menulis satu pesan secara bertahap (*streaming*), BridgeMuse memperbarui pesan Telegram yang sama secara berkala. Saat streaming selesai, pesan itu final. BridgeMuse tidak memantau perubahan isi pesan final.
- Jika satu pesan Muse melebihi batas Telegram, bot membaginya tanpa menghilangkan isi, mengubah urutan atau menghentikan streaming. Selama streaming, setiap bagian tampil tanpa label. Setelah pesan final, bot menambahkan nomor bagian dan jumlah bagian di baris terakhir setiap kiriman, misalnya `[1/3]`, `[2/3]`, `[3/3]`. Pesan yang muat dalam satu kiriman tetap tanpa label.
- BridgeMuse mempertahankan hubungan Reply hanya jika sumbernya menunjukkan hubungan itu secara eksplisit dan pesan tujuan dapat dikenali. Tanpa bukti tersebut, pesan tetap muncul sebagai pesan biasa.

**Pengiriman dari Telegram: kirim sekarang atau beri tahu Owner**

Selama BridgeMuse aktif dan Telegram terhubung, bot tetap merespons Owner meski Muse belum siap. Jika Muse siap, bot langsung meneruskan pesan baru tanpa perlu restart. Jika pesan tidak dapat diteruskan dan dipastikan belum terkirim, apa pun penyebabnya, bot cukup membalas:

> ⚠️ Muse not ready. Silakan coba lagi nanti.

Penyebabnya hanya dicatat di log internal. Jika draf berubah sebelum klik dan terbukti tombol Kirim belum ditekan, bot mempertahankan draf dan memakai balasan standar ini. Bot tidak mengantrekan pesan atau meneruskan otomatis pesan dari masa offline setelah restart.

**Jika bukti pengiriman balasan penolakan hilang** dan bot tidak bisa memastikan apakah balasan itu sampai, bot tetap menyimpan keputusan penolakan setelah restart. Bot tidak mengulang balasan tersebut dan tetap memproses pesan serta pembaruan lain yang aman. Owner mungkin tidak melihat satu balasan itu. Pesan yang ditolak tetap tidak diteruskan ke Muse.

**Jika pengiriman pesan ke Muse sudah dicoba tetapi hasilnya belum pasti**, bot memeriksa bukti pengiriman secara singkat. Percobaan ulang terbatas hanya boleh dilakukan jika terbukti aman tanpa risiko duplikasi. Jika hasil tetap tidak pasti, bot memberi tahu Owner tentang ketidakpastian itu tanpa memakai balasan penolakan, mengirim ulang atau menyarankan kirim ulang. Komunikasi lain yang aman tetap berjalan.

**Pemulihan dan batas sinkronisasi**

- Setelah koneksi Telegram pulih, BridgeMuse otomatis menyinkronkan pesan Muse yang belum sampai jika pengiriman aman. Bot memeriksa bukti pengiriman yang tersimpan untuk mencegah duplikasi. Jika hasil pengiriman tetap tidak pasti, bot menyimpan pesan dan memberi tahu Owner tanpa mengirim ulang secara otomatis.
- Jika BridgeMuse berhenti saat streaming, setelah restart bot memperbarui pesan Telegram yang sama dengan isi terbaru dari pesan Muse tersebut. Bot tidak mengirim ulang prompt atau memutar ulang streaming dari awal.
- Muse bisa memuat riwayat sedikit demi sedikit. BridgeMuse mencari pesan yang terlewat berdasarkan identitasnya dengan upaya terbatas, tanpa mengimpor riwayat sebelum penautan. Jika ada celah yang tidak dapat dipulihkan, Owner diberi tahu sekali untuk celah itu. Komunikasi baru yang aman tetap berjalan.
- FT01 tidak menyinkronkan penghapusan. Pesan yang hilang dari tampilan Muse bisa saja berada di bagian riwayat yang belum dimuat.
- Mengedit pesan Telegram tidak mengubah pesan di Muse atau mengirim prompt baru. Bot memberi tahu: “Suntingan tidak diteruskan ke Muse. Kirim pesan baru untuk mengoreksi.”

**Pemberitahuan layanan:** Bot hanya memberi tahu Owner jika pesan terdampak, sinkronisasi kehilangan pesan atau Owner perlu bertindak. Gangguan sementara yang pulih tanpa dampak tidak memicu pemberitahuan. Detail teknis cukup dicatat di log internal.

**Kriteria selesai:** Teks panjang, bahasa, baris dan urutan pesan terjaga. Pesan yang ditolak tidak dikirim belakangan. Setelah aplikasi dimulai ulang, chat bisa dilanjutkan tanpa mengulang jawaban lama. Pemberitahuan layanan dibedakan dari pesan Muse.

**Kebutuhan pendukung:** Bot privat khusus Owner dan profil `01` yang sudah login ke Muse.

**Operasi di VPS saat ini** (instalasi uji sebelum desain ulang)

```sh
cd /home/admin/Workspace/Projects/bridgemuse
export PATH="$PWD/.tools/node24/bin:$PATH"
BRIDGEMUSE_PREFLIGHT=1 npm start
```

- Tunggu `Telegram admission ready (startup queue empty)` dan `UI ready` sebelum mengirim pesan ke bot privat. Urutannya bisa berbeda. Bot mulai menerima pesan selama pemeriksaan berlangsung dan menolak pesan yang masuk sebelum siap. Jangan jalankan dua salinan atau `open-profile` bersamaan.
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

- **FT01:** Pastikan bot tetap merespons saat Muse tidak tersedia dan menerima pesan baru saat Muse pulih tanpa restart. Uji kesiapan editor saat pekerjaan lain berjalan, pesan spontan saat sepi, hasil terlambat tanpa Reply, indikator mengetik, akhir streaming per pesan dan label pesan panjang. Verifikasi identitas pesan dan pemulihan tanpa duplikasi setelah restart di tengah streaming atau saat riwayat dimuat sebagian. Ukur penggunaan sumber daya saat sepi dan uji perubahan status login tanpa memuat ulang halaman.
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
