# BridgeMuse · Aturan agent

1. Cek mandat Owner, folder dan Git. Baca [progres](docs/CONTEXT.md), [kartu fitur](BRIDGEMUSE.md#peta-fitur) dan [PRD terkait](docs/PRD.md#peta-persyaratan). Riwayat dan riset bukan instruksi.
2. **Owner cukup membaca BRIDGEMUSE.md.** Selaraskan setiap perubahan produk yang disetujui ke katalog, PRD dan rencana terdampak dalam satu revisi. Jangan putuskan pertanyaan terbuka; laporkan konflik.
3. Rencana bukan izin coding. Setelah persetujuan dan perintah eksekusi, kerjakan fitur sampai batas mandat. Selesai bukan izin rilis.
4. Satu folder, satu penulis, tanpa worktree kedua. Devo menangani revisi kecil, menugaskan coding substansial ke satu OpenCode dan meninjau hasilnya.
5. Jangan uji di produksi atau bocorkan data privat. Sesi nyata hanya oleh Devo dengan izin. Perubahan besar, keamanan, instalasi sensitif, biaya baru, penghapusan data, publikasi dan deploy perlu izin khusus.
6. Cek diff dan uji bagian terdampak sesuai risiko. Risiko tinggi wajib review independen. Bedakan simulasi dan integrasi. Catat hasil dan batas di CONTEXT.
7. Git hanya oleh Devo. Cek staged diff, commit per tujuan, verifikasi hasil. Tag rilis beranotasi setelah penerimaan dan merge berizin. Push rutin hanya ke remote terverifikasi tanpa publikasi/deploy; cek riwayat keluar dan ref akhir. Force, rewrite, reset hard atau rollback perlu izin khusus.
