# 005 — Mirror satu tab dan pemulihan M1 · 28 Desember 2026

## Verdict: PARTIAL — layak untuk prototipe, bukan validasi produksi

SDK + Puppeteer, launcher 003, Xfce :90, chat sintetis Inggris. `probe.cjs` konsol uji manual, **jangan jalankan otomatis**: mengirim prompt dan menerima perintah operator. `recover.cjs`, `nav*.cjs`, `select.cjs` memakai checkpoint privat sementara (mode 600 di scratch), bukan fixture permanen. Tidak perlu browse CLI atau MCP tambahan. Tidak mengubah konfigurasi bot.

| Fase | Uji dan hasil | Batas |
|---|---|---|
| 7A | `[data-message-id]`, `data-message-role` user/assistant, `data-message-turn-id`. A: 3 ID bertahan setelah A→B→A; setelah pilihan 5 ID bertahan saat restart. A+B awal 9 ID berbeda. | Satu giliran bisa berisi beberapa pesan. Belum membuktikan ID universal, edit/stream panjang atau pesan di luar layar. |
| 7B | `Chats` dari main → `[data-testid="hatch-thread-row"]` → klik DOM pada baris uji unik → URL A, marker dan 5 ID cocok. Klik koordinat dua kali gagal pada percobaan terpisah. Judul halaman sama, tidak ditemukan href langsung ke chat uji. | Jangan petakan hanya dari judul. Verifikasi ID setelah membuka. Belum uji paginasi, duplikat judul, rename/hapus. |
| 7C | A: pilihan Amber/Indigo aktif setelah keluar dan kembali. Hanya klik Indigo pada ID pesan asli. Jawaban Indigo-928. Kedua tombol tetap terlihat tetapi disabled dan aria-disabled=true, termasuk setelah restart. | Cek status, jangan hanya cek keberadaan. Belum multi-pilih, approval atau callback Telegram. |
| 7D | Sampel 300 ms: pesan user → Stop aktif → jawaban sudah terlihat saat Stop masih aktif → Stop hilang. B: satu permintaan menghasilkan beberapa baris assistant dan mint.csv. | Tidak dapat menyimpulkan mekanisme subagent atau task ID. Bedakan pesan, status pekerjaan dan file. |
| 7E | Satu tab sepanjang sampel termasuk kembali ke A dan B. Dua sampel total PSS proses 1browser 884118 dan 856795 KiB. Pemilih profil bisa tampak saat startup. | Bukan benchmark. Tidak terbukti ada notifikasi otomatis untuk chat tidak aktif. |
| 7F | [Telegram Bot API](https://core.telegram.org/bots/api#createforumtopic): topik privat, izin pengguna membuat topik, forum_topic_created, message_thread_id, callback_query, tautan topik tersedia. Simulasi lokal di bawah. | Belum bot nyata. Jangan anggap peristiwa pembuatan topik selalu mendahului pesan pertama. |
| 8 | Di B, setelah MBREC-593 terlihat dan Stop aktif, tutup browser uji normal. Proses nihil dan lock lepas. Jalankan proses baru tanpa login atau kirim ulang. Sampel pertama nol pesan, berikutnya 1 permintaan, FOREST-1000 dan kartu. 4 ID lama B tetap, 8 ID total tetap setelah B→A→B. [forest.csv](forest.csv) diunduh; Python memvalidasi 80 baris kuadrat dan kubik. | Bukan crash paksa atau reboot. Tidak membuktikan saat persis backend selesai. UI kosong sesaat bukan alasan kirim ulang. |

`python3 local.py`: uji SQLite sementara memakai file CSV, WebP dan MP4 nyata, dua bot logis, tiga rute, nomor topik sama lintas bot. Duplikat pekerjaan diabaikan, penulisan pertama ke direktori tak tersedia gagal. Setelah membuka ulang database dan memperbaiki tujuan, tiga file identik per byte. Putaran berikutnya tidak mengubah waktu tulis. Bukan transaksi Telegram; kegagalan sesudah pengiriman sebelum konfirmasi belum teratasi.

## Fase 9 — rekomendasi sementara

Pertahankan satu tab per profil. Antrekan kunjungan chat yang masih punya pekerjaan, periksa ulang tujuan sebelum aksi, simpan ID pesan beserta versi isi dan status file. Jangan kirim ulang jika belum pasti diterima. Beri prioritas pada jawaban interaktif. Jangan menyalin prompt atau aktivitas sidebar sebagai respons. Uji berikut: bot privat khusus dengan Topics, ikat chat lama tanpa duplikat, callback setelah pindah topik, hasil terlambat, dan pemulihan di tengah pengiriman. Uji terpisah untuk perubahan pesan, notifikasi lintas chat dan callback Hermes. Tidak ada perubahan blueprint atau implementasi produksi.
