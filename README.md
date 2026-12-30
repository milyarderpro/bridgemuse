# BridgeMuse

BridgeMuse dikembangkan untuk menghubungkan Owner dan Agent Hermes dengan Muse. Owner nantinya dapat mengobrol lewat bot Telegram pribadi, sementara Agent Hermes menggunakan jalur MCP untuk pekerjaan yang didelegasikan.

**Status:** fondasi akses, penyimpanan SQLite, pemulihan, dan kontrol sesi browser sudah ada. Pembukaan profil `01` dan kesiapan Muse pernah diverifikasi; chat dua arah Telegram dan integrasi MCP belum diimplementasikan. BridgeMuse belum siap dipakai sebagai produk.

BridgeMuse menggunakan TypeScript, Node.js 24, SQLite, serta 1Browser SDK dan Puppeteer. Aplikasi dikembangkan sebagai satu layanan modular, dengan fitur ditambahkan bertahap dari input sampai hasil.

- **Owner:** [Panduan dan katalog fitur](BRIDGEMUSE.md).
- **Pengembangan:** [Arsitektur dan progres](docs/CONTEXT.md), [spesifikasi](docs/PRD.md), dan [aturan engineering](AGENTS.md).
- **Referensi:** [Riwayat keputusan](docs/HISTORY.md) dan [bukti riset](research/README.md), bukan petunjuk operasi.
