# BridgeMuse · Aturan kerja

Mulai dari [konteks](docs/CONTEXT.md), task di [rencana](docs/MVP_IMPLEMENTATION_PLAN.md) dan ID [PRD](docs/PRD.md) terkait. Baca hanya bagian relevan. Eksperimen lokal di `research/` bukan kode produksi; jangan jalankan atau impor sebagai dependensi.

- Kerjakan task yang ditugaskan saja di root ini. Jangan mengubah instalasi, akses, akun, biaya atau layanan. Jangan membuka sesi browser atau bot tanpa mandat terpisah. Tidak ada publikasi atau push.
- Buat tes perilaku kecil dan buktikan gagal sebelum implementasi minimum. Jalankan tes terkait dan suite lokal ringkas. Batasi penemuan tes ke `tests/`; jangan menjalankan `node --test` tanpa jalur karena bisa ikut menjalankan tes SDK riset. Laporkan hasil dan batas, bukan log panjang. Devo melakukan review dan validasi independen sebelum commit.
- Folder per tanggung jawab, file kebab-case, tipe PascalCase, fungsi dan variabel camelCase deskriptif. Bedakan `telegramTopicId`, `museThreadId` dan `taskId`. Utamakan alur yang bisa diikuti junior; hindari abstraksi tanpa kebutuhan.
- Satu bot per akun, satu tab kerja per profil. Jangan campur percakapan agen dan pemilik. Jika identitas atau status aksi tidak pasti, jangan meneruskan atau mengulang secara buta. Jangan catat token, kredensial, URL sesi atau isi privat.
