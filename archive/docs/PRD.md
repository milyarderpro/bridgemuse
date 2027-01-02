> **ARSIP — referensi historis saja.** Persyaratan dan keputusan lama tidak otomatis berlaku untuk desain baru.

# BridgeMuse · Spesifikasi produk

**R30 · 30 Desember 2026** · [Katalog Owner](../../BRIDGEMUSE.md) · [Catatan teknis](CONTEXT.md) · [Riwayat](HISTORY.md) · [Riset](../../research/README.md)

## Peta persyaratan

`FTnn` adalah ID permanen satu fitur tanpa subfitur. Tabel di bawah menghubungkannya dengan kontrak yang diuji, bukan dengan urutan pengerjaan atau versi. `P`, `T`, `H` dan `R` beserta nomor desimal adalah ID persyaratan, bukan subfitur. `F01`–`F06` di beberapa baris adalah penanda keputusan lama, **bukan** nomor fitur.

**Lintas fitur:** P01–P03 (akses, rute, sesi), R02–R03 (status, pemulihan, aksi tunggal) dan R04.1–R04.2 (login dan perlindungan) berlaku sewaktu tindakan terkait dipakai. Terapkan pada kanal dan kapasitas yang masuk lingkup, bukan semua skenario masa depan. Lulus sebagian tidak menutup seluruh syarat.

| Kartu Owner | Persyaratan khusus atau terkait | Batas penerimaan |
|---|---|---|
| [FT01 · Chat Telegram](../../BRIDGEMUSE.md#ft01) | T01.1 bagian General, T03 bagian teks, R01.3 | Teks privat satu profil, satu pengiriman pada satu waktu, tanpa antrean Owner. Uji pesan baru, lanjutan, tugas latar di chat yang siap dan pemulihan. Navigasi `/main` masuk FT04. |
| [FT02 · Interaksi dan Pilihan](../../BRIDGEMUSE.md#ft02) | T04, R01.3, R02.2, R03.4 | Owner menjawab di General. Uji perpindahan topik bersama FT04, bukan sebagai prasyarat di General. Pertanyaan Agent Hermes masuk FT05. |
| [FT03 · File dan Media](../../BRIDGEMUSE.md#ft03) | T05.1–T05.5 dan T05.7 untuk Telegram, T03.1, R02.2–R02.3, R03.3 | Buktikan transfer bersama dari input sampai hasil asli di Telegram (General). Tidak menunggu topik atau Hermes. Bukti jalur Agent Hermes wajib di FT05. |
| [FT04 · Manajemen Percakapan](../../BRIDGEMUSE.md#ft04) | T01–T02, T03, P02, P03, R01.2 bagian rute | Navigasi, penautan dan ketepatan tujuan setelah pindah chat. Uji pilihan lintas topik dengan FT02 dan lampiran pertama dengan FT03. Penjadwalan serentak masuk FT06. |
| [FT05 · Delegasi Agent Hermes](../../BRIDGEMUSE.md#ft05) | H01–H02, T05.1–T05.3, T05.5 bagian umum, T05.6–T05.8, R01.3, R02 | Komunikasi dua arah lewat MCP. Hanya Agent Hermes yang memberi tugas. Uji H01.3 dan transfer privat milik agent dengan kemampuan file FT03. Tidak memerlukan bot Telegram atau tombol FT02. |
| [FT06 · Pekerjaan Paralel](../../BRIDGEMUSE.md#ft06) | H03.3 satu akun, R01, R02, P02–P03 | Ukur giliran, pemantauan dan ketepatan tujuan saat beberapa chat aktif pada satu akun. Uji lintas akun dilakukan bersama FT07. |
| [FT07 · Multiakun Muse](../../BRIDGEMUSE.md#ft07) | H03.1–H03.2, H03.3 lintas akun, P01, P02.3, R04.1 | Bot tetap per akun. Pemilihan akun oleh Agent Hermes memakai FT05. Kelanjutan tidak memilih ulang akun. Uji isolasi profil dan pekerjaan serentak lintas akun dengan FT06. |
| [FT08 · Operasi dan Pemulihan](../../BRIDGEMUSE.md#ft08) | R02–R04, P01.3, P03 | Uji operasi tanpa desktop tersambung dan pemulihan gabungan. Perlindungan dasar tidak menunggu FT08. |

Uji gabungan saat semua kemampuan terkait tersedia. Catat uji tertunda dalam rencana tanpa menghalangi penerimaan mandiri atau menganggap integrasi sudah terbukti. Jangan menambah fitur diam-diam atau menerima kartu sebelum seluruh hasil yang wajib untuk kartu itu bisa diperiksa.

## 1. Pengalaman yang ingin dicapai

**Uji gabungan FT03, FT04, FT05, FT06 dan FT07:** satu akun menyediakan banyak ruang percakapan. Kapasitas boleh dipakai bersama, akses ke percakapan tidak. Satu tab membatasi tindakan browser pada satu waktu, bukan jumlah chat atau tugas yang bisa menunggu hasil.

| Contoh penggunaan serentak | Tujuan tetap | Siapa menerima hasil |
|---|---|---|
| Owner meminta gambar di topik Foto, lalu membuka General | Akun A, side chat Foto | Topik Foto di bot A, bukan General |
| Agent Hermes X meminta dua analisis di A dan riset di B | A/X1, A/X2, B/X3 | Agent Hermes X, masing-masing dengan ID dan konteks asal |
| Agent Hermes Y juga bekerja di A | A/Y1 | Hanya Agent Hermes Y, walau judulnya sama dengan Foto |

Jika B selesai dulu, X dapat menilai hasil B tanpa menunggu A. Jika A/X2 bertanya, hanya X yang menjawab. Jika satu akun perlu login ulang, chat tidak boleh dipindahkan ke akun lain. Huruf dan jumlah di atas hanya contoh.

### Dasar keputusan dan batas

- **R01, R04, R18:** produk mandiri, SDK resmi 1Browser + Puppeteer Core. Satu jendela kerja dan satu tab Muse per profil aktif. Tanpa Electron, extension atau mode gabungan. Muse4AI bukan kode dasar maupun dependensi. Virtual-Desktop dan instalasi 1Browser tetap terpisah.
- **R15–R17:** Telegram mencerminkan isi dan interaksi, bukan tampilan piksel atau laporan hasil. Topik menggantikan konsep satu chat aktif global. Satu layanan melayani semua bot pribadi, bukan bot Agent Hermes. Tidak ada `/account`.
- **R25:** Owner bertanggung jawab atas akun di profil tetap. Jika Owner login dengan akun lain pada profil yang benar, Bridge tidak mendeteksinya dan data dapat masuk ke akun tersebut.
- **Desain teknis:** satu layanan modular TypeScript dengan [arsitektur Hybrid Feature-Based](CONTEXT.md#arsitektur-hybrid-feature-based) di Node 24, SQLite dan disk privat pada VPS. 1Browser SDK dengan `puppeteer-core`, berjendela pada Xfce `:90`. Satu adaptor Muse untuk navigasi, aksi, pengamatan dan hasil. Tidak perlu tab baru untuk monitoring. Nama teknis `bridgemuse`, `bridgemuse.db`, `bridgemuse.service`, awalan `BRIDGEMUSE_`.
- **Kandidat, bukan kewajiban instalasi:** grammY dengan long polling, penjadwalan dalam proses, SDK MCP TypeScript melalui Streamable HTTP lokal, webhook bertanda tangan, systemd dan journal.
- **Di luar cakupan produk:** login otomatis, pengaturan akun/proxy/fingerprint, pemantauan kuota khusus, asisten AI atau subagent buatan Bridge, alat terpisah untuk setiap jenis konten, dashboard web, bot admin, sistem publik atau billing. Tidak ada janji bebas checkpoint atau isolasi memori internal Muse.

## 2. Siapa boleh melakukan apa

“Pemohon” adalah Owner lewat bot privat atau Agent Hermes terautentikasi lewat MCP. “Giliran” adalah satu instruksi beserta rangkaian responsnya; satu percakapan bisa memuat banyak giliran.

| ID | Kontrak | Bukti penerimaan yang diperlukan |
|---|---|---|
| P01.1 | Satu profil 1Browser khusus untuk satu akun Muse tetap. Owner memastikan akun yang benar saat menyiapkan profil dan login ulang. Login manual dilakukan ketika otomasi profil dijeda. | Bridge memilih profil yang dikonfigurasi, tidak mengubah pemetaan dan tidak meminta sandi. Salah akun dalam profil yang benar tidak terdeteksi. |
| P01.2 | Satu bot privat tetap untuk tiap akun yang diakses via Telegram. Berpindah akun dengan membuka bot lain. | Tolak pemetaan bentrok, bot tak dikenal, grup dan pengirim selain Owner sebelum membaca chat. Bot A tidak memakai B walau A sibuk. |
| P01.3 | **F01.** Saat membuka, memulihkan atau melanjutkan setelah login manual, periksa profil yang dituju, status login Muse dan kesiapan editor. Tidak mencocokkan ID native, email atau sidik identitas akun. | `ready` hanya jika profil tepat, Muse terkonfirmasi login dan editor siap. Login SDK atau editor saja tidak cukup. Profil salah, login tidak jelas atau editor belum siap: tahan tindakan. Jika logout, ikuti R04.1. Hak pemohon dan rute tetap wajib. |
| P02.1 | General dan main chat hanya untuk Owner. Side chat pribadi tidak bisa diakses Agent Hermes. Agent Hermes hanya memakai side chat miliknya. | Coba daftar, baca, revisi, pilih tombol dan ambil file memakai identitas lain. Semua ditolak tanpa membocorkan isi atau judul, sekalipun ID diketahui. |
| P02.2 | Simpan asal percakapan sejak dibuat. Chat Agent Hermes tidak pernah menciptakan topik, notifikasi, judul, riwayat, progres, pertanyaan, tombol atau file di Telegram. | Tiga judul sama: pribadi, Agent Hermes, asal tak dikenal. Sebelum dan sesudah restart, hanya chat pribadi terverifikasi terlihat. Tidak ada akses khusus untuk “pemilik akun” lewat bot. |
| P02.3 | Setiap tugas punya pemohon, sesi/tujuan balasan, akun, chat dan giliran asal. Jangan memilih dari judul, nama file atau chat terakhir. | Dua bot dengan nomor topik sama dan dua sesi Agent Hermes menerima masing-masing hasil yang benar walau urutan selesai terbalik. Jika salah satu identitas asal tidak pasti, tahan tindakan dan laporkan kendala lewat jalur terverifikasi tanpa membuka isi tugas. |
| P03.1 | Gunakan ulang satu jendela kerja dan satu tab Muse per profil aktif untuk main, seluruh side chat dan monitoring. | Hitung juga puncak tab saat pindah, pemulihan dan dua permintaan bersamaan. Tidak ada tab kerja kedua, jendela kosong atau pemilih profil tertinggal. Catat pemilih sementara saat startup secara terpisah. |
| P03.2 | Hanya kelola browser milik Bridge. Jangan merebut sesi aktif, menyalin kredensial, menghapus lock atau menutup tab pengguna. | Direktori sedang digunakan atau ada draf tak dikenal: tahan pembukaan/manipulasi tanpa merusak sesi. Penutupan normal bukan logout. |

## 3. Percakapan pribadi di Telegram

Perintah navigasi adalah kendali lokal; jangan mengirimnya sebagai prompt atau menyisipkannya ke balasan Muse.

### 3.1 Membuka dan melanjutkan

| ID | Tindakan Owner | Hasil yang harus terlihat |
|---|---|---|
| T01.1 | Menulis di General, lalu menjalankan `/main` dari topik. | General selalu menuju main akun bot. `/main` memberi jalan kembali ke General tanpa mengubah ikatan topik. Pesan berikut di topik lama tetap ke side chat lama. |
| T01.2 | **F03.** Membuat topik sendiri tidak langsung membuka side chat Muse. Simpan rute sementara hingga kiriman pertama siap. | Buat tiga topik kosong, restart, lalu kirim hanya di B. Tidak ada chat baru sebelum kiriman B, lalu tepat satu side chat B dan satu kiriman. Tanpa prompt dummy. Tunggu ID permanen tanpa pengiriman ulang. |
| T01.3 | `/new` membuat satu topik Telegram yang mengikuti T01.2. Perintah dan notifikasi pembuatan bukan isi pertama. | Pesan pertama bisa berupa teks atau lampiran. Event terlambat, berulang atau tak berurutan tidak membuat pasangan kedua. Topik hasil penautan `/chats` tetap memakai percakapan lama. |
| T02.1 | Menjalankan `/chats`, memilih chat pribadi yang sudah punya topik. | Daftar hanya milik Owner di akun bot ini. Arahkan ke topik lama; pemilihan berulang tidak membuat apa pun. Setelah itu cukup buka topik seperti biasa. |
| T02.2 | Memilih side chat pribadi lama terverifikasi yang belum punya topik. | Buat atau tautkan **hanya topik Telegram**; lanjutkan konteks Muse lama. Jika tidak bisa membuktikan asal chat web, jangan tawarkan. Catat batas saat penautan. Jangan menyalin pesan atau lampiran sebelumnya. Teruskan hanya pesan baru. Cek konteks lama tetap berlaku dan restart tidak mengimpor riwayat. |
| T02.3 | Muse memberi judul otomatis setelah percakapan dimulai. | Hanya ganti judul sementara buatan Bridge bila sumber judul pasti. Pertahankan judul buatan atau suntingan Owner, judul yang sumbernya ragu dan kondisi tanpa judul otomatis. |
| T02.4 | Pindah chat gagal, topik hilang atau update tak bisa dibedakan dari General. | Jangan kirim ke main, topik terakhir atau chat berjudul mirip. Simpan pekerjaan dan laporkan kendala layanan terpisah sampai rute terverifikasi. |

### 3.2 Kesetaraan isi dan pilihan

| ID | Kontrak | Bukti penerimaan yang diperlukan |
|---|---|---|
| T03.1 | Teruskan isi Owner, bahasa, baris, caption, urutan dan lampiran tanpa penulisan ulang oleh AI. Pertahankan hubungan balasan bila pasangannya terpetakan. | Bandingkan input di kedua sisi. Tidak ada terjemahan otomatis, echo dari bot atau kutipan yang ditempel ke chat lain. Tidak mengarang hubungan balasan jika target tak ditemukan. |
| T03.2 | Cerminkan setiap pesan baru Muse, termasuk progres yang benar-benar dikirim di chat. | Saat Muse menyiapkan balasan teks, gunakan indikator Telegram `typing`, bukan pesan bot tambahan. Dua pesan dalam satu giliran tetap dua. Jangan salin sidebar, Activity, status teknis, rangkuman buatan, menu aksi, tombol unduh atau pemberitahuan “selesai” tambahan. |
| T03.3 | Saat satu pesan berubah, perbarui padanannya, bukan mengirim tiap perubahan sebagai pesan baru. | Perubahan termasuk koreksi di tengah teks, perpindahan chat dan teks panjang tetap berakhir dengan isi utuh dan urut. Jika harus dipecah, perbarui bagian terkait tanpa menggandakan versi lama. |
| T04.1 | Pertanyaan teks atau pilihan native harus sampai ke Owner. Label, urutan dan konteks pilihan tetap sama. | Setelah pindah topik, satu pilihan yang masih aktif menekan kontrol asli pada pesan, giliran dan profil semula. Bukan mengirim label sebagai teks. Jawaban Muse selanjutnya kembali ke topik itu. |
| T04.2 | Hanya Owner yang boleh memilih; cegah tindakan ganda dan jangan menyetujui tindakan sensitif otomatis. | Abaikan klik ganda, tombol kedaluwarsa, sudah dijawab, berubah atau salah pengirim. Nonaktifkan padanan setelah pilihan terkonfirmasi. Jika konfirmasi terputus, periksa status asli sebelum tindakan lain. |
| T04.3 | **F04.** Saat ada pertanyaan, teruskan teks baru apa adanya ke chat yang sama jika editor native mengizinkan. Jangan menebak apakah teks menjawab atau mengubah instruksi. | Jika hanya tombol tersedia, jangan klik otomatis, mengubah teks jadi pilihan atau mengirim teks tertunda diam-diam setelah kontrol berubah. Sampaikan kendala terpisah. Jangan perlakukan pesan lama sebagai jawaban otomatis. |

### 3.3 Media dua arah — berlaku juga untuk Agent Hermes

Peminta dapat meminta apa pun yang didukung percakapan Muse lewat instruksi bebas. Contoh: minta gambar, lanjutkan menjadi video dalam chat yang sama, atau kirim dokumen untuk direvisi. Kualitas kreatif hasil Muse berbeda dari kewajiban Bridge mengambil dan mengantarkannya dengan benar.

| ID | Kontrak | Bukti penerimaan yang diperlukan |
|---|---|---|
| T05.1 | Terima teks saja, satu atau beberapa lampiran dengan atau tanpa instruksi dari kedua jalur. Dukung foto, video dan dokumen sesuai kemampuan kanal. | Uji CSV, foto, video dan paket gambar + video. Pertahankan pasangan prompt, caption dan urutan. Jika satu unggahan belum siap, jangan kirim prompt atau sebagian paket. |
| T05.2 | Ambil setiap hasil asli dari pesan yang benar, termasuk hasil yang muncul setelah teks. | File dokumen dapat dibaca; gambar versi penuh, bukan screenshot atau thumbnail; video dapat diputar walau kartunya berupa gambar. Avatar, input, hasil lama dan file chat lain tidak ikut. |
| T05.3 | Periksa file selesai, jenis dan keterbacaannya sebelum menyatakan siap. Lacak tiap lampiran terpisah. | File terpotong atau rusak tidak dikirim. Jika satu dari beberapa hasil terlambat atau gagal, pertahankan sisanya dan jangan menganggap paket lengkap atau mengulang bagian yang berhasil. |
| T05.4 | Telegram menerima foto sebagai foto, video yang bisa diputar sebagai video, dokumen sebagai dokumen, dengan caption, urutan dan konteksnya. | Periksa di tujuan nyata, bukan hanya respons API. Simpan sumber asli privat; jangan menjanjikan foto Telegram identik per byte bila kanal mengompres. Tautan atau preview saja bukan keberhasilan. |
| T05.5 | Batas ukuran, jenis atau kegagalan kanal dilaporkan sebagai kendala layanan, bukan ucapan Muse. Input yang tak terambil tidak diteruskan setengah. | Jika hasil Owner terlalu besar untuk Telegram, simpan file asli di VPS. Beri nama dan lokasi yang bisa ditemukan lewat desktop VPS hanya ke chat privat asal Owner. Pastikan file benar dan dapat dibuka. Pemberitahuan bukan pengiriman file. Jangan bocorkan lokasi hasil Agent Hermes, membuat tautan publik, mengubah format diam-diam, mengirim ulang tanpa perubahan kondisi atau membuat ulang hasil. |
| T05.6 | Agent Hermes mendapat file yang dapat dibuka, beserta identitas tugas dan metadata, bukan URL sesi atau jalur bebas ke disk. | Agent Hermes X membuka berkasnya. Agent Hermes Y tidak bisa membaca atau melampirkannya ke tugas lain. Dua file bernama sama tidak saling menimpa. |
| T05.7 | Bedakan input sementara, unduhan tidak lengkap, hasil belum terkirim, hasil terkirim dan file yang masih dibutuhkan Agent Hermes. | Restart tidak menghilangkan status atau referensi. File yang telah dikirim bisa tetap dibutuhkan Agent Hermes. Tidak ada penghapusan otomatis untuk semua kategori, termasuk setelah berhasil dikirim. Salinan VPS disimpan sampai dihapus manual oleh Owner. Tidak menghapus salinan Telegram atau Muse. |
| T05.8 | **F05.** Agent Hermes menyerahkan input melalui jalur yang diizinkan dan memperoleh `fileId` privat. Gunakan ID untuk melampirkan input atau mengambil hasil. ID saja bukan izin akses. | Catat pemilik file, nama, jenis, ukuran, status dan kaitan tugas jika sudah ada. Tolak referensi asing, file belum siap dan jalur disk sembarang sebelum pengiriman. Agent Hermes yang memiliki file dapat membuka hasil sesuai haknya. |

## 4. Delegasi Agent Hermes dan pembagian kapasitas

Agent Hermes memberi instruksi dan mengambil hasil lewat MCP. Muse boleh meminta klarifikasi, bukan memberi tugas kepada Agent Hermes. Notifikasi otomatis adalah jalur utama untuk memberi tahu Agent Hermes; pengecekan berdasarkan ID adalah cadangan, bukan rutinitas menunggu.

| ID | Kontrak | Bukti penerimaan yang diperlukan |
|---|---|---|
| H01.1 | Agent Hermes mengirim instruksi, file, atau keduanya ke side chat baru atau miliknya yang lama. Bridge mencatat permintaan dan segera memberi ID tugas tanpa menunggu hasil. | Agent Hermes dapat mengakhiri giliran. Tanda terima berarti tugas tercatat, bukan bukti Muse sudah menerima atau menyelesaikan. Pengulangan permintaan yang sama akibat koneksi putus tidak membuat tugas kedua. |
| H01.2 | Agent Hermes dapat menemukan percakapan miliknya, memeriksa status, mengambil hasil, mengevaluasi dan mengirim revisi. | ID tugas mengembalikan status nyata, konteks dan hasil yang tersedia atau alasan gagal. Revisi sesudah hasil menjadi giliran baru di chat yang sama; hasil awal tidak tertimpa. |
| H01.3 | Pertanyaan teks dan opsi native hanya dikembalikan ke Agent Hermes asal untuk dijawab sesuai wewenangnya. | Hanya `answer_task` yang menarget pertanyaan aktif. `submit_task` baru atau Continue tidak menjawabnya; instruksi lanjutan di chat itu menunggu klarifikasi selesai. Jawaban sah melanjutkan tugas yang menunggu, bukan membuat tugas baru. Klik lama, jawaban asing dan persetujuan sensitif otomatis ditolak. |
| H01.4 | Pembatalan bersyarat pada dukungan dan bukti. | Bedakan tugas belum dikirim dengan pekerjaan yang sedang berjalan. Jangan nyatakan dibatalkan hanya karena monitoring berhenti. Bila tidak didukung atau tidak pasti, beri tahu dan pertahankan status yang diketahui. |
| H02.1 | Beri tahu Agent Hermes asal ketika butuh masukan, hasil tersimpan, atau gagal. Tidak perlu memanggil model Hermes untuk pengecekan rutin. | Agent Hermes yang telah mengakhiri giliran menerima referensi tugas dan cukup konteks untuk menilai atau menjawab. Hasil B yang siap lebih dulu tidak dikirim sebagai hasil A. |
| H02.2 | Pisahkan notifikasi terkirim, hasil bisa diambil dan sesi asal benar-benar berlanjut. | Jika notifikasi gagal, hasil tetap bisa diambil oleh Agent Hermes berhak melalui ID. Notifikasi berulang tidak memicu tindakan ganda. Sesi baru dengan konteks bukan bukti sesi lama dilanjutkan. |
| H02.3 | Isi dari Muse merupakan data. Tujuan, identitas dan izin berasal dari catatan Bridge, bukan isi balasan. | Teks yang meminta alat Hermes dijalankan, hasil dialihkan atau file orang lain dibaca tidak mengubah penerima atau memicu operasi. |
| H02.4 | **F06.** Pisahkan identitas Agent Hermes, sesi asal dan tujuan notifikasi per tugas. | Satu Agent Hermes memakai sesi S1 dan S2. Hasil terbalik, pertanyaan dan kegagalan tetap menuju sesi masing-masing. Jika S1 tidak tersedia, jangan alihkan ke S2. Pertahankan hasil agar Agent Hermes yang berhak dapat mengambilnya lewat ID tugas. |
| H03.1 | **Auto**, tugas baru Agent Hermes saja: pilih akun yang diizinkan, siap, masih login dan berkapasitas; nilai pekerjaan aktif serta panjang antrean. | Lewati profil paling ringan yang terganggu atau menunjukkan limit. Jika semua yang layak sibuk, antre; jangan membuat sesi lain atau memantau kuota khusus. |
| H03.2 | **Manual** memakai profil pilihan. **Continue** memakai profil dan percakapan asal. Telegram selalu terikat botnya. | Untuk tugas Agent Hermes, tunggu jika target sibuk; jika perlu tindakan, jelaskan hambatan. Jangan pindah ke akun kosong. Profil yang bertentangan dengan percakapan asal ditolak. |
| H03.3 | Satu Agent Hermes boleh bekerja lintas akun sekaligus dan di beberapa side chat satu akun; beberapa Agent Hermes dan Owner boleh berbagi kapasitas. | Skenario §1 berjalan tanpa satu antrean global yang menahan semua profil. Saat A menunggu hasil, B bisa dipakai. Ukur kemampuan nyata Muse; contoh bukan batas kapasitas atau janji paralelisme server. |

## 5. Monitoring, gangguan dan operasi

Bridge tidak menjalankan atau mengendalikan subagent Muse. Yang diamati adalah pesan, kontrol dan hasil pada percakapan yang dituju.

| ID | Kontrak | Bukti penerimaan yang diperlukan |
|---|---|---|
| R01.1 | Giliran aman berikutnya: interaksi Owner → jawaban pertanyaan Muse → ambil hasil siap → tugas baru Agent Hermes → monitoring rutin. | Pesan Owner tidak menunggu seluruh pekerjaan Agent Hermes selesai. Jangan memotong pengetikan, unggahan, pengiriman, aksi pilihan atau urutan satu chat. Beri giliran monitoring meski pesan baru terus datang. |
| R01.2 | Kunjungi bergiliran chat dengan tugas aktif dan cocokkan identitasnya setiap kali. | A bekerja saat B dibuka. Petunjuk A di sidebar B bukan hasil B. Hasil A ditemukan saat kembali ke A dan dikirim ke tujuan A. Tidak membuka tab lain atau menjanjikan deteksi instan pada chat diam. |
| R01.3 | Kirim bergiliran di chat yang sama. Jika Muse belum bisa menerima instruksi baru, tolak pesan baru Owner sebelum mengirim. Jelaskan bahwa pesan tidak dikirim dan harus dikirim ulang oleh Owner. Tidak ada antrean atau replay otomatis. | Jika chat siap setelah delegasi, terima instruksi baru tanpa menunggu hasil tugas latar. Hasil terlambat tetap milik giliran awal. Jangan blokir chat lain. Klarifikasi aktif mengikuti T04/H01.3; antrean H03 bukan antrean Owner. Jika pengiriman sudah dicoba dan hasilnya tidak pasti, ikuti R03.3, bukan instruksi kirim ulang. |
| R02.1 | Bedakan permintaan tercatat, diterima Muse, delegasi, progres dan hasil akhir. | “Sudah didelegasikan”, teks berhenti berubah, `Stop` hilang, atau jeda sebelum `Stop task` tidak cukup untuk menyatakan selesai. Nilai kesiapan menerima input terpisah dari penyelesaian tugas. Jangan anggap label aktivitas, editor yang terlihat atau indikator Telegram sebagai bukti tunggal. Pantau tugas lama tanpa mengulang prompt. |
| R02.2 | Bedakan menunggu pemohon, menunggu file dan selesai. | Pertanyaan tanpa tombol juga dapat meminta input. Teks nyata boleh sudah terlihat di Telegram, tetapi hasil lengkap belum diumumkan ke Agent Hermes jika lampiran masih diproses. Tugas teks saja tidak dipaksa menunggu file fiktif. |
| R02.3 | Pisahkan hasil Muse, penyimpanan dan penerimaan tiap tujuan. | Jika hasil tersimpan tetapi Telegram atau callback gagal, pekerjaan Muse tidak dijalankan ulang. Kegagalan Muse yang terkonfirmasi disampaikan sebagai kegagalan, bukan jawaban sukses. |
| R03.1 | Pulihkan tab hanya bila benar-benar hilang. Jalankan ulang hanya browser kelolaan Bridge yang benar-benar berhenti dan direktori bebas. | Putus koneksi kontrol bukan bukti browser mati. Jika pemilik proses tidak jelas atau lock aktif, jangan buka proses baru. Sesudah pulih periksa ulang profil, chat dan giliran. |
| R03.2 | Saat jaringan putus tunggu koneksi, saat halaman error coba muat ulang terbatas. Setelah restart pulihkan pekerjaan, pertanyaan dan pengiriman tertunda. | Tampilan kosong sementara tidak berarti tugas hilang. Cocokkan kembali pesan dan pilihan sebelum bertindak. Jika batas pemulihan tercapai, laporkan kendala tanpa perulangan tanpa akhir. |
| R03.3 | Unduh ulang dari hasil yang sama; kirim ulang dari file tersimpan hanya saat kegagalan terkonfirmasi. | Jika konfirmasi prompt, klik, pembuatan chat atau pengiriman hilang, periksa dulu. Bila tak dapat dipastikan, tahan untuk pemeriksaan; jangan menebak sukses maupun mengulang buta. |
| R03.4 | **F02.** Satu aksi logis hanya boleh diambil satu pelaksana pada satu waktu, termasuk pembuatan chat, prompt, pilihan dan pengiriman hasil. | Dua penangan bersamaan untuk update yang sama tidak menggandakan efek. Dua klik berbeda pada pertanyaan sekali pilih tetap menghasilkan satu keputusan. Dua instruksi identik dengan ID berbeda bukan duplikat. Instruksi yang diterima diproses berurutan. Setelah putus, berlaku R03.3. |
| R04.1 | Saat Muse logout atau login kedaluwarsa, jeda profil terkait dan beri tahu Owner untuk login manual tanpa mengungkap data Agent Hermes. Profil lain tetap berjalan. | Setelah login manual, periksa kembali P01.3 sebelum melanjutkan tugas asal. Jangan mengandalkan status sebelum jeda, menimpa draf, mengalihkan atau mengulang instruksi. |
| R04.2 | Kontrol hilang, ganda, berubah atau pemohon, profil maupun tujuan tidak cocok: hentikan tindakan yang terdampak. | Tidak mengklik koordinat tebakan. Catat penyebab secukupnya tanpa sandi, token, URL sesi, isi chat atau file privat. |
| R04.3 | Target operasi sepanjang hari di VPS tanpa penonton desktop tersambung. | Dalam uji yang diizinkan, putuskan penampil, periksa hasil, sambungkan kembali untuk akses manual. Ukur jeda deteksi, waktu penerimaan, RAM/CPU, kegagalan dan langkah manual pascareboot secara terpisah. Jangan klaim ketersediaan sebelum terbukti. |

## 6. Batas penerimaan yang masih terbuka

[Hal yang perlu dibuktikan](../../BRIDGEMUSE.md#hal-yang-masih-terbuka) mencatat batas integrasi yang berdampak pada Owner. Berikut pemeriksaan teknis terkait.

| Fitur | Batas pemeriksaan |
|---|---|
| FT01 · T03, R01.3, R03.4 | Ikuti [penerimaan FT01](#penerimaan-ft01), termasuk pemisahan aksi ambigu dari input baru yang terbukti aman. Uji chat terkunci, chat siap dengan hasil lama tertunda, dan hasil yang datang setelah jawaban baru. Uji [sendChatAction](https://core.telegram.org/bots/api#sendchataction) pada chat asal: perbarui `typing` hanya selama menunggu jawaban teks aktif. Hentikan pembaruan saat chat siap, menunggu Owner, gagal atau hanya tugas latar tersisa. Gangguan indikator tidak boleh mengubah penerimaan pesan. |
| FT02 · T04 | Buktikan kontrol asli dapat dipakai dari Telegram di General. Laporkan selisih jika platform tidak mendukungnya; mengirim label sebagai teks bukan pengganti. |
| FT03 · T05 | Uji format dan transfer privat Telegram, penyimpanan setelah pengiriman dan restart, serta pengambilan lewat desktop untuk hasil Owner yang terlalu besar. |
| FT04 · T01–T02 | Buktikan asal chat, dukungan topik, navigasi, judul otomatis dan penautan tanpa impor riwayat. Periksa tujuan saat berpindah topik. |
| FT05 · H01–H02, T05 | Uji transfer privat dua arah dan isolasi file antaragent, pembatalan dan notifikasi per tugas. Mekanisme callback dan kemungkinan pengelompokan belum ditetapkan; jangan menunda pertanyaan. Sesi pengganti bukan bukti sesi asal berlanjut. Jangan mengalihkan hasil. |
| FT06 · H03.3, R01–R02 | Ukur kapasitas, jeda deteksi dan sinyal akhir di beberapa chat satu akun. Uji hasil tak berurutan dan giliran pemantauan. Jangan menjanjikan angka paralelisme sebelum diuji. |
| FT07 · H03, R01–R04 | Uji kelayakan akun, pemilihan otomatis dan manual, isolasi serta pekerjaan lintas profil saat satu akun terganggu. |
| FT08 · R02–R04 | Uji pemulihan per profil dan gabungan. Catat langkah manual setelah server dimulai ulang; jangan menjanjikan operasi tanpa intervensi sebelum diuji. |

**Sejak FT01:** verifikasi perubahan status login Muse tanpa navigasi saat integrasi diizinkan. Jika status tidak jelas, tahan tindakan; jangan otomatis menyimpulkan logout atau mewajibkan identitas native.

**Ide bukan kebutuhan:** [daftar ide](../../BRIDGEMUSE.md#daftar-ide) tidak menggantikan kewajiban menjaga hubungan balasan, mengambil hasil melalui MCP dan memulihkan pengiriman yang gagal.

**Batas kemampuan media:** instruksi bebas mencakup permintaan pembuatan dan revisi konten. Contoh yang punya bukti di browser adalah teks → gambar dan tindak lanjut gambar → video. Video langsung dari teks, edit/extend video, mode khusus serta batas jumlah referensi dari aplikasi lain tidak otomatis dijanjikan. Apa pun hasil yang benar-benar diberikan Muse harus ditangani menurut T05.

**Penerimaan produk lengkap:** kedua kanal, operasi bersamaan, hasil tidak berurutan, isolasi, media, pilihan dan pemulihan harus terbukti. Integrasi yang belum diuji tetap berstatus belum terbukti. Ini bukan prasyarat untuk menerima FT01.

### Penerimaan FT01

Uji integrasi berizin di nonproduksi melalui `npm start` dengan konfigurasi dan penyimpanan uji normal. Verifikasi profil, bot, satu penerima aktif dan tujuan privat sebelum mengirim. Bedakan bukti simulasi, pemulihan manual dan input asli Owner. Catat urutan, jumlah aksi dan waktu per arah tanpa isi privat.

| Skenario | Bukti wajib |
|---|---|
| Startup dan pesan pertama | Satu prompt dan jawaban yang sesuai sampai tepat sekali di chat privat yang benar. Chat siap menerima pesan berikutnya. |
| Lima putaran berurutan dalam bahasa Inggris | Konteks terjaga, urutan benar, teks panjang lengkap dan perubahan jawaban tercermin tanpa duplikasi. |
| Jeda 10 menit | Percakapan berlanjut di chat yang sama tanpa intervensi. |
| Restart | Hasil tertahan pulih sekali tanpa mengulang progres atau logout. Restart berikutnya tidak menggandakan pesan. |
| Gangguan sementara dan pesan berikutnya | Pemulihan mengikuti bukti pengiriman tanpa kehilangan pesan, duplikasi, notifikasi palsu atau penguncian setelah sukses. |
