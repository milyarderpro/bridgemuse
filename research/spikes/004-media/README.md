# 004 · Media Muse via M1 — 28 Desember 2026

Protokol manual dengan SDK dan Puppeteer, satu jendela, satu side chat uji. `media.cjs` adalah eksperimen interaktif, bukan aplikasi atau tes regresi otomatis. Jangan jalankan ulang: mengirim prompt. Jangan menganggap isi sidebar Activity sebagai respons percakapan.

## Bukti

- **Masukan gabungan:** unggah [PNG](sample.png) dan [MP4](sample.mp4) bersamaan, tunggu dua kontrol Remove attachment lalu kirim. MP4 sintetis H.264 480×320, 3 detik. Muse mengenali persegi kuning di atas biru tua dan perubahan merah → hijau dengan benar tanpa deskripsi warna di prompt. Kontrol video lain sudah ada sebelum hasil; jangan ambil video pertama dari seluruh halaman.
- **Gambar:** prompt Inggris membuat perahu layar biru di danau peach. Klik kartu hasil → tunggu versi penuh → More options → Save. [WebP asli](sailboat.webp) 1792×1344, 435142 byte, berhasil didekode dan diperiksa visual. Pratinjau chat hanya 498×374. Bukan screenshot. Berbeda dari menu Download pada CSV.
- **Video:** instruksi lanjutan untuk menggerakkan perahu, tanpa musik atau audio. Ada pesan progres dan fase `Stop task` ketika `Stop` biasa sudah hilang. Jangan jadikan hilangnya Stop satu-satunya syarat selesai.

- **Video diunduh dan diverifikasi:** thumbnail video di chat berupa gambar. Buka kartu durasi pada respons yang benar → tunggu video → More options → Save. [MP4](sailboat.mp4) H.264 960×720, 120 frame, 5 detik, 2659875 byte, tanpa stream audio. Decode ffmpeg penuh lulus. [Sampel frame](frames.jpg) cocok dengan perahu. Ada perbedaan piksel, gerakan visual tidak jelas; lulus transfer, bukan jaminan kualitas gerak. Jangan hardcode ukuran thumbnail, urutan tombol atau nama dalam skrip uji. Satu jendela ditutup normal.

## Kontrak pengiriman yang perlu diuji saat integrasi

Simpan file sumber privat per tugas, cek jenis via decoding, ukuran, dimensi, durasi dan keterbacaan sebelum menandai siap. Ikat ke pemohon, profil, ID percakapan dan pesan. Bedakan input, preview, avatar dan hasil final. Jika pengiriman gagal, ulangi pengiriman dari file tersimpan, bukan generasi. Agen mendapat referensi file terotorisasi dan metadata, bukan URL sesi browser.

[Telegram Bot API standar](https://core.telegram.org/bots/api#sending-files): [getFile](https://core.telegram.org/bots/api#getfile) maksimal 20 MB untuk unduh input oleh bot. Upload multipart dari bot: foto 10 MB, file lain 50 MB. Kriteria pengiriman mengikuti [blueprint §4](../../../docs/BLUEPRINT.md): uji kesetaraan jenis media, caption, urutan pesan dan tombol asli, tanpa tombol tambahan. Batas ukuran dan format tetap perlu diuji. Belum ada uji end-to-end Telegram atau MCP BridgeMuse.
