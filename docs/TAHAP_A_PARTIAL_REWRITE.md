# BridgeMuse · Tahap A — Partial Rewrite M1 saja

**Persiapan Git selesai · 1/8 · implementasi dijeda.** Tunggu mandat eksplisit pemilik untuk A.2–A.8. Rencana ini berdiri sendiri. Gunakan `refactor/phase-a` di `storage/worktrees/phase-a/` relatif terhadap root proyek. Perbarui progres di sini pada branch itu, tanpa mengubah `main`.

**Satu-satunya tracker Tahap A:** file ini di `/home/admin/Workspace/Projects/bridgemuse/storage/worktrees/phase-a/`. Baca [referensi sesi 001](../research/spikes/001-session/desktop-session.cjs) dan [launcher 003](../research/spikes/003-windows/launch-m1.cjs) langsung di worktree. Referensi utama juga tersedia di `/home/admin/Workspace/Projects/bridgemuse/research/spikes/`. Jangan jalankan skrip riset atau menyalin profil.

## Tujuan dan batas

Sederhanakan pengelolaan profil dan sesi 1Browser dari [fondasi M1](milestones/M1.md). Pertahankan [desain produk](BLUEPRINT.md), [PRD](PRD.md), stack, konfigurasi, akses, SQLite dan klaim antiduplikasi. Gunakan mekanisme yang sudah terbukti dari [riset 001](../research/spikes/001-session/README.md) dan [003](../research/spikes/003-windows/README.md), bukan skrip eksperimen sebagai runtime.

Hanya pemeriksaan lokal terarah dengan simulasi dan data sintetis. Jangan membuka atau menutup browser nyata, memakai akun, mengakses percakapan, membuat chat, mengimplementasikan pengiriman, antrean percakapan, monitoring, media, Telegram atau MCP. Jangan mengulang riset, memigrasi data, melakukan merge atau deployment.

## Urutan dan bukti penerimaan

| ID | Fokus | Hasil yang diperiksa | Status |
|---|---|---|---|
| A.1 | Basis terisolasi | Source dan tes sesuai `milestone-m1` (`8fc7571`), aturan dan desain terkini; worktree terpisah. | Done |
| A.2 | Seleksi | Telusuri jalur M1 dari konfigurasi hingga sesi siap. Tentukan bagian yang dipertahankan atau disederhanakan berdasarkan kegunaan, bukan jumlah file. | Belum |
| A.3 | Pembukaan profil | Satu jalur peluncuran dan pemilihan profil. Hanya picker startup yang teridentifikasi boleh ditangani. Lindungi sesi asing. | Belum |
| A.4 | Sesi persisten | Gunakan kembali sesi valid. Simulasi pembukaan bersamaan tidak menggandakan jendela atau tab kerja. Jangan menutup draf atau browser per operasi. | Belum |
| A.5 | Identitas | Bukti akun terikat sesi yang benar sesuai P01.3. Tolak akun salah atau bukti kedaluwarsa, tanpa verifikasi berulang yang tidak perlu. | Belum |
| A.6 | Pemulihan M1 | Pertahankan kontrak pemulihan. Bedakan kontrol terputus dari proses mati; jangan menghapus lock atau membuka ulang bila tidak pasti. | Belum |
| A.7 | Pembersihan dan review | Hapus duplikasi jalur aktif setelah memeriksa pemanggil. Tinjau perubahan berisiko tinggi saat stabil sesuai [AGENTS](../AGENTS.md). | Belum |
| A.8 | Penyerahan lokal | Cek tipe, regresi terdampak dan diff; dokumentasikan perubahan, batas bukti dan commit terverifikasi. | Belum |

**Berhenti setelah A.8.** Bandingkan kompleksitas sebelum dan sesudah. Bukti lokal bukan kelulusan integrasi nyata pengganti. Evaluasi pemilik diperlukan sebelum integrasi, validasi nyata atau mandat M2.
