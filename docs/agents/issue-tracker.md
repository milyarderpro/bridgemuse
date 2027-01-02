# Issue tracker: GitHub

Gunakan `gh` untuk issue dan spesifikasi tugas. Sebelum operasi tulis pertama setiap sesi, cek `gh repo view --json nameWithOwner`. Jika hasilnya berbeda dari `milyarderpro/bridgemuse`, berhenti dan konfirmasi tujuan.

## Operasi

- Publikasikan tiket: `gh issue create --title "..." --body-file -` dengan isi dari stdin.
- Baca tiket: `gh issue view <n> --json number,title,body,labels,comments`.
- Cari tiket: `gh issue list --state open --label "<label>"`. Hilangkan filter label untuk semua kategori.
- Ubah label: `gh issue edit <n> --add-label "<label>"` atau `--remove-label "<label>"`.
- Beri komentar: `gh issue comment <n> --body "..."`. Saat menutup tiket, kirim alasan lewat komentar sebelum `gh issue close <n>`.

## Relasi tiket

Gunakan `gh issue create --parent <induk>` atau `--blocked-by <n>` jika didukung. Jika relasi tidak tersedia, awali isi tiket dengan `Part of #<induk>` atau `Blocked by: #<n>`. Tiket bebas hambatan saat semua penghambat sudah ditutup.

## Pull requests as a triage surface

**PRs as a request surface: no.**

Untuk nomor tanpa konteks, cek `gh pr view <n>` lalu `gh issue view <n>` jika nomor itu bukan PR.

## Wayfinder

Gunakan satu issue `wayfinder:map` dengan sub-issue `wayfinder:<tipe>` (research, prototype, grilling, task). Jika sub-issue tidak tersedia, gunakan daftar tugas di peta dan tautan `Part of` pada tiket.

Pilih tiket terbuka pertama sesuai urutan peta yang belum ditugaskan dan bebas hambatan. Klaim dengan `gh issue edit <n> --add-assignee @me`. Setelah memberikan jawaban dan menutup tiket, tambahkan ringkasan beserta tautannya di bagian `Decisions so far` pada peta.
