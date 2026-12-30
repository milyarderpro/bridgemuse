# BridgeMuse · Buku kerja riset Devo

**28 Desember 2026 · Fase 9/9 — riset kelayakan selesai.** [Evaluasi akhir](spikes/006-final/README.md) merangkum bukti historis, bukan kriteria penerimaan aplikasi. Untuk pekerjaan saat ini, mulai dari [fitur](../BRIDGEMUSE.md#peta-fitur), [persyaratan](../docs/PRD.md#peta-persyaratan) dan [progres](../docs/CONTEXT.md).

## Titik lanjut

Tidak ada prasyarat bot tambahan atau fase riset berikutnya. Bila implementasi diminta, gunakan hasil yang sudah terbukti. Validasi Telegram, MCP/callback, multiakun dan kegagalan pengiriman nyata adalah pekerjaan integrasi, bukan pekerjaan pemilik selama riset. [005](spikes/005-mirror/README.md) memuat uji restart dan retry lokal.

## Status dan bukti

| Fase | Yang sudah diketahui | Sisa / batas bukti |
|---|---|---|
| 1. Sesi SDK | [001](spikes/001-session/README.md) Login ulang tidak diperlukan pada uji M1. [003](spikes/003-windows/README.md) memperbaiki jendela berlebih. | Belum diuji pascareboot. |
| 2. Antarmuka | Chats, Activity, Library, Approvals dan kontrol file terlihat. | Belum semua fungsi dipetakan. |
| 3. Side chat | [002](spikes/002-sidechat/README.md) Chat baru, ID permanen, revisi dan buka ulang berhasil. | `/thread/new` sementara, jangan jadikan ID. |
| 4. Siklus tugas | Pertanyaan bisa muncul sebagai pilihan Text/CSV setelah Stop hilang. | Belum ada penanda akhir universal atau bukti semua tugas memakai subagent. |
| 5. Paralelisme | Dua halaman M1 menunjukkan Stop bersamaan. | Bukan bukti batas server, multiakun atau performa. |
| 6. Monitoring | Ringkasan Activity dapat muncul di chat lain. | Cocokkan jawaban dengan pesan, jangan pindai seluruh halaman untuk hasil. |
| 7. Lampiran | [CSV](spikes/002-sidechat/csv-LxwXHP/orchid2.csv) dan [media M1](spikes/004-media/README.md): PNG+MP4 dikirim bersama; teks→WebP dan gambar→MP4 berhasil diunduh dan diverifikasi. | Telegram dan Hermes belum diuji end-to-end. Gerakan video kurang jelas. |
| 8. Recovery | Restart browser normal saat aktif dan retry lokal lulus. | Crash paksa dan pengiriman nyata belum diuji. |
| 9. Evaluasi | [006](spikes/006-final/README.md): kunjungan ulang dan streaming satu tab teramati, referensi Telegram dan Hermes diperiksa. | Integrasi nyata masuk development. |

## Lokasi referensi

Skrip dan contoh yang dirujuk laporan tersedia di `research/spikes/`. Ini bukti historis untuk dibaca, bukan perintah eksekusi. Beberapa skrip mengandalkan checkout SDK lokal `001-session/sdk/` yang bukan bagian Git. `003-windows/live-launch-smoke.mjs` juga mengacu pada modul identitas M1 lama yang sudah tidak ada di aplikasi saat ini. Untuk jalur aplikasi, lihat [titik masuk teknis](../docs/CONTEXT.md#titik-masuk-teknis). Menjalankan skrip pada sesi nyata memerlukan [izin tersendiri](../AGENTS.md).

## Kondisi eksperimen 28 Desember 2026

- Devo mengendalikan browser sendiri pada profil yang saat itu bernama `M1`. Pesan uji berbahasa Inggris; OpenCode tidak digunakan. Subagent Hermes dibatasi pada review atau riset tanpa akses akun. Rahasia, isi chat pribadi dan URL sesi tidak dicatat dalam laporan.
- [Launcher eksperimen 003](spikes/003-windows/launch-m1.cjs) menggunakan konstruktor internal SDK 0.2.0 dan membuka profil satu kali di Xfce `:90`, lalu memakai ulang halaman. Eksperimen memakai `~/.config/muse-bridge-vnc/1browser`, bukan `~/.config/1browser`, dan dihentikan bila ada halaman tak dikenal. Lihat [hasil 003](spikes/003-windows/README.md). Profil operasional aplikasi sekarang bernama `01`; `M1` adalah nama milestone.

## Pencatatan eksperimen

Tiap eksperimen baru: satu folder bernomor di `spikes/` berisi pertanyaan, kondisi, metode, hasil aktual, bukti aman, batasan dan putusan. Perbarui tabel dan titik lanjut di sini. Koreksi eksperimen yang sama di laporan asal. Jangan ulangi pengujian yang sudah lulus tanpa perubahan relevan.

## Catatan alat saat riset

Saat riset, `onebrowser-devtools` (`@the1browser/onebrowser-mcp@1.5.4`) terpasang untuk Devo, stdio terhubung dan 49 tools terdeteksi. Mode attach `http://127.0.0.1:9222`, statistik penggunaan dan CrUX dinonaktifkan, redaksi header sensitif aktif. Saat instalasi belum ada listener browser pada port tersebut. Riset M1 memakai SDK, bukan MCP; alat tersebut bukan dependensi aplikasi.

## Matriks historis eksperimen awal (bukan nomor fase)

Pisahkan observasi tanpa mengirim pesan dari uji aktif yang membuat chat dan memakai kuota. Gunakan hanya profil `M1`, chat uji baru bertanda unik dan file sintetis kecil. Jangan membaca isi chat pribadi, menyimpan cookie/token, menghapus data, mengubah profil, atau mengganggu sesi aktif. Tidak ada uji beban, reboot, atau generasi media berbiaya tanpa izin terpisah. Eksperimen terisolasi dari aplikasi dan layanan produksi.

| Urutan / risiko | Kondisi dan tindakan | Bukti lulus dan keputusan desain |
|---|---|---|
| 1. Sesi / kritis | Periksa kompatibilitas SDK, direktori data dan konflik browser. Jika aman, buka `M1` melalui SDK; periksa halaman Muse dan catat kebutuhan interaksi manual. | Profil benar, Muse masih login, tidak perlu menyalakan port tetap atau klik Allow berulang. Jika gagal, berhenti. Jangan mulai uji aktif. |
| 2. Status / kritis | Pada chat uji, bandingkan balasan singkat, tugas bertahap dan permintaan klarifikasi. Amati urutan pesan, indikator aktivitas, tombol aksi, penanda hasil dan perubahan setelah berpindah chat. | Kaitkan instruksi dengan respons spesifik; bedakan tanda terima, delegasi, progres, pertanyaan, kegagalan dan hasil akhir. Jangan simpulkan selesai hanya karena teks berhenti berubah. Jika ambigu, usulkan status perlu diperiksa. |
| 3. Paralelisme / tinggi | Beri chat A dan B penanda berbeda. Jalankan A lalu B sebelum A selesai. Uji satu tab bergantian dahulu, bandingkan tab terpisah bila perlu. Kembali ke A untuk revisi. | Catat apakah benar ada pekerjaan tumpang tindih atau antrean di Muse, apakah status chat tidak aktif terlihat, ID chat/pesan stabil dan hasil tidak tertukar. Ukur RAM/CPU, waktu respons dan keterlambatan deteksi; pilih cara paling ringan yang tetap andal. |
| 4. File / tinggi | Kirim CSV kecil bertanda unik, minta ringkasan dan file olahan. Bandingkan waktu teks selesai dengan kesiapan unduhan. Buka kembali chat uji. | Isi unduhan dapat dibaca dan cocok dengan instruksi; semua file terkait ke pesan yang benar, termasuk yang menyusul. Bedakan file belum siap dari tugas gagal. Dukungan gambar/video tidak disimpulkan dari CSV. |
| 5. Pemulihan / tinggi | Hentikan pemantau uji setelah pesan diterima, bukan browser pemilik. Sambungkan kembali, cari instruksi dan hasil yang terlewat. Simulasikan kegagalan pengiriman hasil secara lokal. | Temukan kembali chat dan hasil tanpa mengirim ulang prompt. Ulangi hanya pengiriman yang gagal. Bila penerimaan instruksi meragukan, tandai untuk diperiksa. |

**Batas bukti:** `M1` saja tidak membuktikan paralelisme antarprofil. Validasi lintas akun menunggu profil kedua yang diizinkan. Callback ke agen dan sesi Hermes yang tepat, pemisahan akses pengguna, serta pengiriman Telegram perlu uji integrasi terpisah. Jangan menandai lulus dari observasi browser saja.

**Hasil riset:** catat per skenario kondisi, tindakan, hasil teramati, bukti tersanitasi, keterbatasan dan putusan (lulus / sebagian / gagal / belum diuji). Temuan tetap di research; hanya keputusan produk yang disetujui masuk katalog dan PRD. Hindari mengulang pengujian yang sudah memberi jawaban jelas.

## Riwayat riset dari revisi terdahulu (historis, bukan status terkini)

- **28 Desember 2026 · R13** — Perbaikan jendela berlebih diprioritaskan sebelum meneruskan Fase 8. Tidak mengubah instalasi 1Browser atau kode SDK.

- **28 Desember 2026 · R12** — Uji langsung M1 memvalidasi percakapan lanjutan, dua chat aktif, tombol pilihan dan CSV. Temuan URL sementara dan ringkasan lintas chat mengubah usulan routing.

- **28 Desember 2026 · R11** — Akses M1 melalui SDK dan persistensi sesi saat buka ulang lulus. Belum menguji pesan, unggahan, paralelisme atau reboot.

- **28 Desember 2026 · R10** — Login manual Muse di M1 dikonfirmasi pemilik. Yang belum terbukti adalah pemakaian sesi itu oleh SDK.

- **28 Desember 2026 · R09** — Profil M1 terverifikasi lewat SDK. Pisahkan kesiapan profil 1Browser dari status login Muse.

- **28 Desember 2026 · R08** — Pemilik menyetujui pembagian peran riset dan menetapkan bahasa Inggris untuk percakapan Muse di `M1`.

- **28 Desember 2026 · R07** — Menambahkan rencana eksplorasi berbasis bukti, batas validasi satu profil dan usulan fitur. Belum ada pengujian akun atau pengembangan aplikasi.

- **28 Desember 2026 · R06** — Usulan SDK sebagai jalur eksplorasi utama agar mengurangi langkah manual sekaligus memvalidasi integrasi yang akan dipakai MVP.

- **28 Desember 2026 · R05** — Membedakan alat riset interaktif `M1` dari SDK aplikasi dan MCP milik BridgeMuse.
