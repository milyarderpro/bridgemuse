> **ARSIP — referensi historis saja.** Instruksi, izin dan status di dokumen ini tidak berlaku untuk pekerjaan baru.

# Proposal

## Why

Satu putaran Telegram–Muse pernah berhasil, tetapi pengiriman dan kelanjutan setelah gangguan belum andal melalui aplikasi standar. FT01 menghubungkan keduanya agar Owner bisa melanjutkan percakapan yang sama tanpa membuka desktop atau mengulang permintaan saat koneksi putus.

## What Changes

- Hubungkan General pada satu bot privat milik Owner ke main chat Muse profil `01`. Hanya pesan teks baru dari rute sah yang menjadi instruksi.
- Cerminkan pesan Muse, termasuk progres, koreksi, teks panjang dan hubungan balasan yang dikenali. Bedakan indikator mengetik dari pesan layanan.
- Tolak pesan tanpa antrean saat chat terkunci. Terima pesan berikut saat chat siap meskipun hasil lama masih ditunggu; pertahankan kaitan setiap hasil dengan permintaan asal.
- Pulihkan percakapan dan pengiriman setelah gangguan tanpa mengulangi aksi yang belum pasti atau membalas ulang riwayat.
- Batas: tidak mencakup tombol pilihan, file, topik tambahan, `/main`, MCP, pengelolaan banyak akun atau penjadwalan lintas chat.

## Capabilities

### New Capabilities

- `telegram-text-chat`: percakapan teks dua arah yang privat, berurutan dan bisa dilanjutkan antara General dan main chat Muse.

### Modified Capabilities

Tidak ada spesifikasi OpenSpec lama yang berubah.

## Impact

- Tambahkan pintu masuk layanan, alur messaging dan adaptor Telegram dengan grammY long polling. Tidak perlu membuka endpoint publik.
- Pertahankan sesi 1Browser dan SQLite. Deklarasikan `puppeteer-core` langsung di aplikasi, bukan melalui dependensi transitif SDK. Ikuti [rencana perbaikan FT01](../../../docs/FT01.md). Perluas adaptor Muse, korelasi pesan, aturan klaim aksi dan pemulihan sesuai kebutuhan, tanpa mengubah kontrak rute lain.
- Acuan: [kartu FT01](../../../../BRIDGEMUSE.md#ft01), [PRD](../../../docs/PRD.md) dan [alur penerimaan VS1–VS3](../../../docs/CONTEXT.md). Uji nyata perlu izin tersendiri dan lingkungan nonproduksi.
