# BridgeMuse · Rencana dan progres teknis

**Belum ada implementasi fitur aktif.** [Prioritas dan status produk](../BRIDGEMUSE.md#peta-fitur) dikelola di katalog Owner. Di sini hanya ada rencana dan bukti kerja untuk fitur yang dipilih, bukan daftar prioritas kedua.

**Titik awal:** M1 dan Tahap A ada di `main` (`597b7b1`). Pembukaan profil `01`, kesiapan Muse dan penutupan normal sudah diuji. Alur Telegram ↔ Muse belum terbukti di aplikasi. [Riwayat teknis](HISTORY.md) · [Aturan kerja](../AGENTS.md)

Saat Owner meminta rencana, gunakan satu bagian untuk fitur pilihan: hasil, batas, ketergantungan yang belum tersedia, urutan alur dan bukti penerimaan. Bedakan rancangan, persetujuan dan mandat eksekusi.

## FT01 · Bahan rencana, belum untuk dieksekusi

[Chat teks lewat Telegram](../BRIDGEMUSE.md#ft01) · [Peta persyaratan](PRD.md#peta-persyaratan) · **0/3 alur diterima**. Rancangan di bawah berasal dari rencana awal chat teks. Belum ada mandat untuk memulai development FT01.

**Hasil:** Teks Owner di General bot privat → main chat Muse → pesan Muse kembali ke General yang sama. Satu Owner, satu bot, profil `01`, satu jendela, satu tab, satu pengiriman pada satu waktu. Tidak mensyaratkan topik, media, tombol, MCP, banyak akun atau pekerjaan paralel.

**FT01 · Ketersediaan chat:** Ikuti [kartu Owner](../BRIDGEMUSE.md#ft01) dan R01.3. Chat yang menolak pesan baru tidak sama dengan tugas latar yang belum selesai. [Riset video](../research/spikes/004-media/README.md) mencatat `Stop task` setelah `Stop` hilang, bukan bukti kapan chat yang sama menerima pesan baru. Validasi lewat alur teks; tidak perlu membangun transfer video atau pengatur banyak chat untuk FT01.

| Alur | Hasil yang perlu dibuktikan | Status |
|---|---|---|
| VS1 · Pesan pertama | Muse menerima satu kiriman dan balasan baru yang sesuai sampai ke General Owner. Membuka browser atau menekan Send saja belum lulus. | Belum dimulai |
| VS2 · Percakapan berlanjut | Konteks, isi, hubungan balasan dan urutan tetap benar tanpa duplikasi atau tab baru. | Belum dimulai |
| VS3 · Pemakaian harian | Setelah restart rute tetap benar. Gangguan tidak memicu kiriman ganda. Owner tahu cara memulai, menghentikan dan memulihkan layanan. | Belum dimulai |

### VS1 · Hubungkan alur pertama

1. Terima hanya teks Owner di General bot yang dikonfigurasi. Tolak pengirim dan rute lain sebelum membuka Muse. Jangan teruskan perintah lokal sebagai prompt.
2. Gunakan `BrowserSession`. Pastikan profil tepat, Muse login, editor dan main chat siap. Tahan jika ada draf atau tujuan meragukan. Catat klaim sebelum mengirim. Cocokkan pesan keluar serta balasan dengan giliran asal, bukan teks terakhir.
3. Teruskan pesan Muse satu per satu sesuai T03, termasuk progres yang benar-benar muncul di chat. Bedakan progres, pertanyaan, hasil akhir dan kendala layanan. Jika konfirmasi hilang, periksa aksi asal sebelum mengambil tindakan lagi.

Acuan: P01–P03 sesuai satu profil, T01.1 bagian General, T03 bagian teks, R02 dan R03.4. Gunakan [riset sesi](../research/spikes/001-session/README.md) dan [pencerminan](../research/spikes/005-mirror/README.md) hanya jika diperlukan.

### VS2 · Uji kelanjutan

Uji pertanyaan lanjutan yang bergantung pada jawaban pertama. Bandingkan bahasa, baris, pesan panjang, pesan terpisah, koreksi di tengah teks dan balasan yang terpetakan. Bedakan pengiriman ulang update yang sama dari dua pesan identik yang sengaja dikirim.

- Saat balasan teks sedang disiapkan, uji indikator `typing` sementara di chat asal, bukan pesan teks buatan. Jangan gunakan indikator untuk menentukan boleh tidaknya mengirim.
- Saat chat benar-benar sibuk, pastikan pesan baru ditolak sebelum dikirim, ada pemberitahuan dan tidak ada kiriman otomatis setelah chat siap. Kiriman ulang oleh Owner saat siap masuk sekali.
- Saat Muse menerima input meski tugas lama masih berjalan, kirim pesan baru. Pastikan hasil yang datang terlambat tidak tertukar. Jika belum dapat diamati, catat sebagai belum terbukti, bukan mengasumsikan semua pekerjaan berat didelegasikan.

Acuan: T03, R01.3, R02.1, R03.3–R03.4.

### VS3 · Uji pemulihan

Periksa restart, sesi kedaluwarsa, draf, koneksi terputus dan hasil tersimpan yang gagal terkirim. Jangan jalankan ulang pekerjaan Muse untuk memperbaiki pengiriman. Sinyal login awal belum membuktikan perubahan tanpa navigasi. Uji juga kelanjutan yang sah setelah login manual. Acuan: P01.3, R02.3, R03, R04.1–R04.2 untuk satu profil.

**Penerimaan FT01:** cocokkan hasil dengan “Selesai jika” di kartu. Catat bukti alur nyata, simulasi gangguan, batas, cara operasi dan commit pada bagian yang berubah. Jangan tandai lengkap jika keputusan yang memengaruhi hasil atau integrasi wajib masih terbuka.

## Titik masuk teknis

- Dari root `bridgemuse`, gunakan `export PATH="$PWD/.tools/node24/bin:$PATH"` (Node 24.24.0). Typecheck: `npm run typecheck`. Instalasi bila diperlukan saja: `npm ci --ignore-scripts --allow-remote=root` (npm 12). Jangan ubah konfigurasi global.
- `npm run open-profile -- 01` adalah launcher, bukan bot. CLI dan recovery memakai [jalur sesi yang sama](../src/browser/browser-session.ts). Jangan menjalankan pengendali kedua. Gunakan Xfce `:90` dan binding privat. `01` nama profil; M1 nama fondasi.
- [Akses](../src/config/account-access.ts) dari konfigurasi tepercaya. [SQLite](../src/database/bridge-store.ts): `openBridgeStore`, `claimAction` sebelum efek luar, `reconcileAction` setelah pelaksana lama berhenti, `retryDelivery` hanya untuk kegagalan pasti. Konflik revisi: baca ulang.
- **Untuk integrasi yang diizinkan:** gunakan teks sintetis bahasa Inggris pada profil proyek. Jangan membuka riwayat pribadi, mengubah login atau mengganggu sesi lain. Sebelum uji nyata pastikan bot, tujuan uji dan akses yang diizinkan tersedia; bila belum, lanjutkan bagian lokal dan tandai integrasi belum terbukti.
- Gunakan TypeScript strict dan pola modul yang ada. Batasi Puppeteer di `browser/` dan `muse/`, selector Muse di `muse/`. Uji alur terkait di `tests/` dengan path eksplisit; jangan jalankan `node --test` tanpa path.
