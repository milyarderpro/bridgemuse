# 006 · Penutupan riset kelayakan BridgeMuse — 28 Desember 2026

**Putusan: layak untuk pengembangan MVP.** Riset konsep selesai. Bukan uji penerimaan aplikasi. Tidak ada bot tambahan, perubahan akun, gateway, deployment atau pengembangan layanan.

## 9A — Chat tidak terbuka · VALIDATED untuk kunjungan ulang

[Probe](monitor.cjs) memakai launcher 003, profil M1, prompt Inggris sintetis. Jangan jalankan rutin: membuat dua side chat. A diminta membuat lagoon93.csv. Setelah URL permanen, marker pesan dan Stop terdeteksi, gunakan tab yang sama untuk B. Saat B aktif, penanda A di luar pesan terlihat, tetapi tidak ada jawaban akhir atau kartu file A di area pesan B. Setelah kembali ke A, teks LAGOON-FINISHED dan kartu lagoon93.csv ada. Kembali ke B, ID dan teks akhir identik. Puncak satu tab, exit 0. Browser dan lock lepas. File tidak diunduh ulang karena pertanyaan riset hanya keberadaan hasil, bukan transfer.

Tidak diketahui kapan A tepatnya selesai. Penanda luar bisa berupa nama file atau teks ringkasan; tidak membuktikan notifikasi selesai. Rekomendasi: jadwalkan kunjungan bergilir untuk chat berpekerjaan aktif, percepat bila ada petunjuk, beri prioritas interaksi pengguna. Jangan pindah di tengah pengisian/upload. Chat tanpa pekerjaan diperiksa saat dipilih. Tidak menjamin pesan spontan pada chat diam diterima seketika.

## 9B — Isi berkembang · VALIDATED untuk sampel teks

MutationObserver mengelompokkan teks tidak kosong yang berbeda berdasarkan ID pesan assistant. B: satu ID, 30 versi teramati; 701 → 1390 unit panjang JS, semua versi memperpanjang versi sebelumnya. Versi pertama teramati bukan awal pasti streaming. Penanda GARDEN-FINISHED ada. Jangan hitung sebagai 30 pesan atau 30 token. Identitas stabil setelah pindah. Perubahan non-awalan, lampiran terlambat, edit Telegram dan pecahan teks panjang tetap skenario integrasi.

## 9C — Telegram · referensi, bukan uji live

[Bot API](https://core.telegram.org/bots/api#createforumtopic), [editMessageText](https://core.telegram.org/bots/api#editmessagetext), [hasil 005](../005-mirror/README.md). Kode Hermes terpasang: `gateway/session_dm_threads.py` membedakan percakapan per thread; `gateway/run.py` menangani General tanpa ID atau ID 1. Validasi perilaku itu saat integrasi, jangan arahkan topik yang tidak dikenal ke main. Simpan rute bot, chat, topik, profil, percakapan dan pasangan ID pesan. Bedakan penciptaan topik oleh pemilik dari pengaitan chat lama. Tidak ada bot uji khusus yang dibutuhkan untuk riset.

## 9D — Hermes · referensi, bukan callback live

[Webhook resmi](https://hermes-agent.nousresearch.com/docs/user-guide/messaging/webhooks) dan implementasi `gateway/platforms/webhook.py` pada instalasi lokal. Webhook dapat memicu run baru. `mirror_to_session` menambahkan respons ke transkrip tujuan; bukan mekanisme menjamin giliran lama berlanjut. Kandidat: notifikasi per tugas bertanda tangan V2 dengan timestamp dan ID peristiwa unik, rute peminta dari catatan Bridge, bukan keluaran Muse. Agen mengambil hasil dengan ID tugas terotorisasi. Pertahankan akses status manual bila callback gagal. Tidak mengaktifkan webhook atau membuka endpoint.

## 9E — Evaluasi akhir

> Rekomendasi berikut berasal dari fase riset. Skenario gabungan bukan syarat FT01. Gunakan [peta persyaratan](../../../docs/PRD.md#peta-persyaratan) dan [rencana fitur](../../../docs/CONTEXT.md) untuk menentukan cakupan uji.

Pertahankan blueprint satu layanan dan satu tab per profil. Tidak perlu komponen tambahan untuk riset. Uji integrasi pertama saat development: bot Muse pertama yang disiapkan pemilik dalam lingkungan uji, dua topik, pesan berkembang, tombol, lampiran, restart dan hasil terlambat. Uji MCP/callback di sesi terisolasi, jangan gunakan bot Hermes aktif. Uji lintas profil dan beban hanya saat disetujui. Risiko sisa: perubahan DOM, jeda kunjungan ulang, identitas sesi callback dan konfirmasi pengiriman yang hilang. Tidak menjamin exactly-once lintas layanan.
