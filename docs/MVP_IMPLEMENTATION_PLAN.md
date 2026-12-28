# BridgeMuse — Rencana implementasi MVP

**Draf 2.1 untuk review pemilik · 28 Desember 2026**

[PRD 2.1](PRD.md) · [Blueprint R23](BLUEPRINT.md) · [Konteks](CONTEXT.md) · [Riset](../research/README.md) · [Aturan proyek](../AGENTS.md)

> **Berhenti di review dokumen.** Rencana ini tidak membuka tahap development. Persetujuan dokumen, workflow atau pilihan teknologi bukan instruksi memulai coding. Jangan meneruskan task, mendelegasikan ke OpenCode, mengubah Git, melakukan rollback, mengakses akun, atau menjalankan integrasi hanya karena dokumen ini tersedia. Tunggu instruksi eksplisit pemilik untuk tahap berikutnya.

## 1. Hasil audit dan urutan kerja

Blueprint memegang keputusan produk. PRD menjelaskan perilaku dan pengecualian. Di sini setiap paket kerja menentukan ketergantungan dan bukti yang perlu dihasilkan. Nama komponen, format data dan operasi di bagian teknis adalah **usulan implementasi**, bukan perluasan produk. M1–M6 adalah milestone; `M1` dalam konteks uji browser adalah nama profil, bukan milestone.

| Risiko pada rencana lama | Koreksi dan akibatnya |
|---|---|
| Satu akun dianggap satu pekerjaan, atau tiap tugas butuh tab | Pondasi menampung banyak profil dan banyak tugas sejak awal. M2 mengatur operasi aman per tab; M5 mengatur pembagian beban lintas akun. Tidak perlu menunggu M5 untuk pindah A → B. |
| “Mirror” bisa lulus hanya dengan sebuah balasan | M3 membandingkan transkrip per pesan, tipe media, pilihan dan rute. R21 menggantikan akses chat agen di R20. |
| Satu kolom status mencampur hasil, file dan pengiriman | M1 menyimpan bukti terpisah; M2 menangani pesan berkembang dan file terlambat. Kegagalan kanal tidak memicu tugas Muse baru. |
| Unduhan browser dianggap bukti pengiriman | M2 membuktikan sumber; M3 mengecek Telegram; M4 mengecek agen dapat membuka file. |
| Callback HTTP disamakan dengan agen melanjutkan konteks | M4 menilai penerimaan event, identitas penerima, kemampuan menilai hasil dan kesinambungan sesi secara terpisah. |
| Pemulihan dan isolasi ditunda sampai akhir | Setiap tahap menguji titik putus yang relevan. M6 menguji gabungan, bukan pertama kali memikirkan restart. |

**Target pengalaman pertama:** M3, satu bot proyek, General dan dua topik pada profil uji. Ini belum memenuhi MVP lengkap. M4 dan M5 sama-sama wajib. M6 menilai kesiapan, bukan izin deployment.

| Urutan yang diusulkan | Ketergantungan minimum | Hasil yang dapat diperiksa |
|---|---|---|
| M1 — identitas, penyimpanan dan sesi | Izin development; akses profil tersendiri untuk validasi nyata | Setelah restart, sesi dan rute tidak hilang atau bertabrakan. |
| M2 — mesin percakapan Muse | Fondasi M1 | Dua chat bergantian di satu tab dengan pertanyaan dan berkas. |
| M3 — Telegram pribadi | Mesin M2; bot pertama hanya untuk integrasi nyata | Pemilik bisa chat, memilih dan menerima hasil di topik asal. |
| M4 — Hermes MCP | Mesin M2 dan identitas agen tepercaya | Agen dapat berhenti menunggu, menerima kabar, menilai dan merevisi. Tidak bergantung pada bot Telegram. |
| M5 — kapasitas bersama | M2 untuk penjadwalan, M3 dan M4 untuk pembuktian gabungan | Pemilik dan beberapa agen bekerja lintas akun tanpa salah tujuan. |
| M6 — operasi dan penerimaan | Bukti M1–M5 | Daftar lulus, batas, kegagalan yang tersisa dan cara pemulihan dapat ditinjau. |

Jika izin integrasi belum tersedia, tandai uji itu **tertunda**. Jangan memaksa bot tambahan atau menyatakan lulus berdasarkan simulasi. Urutan tidak memberi izin melewati keputusan pemilik.

### Hybrid Parallel Development — disepakati untuk tahap development nanti

Jadwalkan menurut dependensi, bukan nomor milestone semata. Batas dua sesi OpenCode, isolasi worktree dan aturan penghentian mengikuti [AGENTS.md §11](../AGENTS.md). Paralelisme tidak mengubah kriteria keluar milestone atau izin uji live.

| Setelah prasyarat stabil | Pekerjaan yang boleh berjalan bersamaan | Titik temu yang wajib diperiksa Devo |
|---|---|---|
| M1-T01 | M1-T02 (data) dan bagian mandiri M1-T03 (sesi browser) | Pemulihan memakai data persisten menunggu keduanya. Sebelum M2, pastikan sesi kembali ke rute yang tepat. |
| M2-T01 dan M1-T02 | M2-T02 (pembacaan pesan) dan bagian lokal M3-T01 (rute topik) jika kontrak rute sudah tetap | M3-T02 tetap menunggu M3-T01, M2-T02 dan M2-T03. Jangan menyalin logika identitas ke masing-masing kanal. |
| M2 lengkap dan M3-T01 | M3-T02 (mirror Telegram) dan M4-T01 (operasi MCP) pada modul yang terpisah | Hasil tertunda harus kembali ke topik atau agen asal. M5-T02 tetap menunggu M3, M4 dan M5-T01. |

**Review independen berbasis risiko — disepakati.** OpenCode menguji dan menyertakan bukti ringkas. Sesuai [AGENTS.md §9 dan §11](../AGENTS.md), Devo menangani perubahan ringan sendiri; satu subagent reviewer membantu bila perlu untuk risiko sedang dan wajib untuk risiko tinggi/kritis. Reviewer hanya menganalisis perubahan teknis. Devo memutuskan penerimaan setelah memeriksa PRD, bukti tes dan dampak integrasi.

**Tidak ada tes ulang rutin.** Bila hasil lulus masih sesuai dengan perubahan akhir, cukup review bukti. Uji hanya bagian yang gagal setelah diperbaiki, berubah secara relevan, atau belum teruji. Contoh: jika tes database dan browser sudah lulus, periksa pemulihan rute setelah keduanya terhubung, bukan mengulang kedua suite. Konflik, risiko akses silang, duplikasi aksi atau kekurangan bukti wajib menahan integrasi bagian terkait.

## 2. Rancangan teknis minimum

**Tetap:** aplikasi mandiri, satu layanan modular di VPS, browser proses terpisah, satu adaptor Muse. SDK resmi 1Browser dengan revisi terkunci + Puppeteer Core yang kompatibel, bukan MCP DevTools sebagai runtime. Tidak ada extension, fork Muse4AI atau pengubahan Virtual-Desktop.

**Kandidat sesuai Blueprint §7:** TypeScript, Node.js 24 LTS, `node:test`, SQLite, penjadwal dalam proses, disk privat, grammY dengan long polling, SDK MCP TypeScript via Streamable HTTP lokal, systemd dan journal. Cocokkan versi sebelum dikunci. Tidak perlu Redis, Docker, database server, frontend atau satu daemon per akun. Alat verifikasi media riset bukan otomatis dependensi produksi.

### Peta tanggung jawab untuk developer baru

| Lokasi yang diusulkan | Alur yang harus bisa ditelusuri | Tidak dilakukan di sini |
|---|---|---|
| `src/telegram/`, `src/mcp/` | Terima input → verifikasi peminta → normalisasi → panggil layanan bersama → kembalikan ke tujuan asal | Memilih tombol DOM atau menebak profil dari isi pesan |
| `src/config/`, `src/conversations/` | Pemetaan akun, hak akses, percakapan sementara/permanen dan pasangan pesan | Mengirim prompt sebelum rute tepercaya |
| `src/tasks/`, `src/scheduler/` | Catat tugas → pilih operasi aman → pantau → simpan hasil → catat pengiriman | Menahan seluruh akun hingga Muse selesai atau memilih akun ulang untuk revisi |
| `src/browser/`, `src/muse/` | Browser mengelola proses/profil/tab. Adaptor Muse menangani navigasi, kirim, baca, pilihan, media dan sinyal pekerjaan. | Menyebarkan objek Puppeteer atau selector ke Telegram, MCP dan database |
| `src/database/`, `src/media/` | Transaksi dan pemulihan; file privat beserta metadata dan izin baca | Menyimpan biner di DB, memakai nama file sebagai identitas atau mengekspos jalur bebas |
| `tests/`, `storage/` | Tes mengikuti modul. Data runtime dan file kerja di luar Git. | Mengimpor spike sebagai modul, mencari tes ke seluruh SDK riset atau mencampur proyek lain |

Buat folder hanya ketika diperlukan. Contoh penelusuran: **pilihan Telegram → cek pemilik dan pasangan pesan → antrekan aksi pada profil → verifikasi kontrol Muse → simpan konsumsi pilihan → perbarui tombol dan balasan asal**. Setiap langkah punya nama jelas dan tes yang dapat ditemukan tanpa penjelasan lisan.

### Catatan yang harus bertahan saat proses putus

| Data logis, bukan kewajiban satu tabel per baris | Identitas dan aturan konsistensi |
|---|---|
| Akun dan akses | `botId`, `museAccountId`, `profileId` unik sesuai pemetaan. Principal agen dan izin profil dari konfigurasi/transport tepercaya; jangan percaya klaim dari payload. |
| Percakapan dan asal | ID internal stabil, jenis pemilik, profil, main eksplisit, ikatan sementara menunggu kiriman/konfirmasi atau `museThreadId` permanen. General tidak disimpulkan dari pemetaan yang hilang. Simpan niat membuat atau menautkan sebelum aksi luar. |
| Rute | Telegram: bot + chat privat + `telegramTopicId` atau main. Hermes: `agentId` + `sessionId` asal + `notificationTarget` tepercaya per `taskId`. Ikat `profileId` dan `conversationId` setelah diketahui; jangan membaca sesi terbaru untuk menentukan penerima. Satu topik tidak dipakai untuk dua thread. |
| Tugas | `taskId`, kunci permintaan per peminta, instruksi, referensi input, mode, tujuan terikat, urutan chat, status, titik lanjut dan alasan kendala. Satu revisi baru berbeda dari pengiriman ulang permintaan lama. |
| Giliran dan pesan | Profil + percakapan + ID pesan native, peran, giliran, urutan, versi isi dan padanan pesan kanal termasuk pecahan. Tombol mengikat pertanyaan, opsi, pengirim dan status konsumsi; lampiran punya status sendiri. |
| File | `fileId` privat, pemilik, tugas dan pesan bila sudah ada, posisi, nama tampilan, tipe terverifikasi, ukuran, referensi penyimpanan, status dan penanda masih diperlukan. Nama yang sama tidak berbagi lokasi. |
| Aksi dan pengiriman | Rekam kunci aksi unik, pemegang klaim, niat, tujuan, versi/komponen hasil, percobaan dan konfirmasi per aksi. Simpan event notifikasi dengan ID unik. Pengulangan input membaca catatan sebelumnya, bukan mengulang efek. |

**Urutan aman:** validasi → tulis niat secara persisten → lakukan aksi luar → cocokkan bukti → simpan hasil dan kewajiban kirim → kirim → catat penerimaan. Jangan menahan transaksi database selama browser atau kanal menunggu. Bedakan update yang dikirim ulang dari dua instruksi sengaja identik; pembandingnya ID permintaan, bukan teks.

### Siklus yang tidak boleh dicampur

| Sumbu | Rancangan dan kondisi pindah |
|---|---|
| Pekerjaan | `QUEUED` → `RUNNING` setelah penerimaan Muse terbukti. Delegasi/progres tetap berjalan. `WAITING_INPUT` → berjalan setelah jawaban yang sah diterima. `NEEDS_LOGIN` menyimpan titik lanjut sebelumnya. `COMPLETED` setelah jawaban akhir dan seluruh hasil terkait tersimpan. `FAILED` atau `CANCELLED` hanya dengan bukti. |
| Aksi belum pasti | Bila konfirmasi hilang, tandai perlu pencocokan dan tahan aksi terkait. Jangan kembalikan otomatis ke antrean kirim. Sesudah restart baca ulang riwayat dan kontrol. Jika bukti tetap ambigu, laporkan hambatan tanpa mencoba ulang. |
| Lampiran | Input menunggu siap; hasil terdeteksi → diunduh → divalidasi → disimpan. Catat parsial/gagal per file. Hasil sudah terunduh belum tentu dapat dibuka atau sudah terkirim. |
| Pengiriman | Per tujuan, pesan, bagian dan versi: menunggu, berhasil, gagal pasti, atau belum pasti. Hanya gagal pasti yang boleh dicoba ulang otomatis dari hasil tersimpan. Pesan progres nyata dapat diteruskan sebelum tugas selesai. |
| Notifikasi | Event perlu masukan, hasil siap atau gagal mempunyai ID dan tujuan. Penerimaan oleh endpoint, agen yang benar mendapat konteks dan kelanjutan sesi asal adalah tiga bukti berbeda. |

## 3. Paket kerja dan kriteria keluar

ID paket lama dipertahankan supaya catatan terdahulu bisa dilacak. Butir bernomor dalam satu paket adalah subtugas yang boleh dikerjakan bersama, bukan kewajiban membuat sesi atau commit per butir. **Semua paket di bawah adalah rencana; tidak ada penerimaan v2 yang ditandai lulus.**

### M1 — Identitas, data dan browser

**M1-T01 · Tinjau fondasi dan validasi pemetaan** — prasyarat: izin development; cek kondisi yang sudah ada sebelum membuat apa pun.

1. Tinjau baseline lokal dan kecocokan Node/TypeScript/SDK. Gunakan hasil lama yang masih relevan, jangan inisialisasi Git ulang.
2. Bedakan bot, akun, profil dan pemilik; tolak ID kosong, duplikat atau konflik setelah normalisasi. Jangan memasukkan rahasia ke pesan error atau repo.
3. Pastikan pemetaan bisa memuat beberapa akun sejak awal dan pemilihan akun agen tidak terikat satu bot. Uji positif dan negatif lokal; validitas ID belum membuktikan sesi nyata.

**M1-T02 · Data persisten dan kepemilikan** — setelah M1-T01.

1. Susun migrasi minimum untuk rute, tugas, pemohon, pesan, file dan pengiriman. Simpan relasi sebelum efek luar; validasi kembali hak saat membaca atau melanjutkan.
2. Uji dua bot dengan nomor topik sama, chat pribadi dan agen berjudul sama, identitas asal kosong, event berulang, isi sama dengan ID baru, serta proses mati sebelum konfirmasi.
   - **F02:** gunakan transaksi singkat dan batasan unik SQLite untuk mengambil hak eksekusi secara atomik, bukan periksa lalu kirim. Klaim berdasarkan aksi logis: satu pembuatan per rute sementara, satu prompt per permintaan, satu keputusan per pertanyaan sekali pilih, satu pengiriman per hasil/versi/bagian/tujuan. Dua event berbeda bisa merujuk aksi sama.
   - Hanya pemenang klaim melakukan aksi luar, setelah transaksi ditutup. Penangan lain memakai catatan yang ada. Setelah crash, klaim yang ditinggalkan bukan izin otomatis untuk mencoba lagi. Cocokkan efek luar terlebih dahulu. Ini bukan jaminan tepat sekali lintas layanan.
3. Tutup dan buka ulang database uji. Rute, posisi antrean, pertanyaan dan status kirim tetap ada; akses silang dan perpindahan ke main tidak terjadi.

**M1-T03 · Siklus sesi 1Browser** — setelah M1-T01; M1-T02 dibutuhkan untuk pemulihan terpadu.

1. Rujuk [001](../research/spikes/001-session/README.md) dan [003](../research/spikes/003-windows/README.md). Bedakan data desktop Xfce `:90` di `~/.config/muse-bridge-vnc/1browser` dari direktori default. Gunakan desktop yang tersedia, jangan mengubah konfigurasi sistem. Ini bukan headless native.
2. Cek kepemilikan proses dan lock → autentikasi SDK → profil tepat → buka sekali → pastikan editor Muse siap. Gabungkan permintaan pembukaan bersamaan. Pakai kembali halaman; jangan menyalin login, menyalakan port publik atau menggunakan logout sebagai cleanup.
   - **F01:** tentukan sumber identitas akun Muse stabil yang bisa dibandingkan dengan pemetaan tepercaya tanpa menyimpan kredensial. Cek saat pembukaan dan pemulihan, sebelum membuka chat lama atau meneruskan pekerjaan. Jangan menimpa identitas acuan dengan sesi baru. Jika tidak cocok atau tidak terverifikasi, tahan profil dan beri tahu pemilik. Uji simulasi akun B pada profil A, bukan mengganti akun nyata.
3. Riset satu jendela memakai konstruktor internal SDK 0.2.0. Verifikasi kompatibilitas revisi terkunci. Catat puncak tab dan jendela terpisah, termasuk pemilih startup dan relaunch. Jangan menjalankan skrip pembersihan historis.
4. Bedakan hilangnya koneksi kontrol, tab benar-benar hilang, proses mati, dan profil dipakai pihak lain. Pulihkan hanya yang aman; jangan menutup halaman asing.

**Keluar M1:** pemetaan tahan restart dan pembukaan ulang profil yang diizinkan membuktikan akun sesuai serta editor siap tanpa login ulang ketika sesi valid. Lock asing tidak disentuh. Uji lokal saja tidak menutup uji sesi.

### M2 — Mesin percakapan satu tab

**M2-T01 · Navigasi dan giliran aman** — setelah M1-T02 dan M1-T03.

1. Pisahkan main, pembuatan baru dan pembukaan chat lama. Simpan niat, periksa profil dan thread sebelum aksi. Untuk chat baru, cocokkan pesan pemohon dan rute permanen, bukan `/thread/new`, posisi baris atau judul. Terapkan klaim F02 sebelum pembuatan dan pengiriman. Topik Telegram kosong tidak memanggil operasi ini.
2. Satu operasi tab per profil. Jaga urutan instruksi per chat; satu paket pengisian, unggah, kirim dan konfirmasi tidak boleh disela perpindahan tab. Lepaskan tab setelah aman, bukan setelah hasil akhir. Jika penerimaan belum jelas, tahan pengiriman ulang.
3. Antrekan kunjungan ulang pekerjaan aktif. Kembalikan kendali kepada pemilik saat aman dan batasi penundaan monitoring. Dasar ini diperlukan **sebelum Telegram**, bukan menunggu M5.

**M2-T02 · Membaca giliran, delegasi dan pilihan** — setelah M2-T01.

1. Baca area pesan percakapan yang sudah diverifikasi. Kenali ID pesan, peran, ID giliran dan urutan; bedakan perubahan satu ID dari beberapa pesan. Pasang kembali pengamatan saat pindah, cocokkan ulang hasil sesudah render. Jangan gunakan pencarian teks global.
2. Pantau pekerjaan depan dan tanda pekerjaan terdelegasi secara terpisah. Simulasikan progres → `Stop` hilang → `Stop task` masih aktif → teks kembali berkembang → lampiran menyusul. Sidebar hanya mempercepat pemeriksaan. Jangan mengasumsikan semua tugas memakai subagent.
3. Tangani pertanyaan teks maupun tombol. Verifikasi pemohon, giliran dan opsi asli sesudah pindah; cek disabled dan `aria-disabled`. Simpan keputusan sebelum klik, konfirmasi perubahan dan tolak replay. Jangan membuat task baru untuk jawaban klarifikasi. Untuk pertanyaan sekali pilih, klaim pertanyaan sebelum klik, bukan hanya ID callback.
4. Jika kontrol ganda, hilang atau pola berubah, hentikan operasi terkait dan catat alasan tersanitasi. Pisahkan “belum selesai”, “menunggu jawaban”, “hasil belum lengkap” dan “tidak dapat dipastikan”.

**M2-T03 · Siklus file dan hasil asli** — setelah M2-T02.

1. Siapkan ruang privat per tugas. Validasi akses dan hitung seluruh input siap sebelum satu pengiriman. Uji CSV dan pasangan PNG + MP4. Bedakan bukti unggahan dengan bukti Muse membaca isinya.
2. Ambil kartu hasil dari giliran yang benar. Jalur riset CSV: More actions → Download; gambar/video: buka hasil penuh → More options → Save. Ini petunjuk adaptor, bukan koordinat atau label permanen. Jangan ambil video pertama atau preview.
3. Tunggu unduhan lengkap, periksa tipe aktual, ukuran, keterbacaan, dimensi gambar dan durasi/decode video. Kaitkan tiap hasil dengan posisinya. Pisahkan file parsial, belum terkirim, terkirim dan masih dipakai. Lindungi dari benturan nama dan jangan menghapus otomatis.
4. Gunakan [CSV 002](../research/spikes/002-sidechat/README.md), [media 004](../research/spikes/004-media/README.md) dan [pemulihan 005](../research/spikes/005-mirror/README.md). Contoh pembanding lokal: WebP 1792×1344 bukan preview 498×374, MP4 960×720 berdurasi 5 detik. Bukan persyaratan semua media. Jangan generate ulang untuk tes transport.

**Keluar M2:** A meminta file, B menunggu pilihan, kembali A → B. Satu tab, hasil A terbaca di A, pilihan B hanya sekali, instruksi berikut tidak mendahului klarifikasi, restart tidak menggandakan prompt. Bedakan hasil ditemukan saat kembali dari klaim deteksi seketika. [Batas observasi 006](../research/spikes/006-final/README.md).

### M3 — Telegram pribadi

**M3-T01 · Rute dan navigasi** — setelah M2-T01 dan M1-T02.

1. Validasi pemilik, jenis chat dan bot sebelum lookup. Saat integrasi diizinkan periksa kemampuan Topics privat dan izin pengguna membuat topik. Amati representasi General sebenarnya; jangan menganggap semua ID kosong atau tak dikenal sebagai main.
2. Bedakan topik buatan pemilik, topik dari `/new` dan topik penautan `/chats`. Satukan respons API, event pembuatan dan pesan pertama meski datang terbalik. Pulihkan niat pembuatan yang terputus tanpa membuat pasangan kedua.
   - **F03:** topik manual atau `/new` → status menunggu kiriman pertama, tanpa membuka Muse. Setelah konten pertama lengkap dan rute terkonfirmasi, ambil klaim pembuatan, buat side chat dan kirim sekali. Sambil menunggu ID tetap, antrekan kiriman berikutnya. Restart melanjutkan catatan sementara; `/chats` langsung mengikat thread lama, tidak melalui jalur ini.
3. Saring `/chats` sebelum menampilkan judul; validasi ulang setelah dipilih. Buka topik lama atau tautkan chat pribadi lama tanpa membuat side chat. `/main` hanya navigasi. Uji gagal pindah dan judul sementara, manual, berubah, tidak pasti atau tidak tersedia.

**M3-T02 · Mirror dua arah** — setelah M3-T01, M2-T02 dan M2-T03.

1. Kumpulkan album, caption, relasi balasan dan input berurutan. Periksa batas aktual [Bot API](https://core.telegram.org/bots/api#sending-files) untuk arah masuk dan keluar. Jangan mengirim sebagian input atau mengganti media menjadi tautan.
2. Petakan ID pesan Muse ke satu atau beberapa ID Telegram. Gabungkan pembaruan cepat pada pesan yang sama, kirim versi akhir termasuk koreksi di tengah dan teks panjang. Pertahankan pesan progres nyata; jangan menyalin prompt, sidebar atau status internal.
3. Ikat callback ke bot, pemilik, chat, topik, pesan, giliran dan opsi aktif. Setelah tindakan terkonfirmasi, nonaktifkan tombol terkait. Periksa ulang sebelum mencoba lagi. Pisahkan navigasi bot dan kendala operasional dari transkrip asli.
   - **F04:** saat menunggu jawaban, baca ulang kontrol chat asal. Teks baru setelah pertanyaan diteruskan apa adanya bila editor menerima; jangan menafsirkan niat. Jika hanya tombol aktif, jangan mengetik atau memilih sebagai pengganti. Tahan instruksi yang sudah antre sebelum pertanyaan. Jangan kirim ulang otomatis teks yang ditolak.
4. Uji foto, video yang bisa diputar, dokumen, urutan dan caption. Saat sebagian terkirim, lanjutkan hanya bagian gagal pasti. Bila pesan terkirim tapi konfirmasi hilang, tahan pengulangan sampai bisa dicocokkan.

**M3-T03 · Penerimaan pemilik** — setelah M3-T02, akses bot proyek pertama diizinkan dan lingkungan terisolasi tersedia.

1. General → buat topik manual A dan `/new` untuk B → pastikan belum ada side chat baru → kirim pesan di A dan lampiran pertama di B → setelah ID keduanya terkonfirmasi, `/chats` kembali A → `/main`. Tambahkan penautan chat pribadi terverifikasi tanpa topik. Bandingkan jumlah chat sebelum/sesudah, tujuan tiap pesan dan tidak adanya perintah navigasi di Muse.
2. A menunggu hasil; di B pilih opsi setelah berpindah. Ulangi update dan hidupkan ulang Bridge uji. Cocokkan kedua transkrip, isi akhir, urutan, pilihan dan media asli. Pastikan topik bisa langsung dipakai lagi tanpa `/chats`.
3. Tunjukkan hasil pengalaman ke pemilik. Catat selisih platform tanpa meminta pemilik mengulang verifikasi teknis. Dua bot nyata masuk M5; satu bot tidak membuktikan isolasi lintas bot.

**Keluar M3:** pemilik dapat memakai satu akun tanpa membuka Muse untuk aktivitas harian. Tanpa bukti dari bot nyata, status tetap tertunda; tidak boleh menggunakan bot aktif Hermes sebagai pengganti.

### M4 — Delegasi Hermes melalui MCP

**M4-T01 · Identitas dan kontrak operasi** — setelah M2, tanpa dependensi Telegram. Transport dan izin agen harus ditetapkan sebelum integrasi. Bila identitas tepercaya belum tersedia, jangan membuka akses bersama atas dasar `agentId` yang diketik pemanggil.

1. Bedakan pemohon dengan sesi tujuan. Saring profil dan chat sesuai izin sebelum memberi daftar atau membaca hasil. Tolak akses silang meski ID diketahui. File masuk harus berasal dari sumber yang berhak dipakai, bukan jalur sewenang-wenang.
   - **F05:** sebelum `submit_task`, terima file lewat mekanisme transfer yang diizinkan dan berikan `fileId` dengan pemilik tepercaya, nama, jenis, ukuran dan status. Ikat input ke `taskId` saat tugas dibuat. Hasil menyertakan kaitan tugas sejak disimpan. Periksa hak dan kesiapan setiap kali melampirkan atau membuka file, bukan hanya saat menerbitkan ID. Transport fisik belum diputuskan; tidak mengharuskan file server baru.
2. Gunakan operasi minimum berikut sebagai **rancangan kontrak**. Nama alat dan representasi file belum dikunci. Identitas pemohon, sesi dan tujuan notifikasi diturunkan dari konteks tepercaya pada seluruh operasi.

| Operasi usulan | Input penting | Balasan atau penolakan yang harus bisa diuji |
|---|---|---|
| `list_profiles`, `list_chats` | Filter profil bila relevan | Hanya profil yang boleh dipilih dan side chat milik agen itu; tanpa main, chat pribadi atau agen lain. |
| Serahkan / ambil file | Input terotorisasi untuk penyerahan; `fileId` untuk pengambilan | Kembalikan ID serta metadata saat diserahkan dan konten yang dapat dibuka saat diambil. Tolak jalur bebas, referensi asing atau belum siap. |
| `submit_task` | Kunci permintaan, instruksi, daftar `fileId` berurutan, mode Auto/Manual/Continue, profil untuk Manual atau percakapan untuk Continue | ID tugas dan status tanpa menanti hasil. Rute final bila tersedia. Pengulangan kunci dengan isi sama mengembalikan tugas semula; isi berbeda ditolak. |
| `get_task` | ID tugas | Status, titik tunggu, pertanyaan dan opsi sah atau alasan gagal. Tidak mewajibkan polling. |
| `answer_task` | ID tugas, ID pertanyaan dan jawaban teks atau opsi asli, kunci aksi | Lanjutkan tugas yang menunggu. Jangan memakai `submit_task` atau Continue sebagai jawaban; instruksi berikut pada chat yang sama tetap antre. Pertanyaan basi, jawaban ganda atau peminta lain tidak menghasilkan aksi baru. |
| `get_result` | ID tugas | Konteks yang diperlukan untuk menilai, teks berurutan dan referensi file terotorisasi beserta metadata. Belum siap berbeda dari gagal. Buktikan file bisa dibuka oleh agen yang tepat. |
| Revisi lewat `submit_task` | Continue, percakapan asal, referensi tugas sebelumnya dan instruksi baru | ID tugas baru di chat yang sama tanpa menimpa hasil lama. Jangan mengganti profil. |
| `cancel_task` jika didukung | ID tugas dan kunci aksi | Sebelum kirim, pastikan benar tidak akan dikirim. Sesudah kirim, tuntut konfirmasi Muse. Bila tidak didukung atau hasil tidak pasti, jangan mengklaim batal. |

3. Uji dua agen dan dua sesi; ulangi kunci, coba ID silang, sisipkan instruksi pengalihan dalam hasil sintetis. Periksa tidak ada kebocoran atau eksekusi perintah dari hasil Muse. Periksa input dan file hasil dari sisi agen, bukan hanya keberadaan metadata.

**M4-T02 · Callback dan konteks** — setelah M4-T01, dengan sesi uji terisolasi dan izin integrasi.

1. Catat pertanyaan, hasil atau kegagalan sebelum mengantrekan event. Usulan payload minimal: ID event, ID tugas, jenis, versi/status dan referensi yang harus diambil lewat otorisasi. Tujuan diambil dari catatan asal. Jangan mengirim file privat atau teks Muse sebagai instruksi alat.
   - **F06:** simpan pasangan agen, sesi asal dan target notifikasi saat menerima tugas. Cek tujuan sebelum tiap pengiriman, termasuk retry. Bila sesi asal hilang, jangan gunakan sesi terakhir atau mencari tujuan alternatif dari teks Muse. Tandai pengiriman tertunda dan pertahankan pengambilan terotorisasi via ID tugas.
2. [Webhook Hermes](https://hermes-agent.nousresearch.com/docs/user-guide/messaging/webhooks) bertanda tangan adalah kandidat, bukan keputusan. Periksa keaslian, waktu, ID unik dan replay di penerima. Jika pengiriman gagal, pulihkan event yang sama dengan batas percobaan; jangan kirim ulang tugas. ID tugas tetap dapat digunakan peminta sah.
3. Setelah agen mengakhiri giliran, uji `butuh masukan → jawaban → hasil → revisi` dan jalur gagal. Ukur terpisah: endpoint menerima, agen yang benar dapat menilai hasil, dan apakah sesi asal benar-benar berlanjut. Webhook baru atau salinan transkrip saja bukan bukti terakhir.

**Keluar M4:** tugas bisa dititipkan tanpa loop pemeriksaan model, pertanyaan kembali ke agen asal, file bisa dibaca dan revisi masuk chat yang sama. Uji kegagalan notifikasi dan pengambilan manual. Bila hanya sesi baru yang bekerja, tulis batasnya dan minta keputusan sebelum mengganti kontrak. Notifikasi kelompok belum disepakati.

### M5 — Multiakun dan prioritas

**M5-T01 · Penjadwalan lintas profil** — memakai mekanisme satu tab M2-T01 dan kontrak tugas M4-T01.

1. Untuk tugas baru Auto, saring profil berizin, login valid, akun Muse terverifikasi sesuai F01, siap, tidak terganggu atau dibatasi Muse. Pilih menggunakan beban aktif dan panjang antrean; saat semua penuh, antre. Jangan memantau kuota di luar sinyal yang muncul. Pilihan saat nilai setara dan batas kapasitas perlu diukur, bukan diasumsikan.
2. Manual, Continue dan bot tetap tidak boleh berpindah profil. Pertahankan urutan instruksi per chat, tangani jawaban yang membuka kembali tugas tertahan tanpa terjebak di belakang instruksi berikutnya.
3. Pilih operasi berikut: pemilik → jawaban atas pertanyaan → pengambilan hasil siap → tugas baru agen → pemantauan rutin. Jangan menginterupsi aksi aktif. Beri jatah pada pekerjaan lama dan ukur waktu tunggu supaya chat aktif tidak terlupakan. Profil independen tidak berbagi satu kunci navigasi global. Pemilihan oleh penjadwal tetap harus diikuti klaim F02 sebelum eksekusi.

**M5-T02 · Pembuktian gabungan** — setelah M3, M4 dan M5-T01. Multiakun nyata mensyaratkan izin profil tambahan dan bot yang terkait.

1. Siapkan data sintetis berbeda: X → A/X1, A/X2 dan B/X3; Y → A/Y1; pemilik → General dan topik pribadi A serta B. Uji dua bot dengan nomor topik sama secara lokal, lalu cek rute pada bot nyata. Pastikan satu tab **per profil** selama pengamatan. Simulasikan dua pelaksana yang menerima aksi sama secara serentak. Pastikan hanya satu yang bertindak; verifikasi hasil dan jumlah pengiriman di tujuan. Sertakan dua sesi dari agen X; nonaktifkan tujuan salah satunya dalam simulasi saat hasil tiba terbalik. Tidak ada pengalihan ke sesi lainnya.
2. Selesaikan dalam urutan berbeda, termasuk pertanyaan, dua file bernama sama dan revisi. Simulasikan profil paling ringan butuh login atau terkena limit. Periksa antrean, tujuan, prioritas pemilik dan tidak ada data agen di Telegram setelah restart.
3. Bedakan pekerjaan sudah diajukan sebelum yang lain selesai, progres yang benar-benar tumpang tindih, dan kemampuan backend Muse. Jangan menganggap antrean internal Muse sebagai bukti paralel. Bila target tidak tercapai, catat selisih dan jangan menambah tab sebagai jalan pintas.

**Keluar M5:** tunjukkan matriks pemohon → profil → chat → tugas → hasil aktual dan waktu tunggu, tanpa konten pribadi. Uji satu akun, dua jendela pada profil sama atau simulasi saja tidak membuktikan multiakun.

### M6 — Ketahanan dan kesiapan operasional

**M6-T01 · Gangguan dan rekonsiliasi** — setelah jalur terkait tersambung. Pastikan operasi yang belum pasti tidak dijalankan ulang saat proses pulih. Tabel ini juga menjadi acuan tes kecil pada M1–M5; jangan mengulang semuanya per task.

| Titik putus | Respons yang direncanakan | Kegagalan yang harus terdeteksi |
|---|---|---|
| Tab hilang vs koneksi kontrol putus | Inventarisasi ulang; ganti hanya tab yang benar-benar hilang. | Tab duplikat atau chat salah. |
| Browser berhenti vs direktori dipakai | Pastikan proses milik Bridge telah berhenti dan direktori bebas sebelum relaunch. | Menutup proses asing, menghapus lock atau mengambil alih draf. |
| Jaringan terputus, halaman error atau UI berubah | Tunggu koneksi, batasi muat ulang, cocokkan identitas. Bila kontrol tetap ambigu, tahan tindakan dan laporkan. | Loop tanpa batas, klik tebak, log privat. |
| Mati setelah create/send/klik sebelum konfirmasi | Tahan klaim terkait. Cari pasangan rute, giliran pemohon atau status pilihan asli; bila belum pasti, tahan. | Dua topik, dua prompt, dua klik atau status sukses palsu. |
| Restart saat tugas aktif/menunggu jawaban | Pulihkan catatan, tunggu render, cek kembali pesan dan file yang menyusul; lanjutkan dari tahap terakhir yang terkonfirmasi. | Tugas hilang, menyalin hasil lama, klik pilihan yang sudah habis. |
| Download terputus atau disk tidak bisa menyimpan | Tandai parsial; jangan nyatakan siap. Sesudah pulih ambil hanya bagian yang gagal dari hasil asli. | Menghapus hasil lain atau meminta generasi baru. |
| Telegram atau callback menolak, atau konfirmasi hilang | Jika pasti ditolak, kirim ulang dari salinan atau event tersimpan bila bisa dipulihkan. Status tak diketahui: cocokkan dulu, jangan kirim ulang buta. | Pesan ganda, file tertukar, tugas dijalankan ulang. |
| Login satu akun habis | Beri tahu pemilik sebagai kendala layanan tanpa isi agen, lanjutkan profil lain. Setelah login manual periksa ulang identitas dan pekerjaan tertunda. | Pengalihan ke akun lain atau permintaan sandi. |

**M6-T02 · Operasi VPS dan serah terima** — setelah M6-T01 dan tinjauan bukti.

1. Dalam lingkungan uji yang diizinkan, putuskan penampil desktop dan pastikan layanan tetap bekerja. Hubungkan kembali untuk intervensi manual. Ukur dari instruksi sampai hasil diterima, jeda monitoring, RAM/CPU dan kegagalan dengan beban sebanding. Catat keterbatasan; jangan menetapkan SLA fiktif.
2. Dokumentasikan cara mulai, hentikan, periksa layanan, diagnosis tersanitasi dan pemulihan. Rencanakan simpan/pulihkan salinan DB beserta file terkait dan versi aplikasi yang cocok. Uji pada salinan, tanpa menghapus data nyata. Reboot dan uji beban membutuhkan izin terpisah; catat langkah manual sesudah reboot bila diuji.
3. Tinjau pemisahan storage dan Git, rahasia, akses file, batas penyimpanan, log dan bukti pemilik. Tanpa retensi yang disetujui, jangan aktifkan pembersihan otomatis. Jika ruang menipis, laporkan kendala daripada menghilangkan hasil.

**Keluar M6:** bukti tiap alur wajib tersedia atau kekurangan dinyatakan terbuka; kekurangan kritis menahan penerimaan. Usulan systemd/journal bukan izin memasang layanan. Rilis, publikasi atau deployment memerlukan keputusan tersendiri.

## 4. Matriks kesepakatan → perilaku → paket → pembuktian

Nomor **§** merujuk [Blueprint R23](BLUEPRINT.md). Baca kolom terakhir bersama rincian setiap ID di [PRD](PRD.md). Ini daftar pemeriksaan untuk review dan penerimaan nanti, **bukan tabel hasil tes**. Satu percobaan yang relevan dapat membuktikan beberapa baris.

| Skenario dan sumber | ID PRD | Paket terkait | Pembeda lulus / gagal |
|---|---|---|---|
| A01 · F01 · §1, §2, §8, R04/R18 — profil siap | P01.1, P01.3, R04.1, P03.1, P03.2 | M1-T01, M1-T03, M6-T01 | Identitas berbeda atau tak terbukti memblokir tugas lama walau editor aktif; lock asing tak disentuh. Ukur puncak tab dan jendela selama relaunch, bukan sekadar keadaan akhir. |
| A02 · §2, R17/R21 — batas akses | P01.2, P02.1, P02.2, P02.3 | M1-T02, M3-T01, M4-T01, M5-T02 | Bot lain, grup, judul identik, chat agen dan ID tebakan tidak membuka data. Ulangi setelah restart. |
| A03 · F03 · §2/§6 — topik baru | T01.2, T01.3, R03.3, R03.4 | M1-T02, M2-T01, M3-T01, M3-T03 | Topik kosong dan `/new` tidak membuat chat Muse. Balik urutan event, kirim lampiran pertama lalu restart saat ID sementara. Hanya satu chat dan satu kiriman; `/chats` tidak membuat chat baru. |
| A04 · §2/§6 — penggunaan lama | T01.1, T02.1, T02.2, T02.4 | M3-T01, M3-T03, M5-T02 | Hitung perubahan: buka lama tidak menambah apa pun; tautkan lama hanya menambah topik. `/main` tak mengubah ikatan. Pindah gagal tidak salah kirim. |
| A05 · §2, R20 — judul | T02.3 | M3-T01 | Judul sementara boleh berubah; manual, tak pasti dan tanpa saran Muse tetap. |
| A06 · §4, R15 — transkrip | T03.1, T03.2, T03.3 | M2-T02, M3-T02, M3-T03 | Bandingkan pesan demi pesan termasuk koreksi streaming, teks panjang dan progres; tidak ada echo, ringkasan atau tombol buatan. |
| A07 · F04 · §2/§4/§6 — pilihan | T04.1, T04.2, T04.3, H01.3, R01.3 | M2-T02, M3-T02, M4-T01 | Pindah topik, klik, putus lalu replay. Satu aksi tepat pada pesan asal. Periksa teks bebas vs tombol saja, instruksi lebih awal, opsi nonaktif, pemohon salah dan `answer_task` vs Continue. |
| A08 · §1/§4 — lampiran masuk | T05.1, T05.5 | M2-T03, M3-T02, M4-T01 | Satu paket lengkap di Muse dari tiap kanal. File belum siap atau terlalu besar tidak menghasilkan prompt parsial. |
| A09 · §4 — hasil asli dan inventaris | T05.2, T05.3, T05.7 | M2-T03, M6-T01 | Uji thumbnail, input lama, hasil ganda, file rusak dan file menyusul. Tidak menghapus file yang masih dibutuhkan. |
| A10 · F05 · §2/§4/§6 — pengiriman aktual | T05.4, T05.5, T05.6, T05.8, R02.3 | M2-T03, M3-T02, M3-T03, M4-T01, M5-T02 | Foto, video dan dokumen tiba sesuai jenis; agen menyerahkan input lalu membuka hasil via ID; referensi asing ditolak. Kegagalan sebagian tidak memicu kirim ulang yang sudah berhasil. |
| A11 · §2/§4 — delegasi | H01.1, H01.2, H01.4 | M4-T01, M4-T02 | Agen mengakhiri giliran, mengambil hasil, merevisi pada konteks yang sama. Uji pembatalan dikonfirmasi dan tidak didukung. |
| A12 · F06 · §2/§4–6 — notifikasi | H02.1, H02.2, H02.3, H02.4, P02.3 | M4-T01, M4-T02, M5-T02, M6-T01 | Event hasil, gagal dan pertanyaan mencapai agen tepat. Uji replay dan dua sesi agen yang sama; S1 hilang tidak mengalihkan ke S2. ID tetap berguna. Buktikan konteks terpisah dari HTTP sukses. |
| A13 · §3, R20 — penempatan | H03.1, H03.2 | M5-T01, M5-T02 | Auto melewati profil ringan yang tidak siap. Semua penuh → antre. Manual, Continue dan bot tetap tidak dialihkan. |
| A14 · §3/§6 — banyak ke banyak | H03.3, P02.3, P03.1 | M5-T02 | Agen X memakai dua akun dan dua chat di A; Y dan pemilik tetap bekerja. Hasil, pertanyaan dan file tidak berurutan tetap tepat pemohon. |
| A15 · §3–4 — giliran tab | R01.1, R01.2, R01.3 | M2-T01, M5-T01, M5-T02 | Pemilik masuk saat unggahan agen; tunggu titik aman, dahulukan pemilik, ambil hasil latar tanpa menahan chat lain. |
| A16 · §4–5 — subagent | R02.1, R02.2, R02.3 | M2-T02, M2-T03, M4-T02 | Uji laporan delegasi, jeda indikator, pilihan, teks final tanpa file dan teks dengan file terlambat. Tidak ada sukses prematur. |
| A17 · F02 · §2/§4/§6 — gangguan | R03.1, R03.2, R03.3, R03.4, R04.2 | M1-T02, M1-T03, M2-T01, M2-T02, M5-T01, M5-T02, M6-T01 | Uji dua penangan bersamaan dan matriks titik putus; bedakan pasti gagal dan belum pasti. Periksa jumlah efek di tujuan, bukan hanya data lokal. |
| A18 · §6/§8 — operasi | R04.1, R04.3 | M5-T02, M6-T01, M6-T02 | Satu login habis, profil lain jalan. Akses desktop manual tetap bisa. Catat metrik tanpa penampil dan status validasi reboot secara terpisah. |

### Pengecekan silang terhadap skenario asli

Urutan berikut mengikuti sepuluh butir [Blueprint §6](BLUEPRINT.md), bukan sepuluh pengujian tambahan. Gunakan untuk memastikan suatu skenario tidak dianggap beres hanya karena salah satu komponennya bekerja.

| Butir §6 | Gabungan yang harus diperiksa | Bukti minimum yang membedakan |
|---|---|---|
| 1 | A13 + A15 | Selama agen mengunggah, pemilik mendapat giliran berikut yang aman; profil ringan yang tidak siap dilewati hanya untuk Auto. |
| 2 | A02 + A05 | Sesudah restart, tidak ada jejak agen pada daftar/topik. Judul yang diubah pemilik tetap utuh. |
| 3 | A01 + A09 + A17 | Tab hilang, lock asing, jaringan putus, kontrol ambigu serta kegagalan unduh dan kirim tidak menyebabkan duplikasi atau hilangnya hasil. |
| 4 | A02 + A03 + A04 + A14 + A17 | Dua bot dan beberapa topik tetap terpisah saat restart, penautan pribadi dan hasil terlambat. Dua penangan kiriman pertama tidak menggandakan side chat atau prompt. |
| 5 | A03 + A04 + A08 | Topik baru → chat pribadi lama → General, termasuk gagal pindah. Cocokkan pesan dan lampiran; tak ada perintah lokal masuk ke Muse. |
| 6 | A06 + A07 + A10 | Bandingkan transkrip asli dan tujuan; aktivasi pilihan setelah berpindah dan replay sesudah sambung ulang. |
| 7 | A14 + A15 | Satu agen mengirim lintas akun dan dua chat di akun sama sementara agen lain dan pemilik masih bisa memakai akun bersama. |
| 8 | A07 + A10 + A11 + A12 + A14 + A16 | Pisahkan progres, pertanyaan dan hasil akhir. Selesaikan acak pada dua sesi agen yang sama, lalu revisi. Buktikan arah balik setiap teks, opsi dan berkas. |
| 9 | A11 + A12 | Agen mengakhiri giliran tanpa polling, mendapatkan konteks dan bila callback gagal tetap bisa mengambil hasil berdasarkan ID. |
| 10 | A01 + A13 + A18 | Login A kedaluwarsa: pemilik diberi tahu tanpa isi agen, B tetap jalan. Jika identitas baru berbeda atau belum jelas, pekerjaan A tetap ditahan. |

## 5. Batas bukti, biaya dan cara review

- [Riset 001–006](../research/README.md) membuktikan bagian alur pada profil uji, bukan aplikasi. [005](../research/spikes/005-mirror/README.md) menunjukkan pemulihan setelah browser ditutup normal serta retry lokal, bukan crash atau penerimaan Telegram. [006](../research/spikes/006-final/README.md) menemukan hasil A setelah kembali dan banyak versi untuk satu pesan, bukan notifikasi instan. Jalur Telegram, callback dan banyak profil masih perlu bukti nyata.
- **Pertanyaan terbuka:** sinyal verifikasi akun → M1-T03; transport file privat → M4-T01; identitas chat lama dan riwayat → M3-T01; kemampuan final/attachment → M2-T02 dan M2-T03; batas media → M3-T02; pembatalan dan sesi callback/per kelompok → M4; kapasitas serta interval monitoring → M5; retensi dan operasi setelah reboot → M6. Default aman mengikuti PRD §6. Jangan mengubah perilaku yang disepakati untuk mengatasi keterbatasan teknis tanpa keputusan pemilik.
- **Setelah ada mandat development saja:** Devo memberi konteks task, ID terkait dan syarat lulus. OpenCode mengerjakan perubahan terarah dan tes perilaku minimum yang terbukti gagal dahulu. Devo meninjau diff dan bukti secara independen, memeriksa hanya celah yang tersisa, meminta revisi bila perlu, lalu mencatat bukti dan commit lokal terarah jika tahap itu diizinkan. Tidak ada push otomatis.
- **Hemat waktu dan token:** paket kecil terkait boleh digabung. Uji aturan lokal tanpa browser. Integrasi saat dua bagian terhubung, E2E hanya pada jalur lengkap. Pakai ulang media yang tersedia. Jangan menjalankan tes tanpa batas ke SDK di `research/`. Laporan sukses ringkas, log detail hanya saat gagal. Tidak perlu bot riset tambahan.
- **Batas uji:** tanpa izin terpisah, jangan akses profil atau bot nyata, mengubah keamanan/gateway, memakai produksi, membuka port, menambah biaya, menjalankan beban, reboot atau membuat media berkuota. Jika pengujian Muse diizinkan, gunakan chat uji sintetis dan bahasa Inggris untuk profil `M1`. Ini bukan aturan menerjemahkan pesan pengguna.
- **Keterbacaan wajib:** folder per tanggung jawab, file kebab-case, tipe PascalCase, fungsi/variabel camelCase deskriptif. Bedakan `telegramTopicId`, `museThreadId`, `taskId`. Fungsi satu tujuan, kegagalan eksplisit, komentar alasan yang tidak tampak. Junior harus dapat menemukan modul, menelusuri input sampai hasil dan menemukan tes terkait tanpa penjelasan lisan. Jangan menambah lapisan, singkatan kabur atau folder kosong demi formalitas.
- **Catatan penerimaan nanti:** per paket tulis ID skenario, lingkungan, tindakan, hasil yang diharapkan vs aktual, bukti aman, batas dan status (belum diuji / tertunda / gagal / lulus). Tidak boleh lulus berdasarkan kecocokan ID saja. Penerimaan butuh bukti relevan, review independen, keterbacaan dan tidak ada masalah kritis terbuka. Jangan menyamakan kelulusan lokal dengan kesiapan produksi.

### Riwayat yang dipertahankan, bukan perintah melanjutkan

Pada 28 Desember 2026, dokumentasi v1 tercatat di `8d18a93`. Pekerjaan konfigurasi lokal M1-T01 terlanjur dilakukan di luar batas tahap perencanaan (`eccebf9`). Catatan v1: `validateAccountBindings` menguji ID lokal saja, `npm test` 9/9 pada Node v26.15.1, pemeriksaan tipe ketat pada modul konfigurasi dan pemeriksaan tambahan terhadap nilai warisan serta pesan error. Tes awal sempat menjangkau SDK riset, lalu cakupan dibatasi. Ini bukan bukti login, validasi Node 24, persetujuan pekerjaan atau penerimaan M1. Tidak ada permintaan menghapus atau mengulang pekerjaan itu. **Status sekarang: review PRD dan plan; development tetap dihentikan.**
