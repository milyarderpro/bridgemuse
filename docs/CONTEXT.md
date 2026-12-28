# BridgeMuse — konteks proyek

**Mulai sesi:** baca [blueprint produk](BLUEPRINT.md) untuk keputusan MVP dan [buku kerja Devo](../research/README.md) untuk status, batas izin, bukti eksperimen dan titik lanjut. Perbarui hanya dokumen yang relevan. Riset kelayakan 9/9 selesai. Tidak perlu bot tambahan untuk riset. Baca [PRD](PRD.md) untuk perilaku dan [rencana implementasi](MVP_IMPLEMENTATION_PLAN.md) untuk status task. Awal M1 terbatas pada fondasi lokal. Muse4AI tetap terpisah.

**Penamaan:** BridgeMuse untuk produk; `bridgemuse` untuk repo, paket, CLI dan MCP; `bridgemuse.service`, `bridgemuse.db`, awalan `BRIDGEMUSE_`. Bot: BridgeMuse + nama akun. Jangan ubah nama sistem Virtual-Desktop.

## Batas penyimpanan proyek

Gunakan `/home/admin/Workspace/Projects/bridgemuse/` sebagai satu-satunya root kerja proyek, termasuk untuk OpenCode. Simpan kode, tes, dokumentasi, riset dan artefak proyek di subfolder sesuai fungsi. Jangan menyebar file ke home, root Workspace, folder agen atau proyek lain. Pisahkan data runtime dari kode dan Git. Jangan campur pekerjaan lama, Muse4AI, profil browser atau kredensial dengan source MVP. Jangan pindahkan, hapus atau arsipkan pekerjaan lama tanpa izin pemilik.

## Workflow development MVP

Pemilik menyetujui alur per milestone: Devo menyusun PRD dan rencana, OpenCode mengimplementasikan per tugas, Devo meninjau perubahan dan menguji hasil secara mandiri sebelum mencatat progres dan commit. Jaga waktu dan token: ringkas hasil tes, buka log rinci hanya untuk kegagalan, hindari pengulangan uji live tanpa perubahan relevan. Integrasi layanan nyata dan deployment tidak termasuk langkah lokal awal.

### Standar keterbacaan untuk OpenCode dan review Devo

- Junior programmer harus bisa menemukan fitur, mengikuti alur dari input sampai hasil, dan menemukan tes terkait tanpa penjelasan lisan. Ini kriteria penerimaan setiap perubahan kode.
- Kelompokkan folder berdasarkan tanggung jawab. Ikuti konvensi proyek secara konsisten; jangan membuat lapisan tambahan, folder kosong atau file serba guna tanpa kebutuhan. Pisahkan skrip riset dari kode aplikasi.
- Gunakan nama yang menjelaskan tujuan. Bedakan `telegramTopicId`, `museThreadId` dan `taskId`; gunakan kata kerja untuk fungsi seperti `sendMessageToMuse`. Hindari singkatan tidak jelas dan nama generik seperti `processData`.
- Satu fungsi menangani satu tujuan. Utamakan alur langsung, kondisi kegagalan yang jelas, dan komentar singkat untuk alasan atau batasan yang tidak terlihat dari kode. Hemat token lewat konteks dan log terarah, bukan dengan memadatkan kode.
- Saat review, periksa bagian yang berubah terhadap standar ini dan perilaku yang diminta. Perbaiki ketidakjelasan sebelum commit tanpa merombak bagian di luar lingkup.

## Catatan konsep awal — historis, bukan perluasan MVP

- Pemilik ingin ngobrol langsung dengan Muse AI lewat bot Telegram proyek.
- Rencana lanjutan: web app BridgeMuse yang bisa diakses lewat Tailscale tanpa masuk XRDP untuk pemakaian sehari-hari. Belum ada implementasi web app atau perubahan jaringan.
- Hermes boleh memberi Muse tugas, bukan sebaliknya. Muse hanya pekerja.
- Bot pribadi Devo terpisah dari bot proyek Muse.
- Pertimbangkan API atau automasi yang diizinkan dan VPS 24 jam. Pada saat arahan awal, arsitektur belum diputuskan.
