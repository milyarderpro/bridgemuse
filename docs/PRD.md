# BridgeMuse — PRD MVP

**2.1.2 · 29 Desember 2026 · F01/R24: profil tetap dan batas penggunaan bukti identitas setelah login manual.**

[Blueprint R24](BLUEPRINT.md) · [Rencana dan matriks penerimaan](MVP_IMPLEMENTATION_PLAN.md) · [Batas bukti riset](../research/README.md)

> Kriteria ini bukan bukti kelulusan atau izin eksekusi. Mandat dan progres mengacu ke [konteks proyek](CONTEXT.md).

## 1. Pengalaman yang ingin dicapai

**Pemilik:** buka bot akun yang diinginkan, lalu gunakan General atau topik seperti chat Muse. Kirim instruksi bebas dan lampiran; tutup Telegram bila perlu. Saat kembali, temukan pesan, pertanyaan, pilihan dan hasil di tempat percakapan dimulai. Tidak perlu membuka desktop VPS, memilih ulang akun, mengecek status terus-menerus, atau melewati model Hermes.

**Agen Hermes:** titipkan pekerjaan ke satu atau beberapa akun sekaligus. Simpan ID tugas dan lanjutkan pekerjaan lain. Bridge yang memantau. Saat Muse meminta keputusan, gagal, atau menyelesaikan pekerjaan, agen asal diberi tahu dan dapat mengambil konteks, membuka hasil, menilai, lalu merevisi di percakapan yang sama. Muse tidak pernah mendapat hak memerintah Hermes.

**Pembeda utama:** satu akun menyediakan banyak ruang percakapan. Kapasitas boleh dipakai bersama, akses ke percakapan tidak. Satu tab membatasi tindakan browser pada satu waktu, bukan jumlah chat yang boleh dimiliki atau tugas yang bisa menunggu hasil.

| Contoh penggunaan serentak | Tujuan tetap | Siapa menerima hasil |
|---|---|---|
| Pemilik meminta gambar di topik Foto, lalu membuka General | Akun A, side chat Foto | Topik Foto di bot A, bukan General |
| Agen X meminta dua analisis di A dan riset di B | A/X1, A/X2, B/X3 | Agen X, masing-masing dengan ID dan konteks asal |
| Agen Y juga bekerja di A | A/Y1 | Hanya agen Y, walau judulnya sama dengan Foto |

Jika B selesai dulu, X dapat menilai hasil B tanpa menunggu A. Jika A/X2 bertanya, hanya X yang menjawab. Jika satu akun perlu login ulang, chat tidak boleh dipindahkan ke akun lain. Huruf dan jumlah di atas hanya contoh.

### Dasar keputusan dan batas

- **R01, R04, R18:** produk mandiri, SDK resmi 1Browser + Puppeteer Core. Satu jendela kerja dan satu tab Muse per profil aktif. Tanpa Electron, extension atau mode gabungan. Muse4AI bukan kode dasar maupun dependensi. Virtual-Desktop dan instalasi 1Browser tetap terpisah.
- **R15–R17:** Telegram mencerminkan isi dan interaksi, bukan tampilan piksel atau laporan hasil. Topik menggantikan konsep satu chat aktif global. Satu layanan melayani semua bot pribadi, bukan bot Hermes/Devo. Tidak ada `/account`.
- **R20 dikoreksi R21:** pertahankan prioritas pemilik, pemulihan, pemilihan profil agen, judul bersyarat, pengelolaan file dan deteksi perubahan UI. **Cabut** gagasan akses pemilik ke chat agen melalui Telegram, termasuk jika dipilih manual. R22 menetapkan nama BridgeMuse (`bridgemuse`).
- **R23:** enam penyempurnaan F01–F06 disetujui untuk spesifikasi. Lihat skenario penerimaan pada matriks rencana. Tidak ada mandat memulai development.
- **R14 dan R19:** hasil eksperimen tetap di `research/`. Tidak perlu bot khusus riset. Uji aplikasi bukan pengulangan seluruh eksplorasi.
- **Di luar MVP:** login otomatis, pengaturan akun/proxy/fingerprint, pemantauan kuota khusus, asisten AI atau subagent buatan Bridge, alat terpisah untuk setiap jenis konten, dashboard web, bot admin, sistem publik atau billing. Tidak ada janji bebas checkpoint atau isolasi memori internal Muse.

**Cara membaca:** ID lama dipertahankan sebagai kelompok. Setiap baris di bawah punya syarat lulus yang dapat diamati. Perilaku yang bergantung pada kemampuan layanan diberi kondisi; mekanisme teknis dan pilihan yang belum diputuskan tidak otomatis menjadi fitur wajib.

## 2. Siapa boleh melakukan apa

Sumber: Blueprint §1–3, §8, R18 dan R21. “Pemohon” adalah pemilik lewat bot privat atau agen terautentikasi lewat MCP. “Giliran” adalah satu instruksi beserta rangkaian responsnya; satu percakapan bisa memuat banyak giliran.

| ID | Kontrak | Bukti penerimaan yang diperlukan |
|---|---|---|
| P01.1 | Satu profil 1Browser khusus untuk satu akun Muse tetap. Pemilik menjeda otomasi profil sebelum login manual dan masuk kembali ke akun yang sama. Pergantian akun saat otomasi berjalan tidak didukung. | Bridge tidak meminta sandi atau mengubah pemetaan. Bedakan login 1Browser, profil yang benar dan kesiapan Muse. Gunakan ulang sesi valid tanpa login harian. |
| P01.2 | Satu bot privat tetap untuk tiap akun yang diakses via Telegram. Berpindah akun dengan membuka bot lain. | Tolak pemetaan bentrok, bot tak dikenal, grup dan pengirim selain pemilik sebelum membaca chat. Bot A tidak memakai B walau A sibuk. |
| P01.3 | **F01.** Verifikasi akun Muse terhadap pemetaan tepercaya saat pembukaan, pemulihan dan setelah login ulang. Dalam sesi yang sama gunakan bukti yang masih sah tanpa autentikasi ulang per aksi. Kedaluwarsa, masuk mode login manual, perubahan akun atau putusnya kesinambungan sesi membatalkan bukti lama. | Profil dan editor siap saja tidak cukup. Setelah login ulang, data awal dokumen lama tidak boleh membuat sesi siap. Bila bukti baru tidak tersedia atau akun B terdeteksi pada profil A, tahan profil dan beri tahu pemilik tanpa data agen. Jangan kirim, baca hasil lama atau tautkan ulang riwayat. Profil lain tetap berjalan. |
| P02.1 | General dan main chat hanya untuk pemilik. Side chat pribadi tidak bisa diakses agen. Agen hanya memakai side chat miliknya. | Coba daftar, baca, revisi, pilih tombol dan ambil file memakai identitas lain. Semua ditolak tanpa membocorkan isi atau judul, sekalipun ID diketahui. |
| P02.2 | Simpan asal percakapan sejak dibuat. Chat agen tidak pernah menciptakan topik, notifikasi, judul, riwayat, progres, pertanyaan, tombol atau file di Telegram. | Tiga judul sama: pribadi, agen, asal tak dikenal. Sebelum dan sesudah restart, hanya chat pribadi terverifikasi terlihat. Tidak ada akses khusus untuk “pemilik akun” lewat bot. |
| P02.3 | Setiap tugas punya pemohon, sesi/tujuan balasan, akun, chat dan giliran asal. Jangan memilih dari judul, nama file atau chat terakhir. | Dua bot dengan nomor topik sama dan dua sesi agen menerima masing-masing hasil yang benar walau urutan selesai terbalik. Jika identitas hilang, tahan tindakan. |
| P03.1 | Gunakan ulang satu jendela kerja dan satu tab Muse per profil aktif untuk main, seluruh side chat dan monitoring. | Hitung juga puncak tab saat pindah, pemulihan dan dua permintaan bersamaan. Tidak ada tab kerja kedua, jendela kosong atau pemilih profil tertinggal. Catat pemilih sementara saat startup secara terpisah. |
| P03.2 | Hanya kelola browser milik Bridge. Jangan merebut sesi aktif, menyalin kredensial, menghapus lock atau menutup tab pengguna. | Direktori sedang digunakan atau ada draf tak dikenal: tahan pembukaan/manipulasi tanpa merusak sesi. Penutupan normal bukan logout. |

## 3. Percakapan pribadi di Telegram

Sumber: Blueprint §2, §4, §6. Perintah navigasi adalah kendali lokal; jangan mengirimnya sebagai prompt atau menyisipkannya ke balasan Muse.

### 3.1 Membuka dan melanjutkan

| ID | Tindakan pemilik | Hasil yang harus terlihat |
|---|---|---|
| T01.1 | Menulis di General, lalu menjalankan `/main` dari topik. | General selalu menuju main akun bot. `/main` memberi jalan kembali ke General tanpa mengubah ikatan topik. Pesan berikut di topik lama tetap ke side chat lama. |
| T01.2 | **F03.** Membuat topik sendiri tidak langsung membuka side chat Muse. Simpan rute sementara hingga kiriman pertama siap. | Buat tiga topik kosong, restart, lalu kirim hanya di B. Tidak ada chat baru sebelum kiriman B, lalu tepat satu side chat B dan satu kiriman. Tanpa prompt dummy. Tunggu ID permanen tanpa pengiriman ulang. |
| T01.3 | `/new` membuat satu topik Telegram yang mengikuti T01.2. Perintah dan notifikasi pembuatan bukan isi pertama. | Pesan pertama bisa berupa teks atau lampiran. Event terlambat, berulang atau tak berurutan tidak membuat pasangan kedua. Topik hasil penautan `/chats` tetap memakai percakapan lama. |
| T02.1 | Menjalankan `/chats`, memilih chat pribadi yang sudah punya topik. | Daftar hanya milik pemilik di akun bot ini. Arahkan ke topik lama; pemilihan berulang tidak membuat apa pun. Setelah itu cukup buka topik seperti biasa. |
| T02.2 | Memilih side chat pribadi lama terverifikasi yang belum punya topik. | Buat atau tautkan **hanya topik Telegram**; lanjutkan konteks Muse lama. Jika tidak bisa membuktikan asal chat web, jangan tawarkan. Menautkan tidak berarti menyalin seluruh riwayat. |
| T02.3 | Muse memberi judul otomatis setelah percakapan dimulai. | Hanya ganti judul sementara buatan Bridge bila sumber judul pasti. Pertahankan judul buatan atau suntingan pemilik, judul yang sumbernya ragu dan kondisi tanpa judul otomatis. |
| T02.4 | Pindah chat gagal, topik hilang atau update tak bisa dibedakan dari General. | Jangan kirim ke main, topik terakhir atau chat berjudul mirip. Simpan pekerjaan dan laporkan kendala layanan terpisah sampai rute terverifikasi. |

### 3.2 Kesetaraan isi dan pilihan

| ID | Kontrak | Bukti penerimaan yang diperlukan |
|---|---|---|
| T03.1 | Teruskan isi pemilik, bahasa, baris, caption, urutan dan lampiran tanpa penulisan ulang oleh AI. Pertahankan hubungan balasan bila pasangannya terpetakan. | Bandingkan input di kedua sisi. Tidak ada terjemahan otomatis, echo dari bot atau kutipan yang ditempel ke chat lain. Tidak mengarang hubungan balasan jika target tak ditemukan. |
| T03.2 | Cerminkan setiap pesan Muse, termasuk progres yang benar-benar dikirim di chat. | Dua pesan dalam satu giliran tetap dua. Jangan salin sidebar, Activity, status teknis, rangkuman buatan, menu aksi, tombol unduh atau pemberitahuan “selesai” tambahan. |
| T03.3 | Saat satu pesan berubah, perbarui padanannya, bukan mengirim tiap perubahan sebagai pesan baru. | Perubahan termasuk koreksi di tengah teks, perpindahan chat dan teks panjang tetap berakhir dengan isi utuh dan urut. Jika harus dipecah, perbarui bagian terkait tanpa menggandakan versi lama. |
| T04.1 | Pertanyaan teks atau pilihan native harus sampai ke pemilik. Label, urutan dan konteks pilihan tetap sama. | Setelah pindah topik, satu pilihan yang masih aktif menekan kontrol asli pada pesan, giliran dan profil semula. Bukan mengirim label sebagai teks. Jawaban Muse selanjutnya kembali ke topik itu. |
| T04.2 | Hanya pemilik yang boleh memilih; cegah tindakan ganda dan jangan menyetujui tindakan sensitif otomatis. | Abaikan klik ganda, tombol kedaluwarsa, sudah dijawab, berubah atau salah pengirim. Nonaktifkan padanan setelah pilihan terkonfirmasi. Jika konfirmasi terputus, periksa status asli sebelum tindakan lain. |
| T04.3 | **F04.** Saat ada pertanyaan, teruskan teks baru apa adanya ke chat yang sama jika editor native mengizinkan. Jangan menebak apakah teks menjawab atau mengubah instruksi. | Jika hanya tombol tersedia, jangan klik otomatis, mengubah teks jadi pilihan atau mengirim teks tertunda diam-diam setelah kontrol berubah. Sampaikan kendala terpisah. Pesan yang sudah antre sebelum pertanyaan tidak otomatis menjadi jawaban. |

### 3.3 Media dua arah — berlaku juga untuk Hermes

Sumber: Blueprint §1–2, §4 dan §6. Peminta dapat meminta apa pun yang didukung percakapan Muse lewat instruksi bebas. Contoh: minta gambar, lanjutkan menjadi video dalam chat yang sama, atau kirim dokumen untuk direvisi. Kualitas kreatif hasil Muse berbeda dari kewajiban Bridge mengambil dan mengantarkannya dengan benar.

| ID | Kontrak | Bukti penerimaan yang diperlukan |
|---|---|---|
| T05.1 | Terima teks dengan atau tanpa foto, video, dokumen dan beberapa lampiran yang didukung dari kedua jalur. | Uji CSV, foto, video dan paket gambar + video. Pertahankan pasangan prompt, caption dan urutan. Jika satu unggahan belum siap, jangan kirim prompt atau sebagian paket. |
| T05.2 | Ambil setiap hasil asli dari pesan yang benar, termasuk hasil yang muncul setelah teks. | File dokumen dapat dibaca; gambar versi penuh, bukan screenshot atau thumbnail; video dapat diputar walau kartunya berupa gambar. Avatar, input, hasil lama dan file chat lain tidak ikut. |
| T05.3 | Periksa file selesai, jenis dan keterbacaannya sebelum menyatakan siap. Lacak tiap lampiran terpisah. | File terpotong atau rusak tidak dikirim. Jika satu dari beberapa hasil terlambat atau gagal, pertahankan sisanya dan jangan menganggap paket lengkap atau mengulang bagian yang berhasil. |
| T05.4 | Telegram menerima foto sebagai foto, video yang bisa diputar sebagai video, dokumen sebagai dokumen, dengan caption, urutan dan konteksnya. | Periksa di tujuan nyata, bukan hanya respons API. Simpan sumber asli privat; jangan menjanjikan foto Telegram identik per byte bila kanal mengompres. Tautan atau preview saja bukan keberhasilan. |
| T05.5 | Batas ukuran, jenis atau kegagalan kanal harus terlihat sebagai kendala layanan, bukan ucapan Muse. | Input yang tak terambil tidak diteruskan setengah. Hasil yang ditolak tetap tersimpan dan belum terkirim. Jangan membuat tautan publik, mengganti jenis diam-diam atau membuat ulang konten. |
| T05.6 | Agen mendapat file yang dapat dibuka, beserta identitas tugas dan metadata, bukan URL sesi atau jalur bebas ke disk. | Agen X membuka berkasnya. Agen Y tidak bisa membaca atau melampirkannya ke tugas lain. Dua file bernama sama tidak saling menimpa. |
| T05.7 | Bedakan input sementara, unduhan tidak lengkap, hasil belum terkirim, hasil terkirim dan file yang masih dibutuhkan agen. | Restart tidak menghilangkan status atau referensi. File yang telah dikirim bisa tetap dibutuhkan agen. **Tanpa penghapusan otomatis** untuk semua kategori sampai ada kebijakan yang disetujui. |
| T05.8 | **F05.** Agen menyerahkan input melalui jalur yang diizinkan dan memperoleh `fileId` privat. Gunakan ID untuk melampirkan input atau mengambil hasil. ID saja bukan izin akses. | Catat pemilik, nama, jenis, ukuran, status dan kaitan tugas jika sudah ada. Tolak referensi asing, file belum siap dan jalur disk sembarang sebelum pengiriman. Agen pemilik dapat membuka hasil sesuai haknya. |

## 4. Delegasi agen dan pembagian kapasitas

Sumber: Blueprint §2–6. MCP dipakai untuk memberi instruksi dan mengambil hasil. Notifikasi otomatis adalah jalur utama untuk memberi tahu agen; pengecekan berdasarkan ID adalah cadangan, bukan rutinitas menunggu.

| ID | Kontrak | Bukti penerimaan yang diperlukan |
|---|---|---|
| H01.1 | Agen mengirim instruksi bebas dan file ke side chat baru atau miliknya yang lama. Bridge mencatat permintaan dan segera memberi ID tugas tanpa menunggu hasil. | Agen dapat mengakhiri giliran. Tanda terima berarti tugas tercatat, bukan bukti Muse sudah menerima atau menyelesaikan. Pengulangan permintaan yang sama akibat koneksi putus tidak membuat tugas kedua. |
| H01.2 | Agen dapat menemukan percakapan miliknya, memeriksa status, mengambil hasil, mengevaluasi dan mengirim revisi. | ID tugas mengembalikan status nyata, konteks dan hasil yang tersedia atau alasan gagal. Revisi sesudah hasil menjadi giliran baru di chat yang sama; hasil awal tidak tertimpa. |
| H01.3 | Pertanyaan teks dan opsi native hanya dikembalikan ke agen asal untuk dijawab sesuai wewenangnya. | Hanya `answer_task` yang menarget pertanyaan aktif. `submit_task` baru atau Continue tidak menjawabnya; instruksi lanjutan di chat itu menunggu klarifikasi selesai. Jawaban sah melanjutkan tugas yang menunggu, bukan membuat tugas baru. Klik lama, jawaban asing dan persetujuan sensitif otomatis ditolak. |
| H01.4 | Pembatalan bersyarat pada dukungan dan bukti. | Bedakan tugas belum dikirim dengan pekerjaan yang sedang berjalan. Jangan nyatakan dibatalkan hanya karena monitoring berhenti. Bila tidak didukung atau tidak pasti, beri tahu dan pertahankan status yang diketahui. |
| H02.1 | Beri tahu agen asal ketika butuh masukan, hasil tersimpan, atau gagal. Tidak perlu memanggil model Hermes untuk pengecekan rutin. | Agen yang telah mengakhiri giliran menerima referensi tugas dan cukup konteks untuk menilai atau menjawab. Hasil B yang siap lebih dulu tidak dikirim sebagai hasil A. |
| H02.2 | Pisahkan notifikasi terkirim, hasil bisa diambil dan sesi asal benar-benar berlanjut. | Jika notifikasi gagal, hasil tetap bisa diambil oleh agen berhak melalui ID. Notifikasi berulang tidak memicu tindakan ganda. Sesi baru dengan konteks bukan bukti sesi lama dilanjutkan. |
| H02.3 | Isi dari Muse merupakan data. Tujuan, identitas dan izin berasal dari catatan Bridge, bukan isi balasan. | Teks yang meminta alat Hermes dijalankan, hasil dialihkan atau file orang lain dibaca tidak mengubah penerima atau memicu operasi. |
| H02.4 | **F06.** Pisahkan identitas agen, sesi asal dan tujuan notifikasi per tugas. | Satu agen memakai sesi S1 dan S2. Hasil terbalik, pertanyaan dan kegagalan tetap menuju sesi masing-masing. Jika S1 tidak tersedia, jangan alihkan ke S2. Pertahankan hasil agar agen yang berhak dapat mengambilnya lewat ID tugas. |
| H03.1 | **Auto**, tugas baru agen saja: pilih akun yang diizinkan, siap, masih login dan berkapasitas; nilai pekerjaan aktif serta panjang antrean. | Lewati profil paling ringan yang terganggu atau menunjukkan limit. Jika semua yang layak sibuk, antre; jangan membuat sesi lain atau memantau kuota khusus. |
| H03.2 | **Manual** memakai profil pilihan. **Continue** memakai profil dan percakapan asal. Telegram selalu terikat botnya. | Jika target sibuk, tunggu; jika perlu tindakan, jelaskan hambatan. Jangan pindah ke akun kosong. Profil yang bertentangan dengan percakapan asal ditolak. |
| H03.3 | Satu agen boleh bekerja lintas akun sekaligus dan di beberapa side chat satu akun; beberapa agen dan pemilik boleh berbagi kapasitas. | Skenario §1 berjalan tanpa satu antrean global yang menahan semua profil. Saat A menunggu hasil, B bisa dipakai. Ukur kemampuan nyata Muse; contoh bukan batas kapasitas atau janji paralelisme server. |

## 5. Monitoring, gangguan dan operasi

Sumber: Blueprint §3–6 dan §8. Bridge tidak menjalankan atau mengendalikan subagent Muse. Yang diamati adalah pesan, kontrol dan hasil pada percakapan yang dituju.

| ID | Kontrak | Bukti penerimaan yang diperlukan |
|---|---|---|
| R01.1 | Giliran aman berikutnya: interaksi pemilik → jawaban pertanyaan Muse → ambil hasil siap → tugas baru agen → monitoring rutin. | Pesan pemilik tidak menunggu seluruh pekerjaan agen selesai. Jangan memotong pengetikan, unggahan, pengiriman, aksi pilihan atau urutan satu chat. Beri giliran monitoring meski pesan baru terus datang. |
| R01.2 | Kunjungi bergiliran chat dengan tugas aktif dan cocokkan identitasnya setiap kali. | A bekerja saat B dibuka. Petunjuk A di sidebar B bukan hasil B. Hasil A ditemukan saat kembali ke A dan dikirim ke tujuan A. Tidak membuka tab lain atau menjanjikan deteksi instan pada chat diam. |
| R01.3 | Urutkan instruksi dalam satu percakapan; jangan menahan chat lain selama menunggu Muse atau jawaban pemohon. | Dua instruksi berurutan tidak saling menukar respons. Klarifikasi untuk pekerjaan pertama bisa diselesaikan sebelum instruksi kedua diproses. |
| R02.1 | Bedakan permintaan tercatat, diterima Muse, delegasi, progres dan hasil akhir. | “Sudah didelegasikan”, teks berhenti berubah, `Stop` hilang, atau jeda sebelum `Stop task` tidak cukup untuk menyatakan selesai. Bila sinyal belum jelas, tetap pantau tanpa membuat prompt baru. |
| R02.2 | Bedakan menunggu pemohon, menunggu file dan selesai. | Pertanyaan tanpa tombol juga dapat meminta input. Teks nyata boleh sudah terlihat di Telegram, tetapi hasil lengkap belum diumumkan ke agen jika lampiran masih diproses. Tugas teks saja tidak dipaksa menunggu file fiktif. |
| R02.3 | Pisahkan hasil Muse, penyimpanan dan penerimaan tiap tujuan. | Jika hasil tersimpan tetapi Telegram atau callback gagal, pekerjaan Muse tidak dijalankan ulang. Kegagalan Muse yang terkonfirmasi disampaikan sebagai kegagalan, bukan jawaban sukses. |
| R03.1 | Pulihkan tab hanya bila benar-benar hilang. Jalankan ulang hanya browser kelolaan Bridge yang benar-benar berhenti dan direktori bebas. | Putus koneksi kontrol bukan bukti browser mati. Jika pemilik proses tidak jelas atau lock aktif, jangan buka proses baru. Sesudah pulih periksa ulang profil, chat dan giliran. |
| R03.2 | Saat jaringan putus tunggu koneksi, saat halaman error coba muat ulang terbatas. Setelah restart pulihkan pekerjaan, pertanyaan dan pengiriman tertunda. | Tampilan kosong sementara tidak berarti tugas hilang. Cocokkan kembali pesan dan pilihan sebelum bertindak. Jika batas pemulihan tercapai, laporkan kendala tanpa perulangan tanpa akhir. |
| R03.3 | Unduh ulang dari hasil yang sama; kirim ulang dari file tersimpan hanya saat kegagalan terkonfirmasi. | Jika konfirmasi prompt, klik, pembuatan chat atau pengiriman hilang, periksa dulu. Bila tak dapat dipastikan, tahan untuk pemeriksaan; jangan menebak sukses maupun mengulang buta. |
| R03.4 | **F02.** Satu aksi logis hanya boleh diambil satu pelaksana pada satu waktu, termasuk pembuatan chat, prompt, pilihan dan pengiriman hasil. | Dua penangan bersamaan untuk update yang sama tidak menggandakan efek. Dua klik berbeda pada pertanyaan sekali pilih tetap menghasilkan satu keputusan. Dua instruksi yang sengaja identik dengan ID berbeda tetap diproses berurutan. Setelah putus, berlaku R03.3. |
| R04.1 | Saat login kedaluwarsa, jeda hanya profil terkait dan beri tahu pemilik untuk login manual tanpa membuka informasi pekerjaan agen. | Lanjutkan pekerjaan semula hanya setelah bukti baru sesuai P01.3, tanpa mengalihkan atau mengirim ulang. Jika verifikasi mengganggu draf, tetap jeda dan pertahankan draf. |
| R04.2 | Kontrol hilang, ganda, berubah atau identitas tidak cocok: hentikan tindakan yang terdampak. | Tidak mengklik koordinat tebakan. Catat penyebab secukupnya tanpa sandi, token, URL sesi, isi chat atau file privat. |
| R04.3 | Target operasi sepanjang hari di VPS tanpa penonton desktop tersambung. | Dalam uji yang diizinkan, putuskan penampil, periksa hasil, sambungkan kembali untuk akses manual. Ukur jeda deteksi, waktu penerimaan, RAM/CPU, kegagalan dan langkah manual pascareboot secara terpisah. Jangan klaim ketersediaan sebelum terbukti. |

## 6. Apa yang masih harus dibuktikan atau diputuskan

| Hal | Sikap selama belum pasti |
|---|---|
| Asal chat web lama dan jumlah riwayat pribadi saat pertama ditautkan | Hanya identitas yang terbukti boleh ditautkan. Jangan mengimpor riwayat massal atau menambahkan tombol riwayat tanpa keputusan. |
| Bukti akun Muse dan transport file MCP | Verifikasi sinyal identitas native dan mekanisme transfer privat saat integrasi diizinkan. Tidak ada asumsi keduanya sudah tersedia. Saat tidak dapat diverifikasi, tahan aksi terkait. |
| Navigasi General/topik, judul otomatis, komponen interaktif dan format media | Validasi dengan bot proyek pertama saat integrasi diizinkan. Jika platform tidak bisa meniru perilaku, catat selisih; jangan mengganti dengan pengalaman berbeda lalu menyebutnya lulus. |
| Penanda akhir, batas paralel, jeda kunjungan dan pembatalan | Ukur per jenis pekerjaan dan profil. Tidak ada angka tetap atau asumsi semua tugas memakai subagent. |
| Callback per tugas atau kelompok, mekanisme callback dan kesinambungan sesi Hermes | Pemberitahuan otomatis tetap target. Uji per tugas dahulu; jangan menunda pertanyaan demi kelompok. Pilihan pengelompokan dan penerimaan sesi pengganti masih terbuka. |
| Retensi, penghapusan dan penanganan hasil melampaui batas kanal | Pertahankan hasil dan laporkan kendala. Perlu keputusan pemilik sebelum penghapusan, publikasi atau perubahan cara penyampaian. |
| Ide Blueprint §9 | Reply lintas konteks untuk berpindah tujuan, perintah kirim ulang hasil di Telegram dan menu pemeriksaan khusus **belum disepakati**. Berbeda dari menjaga hubungan balasan, pengambilan hasil MCP dan pemulihan internal yang wajib. |

**Batas kemampuan media:** instruksi bebas mencakup permintaan pembuatan dan revisi konten. Contoh yang punya bukti di browser adalah teks → gambar dan tindak lanjut gambar → video. Video langsung dari teks, edit/extend video, mode khusus serta batas jumlah referensi dari aplikasi lain tidak otomatis dijanjikan. Apa pun hasil yang benar-benar diberikan Muse harus ditangani menurut T05.

**Kapan MVP layak diterima?** Bukan saat satu bot berhasil menjawab. Kedua jalur harus terbukti, termasuk pekerjaan bersamaan, hasil tidak berurutan, isolasi, media, pilihan dan pemulihan. Skenario, batas izin, dan syarat bukti ada di [rencana implementasi](MVP_IMPLEMENTATION_PLAN.md). Integrasi yang belum bisa diuji tetap berstatus belum terbukti.