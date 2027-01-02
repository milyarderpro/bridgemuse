# Relay teks Telegram ↔ Muse tanpa database

Ini salinan persis [relay](text-relay.mjs) dan [pengatur akses browser](serialize-browser-access.mjs) yang dipakai dalam uji nyata 3 Januari 2027. Uji pendahuluan berlangsung 2 Januari. Simpan keduanya sebagai pembanding. Kode aplikasi yang diimpor saat uji ada di `d5058996ecd0699088a7264267a6ef23c6732f5a` (merge #2), dengan Node 24 dan dependensi dari `package-lock.json`.

## Hasil yang bisa dibandingkan

| Uji | Hasil |
| --- | --- |
| Obrolan biasa tanpa penanda | Tiga pesan pendek diteruskan dan tiga balasan kembali. Setelah perbaikan `alignTexts`, riwayat lama tidak ikut terkirim lagi. |
| Riset teks dan percakapan lanjutan | Satu prompt 796 karakter, dua pesan lanjutan, lalu laporan 12.997 karakter. Telegram mengonfirmasi empat bagian. Pembagian ulang teks di Muse menghasilkan 4.096 + 4.096 + 4.096 + 709 karakter. |
| Muse idle | Pada uji pendahuluan, `wakeIfIdle` mengubah idle menjadi connected dalam 3.879 ms. Prompt muncul di Muse; pembaca versi awal gagal meneruskan balasan. Relay di sini memakai pembaca teks yang berbeda. |
| Riset A saat mengirim B | Pada uji pendahuluan dengan penanda, Muse menerima B saat riset aktif. Telegram menerima progres A, jawaban B, lalu hasil A. Relay di sini tidak mensyaratkan penanda. |

## Membandingkan setelah merge

1. Periksa integritas kedua skrip dari direktori ini dengan `sha256sum -c` dan daftar di bawah. Salinan ini sengaja mempertahankan path absolut VPS uji. Di lokasi lain, sesuaikan path pada salinan kerja saja.
2. Periksa perubahan dependensi dengan `git diff d505899 HEAD -- src package-lock.json`. Skrip mengimpor modul langsung dari instalasi aktif. Menjalankan skrip lama dengan modul baru tidak mengembalikan versi lama.
3. Bandingkan **entry point yang akan dipakai** dengan relay ini pada bot privat dan profil uji yang sama, satu proses dalam satu waktu. Gunakan teks biasa. Periksa bahwa pesan baru masuk sekali, balasannya kembali tanpa riwayat lama, dan laporan panjang sampai dalam jumlah bagian yang sesuai. Catat commit, entry point, hasil dan tahap kegagalan tanpa menyimpan isi chat.

```text
5eb01f5b9f99ec5d7c0f35ff6855b714081ddc4c05e8c411446a7fffa96b3f0c  text-relay.mjs
0e8c4975c10a82674a879c22c2b1aecce86fedd24cad3919f6f10998a0e05e3c  serialize-browser-access.mjs
```

## Menjalankan referensi di VPS uji

Gunakan root repo, konfigurasi privat yang sudah ada, sesi Muse yang sudah login dan antrean Telegram kosong. Hentikan penerima lain sebelum menjalankan perintah ini. Tunggu `READY` sebelum mengirim pesan.

```sh
env -u DEBUG -u NODE_DEBUG -u NODE_OPTIONS -u NODE_TLS_REJECT_UNAUTHORIZED \
  /usr/bin/flock -n /tmp/opencode/bridgemuse-ft01-live-session.lock \
  /usr/bin/flock --nonblock --no-fork src/cli/open-profile.ts \
  .tools/node24/bin/node research/spikes/007-text-relay/text-relay.mjs
```

Skrip berhenti setelah 30 menit. Ia membaca teks asisten yang terlihat, memakai teks sebelumnya sebagai patokan dan menyimpan bukti kirim Telegram di memori untuk mengedit jawaban yang bertambah. Pengamatan dan pengiriman bergantian memakai browser agar pembaca tidak menganggap draf yang sedang dikirim sebagai gangguan. Tidak ada pemulihan setelah restart. Jika patokan hilang, pembacaan ditunda. Jika Muse belum siap saat startup, skrip bisa berhenti sebelum menerima pesan. Gunakan `READY` dan hasil kirim, bukan exit code saja, untuk menilai uji.
