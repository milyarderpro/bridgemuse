# BridgeMuse

BridgeMuse dikembangkan untuk menghubungkan Owner dan Agent Hermes dengan Muse. Owner nantinya dapat mengobrol lewat bot Telegram pribadi, sementara Agent Hermes menggunakan jalur MCP untuk pekerjaan yang didelegasikan.

**Status:** fondasi akses, penyimpanan SQLite, pemulihan, dan kontrol sesi browser sudah ada. Pembukaan profil `01` dan kesiapan Muse pernah diverifikasi; [chat Telegram FT01](docs/FT01.md) sudah berjalan dalam uji terbatas, tetapi pemulihan dan stabilitas belum lulus. Integrasi MCP belum diimplementasikan. BridgeMuse belum siap dipakai sebagai produk.

BridgeMuse menggunakan TypeScript, Node.js 24, SQLite, serta 1Browser SDK dan `puppeteer-core` sebagai dependensi langsung. Aplikasi dikembangkan sebagai satu layanan modular, dengan fitur ditambahkan bertahap dari input sampai hasil.

- **Owner:** [Panduan dan katalog fitur](BRIDGEMUSE.md).
- **Pengembangan:** [Arsitektur dan progres](docs/CONTEXT.md), [spesifikasi](docs/PRD.md), dan [aturan engineering](AGENTS.md).
- **Referensi:** [Riwayat keputusan](docs/HISTORY.md) dan [bukti riset](research/README.md), bukan petunjuk operasi.
