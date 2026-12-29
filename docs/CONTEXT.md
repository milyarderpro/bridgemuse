# BridgeMuse · v0.1 — Chat teks pribadi

**Rencana disetujui · 0/3 slice diterima · development belum dimulai.** 29 Desember 2026, WIB. Fondasi M1 + Tahap A sudah di `main` (`597b7b1`). Pembukaan profil `01` terbukti; percakapan Telegram ↔ Muse belum terbukti di aplikasi.

**Mulai di sini.** Dokumen ini satu-satunya roadmap dan catatan progres. [PRD](PRD.md) menetapkan perilaku produk. [Riwayat](HISTORY.md) menyimpan keputusan dan bukti lama. [Aturan kerja](../AGENTS.md) berlaku untuk kontributor.

## Hasil yang dituju

Pemilik mengetik di **General bot privat → main chat Muse → General bot yang sama**. Bisa bertanya lagi tanpa memilih akun atau mengoperasikan browser setiap kali. Satu pemilik, satu bot, profil `01`, satu jendela, satu tab, satu permintaan aktif. Login manual.

## Urutan dan progres

| Slice | Lulus ketika | Status |
|---|---|---|
| VS1 · Pesan pertama | Teks uji diterima Muse satu kali dan balasan baru yang sesuai sampai ke General pemilik. Membuka browser atau menekan Send saja belum lulus. | Berikutnya · menunggu mandat |
| VS2 · Percakapan berlanjut | Pertanyaan lanjutan memakai konteks yang sama. Pesan berurutan tidak tertukar, menggandakan balasan atau membuka tab lain. | Belum dimulai |
| VS3 · Pemakaian harian | Setelah restart, rute tetap benar. Logout dan koneksi putus ditangani tanpa kirim ganda. Pemilik tahu cara mulai, berhenti dan memulihkan layanan. | Belum dimulai |

### VS1 · Hubungkan alur pertama

1. Terima hanya teks pemilik dari bot dan General yang dikonfigurasi. Tolak pengirim atau rute lain sebelum membuka Muse. Jangan teruskan perintah lokal sebagai prompt.
2. Gunakan `BrowserSession` yang sudah ada. Pastikan main chat yang dituju, sesi login dan editor siap. Bila ada draf atau tujuan meragukan, tahan. Catat klaim sebelum kirim, cocokkan pesan keluar dan balasan pada giliran itu, bukan sekadar teks terakhir.
3. Kembalikan teks asli secara utuh dan berurutan. Bedakan jawaban selesai dari progres, pertanyaan dan hasil tak didukung. Jangan mengarang jawaban. Bila konfirmasi hilang, periksa hasil tindakan asal; jangan kirim ulang otomatis.

**Acuan:** PRD P01, P02, P03, bagian General T01.1, teks T03.1–T03.3, R02 dan R03.4. Gunakan [riset sesi](../research/spikes/001-session/README.md) dan [pencerminan](../research/spikes/005-mirror/README.md) hanya bila diperlukan. Jangan mengulang eksperimen kelayakan.

### VS2 · Uji kelanjutan

Uji pertanyaan kedua yang bergantung pada jawaban pertama. Jika masih sibuk, beri tahu pemilik tanpa memulai kiriman paralel. Update Telegram yang sama tidak membuat pekerjaan kedua. Acuan: P03, T03, R01.3, R03.4.

### VS3 · Uji pemulihan

Periksa restart dan kegagalan dengan simulasi terarah. Pertahankan hasil yang belum terkirim; kegagalan Telegram bukan alasan membuat jawaban Muse baru. Status sesi tidak jelas menahan tindakan. Data login awal halaman belum membuktikan perubahan tanpa navigasi. Acuan: R02.3, R03, R04.1–R04.2 untuk satu profil. Catat prosedur operasi di sini saat tersedia.

**Rilis internal:** terima setelah alur teks nyata dan kasus gangguan terkait lulus. Catat hasil, batas dan commit di bagian slice yang berubah. Tidak ada syarat multiakun, topik, file atau MCP untuk v0.1. Rilis bukan izin deployment.

## Backlog · urutan bisa berubah

| Kandidat | Manfaat | PRD utama |
|---|---|---|
| v0.2 | Main dan side chat melalui topik pribadi | T01–T02, P02 |
| v0.3 | Kirim dan terima file serta media | T05, R03 |
| v0.4 | Jawab pertanyaan dan pilihan native | T04 |
| v0.5 | Delegasi Hermes melalui MCP | H01–H02, T05.6–T05.8 |
| v0.6 | Beberapa akun dan bot tetap | P01, H03 |
| v0.7 | Pekerjaan serentak dan kapasitas bersama | H03, R01–R02 |
| v1.0 | Penerimaan gabungan dan stabilitas operasi | Seluruh PRD termasuk R04.3 |

## Titik masuk teknis

- Dari root `bridgemuse`, gunakan `export PATH="$PWD/.tools/node24/bin:$PATH"` (Node 24.24.0). Typecheck: `npm run typecheck`. Instalasi bila diperlukan saja: `npm ci --ignore-scripts --allow-remote=root` (npm 12). Jangan ubah konfigurasi global.
- `npm run open-profile -- 01` adalah launcher, bukan bot. CLI dan recovery memakai [jalur sesi yang sama](../src/browser/browser-session.ts). Jangan menjalankan pengendali kedua. Gunakan Xfce `:90` dan binding privat. `01` nama profil; M1 nama fondasi.
- [Akses](../src/config/account-access.ts) dari konfigurasi tepercaya. [SQLite](../src/database/bridge-store.ts): `openBridgeStore`, `claimAction` sebelum efek luar, `reconcileAction` setelah pelaksana lama berhenti, `retryDelivery` hanya untuk kegagalan pasti. Konflik revisi: baca ulang.
- **Batas akses:** hanya Devo menangani sesi nyata dalam mandat integrasi. Gunakan teks sintetis bahasa Inggris pada profil proyek. Jangan membuka riwayat pribadi, mengubah login atau mengganggu sesi lain. Sebelum uji nyata pastikan bot, tujuan uji dan akses yang diizinkan tersedia; bila belum, lanjutkan bagian lokal dan tandai integrasi belum terbukti. Tanpa rahasia di chat, biaya baru, perubahan keamanan atau deployment.
