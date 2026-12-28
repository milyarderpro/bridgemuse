# BridgeMuse · PRD MVP

**Versi 1.0 · 28 Desember 2026**

Acuan keputusan: [Blueprint R21, dengan penamaan R22](BLUEPRINT.md) · Eksekusi: [Implementation Plan](MVP_IMPLEMENTATION_PLAN.md) · [Bukti riset](../research/README.md)

## Hasil yang dituju

Pemilik bisa memakai Muse dari Telegram tanpa membuka website untuk aktivitas harian. Agen Hermes bisa menitipkan tugas ke Muse dan menerima kembali hasilnya tanpa terus menunggu. Mereka berbagi kapasitas akun, **bukan riwayat percakapan**.

**Target pertama yang bisa dipakai (M3):** satu akun M1, satu bot pribadi, General dan dua topik terpisah. Saat pemilik meminta file di topik A lalu menjawab pilihan di B, hasil A kembali ke A dan pilihan B hanya berlaku di B. Pindah topik tidak memerlukan pemilihan akun, membuka browser, atau mengetik ulang instruksi.

**Batas kesiapan:** kelayakan browser telah dieksplorasi. Semua kriteria aplikasi di bawah adalah target penerimaan, bukan klaim fitur sudah berjalan. MVP lengkap juga mencakup MCP, multiakun dan pemulihan.

## Siapa melakukan apa

| Pihak | Tanggung jawab dan batas |
|---|---|
| Pemilik | Menyiapkan satu profil 1Browser dengan sesi Muse aktif per akun. Menyediakan bot untuk akun yang akan diakses lewat Telegram saat integrasi. Menangani login dan verifikasi secara manual. |
| BridgeMuse | Memastikan peminta, akun, chat dan tujuan balasan benar sebelum bertindak. Meneruskan konten tanpa menafsirkannya. Tidak meminta atau menyimpan sandi Muse. |
| Agen Hermes | Mengirim tugas dan revisi, menjawab pertanyaan, mengambil hasil miliknya. Tidak berhak membaca chat pribadi atau chat agen lain. |
| Muse | Menjalankan pekerjaan dan menghasilkan isi percakapan. Teks dari Muse adalah data, bukan perintah berwenang untuk menjalankan alat Hermes. |

## Kebutuhan dan kriteria penerimaan

Setiap kode di bawah dipakai di rencana dan pengujian. Contoh A/B menyatakan **tujuan yang berbeda**, bukan batas jumlah topik.

### P — Akun dan kepemilikan

| ID | Perilaku wajib | Lulus bila |
|---|---|---|
| P01 | Satu bot tetap untuk satu akun dan satu profil. Hanya pemilik terverifikasi di chat privat. Tidak ada pemilih akun di bot. | Konfigurasi yang ambigu ditolak. Pesan orang lain, grup, bot tidak dikenal atau profil tidak siap tidak dikirim ke Muse maupun dialihkan ke akun lain. |
| P02 | Main chat khusus pemilik. Asal side chat disimpan sejak dibuat. `/chats` hanya memuat chat pribadi yang kepemilikannya terbukti. | Chat agen atau asal tidak jelas, termasuk chat web lama dengan judul identik, tidak menampilkan judul, isi, lampiran atau tombol di Telegram. Agen lain tidak bisa mengambil tugas lewat tebakan ID. |
| P03 | Satu jendela kerja dan satu tab Muse per profil aktif, dipakai bergantian untuk semua chat. | Pindah chat dan pemulihan tidak menambah tab kerja; jika profil sedang dipakai proses lain, Bridge tidak mengambil alih atau menghapus lock. |

### T — Telegram sebagai antarmuka Muse

| ID | Perilaku wajib | Lulus bila |
|---|---|---|
| T01 | General ↔ main chat. Topik baru pemilik atau `/new` ↔ satu side chat baru. `/main` mengarahkan ke General. | Pembuatan topik, pesan pertama dan notifikasi berulang tidak membuat dua chat. Bila ID final baru muncul setelah pesan pertama, tujuan sementara tidak dipakai untuk chat lain. |
| T02 | `/chats` membuka topik lama atau menautkan topik ke side chat pribadi yang sudah ada. Perintah navigasi tetap lokal. | Memilih chat yang sama dua kali tidak menggandakan topik atau chat. Nama otomatis Muse hanya menggantikan judul sementara buatan Bridge bila tersedia. Nama pilihan pemilik tidak ditimpa. |
| T03 | Cerminkan bahasa, isi, urutan, caption, jenis lampiran, balasan dan progres yang benar-benar dikirim di chat. | Pembaruan satu pesan memperbarui pesan yang sama, bukan spam. Pesan terpisah tetap terpisah. Tidak ada ringkasan, tombol buatan, echo pesan pemilik atau salinan panel Activity. Jika teks melebihi batas kanal, potongan tetap urut dan isi akhir utuh. |
| T04 | Pilihan asli Muse muncul dalam urutan yang sama. Pilihan pemilik mengaktifkan kontrol asli pada pesan yang terkait. | Menekan pilihan setelah berpindah topik tetap menuju chat asal. Klik ulang, kedaluwarsa, salah pemilik atau kontrol ambigu tidak memicu aksi. Tidak mengetik label sebagai pengganti klik atau menyetujui tindakan sensitif otomatis. |
| T05 | Terima dan kirim teks, foto, video yang bisa diputar, dokumen dan gabungan lampiran yang didukung. | Berkas diambil dari hasil asli, bukan thumbnail. Input menunggu semua unggahan siap. Caption dan urutan media benar. Jika kanal menolak format/ukuran, tandai kendala pengiriman secara terpisah; jangan membuang file, membuat tautan publik atau melakukan generasi ulang. |

### H — Delegasi Hermes

| ID | Perilaku wajib | Lulus bila |
|---|---|---|
| H01 | Tugas baru diterima secara asinkron. Agen mendapat ID tugas, dapat mengecek status, mengambil hasil, menjawab pertanyaan atau merevisi pada chat asal. | Agen dapat mengakhiri giliran tanpa polling. Hanya peminta berwenang yang dapat melanjutkan dan membuka file hasil. ID tugas bukan bukti hak akses. |
| H02 | Bridge memberi tahu agen asal tentang pertanyaan, hasil atau kegagalan. | Notifikasi memuat referensi tugas yang tepat. Saat callback gagal, hasil tetap tersedia lewat ID. Terima notifikasi dan melanjutkan sesi lama dinilai terpisah; jangan klaim sesi berlanjut hanya karena webhook diterima. |
| H03 | Satu agen dapat memakai beberapa profil dan beberapa agen dapat berbagi profil melalui chat berbeda. | Pilihan manual dan revisi tetap di akun asal. Tugas otomatis memilih profil siap berdasarkan beban dan antrean; saat semua sibuk tugas menunggu. Hasil terbalik urutannya tetap menuju peminta masing-masing. |

### R — Keandalan dan pemulihan

| ID | Perilaku wajib | Lulus bila |
|---|---|---|
| R01 | Dahulukan interaksi pemilik saat aman, jaga urutan per chat dan kunjungi kembali pekerjaan aktif. | Tidak memotong unggahan atau aksi berjalan. Pekerjaan latar tetap mendapat giliran. Hasil chat yang tidak terbuka diambil saat dikunjungi kembali; tidak menjanjikan notifikasi instan. |
| R02 | Bedakan progres, pertanyaan, hasil, kesiapan lampiran dan pengiriman. | Hilangnya Stop atau adanya jawaban sementara tidak otomatis menyelesaikan tugas. Pertanyaan kembali ke peminta; file yang masih diproses tidak dilaporkan siap. |
| R03 | Setelah gangguan, pulihkan sesi dan cocokkan pesan sebelum mengulangi tindakan. | Restart tidak mengulangi prompt yang sudah diterima. Bila penerimaan belum pasti, tahan dan periksa. Unduh ulang dari sumber yang sama atau kirim ulang salinan tersimpan hanya jika kegagalan terkonfirmasi. |
| R04 | Batasi dampak gangguan pada profil terkait; pertahankan privasi. | Login kedaluwarsa diberitahukan sebagai kendala layanan, bukan ucapan Muse. Profil lain tetap bekerja. Kontrol yang berubah atau tujuan tidak pasti menghentikan aksi terkait. Log tidak mengandung rahasia atau isi chat pribadi. Tidak ada penghapusan otomatis tanpa keputusan pemilik. |

## Batas MVP dan keputusan tersisa

Tidak termasuk pengelolaan akun/proxy/fingerprint, login otomatis, dashboard, ekstensi, bot admin, pemantauan kuota khusus, sinkronisasi seluruh riwayat web, atau penayangan chat agen di Telegram. Muse4AI dan Virtual-Desktop tetap proyek terpisah.

Jika kepemilikan chat lama belum terbukti, sembunyikan. Jika status kirim tidak jelas, jangan ulangi secara buta. Jika callback tidak mampu melanjutkan sesi asli, laporkan batasnya dan gunakan pengambilan hasil berdasarkan ID. Batas beban, jeda monitoring, kompatibilitas media serta perilaku setelah crash diukur saat integrasi. Masa simpan dan perubahan akses memerlukan keputusan tersendiri sebelum diterapkan.
