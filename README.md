# BridgeMuse

BridgeMuse dikembangkan untuk menghubungkan Owner dan Agent Hermes dengan Muse. Owner nantinya dapat mengobrol lewat bot Telegram pribadi, sementara Agent Hermes menggunakan jalur MCP untuk pekerjaan yang didelegasikan.

**Status:** Aplikasi saat ini membuka SQLite saat `npm start`. [Relay teks FT01](BRIDGEMUSE.md#ft01) sudah berhasil dalam uji langsung dengan [skrip pembanding tanpa database](research/spikes/007-text-relay/README.md). [#15](https://github.com/milyarderpro/bridgemuse/issues/15) menargetkan relay harian tanpa membuka SQLite. Typing, label bagian dan pemulihan tanpa restart masih perlu diuji di jalur aplikasi. Integrasi MCP belum diimplementasikan.

BridgeMuse menggunakan TypeScript, Node.js 24, SQLite, serta 1Browser SDK dan `puppeteer-core` sebagai dependensi langsung. Aplikasi dikembangkan sebagai satu layanan modular, dengan fitur ditambahkan bertahap dari input sampai hasil.

- **Owner:** [Panduan dan katalog fitur](BRIDGEMUSE.md).
- **Pengembangan:** [GitHub Issues](https://github.com/milyarderpro/bridgemuse/issues) dan [aturan engineering](AGENTS.md).
