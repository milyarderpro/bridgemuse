# BridgeMuse · Tahap A — Partial Rewrite M1 saja

**R25 · Tahap A selesai (29 Desember 2026, 21:59 WIB).** Dari checkout `refactor/phase-a`, jalankan `npm run open-profile -- 01`. CLI dan recovery memakai satu jalur `BrowserSession`; pembukaan, kesiapan Muse dan tutup normal terbukti pada profil `01` di Xfce `:90`. Penutupan ini bukan rilis, merge, atau penerimaan multiakun.

**Satu-satunya tracker Tahap A:** dokumen ini di `/home/admin/Workspace/Projects/bridgemuse/docs/`. Baca [referensi sesi 001](../research/spikes/001-session/desktop-session.cjs) dan [launcher 003](../research/spikes/003-windows/launch-m1.cjs) dari repo yang sama. Jangan jalankan skrip riset atau menyalin profil.

## Tujuan dan batas

Sederhanakan pengelolaan profil dan sesi 1Browser dari [fondasi M1](milestones/M1.md). Pertahankan [desain produk](BLUEPRINT.md), [PRD](PRD.md), stack, konfigurasi, akses, SQLite dan klaim antiduplikasi. Gunakan mekanisme yang sudah terbukti dari [riset 001](../research/spikes/001-session/README.md) dan [003](../research/spikes/003-windows/README.md), bukan skrip eksperimen sebagai runtime.

Mandat awal Tahap A hanya pemeriksaan lokal terarah dengan simulasi dan data sintetis. Pemilik kemudian mengizinkan pembukaan observasional pada profil pertama 1Browser (dulu `M1`, kini `01`) untuk verifikasi launcher. Izin ini tidak mencakup logout, percakapan, pembuatan chat, pengiriman, antrean percakapan, monitoring, media, Telegram, MCP, pengulangan skrip riset, migrasi data, merge atau deployment.

**Paket penutupan disetujui pemilik:** nama profil pertama di 1Browser sekarang `01`; `M1` tetap nama milestone. Perintah akhir `npm run open-profile -- 01` menggunakan ID profil dari binding privat dan jalur `BrowserSession` yang sama dengan recovery. Verifikasi hanya profil `01`: satu jendela/tab kerja, sesi Muse dan editor siap, reuse tanpa duplikat serta tutup normal melepas lock. Tidak ada logout, percakapan, pengiriman, upload, profil lain, merge, atau deployment.

## Urutan dan bukti penerimaan

| ID | Fokus | Hasil yang diperiksa | Status |
|---|---|---|---|
| A.1 | Basis terisolasi | Source dan tes sesuai `milestone-m1` (`8fc7571`), aturan dan desain terkini; branch terpisah dalam satu folder proyek. | Done |
| A.2 | Seleksi | Telusuri jalur M1 dari konfigurasi hingga sesi siap. Tentukan bagian yang dipertahankan atau disederhanakan berdasarkan kegunaan, bukan jumlah file. | Done · 29 Des 17:53 WIB |
| A.3 | Pembukaan profil | Satu jalur peluncuran dan pemilihan profil. Hanya picker startup yang teridentifikasi boleh ditangani. Lindungi sesi asing. | Done · `npm run open-profile -- 01` lulus dua uji nyata, termasuk setelah koreksi review |
| A.4 | Sesi persisten | Gunakan kembali sesi valid. Simulasi pembukaan bersamaan tidak menggandakan jendela atau tab kerja. Jangan menutup draf atau browser per operasi. | Done · lokal |
| A.5 | Status sesi Muse | [P01.1, P01.3 dan R04.1](PRD.md): profil tepat, Muse login dan editor siap. Ketepatan akun tanggung jawab pemilik. | Done · `01` login/editor siap pada uji nyata; kasus negatif diuji lokal tanpa logout sengaja |
| A.6 | Pemulihan M1 | Pertahankan kontrak pemulihan. Bedakan kontrol terputus dari proses mati; jangan menghapus lock atau membuka ulang bila tidak pasti. | Done · kontrak dan regresi recovery lulus di simulasi |
| A.7 | Pembersihan dan review | Hapus duplikasi jalur aktif setelah memeriksa pemanggil. Tinjau perubahan berisiko tinggi saat stabil sesuai [AGENTS](../AGENTS.md). | Done · satu jalur CLI/recovery; tiga temuan review ditangani dan diuji |
| A.8 | Penyerahan lokal | Cek tipe, regresi terdampak dan diff; dokumentasikan perubahan, batas bukti dan commit terverifikasi. | Done · penutupan pada `refactor/phase-a`, tanpa tag atau merge |

### Kriteria lokal A.5 · R25

- [x] Profil tepat, sinyal Muse `isAuthenticated: true` dan editor siap menghasilkan `ready` pada simulasi tanpa ID native atau email. Pemetaan internal, izin pemohon, lock, draf dan klaim antiduplikasi dipertahankan. Sinyal tersebut berasal dari bootstrap dokumen, jadi belum membuktikan status login terkini setelah perubahan tanpa navigasi.
- [x] Profil salah, status tidak jelas atau editor belum siap menahan tindakan dalam simulasi. Logout eksplisit menahan profil dan memberi tahu pemilik bahkan saat draf tak aman; pemulihan mengecek ulang profil, status dan editor. Perubahan logout tanpa navigasi masih belum punya sinyal terkini yang terbukti.
- [x] Ketergantungan pencocokan ID native, sidik identitas dan heuristik waktu/ukuran jaringan dihapus. Tes lokal terdampak dijalankan tanpa browser nyata.

**Handoff implementasi R25 · 29 Desember 2026, 19:51 WIB:** satu OpenCode mengubah alur readiness menjadi profil tepercaya → Muse `logged-in`/`logged-out`/`unknown` → editor siap. ID akun internal tetap untuk pemetaan, hak akses dan rute, bukan bukti native. Logout menahan profil terkait dan memberi tahu pemilik; `unknown` menahan tanpa menyebut logout. Jeda login dan recheck recovery tetap mempertahankan epoch tanpa membuka tab atau menavigasi draf. Modul identitas dan tes khusus ID native dihapus/diganti `muse-session`; timing dokumen, ukuran transfer dan isolated realm untuk identitas dihilangkan. Hasil worker: 85/85 tes terdampak, typecheck Node proyek dan diff check lulus; belum ada klaim integrasi browser nyata. Review independen delta berisiko tinggi menemukan dua risiko: Flight awal `isAuthenticated` dapat basi saat logout tanpa navigasi, dan draf tak aman dapat menutup jalur observasi logout sehingga owner tak diberi tahu. Koreksi draf dilakukan: halaman owned yang draft-unsafe hanya boleh menjalankan probe logout baca-saja; logout eksplisit memberi satu alert dan menjeda profil, tab/jendela asing tetap diblokir. Pencarian sumber lokal tidak menemukan sinyal terkini untuk logout tanpa navigasi; Flight bootstrap dapat tetap `true`. Devo menjalankan 86 tes terdampak dengan Node proyek, typecheck strict dan diff check lulus pada 20:05 WIB. Dua upaya implementasi memberi bukti/kemajuan pada jalur draf, tetapi tidak mengatasi freshness bootstrap. **Catatan historis saat itu:** A.5 ditahan sambil menunggu observasi nyata. Mandat terbaru mengizinkan pembukaan M1; jalur positif kini terbukti dua kali tanpa logout sengaja. Skenario perubahan status tanpa navigasi belum diuji dan tidak dijadikan syarat tambahan; checkpoint `50caf61` tetap berlaku, penyerahan Tahap A masih menunggu penyatuan jalur CLI dengan kontrol aplikasi.

### Pembuktian launcher baku M1 · 29 Desember 2026, 21:05 WIB

Sebelum: jalur riset `launch-m1.cjs` bekerja tetapi tidak ada perintah aplikasi untuk pemilik; dua skrip ad-hoc Devo memakai jalur berbeda, menolak internal URL atau mendapati SDK auth tidak siap, lalu timeout. Sesudah: `npm run m1` memakai Node proyek dan profil tepercaya pada desktop `:90`, SDK browser-level CDP, mengizinkan navigasi hanya dari tab awal yang terverifikasi, menutup picker startup teridentifikasi, dan mempertahankan jendela sampai ditutup normal. Koreksi terarah pada matcher menerima frame internal `one-google-bar` milik tab kerja. Pembukaan pertama dan kedua dari root bebas mencapai `M1 ready`; proses/X11 menunjukkan satu jendela dan satu tab Muse, observer melaporkan login dan editor siap, draf kosong, tanpa kirim/upload/logout. Tutup normal percobaan pertama melepas proses dan SingletonLock; perintah duplikat selama M1 hidup ditolak tanpa membuka jendela baru. Percobaan kedua tetap terbuka untuk pemilik sampai ditutup normal; jangan jalankan controller kedua. Tes sintetis CLI dan matcher 27/27, TypeScript strict serta diff check lulus. Review independen menemukan fallback SIGTERM saat CDP belum tersambung dapat menutup draf pengguna; fallback dihapus dan tes handshake gagal memastikan tidak ada sinyal tutup. Tes terdampak setelah koreksi 28/28, typecheck strict dan diff check lulus. Bukti nyata ini bukan uji logout atau pengiriman.

### Verifikasi jalur bersama · profil `01`

`npm run open-profile -- 01` mencapai `Profile 01 ready` melalui `BrowserSession` dan kontrol Linux yang juga dipakai recovery. Sebelumnya CLI dan aplikasi mempunyai logika pembukaan sendiri; sekarang CLI hanya memilih binding dan menampilkan status, sementara peluncuran, picker, persiapan dan reuse memakai modul yang sama. Launcher `m1` dihapus. Binding privat `storage/private/browser-profile-bindings.json` memetakan `01` ke ID stabil; data privat tidak masuk Git.

Uji nyata sebelum dan sesudah koreksi review: profil terdaftar cocok, satu jendela kerja dan satu tab Muse tanpa picker tersisa, login aktif dan editor siap. Perintah ganda saat browser aktif ditolak dengan exit 1; `02` juga ditolak tanpa membuka browser. Kedua uji berakhir normal dengan exit 0, proses berhenti dan lock lepas. Reuse halaman dan recovery diuji secara lokal, bukan dengan controller kedua di browser nyata.

Review independen: inventaris dibaca ulang setelah fokus; draf diperiksa setelah inventaris sebelum penutupan; percobaan tutup picker baru ditandai saat pengiriman dimulai. 120 tes terarah lulus sebelum koreksi; 97 tes pada modul terdampak, typecheck dan diff check lulus setelah koreksi. Tidak ada logout sengaja, akses percakapan, pengiriman, upload, atau uji multiakun. Perubahan login tanpa navigasi belum diuji.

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

**Berhenti setelah A.8.** Penutupan mencakup perombakan dan pembukaan observasional profil `01`, bukan integrasi percakapan. Tahap produk berikutnya, multiakun, merge dan deployment memerlukan mandat terpisah.
