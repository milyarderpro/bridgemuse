# BridgeMuse · Tahap A — Partial Rewrite M1 saja

**Tahap A parsial · A.3/A.4/A.6 tervalidasi lokal; A.5 Blocked (29 Desember 2026, 18:24 WIB).** Gunakan branch `refactor/phase-a` di folder utama yang sama, tanpa mengubah `main`.

**Satu-satunya tracker Tahap A:** dokumen ini di `/home/admin/Workspace/Projects/bridgemuse/docs/`. Baca [referensi sesi 001](../research/spikes/001-session/desktop-session.cjs) dan [launcher 003](../research/spikes/003-windows/launch-m1.cjs) dari repo yang sama. Jangan jalankan skrip riset atau menyalin profil.

## Tujuan dan batas

Sederhanakan pengelolaan profil dan sesi 1Browser dari [fondasi M1](milestones/M1.md). Pertahankan [desain produk](BLUEPRINT.md), [PRD](PRD.md), stack, konfigurasi, akses, SQLite dan klaim antiduplikasi. Gunakan mekanisme yang sudah terbukti dari [riset 001](../research/spikes/001-session/README.md) dan [003](../research/spikes/003-windows/README.md), bukan skrip eksperimen sebagai runtime.

Hanya pemeriksaan lokal terarah dengan simulasi dan data sintetis. Jangan membuka atau menutup browser nyata, memakai akun, mengakses percakapan, membuat chat, mengimplementasikan pengiriman, antrean percakapan, monitoring, media, Telegram atau MCP. Jangan mengulang riset, memigrasi data, melakukan merge atau deployment.

## Urutan dan bukti penerimaan

| ID | Fokus | Hasil yang diperiksa | Status |
|---|---|---|---|
| A.1 | Basis terisolasi | Source dan tes sesuai `milestone-m1` (`8fc7571`), aturan dan desain terkini; branch terpisah dalam satu folder proyek. | Done |
| A.2 | Seleksi | Telusuri jalur M1 dari konfigurasi hingga sesi siap. Tentukan bagian yang dipertahankan atau disederhanakan berdasarkan kegunaan, bukan jumlah file. | Done · 29 Des 17:53 WIB |
| A.3 | Pembukaan profil | Satu jalur peluncuran dan pemilihan profil. Hanya picker startup yang teridentifikasi boleh ditangani. Lindungi sesi asing. | Validasi lokal lulus; integrasi nyata belum diuji |
| A.4 | Sesi persisten | Gunakan kembali sesi valid. Simulasi pembukaan bersamaan tidak menggandakan jendela atau tab kerja. Jangan menutup draf atau browser per operasi. | Validasi lokal lulus; integrasi nyata belum diuji |
| A.5 | Identitas | Bukti akun terikat sesi yang benar sesuai P01.3. Tolak akun salah atau bukti kedaluwarsa, tanpa verifikasi berulang yang tidak perlu. | Blocked · Flight awal dapat kedaluwarsa setelah login ulang tanpa navigasi |
| A.6 | Pemulihan M1 | Pertahankan kontrak pemulihan. Bedakan kontrol terputus dari proses mati; jangan menghapus lock atau membuka ulang bila tidak pasti. | Validasi lokal lulus; bergantung A.5 untuk penerimaan penuh |
| A.7 | Pembersihan dan review | Hapus duplikasi jalur aktif setelah memeriksa pemanggil. Tinjau perubahan berisiko tinggi saat stabil sesuai [AGENTS](../AGENTS.md). | Review independen selesai; blocker A.5 tercatat |
| A.8 | Penyerahan lokal | Cek tipe, regresi terdampak dan diff; dokumentasikan perubahan, batas bukti dan commit terverifikasi. | Parsial · checkpoint tanpa tag |

### Seleksi A.2 · 29 Desember 2026, 17:53 WIB

Alur aktif: binding akun tepercaya (`src/config/account-bindings.ts`, `account-access.ts`) → penyimpanan rute dan klaim SQLite (`src/database/`) → `BrowserSession.ensureReady` → `LocalBrowserControl` → `OwnedBrowserGeneration` → `LocalBrowserInventory`/adapter Linux → SDK 1Browser dan Puppeteer → `observeMuse` dan hasil ready/blocked. `src/recovery/task-recovery.ts` memakai sesi siap dan snapshot database; tidak membuat jalur browser baru. Riset 003 adalah rujukan perilaku, bukan runtime.

- **Pertahankan:** pemetaan dan hak akses, SQLite/claim, SDK 0.2.0 dan Puppeteer, browser headed tanpa jendela awal, profil eksak, satu page/jendela kerja, verifikasi akun native, penolakan sesi asing/lock, pemulihan konservatif. Jalur pemanggil dan tes sudah ada; jangan rewrite hanya karena banyak baris.
- **Sederhanakan:** koordinasi `BrowserSession` ↔ `OwnedBrowserGeneration` yang sama-sama menyimpan ketidakpastian open, pengamatan/persiapan berulang, matcher target Linux dan penghitungan inventaris jika memang redundan; kurangi pengecekan identitas yang berulang tanpa kehilangan pemeriksaan terakhir saat kondisi berubah. Pilih perubahan sekecil mungkin berdasarkan tes negatif.
- **Evaluasi penghilangan:** hanya jalur aktif yang terbukti tak dipakai setelah pengganti diuji; pertahankan tes keamanan yang melindungi picker, sesi asing, akun salah dan recovery ambigu. `close` browser proses tetap nonaktif default dan bukan cleanup per operasi.

### Handoff A.3–A.6 · 29 Desember 2026, 18:10 WIB

OpenCode mengubah empat modul browser dan empat tes terarah pada branch yang sama, tanpa membuka browser. Bukti awal Node proyek 24.24.0: 102/102 tes sintetis lulus pada `tests/browser/{browser-session,linux-browser,local-browser-control,one-browser-sdk}.test.ts`, `tests/muse/muse-identity.test.ts`, `tests/recovery/task-recovery.test.ts`; `npm run typecheck` dan `git diff --check` lulus. Dua pengaman open-uncertain tetap terpisah karena batas SDK dan batas sesi berbeda. Picker startup diklaim pada inventaris pertama yang utuh; regresi recovery menolak open ulang setelah hasil ambigu. Perubahan awal reuse dari tiga menjadi dua pengamatan ditolak saat review dan telah dikoreksi kembali; jangan pakai angka awal itu sebagai klaim penyederhanaan final.

**Gate review dan validasi lokal (29 Desember 2026, 18:24 WIB):** reviewer independen menilai dua koreksi—observasi akhir WindowID saat reuse dan penolakan konteks omnibox asing—menutup contoh kegagalan awal. Devo menjalankan ulang enam suite eksplisit yang terdampak: 105/105 tes sintetis lulus, TypeScript strict dan `git diff --check` lulus dengan Node proyek 24.24.0. Tidak ada pembukaan browser nyata. Jalur aktif browser tetap satu: SDK/Puppeteer melalui `LocalBrowserControl` dan `OwnedBrowserGeneration`; dua guard ketidakpastian open melindungi batas berbeda. Empat modul runtime berkurang bersih 19 baris dibanding `a21f7d0`; ukuran bukan kriteria tunggal.

**Blocker A.5:** `observeMuse` membaca Flight awal dari dokumen; komentar mewajibkan navigasi baru setelah login, tetapi kode tidak membuktikan navigasi atau kesinambungan login. Pada pergantian akun dalam dokumen yang sama, pembacaan ulang dapat mengembalikan ID A lama dan editor siap sementara akun sebenarnya B, lalu reuse/recovery salah menyatakan ready. Ini kontrak lokal P01.3 yang belum lulus, bukan sekadar kurang tes nyata. Bukti terakhir review 18:23 WIB dan tes lokal 18:24 WIB; diagnosis buntu 0 percobaan. Jangan membuat sinyal akun rekaan, reload yang dapat mengganggu draf, atau tes akun nyata dalam Tahap A. Syarat buka: bukti kesinambungan sesi tepercaya yang dapat diobservasi dan diuji sintetis, atau revisi keputusan pemilik untuk menahan reuse/recovery saat freshness tidak terbukti. Tidak ada langkah implementasi aman berbasis sinyal terbukti yang tersisa dalam mandat sekarang. Simpan checkpoint parsial tanpa tag; Tahap A tidak selesai.

**Berhenti setelah A.8.** Bandingkan kompleksitas sebelum dan sesudah. Bukti lokal bukan kelulusan integrasi nyata pengganti. Evaluasi pemilik diperlukan sebelum integrasi, validasi nyata atau mandat M2.
