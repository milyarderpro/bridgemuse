# BridgeMuse · Rencana implementasi MVP

**28 Desember 2026 · v1.0** · [PRD](PRD.md) · [Blueprint](BLUEPRINT.md) · [Konteks](CONTEXT.md) · [Indeks riset](../research/README.md)

**Urutan:** M1 fondasi → M2 Muse → M3 Telegram pribadi → M4 MCP → M5 multiakun → M6 stabilisasi. M1–M6 di sini adalah milestone, bukan nama profil. Target pertama yang dapat dipakai: **M3 dengan profil `M1`**. Tidak ada bot khusus riset. Kotak dicentang hanya setelah review dan bukti lulus; cek teknis lokal tidak menggantikan integrasi.

## Bentuk aplikasi

Satu proses modular TypeScript. Target awal Node 24 LTS, verifikasi versi aktual sebelum mengunci runtime. SDK 1Browser resmi dan Puppeteer Core pada revisi kompatibel yang dikunci. SQLite, file privat lokal, grammY long polling, MCP TypeScript via Streamable HTTP lokal dan `node:test`. Jangan menambah server antrean atau dashboard. Boot systemd dan journal hanya saat deployment disetujui.

```text
Pemilik → telegram ─┐                              ┌→ telegram → topic asal
                   ├→ conversations → tasks → scheduler → muse → browser
Agen    → mcp ─────┘                      ↓        └→ mcp → agen asal
                                     database + media
```

| Folder di `src/` | Tanggung jawab | Batas |
|---|---|---|
| `config`, `browser` | Validasi identitas bot/profil, buka dan pulihkan sesi | Tidak membuat akun, menyalin sesi atau mengubah profil |
| `muse`, `conversations` | Kontrol UI, pesan, kepemilikan dan pemetaan chat | Hanya adaptor Muse dan browser mengenal Puppeteer |
| `tasks`, `scheduler` | Status, urutan aksi, pilihan profil, monitoring | Pisahkan pekerjaan berjalan dari pengiriman hasil |
| `telegram`, `mcp` | Validasi pengirim, input dan pengembalian hasil | Tidak memilih tujuan berdasarkan teks dari Muse |
| `database`, `media` | Migrasi, transaksi, data privat dan berkas | Simpan referensi dan metadata di SQLite, bukan biner |

Buat folder saat ada isinya. `tests/` mengikuti area fitur; skrip eksperimen tidak diimpor ke aplikasi. `storage/` privat dan di luar Git. Nama teknis mengacu [CONTEXT](CONTEXT.md).

## Aturan data lintas milestone

- Bot ↔ akun ↔ profil unik. Rute Telegram = identitas bot + chat privat + topik atau main eksplisit. Rute agen = identitas agen terautentikasi + sesi asal + tugas. Simpan kepemilikan sebelum aksi luar. Chat tanpa pemilik tepercaya tidak tampil.
- Percakapan = profil + ID Muse permanen. Simpan niat pembuatan sebelum klik dan cocokkan giliran saat ID tersedia. Pesan = percakapan + ID pesan + versi isi. Simpan padanan pesan Telegram dan status pilihan. Dedup update masuk, event pembuatan topik dan callback, termasuk setelah restart.
- Pisahkan status pekerjaan (`QUEUED`, `RUNNING`, `WAITING_INPUT`, `NEEDS_LOGIN`, `COMPLETED`, `FAILED`, `CANCELLED` hanya bila terkonfirmasi) dan pengiriman (`pending`, `sent`, `failed`, `unknown`). Simpan hasil sebelum kirim. Jika proses terputus setelah aksi namun sebelum konfirmasi, cocokkan riwayat dahulu. Jangan menjamin pengiriman tepat sekali lintas layanan.

## M1 · Fondasi lokal dan sesi — P01, P03, R03, R04

- [x] **M1-T01 · Konfigurasi lokal.** Siapkan Git lokal, aturan kerja, TypeScript dan tes lokal tanpa koneksi. Validasi pemetaan bot–akun–profil satu-ke-satu; tolak ID kosong dan bentrok. Jangan gunakan token, akun nyata atau SDK. Lulus: konfigurasi sah terbaca dan konfigurasi ambigu ditolak lewat tes otomatis.
- [ ] **M1-T02 · SQLite.** Kunci runtime dan dependensi minimum. Buat migrasi versi pertama untuk rute, tugas, pesan, tindakan dan pengiriman. Uji dua bot bernomor topik sama, input ganda dan buka ulang database sementara. Pastikan file privat dikecualikan dari Git.
- [ ] **M1-T03 · Browser.** Gunakan [temuan launcher](../research/spikes/003-windows/README.md), bukan skrip pembersihan. Cek lock, sesi terautentikasi, profil tepat dan satu handle per profil. Uji penanganan tab hilang, sesi kedaluwarsa, lock asing dan keluar normal tanpa logout.

**Lulus M1:** pemetaan dan data tahan restart, profil uji bisa dibuka ulang tanpa tab kerja tambahan. Tidak memulai sesi baru di atas proses yang sudah memakai direktori sama.

## M2 · Adaptor Muse — P02, P03, T03, T04, T05, R01, R02, R03

- [ ] **M2-T01 · Navigasi.** Main, daftar, buka, lanjut dan buat side chat. Pastikan ID permanen dan penanda pesan cocok, bukan judul atau `/thread/new`. Uji dua chat berjudul serupa tanpa salah tujuan.
- [ ] **M2-T02 · Pesan dan kontrol.** Pisahkan pengguna, assistant, status internal dan lampiran per giliran. Amati perubahan teks pada ID sama; kunjungi ulang chat aktif. Klik hanya pilihan valid milik pesan dan peminta yang benar. Uji tombol lama, UI berubah dan hasil terlambat.
- [ ] **M2-T03 · Media.** Periksa kesiapan input, ambil file asli, validasi hasil dan isolasi per tugas. Gunakan [fixture 004](../research/spikes/004-media/README.md) serta [CSV 005](../research/spikes/005-mirror/forest.csv), bukan generasi baru. Uji kegagalan unduh dan pengiriman terpisah.

**Lulus M2:** kirim di A, beralih ke B, jawab pilihan, kembali ke A dan ambil file yang benar. Tidak ada pencampuran, prompt ulang atau tab tambahan. Gunakan [hasil observasi](../research/spikes/006-final/README.md) sebagai acuan, bukan pengganti tes aplikasi.

## M3 · Telegram pribadi — P01, P02, T01, T02, T03, T04, T05, R03, R04

- [ ] **M3-T01 · Navigasi.** Saring pengirim dan chat privat sebelum akses. Petakan General dan topik. Satukan `/new`, pembuatan topik native dan pesan pertama agar tidak menggandakan chat. `/chats` pribadi saja; `/main` tidak mengubah pemetaan. Jaga judul manual.
- [ ] **M3-T02 · Mirror.** Kirim pesan asli, edit bertahap dengan jeda, pertahankan urutan dan caption. Tangani balasan, album, file, tombol, klik ganda dan batas kanal. Jangan tambahkan status atau tombol buatan.
- [ ] **M3-T03 · Uji pemilik.** Setelah akses diizinkan, pakai bot Muse pertama di lingkungan terisolasi dengan Topics aktif, bukan bot Hermes. Periksa General dan dua topik, satu lampiran, satu pilihan, hasil terlambat dan restart. Minta pemilik menilai pengalaman, bukan mengulang tes teknis.

**Lulus M3:** skenario pertama PRD berhasil di Telegram nyata. Jika bot belum tersedia, tandai integrasi tertunda, bukan lulus.

## M4 · Hermes MCP — H01, H02, P02, R02, R03

- [ ] **M4-T01 · Kontrak.** Tentukan identitas tepercaya, izin dan transport lokal sebelum pengaktifan. Operasi minimal: ajukan tugas → ID, status, ambil hasil, lanjutkan/jawab. Uji dua agen, akses silang ditolak meski ID diketahui.
- [ ] **M4-T02 · Pengembalian hasil.** Notifikasi berisi referensi, bukan instruksi yang dieksekusi. Uji webhook bertanda tangan di sandbox bila diizinkan. Verifikasi tujuan, replay dan penanganan callback gagal. Uji kesinambungan konteks sesi secara terpisah.

**Lulus M4:** agen berhenti menunggu, menerima pemberitahuan dan mengambil hasil yang bisa dibuka. Kegagalan notifikasi tidak menghilangkan hasil. Bila sesi asal tidak bisa dilanjutkan, catat selisih terhadap target dan minta keputusan sebelum mengubah kontrak.

## M5 · Multiakun dan antrean — H03, P01, P02, P03, R01, R04

- [ ] **M5-T01 · Penjadwalan.** Satu operasi tab per profil, urutan per chat. Prioritas: pemilik → jawaban pilihan → pengambilan hasil → tugas agen baru → monitoring rutin. Beri jatah monitoring agar tidak tertunda terus. Pilih profil siap teringan hanya untuk tugas baru otomatis agen.
- [ ] **M5-T02 · Isolasi.** Uji banyak peminta, tujuan manual, akun gangguan, hasil tak berurutan dan judul identik. Setelah izin profil tambahan, validasi lintas akun nyata tanpa mengalihkan bot atau revisi.

**Lulus M5:** satu agen memakai dua akun, pemilik tetap dapat berinteraksi, hasil hanya di tujuan asal, satu tab per profil. Bukti lokal saja tidak menutup uji lintas akun.

## M6 · Kandidat rilis — R01, R02, R03, R04 dan regresi P/T/H

- [ ] **M6-T01 · Ketahanan.** Dalam lingkungan terpisah uji putus jaringan, restart, kontrol berubah, konfirmasi hilang, login kedaluwarsa dan pengiriman ulang. Catat latensi dan memori pemakaian biasa; jangan uji beban tanpa izin.
- [ ] **M6-T02 · Serah terima.** Tinjau log dan akses file, jalankan alur kritis, catat hasil dan batas di changelog. Siapkan cadangan serta uji pemulihan salinan SQLite, file dan versi aplikasi sebelumnya. Dokumentasikan cara mulai, periksa, hentikan dan rollback. Jangan hapus data.

**Lulus M6:** bukti penerimaan lengkap, tidak ada bug kritis, pengalaman pemilik diterima. **Rilis, publikasi dan deployment menunggu izin terpisah.**

## Cara kerja dan bukti

Devo menentukan task dan batas; OpenCode menulis tes gagal yang relevan sebelum kode minimum. Devo membaca diff dan menguji sendiri. Jalankan tes lokal ringkas; browser/bot hanya untuk perubahan yang menyentuh jalur itu. Ringkas output sukses, telaah detail saat gagal. Gunakan branch pendek per fitur dan commit lokal terarah, tanpa push. Jangan campur skrip eksperimen dengan runtime. Perubahan akses, biaya, cakupan besar dan produksi memerlukan persetujuan.

Setiap task selesai: centang di atas dan catat perintah, hasil serta batas di bawah. Jika gagal, biarkan belum dicentang dan tulis hambatan. Jangan mengulang tes live yang masih relevan.

### Catatan pelaksanaan

- 28 Desember 2026 · **M1-T01 selesai, bukan seluruh M1.** `validateAccountBindings` memvalidasi ID lokal, belum membuktikan identitas eksternal. OpenCode: tes gagal sebelum implementasi; Devo: `npm test` 9/9 lulus di Node v26.15.1, `tsc --strict --noEmit --target es2022 --module nodenext src/config/account-bindings.ts` lulus. Uji tambahan menolak nilai warisan dan tidak menampilkan data tak dikenal. Tes awal tanpa batas sempat mengambil tes riset SDK; skrip sekarang hanya memilih tes konfigurasi. Saat menambah suite, batasi pencarian ke `tests/`. Selanjutnya M1-T02: SQLite dan validasi runtime target.
