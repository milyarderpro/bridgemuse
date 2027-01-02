> **ARSIP — referensi historis saja.** Instruksi, izin dan status di dokumen ini tidak berlaku untuk pekerjaan baru.

# Spec Delta

## Purpose

Owner bisa mengobrol dengan Muse lewat General bot Telegram privat, mempertahankan konteks percakapan dan melanjutkannya setelah gangguan.

## ADDED Requirements

### Requirement: Akses privat dan rute tetap
BridgeMuse MUST membatasi percakapan ke Owner, bot yang dikonfigurasi, General privat dan main chat Muse profil `01`.

#### Scenario: Pesan pertama
- **WHEN** Owner mengirim teks baru dari General dan sesi serta chat siap
- **THEN** main chat profil `01` menerima teks satu kali dan balasan baru yang sesuai muncul di General yang sama, bukan riwayat sebelumnya

#### Scenario: Sumber tidak sah
- **WHEN** bot, pengirim, jenis chat, topik atau pemetaan tidak sesuai
- **THEN** BridgeMuse menolak sebelum membuka atau membaca Muse atas permintaan itu dan tidak membocorkan percakapan

#### Scenario: Bukan instruksi baru
- **WHEN** masuk perintah lokal, suntingan pesan Telegram atau pesan dari bot sendiri
- **THEN** tidak ada prompt baru ke Muse

### Requirement: Perlindungan sesi
BridgeMuse MUST memeriksa profil, login Muse, tujuan, editor dan draf sebelum mengirim, serta menjaga satu jendela kerja dan satu tab Muse tanpa mengambil alih sesi lain.

#### Scenario: Kondisi tidak aman
- **WHEN** profil atau main chat meragukan, login tidak pasti, kontrol ambigu, editor belum siap, ada draf asing atau profil sedang dipakai pihak lain
- **THEN** aksi ditahan tanpa menebak kontrol, mengubah draf, menghapus lock atau membuka sesi pengganti

#### Scenario: Sesi kedaluwarsa tanpa navigasi
- **WHEN** Muse terkonfirmasi logout pada halaman yang masih terbuka
- **THEN** otomasi profil dijeda dan Owner diberi tahu untuk login manual tanpa diminta mengirim kredensial
- **AND** setelah login, pekerjaan asal hanya dilanjutkan setelah hak, sesi, chat dan status aksi diperiksa kembali tanpa replay buta

### Requirement: Percakapan berkesinambungan
BridgeMuse MUST mempertahankan konteks main chat, bahasa, isi, baris, urutan dan hubungan balasan yang dapat dipetakan di kedua arah.

#### Scenario: Pertanyaan lanjutan
- **WHEN** Owner meminta daftar lalu bertanya tentang item kedua saat chat siap
- **THEN** pertanyaan masuk ke percakapan yang sama tanpa tab tambahan atau penulisan ulang dan balasan kembali sesuai konteks

#### Scenario: Balasan eksplisit
- **WHEN** pesan merujuk pesan lain
- **THEN** pasangan yang dikenali tetap terkait pada rute yang sama dan pasangan yang tidak dikenali tidak dibuat-buat atau dikutip lintas chat

### Requirement: Kesiapan chat terpisah dari selesainya tugas
BridgeMuse MUST membatasi satu pengiriman prompt pada satu waktu, tanpa mengantrekan pesan Owner atau memblokir chat siap hanya karena ada pekerjaan latar.

#### Scenario: Chat terkunci sebelum pengiriman
- **WHEN** Muse belum menerima instruksi baru atau slot pengiriman masih dipakai dan pesan baru belum dicoba
- **THEN** Owner menerima “Muse masih sibuk. Pesan ini belum dikirim. Silakan kirim lagi nanti.”
- **AND** pesan tidak terkirim otomatis saat chat siap, termasuk sesudah restart; kiriman ulang baru oleh Owner saat siap diproses satu kali

#### Scenario: Hasil terdahulu tiba belakangan
- **WHEN** chat sudah menerima input selama tugas A berjalan dan jawaban B tiba sebelum hasil A
- **THEN** B diteruskan tanpa menunggu A dan hasil A tetap terkait dengan A, bukan dengan pesan terakhir

#### Scenario: Gangguan sesudah jawaban terkonfirmasi
- **WHEN** pembacaan chat terganggu sesaat setelah prompt dan balasan terkonfirmasi serta slot dilepas
- **THEN** bukti tetap berlaku, tidak ada replay atau peringatan status aksi palsu, dan pesan berikutnya dapat diproses setelah kesiapan serta tujuan terverifikasi tanpa intervensi manual
- **AND** hasil terlambat tetap dipetakan ke giliran asal; aksi yang benar-benar belum terkonfirmasi tidak diulang

#### Scenario: Bukti belum cukup
- **WHEN** hanya terlihat editor, hilangnya tombol Stop, pemberitahuan delegasi atau teks yang berhenti berubah
- **THEN** BridgeMuse tidak menyimpulkan dari sinyal tunggal itu bahwa chat siap atau pekerjaan selesai

### Requirement: Pencerminan pesan utuh
BridgeMuse MUST meneruskan setiap pesan teks baru Muse menurut urutan kemunculan dan memperbarui padanannya saat isi berubah.

#### Scenario: Progres lalu jawaban
- **WHEN** Muse mengirim satu pesan progres dan satu jawaban, sementara halaman juga menampilkan aktivitas dan menu
- **THEN** Owner menerima dua pesan terpisah tanpa gema input, sidebar, menu, ringkasan buatan atau notifikasi selesai tambahan

#### Scenario: Koreksi teks panjang
- **WHEN** satu pesan melebihi batas Telegram lalu Muse mengoreksi bagian tengah atau memperpendek teks
- **THEN** bagian pesan di Telegram tetap utuh dan berurutan, dengan bagian yang berubah diperbarui tanpa menyisakan versi lama atau duplikat

### Requirement: Indikator dan pemberitahuan layanan
BridgeMuse MUST menampilkan indikator mengetik sementara hanya selama menunggu balasan teks aktif di General asal dan membedakan kendala layanan dari ucapan Muse.

#### Scenario: Status berubah
- **WHEN** balasan teks sedang disiapkan
- **THEN** indikator mengetik diperbarui tanpa menambah pesan teks dan pembaruan berhenti saat chat siap, menunggu Owner, gagal atau hanya tugas latar tersisa

#### Scenario: Gangguan indikator atau kegagalan Muse
- **WHEN** indikator gagal diperbarui
- **THEN** penerimaan pesan tidak berubah dan prompt tidak diulang
- **AND** kegagalan Muse yang terkonfirmasi dilaporkan sebagai kendala, bukan balasan sukses

### Requirement: Satu efek per aksi logis
BridgeMuse MUST membedakan pengiriman ulang update dari instruksi baru dan memeriksa aksi asal jika konfirmasi pengiriman hilang.

#### Scenario: Duplikasi dan pengulangan disengaja
- **WHEN** update yang sama masuk bersamaan atau dikirim ulang setelah restart
- **THEN** paling banyak satu prompt dan satu pengiriman per bagian hasil yang sama terjadi
- **AND** dua instruksi berteks identik dengan ID berbeda yang masing-masing diterima saat siap tetap diproses berurutan sebagai dua giliran

#### Scenario: Pengiriman tidak pasti
- **WHEN** konfirmasi dari Muse atau Telegram hilang sesudah aksi dicoba
- **THEN** BridgeMuse memeriksa bukti aksi asal dan bila belum pasti menahan aksi untuk pemeriksaan, tanpa klaim sukses, pengulangan otomatis atau instruksi mengirim ulang

### Requirement: Pemulihan tanpa pengulangan pekerjaan
BridgeMuse MUST memulihkan rute, pekerjaan, pertanyaan yang masih aktif dan pengiriman tertunda tanpa mengulangi pekerjaan Muse atau merusak sesi pengguna.

#### Scenario: Restart dan riwayat
- **WHEN** aplikasi dimulai ulang dengan jawaban lama sudah diterima dan satu giliran belum selesai
- **THEN** BridgeMuse memeriksa kembali tujuan dan giliran, tidak mengirim ulang riwayat dan memungkinkan Owner melanjutkan percakapan yang sama

#### Scenario: Pengiriman Telegram gagal pasti
- **WHEN** hasil sudah tersimpan dan Telegram dipastikan tidak menerima bagian tertentu
- **THEN** hanya bagian yang gagal yang dapat dicoba kembali secara terbatas dari hasil tersimpan tanpa memanggil ulang Muse

#### Scenario: Pengiriman tertahan dan instruksi berikutnya
- **WHEN** jawaban lama belum terkonfirmasi tetapi penerimaan prompt lama, giliran, tujuan, urutan dan kesiapan chat terbukti serta tidak ada efek yang dapat bertabrakan
- **THEN** Owner dapat melanjutkan tanpa mengulang prompt atau jawaban lama, dan status aksi lama tetap belum pasti sampai ada bukti
- **AND** bila pemisahan tidak aman, BridgeMuse menahan aksi terkait dan menjelaskan kendala tanpa mengklaim sukses

#### Scenario: Gangguan browser atau jaringan
- **WHEN** koneksi kontrol putus, jaringan terganggu atau halaman sementara kosong
- **THEN** BridgeMuse tidak langsung membuka browser atau tab kedua, hanya memulihkan sumber daya kelolaan yang terbukti hilang dan melaporkan kendala setelah batas pemulihan tercapai
- **AND** log tidak memuat token, kredensial, URL sesi atau isi chat privat
