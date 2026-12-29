# BridgeMuse · Tahap A — Partial Rewrite M1 saja

**R25 · checkpoint parsial lokal (29 Desember 2026, 20:05 WIB).** A.5 belum diterima penuh: sinyal login Muse saat ini belum terbukti bila status berubah tanpa navigasi. Hanya `refactor/phase-a`; A.1–A.4 tidak diulang, tanpa merge atau uji nyata.

**Satu-satunya tracker Tahap A:** dokumen ini di `/home/admin/Workspace/Projects/bridgemuse/docs/`. Baca [referensi sesi 001](../research/spikes/001-session/desktop-session.cjs) dan [launcher 003](../research/spikes/003-windows/launch-m1.cjs) dari repo yang sama. Jangan jalankan skrip riset atau menyalin profil.

## Tujuan dan batas

Sederhanakan pengelolaan profil dan sesi 1Browser dari [fondasi M1](milestones/M1.md). Pertahankan [desain produk](BLUEPRINT.md), [PRD](PRD.md), stack, konfigurasi, akses, SQLite dan klaim antiduplikasi. Gunakan mekanisme yang sudah terbukti dari [riset 001](../research/spikes/001-session/README.md) dan [003](../research/spikes/003-windows/README.md), bukan skrip eksperimen sebagai runtime.

Hanya pemeriksaan lokal terarah dengan simulasi dan data sintetis. Jangan membuka atau menutup browser nyata, memakai akun, mengakses percakapan, membuat chat, mengimplementasikan pengiriman, antrean percakapan, monitoring, media, Telegram atau MCP. Jangan mengulang riset, memigrasi data, melakukan merge atau deployment.

## Urutan dan bukti penerimaan

| ID | Fokus | Hasil yang diperiksa | Status |
|---|---|---|---|
| A.1 | Basis terisolasi | Source dan tes sesuai `milestone-m1` (`8fc7571`), aturan dan desain terkini; branch terpisah dalam satu folder proyek. | Done |
| A.2 | Seleksi | Telusuri jalur M1 dari konfigurasi hingga sesi siap. Tentukan bagian yang dipertahankan atau disederhanakan berdasarkan kegunaan, bukan jumlah file. | Done · 29 Des 17:53 WIB |
| A.3 | Pembukaan profil | Satu jalur peluncuran dan pemilihan profil. Hanya picker startup yang teridentifikasi boleh ditangani. Lindungi sesi asing. | Done · lokal |
| A.4 | Sesi persisten | Gunakan kembali sesi valid. Simulasi pembukaan bersamaan tidak menggandakan jendela atau tab kerja. Jangan menutup draf atau browser per operasi. | Done · lokal |
| A.5 | Status sesi Muse | [P01.1, P01.3 dan R04.1](PRD.md): profil tepat, Muse login dan editor siap. Ketepatan akun tanggung jawab pemilik. | Parsial · logout eksplisit dan editor diuji; freshness login setelah perubahan tanpa navigasi belum terbukti |
| A.6 | Pemulihan M1 | Pertahankan kontrak pemulihan. Bedakan kontrol terputus dari proses mati; jangan menghapus lock atau membuka ulang bila tidak pasti. | Dampak R25 lokal diuji; penerimaan penuh bergantung A.5 |
| A.7 | Pembersihan dan review | Hapus duplikasi jalur aktif setelah memeriksa pemanggil. Tinjau perubahan berisiko tinggi saat stabil sesuai [AGENTS](../AGENTS.md). | Delta R25 direview; satu blocker A.5 terbuka |
| A.8 | Penyerahan lokal | Cek tipe, regresi terdampak dan diff; dokumentasikan perubahan, batas bukti dan commit terverifikasi. | Checkpoint parsial R25 tanpa tag; Tahap A belum ditutup |

### Kriteria lokal A.5 · R25

- [x] Profil tepat, sinyal Muse `isAuthenticated: true` dan editor siap menghasilkan `ready` pada simulasi tanpa ID native atau email. Pemetaan internal, izin pemohon, lock, draf dan klaim antiduplikasi dipertahankan. Sinyal tersebut berasal dari bootstrap dokumen, jadi belum membuktikan status login terkini setelah perubahan tanpa navigasi.
- [x] Profil salah, status tidak jelas atau editor belum siap menahan tindakan dalam simulasi. Logout eksplisit menahan profil dan memberi tahu pemilik bahkan saat draf tak aman; pemulihan mengecek ulang profil, status dan editor. Perubahan logout tanpa navigasi masih belum punya sinyal terkini yang terbukti.
- [x] Ketergantungan pencocokan ID native, sidik identitas dan heuristik waktu/ukuran jaringan dihapus. Tes lokal terdampak dijalankan tanpa browser nyata.

**Handoff implementasi R25 · 29 Desember 2026, 19:51 WIB:** satu OpenCode mengubah alur readiness menjadi profil tepercaya → Muse `logged-in`/`logged-out`/`unknown` → editor siap. ID akun internal tetap untuk pemetaan, hak akses dan rute, bukan bukti native. Logout menahan profil terkait dan memberi tahu pemilik; `unknown` menahan tanpa menyebut logout. Jeda login dan recheck recovery tetap mempertahankan epoch tanpa membuka tab atau menavigasi draf. Modul identitas dan tes khusus ID native dihapus/diganti `muse-session`; timing dokumen, ukuran transfer dan isolated realm untuk identitas dihilangkan. Hasil worker: 85/85 tes terdampak, typecheck Node proyek dan diff check lulus; belum ada klaim integrasi browser nyata. Review independen delta berisiko tinggi menemukan dua risiko: Flight awal `isAuthenticated` dapat basi saat logout tanpa navigasi, dan draf tak aman dapat menutup jalur observasi logout sehingga owner tak diberi tahu. Koreksi draf dilakukan: halaman owned yang draft-unsafe hanya boleh menjalankan probe logout baca-saja; logout eksplisit memberi satu alert dan menjeda profil, tab/jendela asing tetap diblokir. Pencarian sumber lokal tidak menemukan sinyal terkini untuk logout tanpa navigasi; Flight bootstrap dapat tetap `true`. Devo menjalankan 86 tes terdampak dengan Node proyek, typecheck strict dan diff check lulus pada 20:05 WIB. Dua upaya implementasi memberi bukti/kemajuan pada jalur draf, tetapi tidak mengatasi freshness bootstrap. Tanpa browser nyata atau sinyal baru, jangan klaim A.5 lulus. Checkpoint parsial `50caf61` tersimpan pada `refactor/phase-a` tanpa tag; A.8 tetap terbuka. Langkah berikutnya memerlukan mandat terpisah untuk memvalidasi sinyal login terkini di browser nyata, bukan mengulang simulasi yang sama.

### Riwayat R24 — bukan kriteria R25

<details>
<summary>Hasil lokal sebelum keputusan pemilik R25</summary>

### Seleksi A.2 · 29 Desember 2026, 17:53 WIB

Alur aktif: binding akun tepercaya (`src/config/account-bindings.ts`, `account-access.ts`) → penyimpanan rute dan klaim SQLite (`src/database/`) → `BrowserSession.ensureReady` → `LocalBrowserControl` → `OwnedBrowserGeneration` → `LocalBrowserInventory`/adapter Linux → SDK 1Browser dan Puppeteer → `observeMuse` dan hasil ready/blocked. `src/recovery/task-recovery.ts` memakai sesi siap dan snapshot database; tidak membuat jalur browser baru. Riset 003 adalah rujukan perilaku, bukan runtime.

- **Pertahankan:** pemetaan dan hak akses, SQLite/claim, SDK 0.2.0 dan Puppeteer, browser headed tanpa jendela awal, profil eksak, satu page/jendela kerja, verifikasi akun native, penolakan sesi asing/lock, pemulihan konservatif. Jalur pemanggil dan tes sudah ada; jangan rewrite hanya karena banyak baris.
- **Sederhanakan:** koordinasi `BrowserSession` ↔ `OwnedBrowserGeneration` yang sama-sama menyimpan ketidakpastian open, pengamatan/persiapan berulang, matcher target Linux dan penghitungan inventaris jika memang redundan; kurangi pengecekan identitas yang berulang tanpa kehilangan pemeriksaan terakhir saat kondisi berubah. Pilih perubahan sekecil mungkin berdasarkan tes negatif.
- **Evaluasi penghilangan:** hanya jalur aktif yang terbukti tak dipakai setelah pengganti diuji; pertahankan tes keamanan yang melindungi picker, sesi asing, akun salah dan recovery ambigu. `close` browser proses tetap nonaktif default dan bukan cleanup per operasi.

### Handoff A.3–A.6 · 29 Desember 2026, 18:10 WIB

OpenCode mengubah empat modul browser dan empat tes terarah pada branch yang sama, tanpa membuka browser. Bukti awal Node proyek 24.24.0: 102/102 tes sintetis lulus pada `tests/browser/{browser-session,linux-browser,local-browser-control,one-browser-sdk}.test.ts`, `tests/muse/muse-identity.test.ts`, `tests/recovery/task-recovery.test.ts`; `npm run typecheck` dan `git diff --check` lulus. Dua pengaman open-uncertain tetap terpisah karena batas SDK dan batas sesi berbeda. Picker startup diklaim pada inventaris pertama yang utuh; regresi recovery menolak open ulang setelah hasil ambigu. Perubahan awal reuse dari tiga menjadi dua pengamatan ditolak saat review dan telah dikoreksi kembali; jangan pakai angka awal itu sebagai klaim penyederhanaan final.

**Gate review dan validasi lokal (29 Desember 2026, 18:24 WIB):** reviewer independen menilai dua koreksi—observasi akhir WindowID saat reuse dan penolakan konteks omnibox asing—menutup contoh kegagalan awal. Devo menjalankan ulang enam suite eksplisit yang terdampak: 105/105 tes sintetis lulus, TypeScript strict dan `git diff --check` lulus dengan Node proyek 24.24.0. Tidak ada pembukaan browser nyata. Jalur aktif browser tetap satu: SDK/Puppeteer melalui `LocalBrowserControl` dan `OwnedBrowserGeneration`; dua guard ketidakpastian open melindungi batas berbeda. Empat modul runtime berkurang bersih 19 baris dibanding `a21f7d0`; ukuran bukan kriteria tunggal.

**A.5 — keputusan pemilik R24.** Temuan pada `275d2f2`: `observeMuse` dapat membaca identitas lama dari data awal halaman. Tidak perlu mendukung pergantian akun dinamis atau membuktikan identitas secara atomik per klik. Jika kesinambungan sesi meragukan, tahan pemakaian ulang dan pemulihan pada profil terkait. Keputusan ini menggantikan permintaan arahan pemilik sebelumnya, bukan bukti perbaikan kode.

**Hasil A.5–A.8 lokal · 29 Desember 2026, 19:07 WIB:**
- [x] Sesi dengan akun terverifikasi dapat dipakai ulang dan permintaan bersamaan berbagi satu jendela/tab tanpa login ulang.
- [x] `pauseForManualLogin` membatalkan bukti lama sebelum pemilik login; dokumen Flight lama tidak menghasilkan `ready`. Tidak ada reload atau close otomatis atas draf.
- [x] Dokumen baru selama jeda, akun tetap cocok dan editor siap dapat langsung dipakai saat resume. Akun lain, bukti hilang atau navigasi ambigu menahan hanya profil terkait; recovery yang melintasi jeda ditolak sebelum membaca snapshot tugas.

Perubahan A.5 menambah jeda/resume per profil, cutoff dokumen saat jeda atau dari login-required awal, serta pembacaan identitas native pada dokumen baru. Review independen menemukan race pada recovery dan cutoff yang terlalu ketat; kedua jalur dikoreksi secara terarah. **Bukti:** 87 tes terdampak lulus pada Node proyek 24.24.0 sebelum koreksi cutoff terakhir; sesudahnya 13 tes kasus perubahan lulus, empat suite terdampak lulus pada 19:07 WIB, typecheck strict dan diff check bersih. Bukti 105 tes A.3/A.4/A.6 tetap berlaku, tidak diulang tanpa dampak. Konfigurasi, akses, SQLite dan klaim antiduplikasi tidak diubah. Tidak ada jalur kontrol browser kedua.

**Batas penerimaan dan checkpoint:** API pause/resume saat ini dipanggil pada simulasi, belum oleh operator aplikasi nyata karena M1 belum memiliki entry point tersebut. `PerformanceNavigationTiming` dan Flight/akun aktif belum divalidasi di browser nyata. Pemilik wajib menjeda otomasi profil sebelum login manual sesuai R24; pergantian akun saat otomasi aktif di luar scope. Tahap A selesai sebagai hasil lokal, bukan penerimaan operasional browser nyata. Perubahan kode, tes dan penerimaan lokal tersimpan pada `1ba1e32`; pembaruan catatan checkpoint ini menyusul dalam commit dokumentasi. Branch `main` tetap `96a5439`, tanpa tag baru. Berhenti untuk evaluasi pemilik; jangan lanjut M2.

</details>

**Berhenti setelah A.8.** Bandingkan kompleksitas sebelum dan sesudah. Bukti lokal bukan kelulusan integrasi nyata pengganti. Evaluasi pemilik diperlukan sebelum integrasi, validasi nyata atau mandat M2.
