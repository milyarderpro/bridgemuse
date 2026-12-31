# BridgeMuse · Rencana dan progres teknis

**FT01 dalam pengembangan.** [Prioritas dan status produk](../BRIDGEMUSE.md#peta-fitur) dikelola di katalog Owner. Di sini hanya ada rencana dan bukti kerja untuk fitur yang dipilih, bukan daftar prioritas kedua.

**Titik awal:** M1 dan Tahap A ada di `main` (`597b7b1`). Pembukaan profil `01`, kesiapan Muse dan penutupan normal sudah diuji. Alur Telegram ↔ Muse belum terbukti di aplikasi. [Riwayat teknis](HISTORY.md) · [Aturan kerja](../AGENTS.md)

**Katalog R30:** Satu kode tetap untuk satu kemampuan pengguna, tanpa subfitur. Perubahan prioritas tidak mengubah kode. Gunakan [peta penerimaan](PRD.md#peta-persyaratan) untuk membedakan hasil mandiri dan uji gabungan, serta [pemetaan lama ke baru](HISTORY.md#keputusan-produk) saat membaca catatan sebelum R30. Arsitektur R29 tetap berlaku.

**Perapian sebelum development fitur:** fondasi tetap di tempatnya. Tes SQLite/recovery dan lock CLI tidak lagi bergantung pada `storage/` atau launcher aktif; SQL, API store dan aturan klaim tidak berubah. Node 24.24.0: typecheck dan 154 tes lokal lulus, tanpa browser atau integrasi nyata. Saat alur chat diimplementasikan, cocokkan guard tugas terdahulu pada `claimAction` dengan R01.3: pekerjaan latar tidak boleh menghalangi chat yang masih menerima pesan. [Catatan perapian](HISTORY.md#perapian-repository-sebelum-development-fitur).

Saat Owner meminta rencana, gunakan satu bagian untuk fitur pilihan: hasil, batas, ketergantungan yang belum tersedia, urutan alur dan bukti penerimaan. Bedakan rancangan, persetujuan dan mandat eksekusi.

## Arsitektur Hybrid Feature-Based

**Satu aplikasi modular.** Vertical slice menentukan urutan pengerjaan dari input sampai hasil. Folder menentukan tempat aturan dan integrasi dirawat. Satu slice boleh menyentuh beberapa modul; satu modul bisa dipakai banyak fitur.

| Lokasi di `src/` | Tanggung jawab | Kondisi |
|---|---|---|
| `app.ts` | Merangkai layanan, memasang penangan kanal dan mengatur kapan layanan dimulai dan dihentikan. Bukan tempat keputusan fitur. | Saat layanan pertama diperlukan |
| `features/<domain>/` | Mengatur alur pengguna: validasi hak, pilih rute, jalankan tindakan melalui modul terkait, simpan status dan tentukan hasil untuk peminta. | Mulai dengan alur pertama |
| `telegram/`, `mcp/` | Menerima input, memeriksa identitas kanal, memanggil alur dengan data aplikasi dan mengirim hasil ke tujuan yang ditetapkan. | Per kanal saat digunakan |
| `muse/` | Interaksi halaman Muse: editor, tindakan, pengamatan dan pembacaan hasil. | Sudah ada untuk kesiapan sesi |
| `browser/` | Proses 1Browser, profil, jendela, tab dan sesi bersama. | Sudah ada |
| `config/`, `database/` | Validasi konfigurasi dan akses; penyimpanan rute, pekerjaan, aksi dan hasil. | Sudah ada |
| `recovery/`, `cli/` | Pemulihan pekerjaan dan perintah operasional. CLI pembuka profil bukan pintu masuk bot. | Sudah ada |

**Panduan nama di `features/`**, bukan daftar folder yang harus dibuat:

- `messaging/` mengatur pengiriman dan pencerminan pesan; `conversations/` mengatur hubungan topik dan chat.
- `media/` mengatur alur file; `interactions/` menangani pertanyaan dan pilihan.
- `delegation/` mengatur tugas Agent Hermes; `accounts/` memilih akun; `scheduling/` menentukan giliran pekerjaan.

Gunakan satu aturan untuk semua kanal yang membutuhkannya. Misalnya, Telegram dan MCP memakai alur file yang sama, tetapi cara menyerahkan hasil tetap milik adaptor masing-masing. Fondasi tidak perlu dipindahkan ke `features/`.

**Contoh penelusuran FT01 (jalur VS1):**

1. `telegram/` menerima teks General. `features/messaging/` memeriksa akses dan tujuan, lalu menggunakan sesi yang sama untuk mengirim lewat `muse/`.
2. Saat ada balasan, `features/messaging/` mencocokkannya dengan giliran asal dan menyimpan status lewat `database/`. `telegram/` mengirim hasil ke General asal. Kegagalan pengiriman tidak mengulang pekerjaan Muse.
3. Perubahan format Telegram ditangani di `telegram/`, perubahan tombol Muse di `muse/`, perubahan keputusan menerima pesan di `features/messaging/`. Uji alur di `tests/features/messaging/` dan perilaku adaptor di tes masing-masing.

## FT01 · Chat teks dalam pengembangan

[Chat Telegram](../BRIDGEMUSE.md#ft01) · [Peta persyaratan](PRD.md#peta-persyaratan) · **0/3 alur diterima**. Owner memberi mandat implementasi [add-telegram-text-chat](../openspec/changes/add-telegram-text-chat/tasks.md), bukan akses sesi nyata atau deploy.

**Hasil:** Teks Owner di General bot privat → main chat Muse → pesan Muse kembali ke General yang sama. Satu Owner, satu bot, profil `01`, satu jendela, satu tab, satu pengiriman pada satu waktu. Tidak mensyaratkan topik, media, tombol, MCP, banyak akun atau pekerjaan paralel.

**FT01 · Ketersediaan chat:** Ikuti [kartu Owner](../BRIDGEMUSE.md#ft01) dan R01.3. Chat yang menolak pesan baru tidak sama dengan tugas latar yang belum selesai. [Riset video](../research/spikes/004-media/README.md) mencatat `Stop task` setelah `Stop` hilang, bukan bukti kapan chat yang sama menerima pesan baru. Validasi lewat alur teks; tidak perlu membangun transfer video atau pengatur banyak chat untuk FT01.

| Alur | Hasil yang perlu dibuktikan | Status |
|---|---|---|
| VS1 · Pesan pertama | Muse menerima satu kiriman dan balasan baru yang sesuai sampai ke General Owner. Membuka browser atau menekan Send saja belum lulus. | Jalur otomatis lulus simulasi; pengantaran nyata sebelumnya lewat rekonsiliasi. Uji otomatis nyata 1.7 belum lulus |
| VS2 · Percakapan berlanjut | Konteks, isi, hubungan balasan dan urutan tetap benar tanpa duplikasi atau tab baru. | Koreksi per bagian lulus simulasi; bukti reply, kesiapan dan typing masih terbuka |
| VS3 · Pemakaian harian | Setelah restart rute tetap benar. Gangguan tidak memicu kiriman ganda. Owner tahu cara memulai, menghentikan dan memulihkan layanan. | Pemulihan checkpoint, pengiriman dan kelanjutan setelah login manual lulus simulasi; pemulihan sesi nyata masih terbuka |

### VS1 · Hubungkan alur pertama

**Bukti lokal:** Node 24.24.0, typecheck dan 168 tes sintetis lulus. Review independen menemukan risiko tombol salah dan logout tanpa navigasi. Setelah perbaikan, typecheck dan 30 tes terkait lulus. Pemrosesan menahan pengiriman berikutnya sampai ada bukti chat siap (VS2). Jangan mencoba ulang aksi dengan status tidak pasti.

**Operasi uji nonproduksi, hanya dengan izin:**

1. Gunakan bot uji khusus tanpa webhook, konsumen lain atau pesan lama yang menunggu. Pastikan akun uji yang benar sudah login di profil `01`, Xfce `:90`, tanpa launcher lain. Jangan gunakan riwayat pribadi.
2. Di `storage/private/` milik pengguna (mode `0700`), siapkan `browser-profile-bindings.json` untuk `01` dan `telegram.json` (kedua file `0600`). Konfigurasi Telegram berisi empat string: `token`, `botId`, `ownerTelegramUserId`, `museAccountId`. Jangan salin nilai ke Git, log, argumen atau chat. SQLite `bridge.sqlite` menyimpan teks privat dan status kiriman di direktori yang sama.
3. Dari root, gunakan `export PATH="$PWD/.tools/node24/bin:$PATH"`, lalu `umask 077` dan `BRIDGEMUSE_PREFLIGHT=1 npm start`. Setelah identitas bot terverifikasi, proses yang sama menyiapkan profil `01` dan memeriksa main, login, editor kosong, Chats dan Send tanpa mengetik, membaca riwayat, mengirim notifikasi atau membuat tugas. `npm start` tanpa opsi tetap menunggu pesan yang sah sebelum membuka browser. Hanya setelah `BridgeMuse preflight: ready to poll.` dan izin integrasi, minta Owner mengirim satu contoh teks biasa dari General. Periksa satu prompt dan balasan baru yang sesuai tepat sekali, bukan riwayat.
4. Tekan Ctrl+C sekali dan tunggu proses berhenti. Jangan hapus database, draf atau lock. Jika hasil tidak pasti, periksa aksi asal sebelum melanjutkan. Kepemilikan form Send, batas teks pesan dan ID giliran masih perlu bukti dari sesi nyata.

**Preflight tanpa polling:** Dengan izin uji yang sama, gunakan `BRIDGEMUSE_PREFLIGHT=check npm start` untuk memeriksa identitas bot dan workspace kanonis tanpa membuka SQLite, memulihkan tugas, polling, atau mengirim ke Telegram. Status `UI ready` dan `preflight cleanup: normal close verified` diperlukan untuk keluar sukses. Hanya workspace milik proses itu yang boleh ditutup secara normal, setelah inventaris dan draf diperiksa ulang. Jika cleanup ditahan atau tidak terkonfirmasi, periksa desktop sebelum mencoba lagi; jangan hapus draf atau lock.

**Bukti uji nyata (1.7):** Pada uji lanjutan, Muse menerima satu prompt sintetis yang diotorisasi tepat sekali. Handler menahan observasi karena baris prompt dan balasan memiliki giliran berbeda tanpa tautan eksplisit. Devo membuktikan prefix identitas, prompt dan jawaban yang sesuai, melakukan rekonsiliasi, dan mencatat satu pengantaran General dengan receipt sebelum menutup tugas. Tidak ada pengiriman ulang. Jalur otomatis belum terbukti.

**Preflight nyata setelah perbaikan:** Bot uji cocok, General tersedia, tanpa webhook atau update tertunda. Setelah proses lama berhenti dan lock yatim dicadangkan dengan izin, aplikasi standar memverifikasi profil `01`, membuka target, mengaitkan jendela dan mencapai `initial-page-verified`. Percobaan berhenti dengan `open-uncertain` pada `muse-target-check`, sebelum polling. Inventaris baca-saja pada proses yang sama sesudahnya menunjukkan satu halaman Muse main dan picker, dua jendela, serta target mentah/Puppeteer yang cocok. Cek struktur pada halaman main memberi `ready` tanpa membaca isi atau mengetik. Itu membuktikan bentuk transkrip yang sedang terbuka, bukan kesiapan kontrol selama preflight ataupun pengiriman otomatis. Penyebab kegagalan saat proses masih berjalan belum terisolasi; jangan ulang startup pada proses yang masih hidup. Tidak ada prompt uji baru atau logout.

**Perbaikan lokal 1.7:** `runApp` dengan target browser, DOM, Telegram dan SQLite sintetis mengonfirmasi satu paragraf prompt biasa yang cocok persis, lalu mengantar satu pesan assistant dengan giliran baru yang berbeda sebagai teks percakapan biasa ke General asal. Pengamatan langsung harus mempertahankan dokumen dan target main yang terkelola, login saat ini, prefix identitas lengkap berurutan, prompt terkonfirmasi dan identitas baris baru yang tetap pada pembacaan ulang. Sebelum isi pesan dibaca, seluruh baris yang lolos penyaringan harus merupakan anak langsung dari satu elemen yang sama dengan baris prompt. Elemen itu bukan `html`, `body`, `main` atau `[role="main"]` dan tidak membungkus editor atau kontrol Chats. Baris dari parent lain menahan snapshot. Sebelum Send, baseline harus memuat identitas riwayat, prompt dan hasil observasi yang tersimpan pada checkpoint terdahulu dalam urutan asal. Teks hanya dibaca dari batas pesan assistant yang ditandai dan terisolasi. Giliran lama tetap metadata. SQLite membedakan pesan percakapan dan pengantarannya dari hasil tugas; pesan percakapan tidak dapat menjadi bukti penyelesaian tugas. Tidak ada parameter reply, perubahan status tugas atau pelepasan slot.

**Verifikasi lokal perbaikan:** Node 24.24.0, typecheck dan 105 tes terkait lulus setelah tindak lanjut review; 245 tes terisolasi lulus pada kandidat sebelum tindak lanjut ini. Simulasi mencakup jawaban yang langsung ada atau muncul belakangan, kolom lain yang muncul pada pembacaan ulang tanpa membaca isinya, hilangnya baris yang diketahui dari checkpoint, duplikat update dan snapshot, rute topik yang ditolak, pergantian target dan label giliran, serta pemulihan receipt terkonfirmasi tanpa kirim ulang atau penahanan baru. Konfirmasi Telegram yang hilang tetap ditahan.

**Batas perbaikan:** Pemulihan tidak menemukan pesan tanpa kaitan yang baru dari DOM; target yang dicatat, prefix dan identitas yang sudah diamati tidak boleh berubah agar pemulihan observasi dapat berlanjut. Penahanan lama dan efek pengiriman yang belum pasti tidak diputar ulang. Pengiriman yang pasti ditolak tetap mengikuti bukti dan klaim tersimpan pada rute General yang sah. Untuk membuktikan kaitan kausal pada giliran berbeda, masih diperlukan rujukan native ke pesan keluar atau ID permintaan bersama yang unik, stabil setelah render ulang atau pemulihan, dan dapat membedakan hasil terlambat. Posisi, waktu, kecocokan teks dan ID baris saja tidak membuktikan kaitan. Sampel repository belum membuktikan bahwa seluruh baris native selalu bersaudara langsung di satu parent khusus transkrip. Jika Muse memakai wrapper per giliran atau tidak menyediakan prefix, identitas stabil dan batas teks yang diperlukan, pencerminan ditahan. Perilaku native dan jalur otomatis belum terbukti di sesi nyata; 1.7 masih terbuka.

**Gerbang berikutnya:** Koordinasikan satu putaran VS1 nonproduksi dengan Owner sebelum membuka polling. Izin semula membatasi satu pesan sintetis yang sudah digunakan; izin mengetik ke Muse bila diperlukan tidak menggantikan pesan asli dari Owner di Telegram. Browser proyek masih berjalan tanpa lease pengendali yang terlihat. Tunggu pemakaian browser berakhir secara normal, tanpa mengambil alih browser atau lock. Setelah itu Devo memeriksa metadata transkrip dan batas pesan pada chat uji sintetis tanpa membaca isinya, lalu memakai aplikasi standar. Minta Owner satu teks biasa hanya jika struktur, rute dan kesiapan lolos.

**Batas preflight:** Composer Muse yang bertanda aplikasi dapat lulus dengan editor kosong tanpa Send. Preflight tetap hanya membaca dan sekarang memeriksa struktur transkrip yang sama dengan jalur Send sebelum menyatakan siap. Node 24.24.0: typecheck dan 55 tes app/DOM lulus; transkrip bercampur ditolak tanpa membaca isi atau mengetik. Sesudah input yang diotorisasi, BridgeMuse memeriksa ulang kepemilikan target, login, identitas composer dan editor, serta isi draf persis. Hanya satu Send aktif di composer itu yang boleh diklik. Jika bukti kurang, draf tidak dihapus dan kode tetap `Muse Send (...)` dilaporkan tanpa isi draf. `blocked (open-uncertain)` atau kegagalan UI menghentikan proses sebelum polling dan melepas kontrol tanpa menutup browser. Untuk `open-uncertain`, catat tahap tetap terakhir dan periksa desktop sebelum mencoba lagi.

Jika gagal sebelum `sdk-open`, kirim hanya baris tahap tetap dari `BRIDGEMUSE_PREFLIGHT=1 npm start` dan status akhir. Tahap `startup-*` membedakan identitas child, endpoint stderr, lock, koneksi Puppeteer, sesi CDP, autentikasi SDK dan inventaris picker; sesudahnya `sdk-profile-check` / `sdk-profile-verified` membedakan pencarian profil dari pembukaan. File endpoint yang muncul bukan bukti bahwa parser stderr atau koneksi lulus.

Uji kanonis Devo terakhir melewati atribusi jendela, ketidakcocokan URL awal (Puppeteer kosong, CDP Muse), lalu `initial-page-verified`, `picker-close-confirmation`, dan `workspace-final-check`. Boot mencapai satu jendela Muse terkelola dengan login aktif dan editor kosong; aturan lama berhenti di `UI send-missing`. Devo menutup browser secara normal tanpa input. Label `initial-page-*` tetap membedakan perubahan inventaris, target, jendela, dan kelas URL tanpa mencatat URL asli.

**Verifikasi lokal startup 1.7:** `muse-target-reused` berarti bukti Muse awal masih berlaku; `muse-target-fresh` berarti inventaris dibuktikan ulang setelah perubahan atau navigasi. Kode `muse-target-*` membedakan kendala kontrol, inventaris, target, jendela, URL, dan tenggat tanpa mencatat URL asli. Simulasi Node 24 mencakup kedua jalur bukti, penolakan identitas yang berubah, kelanjutan pada workspace kelolaan yang sama, serta preflight tanpa polling dengan cleanup terverifikasi atau tertahan karena draf. Penyebab kegagalan nyata sebelumnya masih belum diketahui.

**Pembuktian startup nyata (13:01 dan 13:02 WIB):** Satu kandidat awal lolos sekali, lalu berhenti pada pemeriksaan kontrol kedua setelah picker ditutup. Proses uji itu ditutup normal setelah bukti draf kosong, idle dan target yang sama diverifikasi. Dengan pemeriksaan ulang terbatas pada profil, proses, target dan URL yang sama, dua `BRIDGEMUSE_PREFLIGHT=check npm start` berturut-turut mencapai `muse-target-reused`, `preflight-dom-target-verified` dan `UI ready`; keduanya keluar sukses setelah penutupan normal, dan direktori browser kembali bebas di antara percobaan. Typecheck dan 151 tes lokal terkait lulus. Tidak ada logout atau polling dan hitungan efek aplikasi tidak berubah. Saat menyiapkan putaran VS1, pemeriksaan metadata tanpa memajukan offset menemukan satu teks biasa dari rute Owner sudah menunggu di antrean Telegram; belum diproses. Konfirmasikan bahwa pesan tertunda itu memang satu input uji yang dimaksud sebelum menjalankan polling. Jangan minta pesan kedua atau buang antrean. Uji otomatis 1.7 masih terbuka.

1. Terima hanya teks Owner di General bot yang dikonfigurasi. Tolak pengirim dan rute lain sebelum membuka Muse. Jangan teruskan perintah lokal sebagai prompt.
2. Gunakan `BrowserSession`. Pastikan profil tepat, Muse login, editor dan main chat siap. Tahan jika ada draf atau tujuan meragukan. Catat klaim sebelum mengirim. Cocokkan pesan keluar serta balasan dengan giliran asal, bukan teks terakhir.
3. Teruskan pesan Muse satu per satu sesuai T03, termasuk progres yang benar-benar muncul di chat. Bedakan progres, pertanyaan, hasil akhir dan kendala layanan. Jika konfirmasi hilang, periksa aksi asal sebelum mengambil tindakan lagi.

Acuan: P01–P03 sesuai satu profil, T01.1 bagian General, T03 bagian teks, R02 dan R03.4. Gunakan [riset sesi](../research/spikes/001-session/README.md) dan [pencerminan](../research/spikes/005-mirror/README.md) hanya jika diperlukan.

### VS2 · Uji kelanjutan

**Bukti lokal (2.1, masih terbuka):** Handler aplikasi dengan adaptor terisolasi mengirim pertanyaan lanjutan multibahasa dan multibaris (termasuk baris kosong dan spasi tepi) tanpa perubahan ke workspace main yang sama, mempertahankan identitas riwayat di checkpoint, dan meneruskan balasan sintetis hanya ke General asal. Referensi Telegram yang tidak terpetakan atau berasal dari chat lain tidak mengganti tujuan, menyisipkan kutipan, atau menghasilkan parameter reply. Update yang sama tidak dikirim ulang; teks identik dengan ID baru diperlakukan sebagai pesan baru dan ditolak sebagai sibuk selama slot masih terpakai. Typecheck Node `v24.24.0` dan 25 tes terkait lulus. Uji ini belum membuktikan pemahaman konteks oleh Muse nyata, hubungan reply native dua arah, atau dua pengiriman identik berturut-turut setelah slot benar-benar siap kembali; belum ada bukti pelepasan slot setelah balasan normal dan tes tidak memaksakannya.

**Bukti lokal (2.2):** simulasi memeriksa dua pesan, koreksi menurut bagian terkonfirmasi, serta pemisahan Unicode dan spasi tanpa mengubah teks. Koreksi melewati aksi versi lama yang belum dicoba atau dipastikan ditolak, dan ditahan bila hasil aksi belum pasti. Teks tanpa pembagian nonkosong yang valid tidak mengubah Telegram. Pertumbuhan ditahan bila bagian tambahan hanya bisa muncul sesudah pesan Muse lain. Reply native, pelepasan slot saat pekerjaan latar dan pemicu `typing` belum punya bukti UI; slot dan guard Send tetap berlaku.

**Bukti lokal (2.4, masih terbuka):** Uji handler dengan transport Telegram sintetis memastikan `busy` tanpa teks balasan baru tidak memicu `sendChatAction`. Pemberitahuan sibuk tetap terpisah dari progres dan jawaban yang disimpan dan dikirim ke General asal. Node `v24.24.0`: typecheck dan enam tes handler terkait lulus. Belum ada pemicu `typing` di aplikasi: pembaca DOM menggabungkan `Stop` dan `Stop task` sebagai `busy`, sedangkan pertumbuhan teks pada [sampel 006](../research/spikes/006-final/README.md#9b--isi-berkembang--validated-untuk-sampel-teks) hanya membuktikan perubahan isi setelah teks terlihat. Bukti yang kurang adalah penanda aktif yang terikat pada giliran asal dan dapat membedakan persiapan teks (termasuk sebelum teks pertama) dari chat siap, menunggu Owner, gagal, atau hanya menyisakan pekerjaan latar. Langkah terkecil berikutnya, bila diizinkan: amati metadata kontrol/status secara baca-saja pada satu giliran sintetis di workspace uji yang sudah sah, dari sebelum teks pertama hingga status berubah; bandingkan dengan sampel menunggu Owner dan pekerjaan latar sebelum memilih pemicu.

Uji pertanyaan lanjutan yang bergantung pada jawaban pertama. Bandingkan bahasa, baris, pesan panjang, pesan terpisah, koreksi di tengah teks dan balasan yang terpetakan. Bedakan pengiriman ulang update yang sama dari dua pesan identik yang sengaja dikirim.

- Saat balasan teks sedang disiapkan, uji indikator `typing` sementara di chat asal, bukan pesan teks buatan. Jangan gunakan indikator untuk menentukan boleh tidaknya mengirim.
- Saat chat benar-benar sibuk, pastikan pesan baru ditolak sebelum dikirim, ada pemberitahuan dan tidak ada kiriman otomatis setelah chat siap. Kiriman ulang oleh Owner saat siap masuk sekali.
- Saat Muse menerima input meski tugas lama masih berjalan, kirim pesan baru. Pastikan hasil yang datang terlambat tidak tertukar. Jika belum dapat diamati, catat sebagai belum terbukti, bukan mengasumsikan semua pekerjaan berat didelegasikan.

Acuan: T03, R01.3, R02.1, R03.3–R03.4.

### VS3 · Uji pemulihan

**Bukti lokal (3.1):** Handler aplikasi membuka kembali SQLite sintetis dan memakai `planTaskRecovery` melalui adaptor workspace terisolasi, termasuk satu percobaan sambung ulang setelah kontrol terputus. Checkpoint dan tujuan General asal tetap sama. Riwayat dan bagian yang sudah memiliki receipt tidak dikirim ulang; hasil tertunda dikirim sekali. Percobaan ulang dari penolakan pasti memakai bagian tersimpan tanpa membaca Muse. Ikatan profil yang tidak cocok ditahan; pertanyaan aktif tetap tersimpan tanpa dijawab, dan klaim prompt atau pengiriman yang tidak pasti ditahan sebelum pembacaan Muse. Update lama tidak mengulang prompt. Node `v24.24.0`: typecheck dan 73 tes terisolasi lulus.

**Bukti lokal (3.2):** penolakan eksplisit 429 dengan `retry_after` mengizinkan satu percobaan ulang setelah tenggat, termasuk setelah restart, memakai operasi tersimpan dan otorisasi rute asal tanpa membuka Muse. Fixture SQLite menguji jeda 60 detik, pembatalan timer, penolakan akses dan versi yang sudah diganti. Klaim tanpa kepastian tetap ditahan. Polling mengulang gangguan transport terbatas dengan offset yang sama.

Verifikasi perbaikan review pada Node `v24.24.0`: `npm run typecheck` dan 57 tes terkait keluar dengan kode 0. Suite penuh sebelumnya: 182 tes lulus sebelum perbaikan review.

**Bukti lokal (3.3):** Logout terkonfirmasi menjeda profil dan memberi tahu Owner sekali. Handler memeriksa ulang secara baca-saja pada proses dan tab kelolaan asal, tiap dua detik selama paling lama dua menit. Setelah Muse dan editor siap, handler membaca ulang checkpoint dan otorisasi. Tes `runApp` dengan workspace kelolaan dan adaptor terisolasi membuktikan satu balasan tertaut sampai ke General asal tanpa pengulangan prompt; pesan baru yang memenuhi syarat memakai pemeriksaan kesiapan baru. Tes juga mencakup tenggat habis, pembatalan, workspace berbeda, klaim prompt ambigu, draf utuh dan log tanpa data privat sintetis. Status login tak pasti tidak memicu permintaan login; balasan tanpa asal yang terbukti tetap ditahan.

Node `v24.24.0`: typecheck dan 102 tes terisolasi terkait lulus. Bukti sebelumnya dari 122 tes terisolasi juga mencakup putus jaringan/kontrol, tab hilang, lock aktif dan penolakan proses atau tab kedua. Proses baru tanpa workspace yang sudah diinisialisasi tidak mengambil alih browser yang ditinggalkan proses lama. Tidak ada bukti integrasi nyata untuk VS2/VS3.

**Verifikasi regresi 3.3:** Setelah login manual, jalur pembukaan pertama dapat meneruskan persiapan kanonis pada proses dan target yang sama tanpa navigasi ulang. Handler Telegram hanya memeriksa workspace aktif yang sudah siap sebelumnya, tidak meneruskan persiapan tertunda, dan memeriksa pembatalan sebelum menerbitkan status siap. Node `v24.24.0`: typecheck, 124 tes terkait dan seluruh 231 tes lulus pada isolasi. Review independen 3.4 masih terbuka.

**Tindak lanjut review 3.4 (lokal):** Pembacaan isi chat kini mensyaratkan kontrol Chats aktif yang juga diwajibkan untuk menulis. Status ambigu menahan isi tanpa meminta login. Logout terkonfirmasi sebelum dispatch Send membatalkan tugas dan menandai klaim gagal tanpa menghapus draf; hilangnya bukti setelah dispatch tetap ditahan. Pemetaan prompt keluar, checkpoint, dan receipt disimpan dalam satu transaksi. Setelah retry bagian Telegram dikonfirmasi, bagian yang tersisa dikirim dari versi pesan tersimpan di rute asal tanpa mengulang bagian terkonfirmasi atau membaca Muse, termasuk jika proses terhenti setelah receipt retry tersimpan.

Jika tenggat login manual habis di workspace aktif, pesan General baru dari Owner yang berwenang dapat memicu satu pemeriksaan baca-saja pada proses dan tab asal. Pesan pemicu tidak dibuat menjadi tugas; setelah sesi siap, pekerjaan asal yang telah terkonfirmasi bisa diperiksa ulang dari checkpoint, dan pesan baru yang memenuhi syarat dapat diproses. Node `v24.24.0`: typecheck, validasi OpenSpec strict dan 237/237 tes terisolasi lulus sebelum delta terakhir.

**Fallback startup:** Setelah proses startup keluar, Telegram tidak mengambil alih workspace yang ditinggalkan. Owner di desktop boleh menyelesaikan login manual pada jendela profil tujuan yang sama. Jika jendela itu terverifikasi dan aman bagi draf, tutup secara normal tanpa logout. Jangan hapus draf atau lock. Jalankan kembali `BRIDGEMUSE_PREFLIGHT=1 npm start` hanya setelah lock kepemilikan terlepas secara normal dan draf dipastikan aman. Jika jendela, draf, atau kepemilikan tidak pasti, berhenti. Kelanjutan login pada workspace aktif dalam proses yang sama tetap memakai pemeriksaan baca-saja di atas.

**Delta penutup 3.4:** Saat balasan berikutnya mendapat 429 dan koreksi atas balasan sebelumnya juga tertahan, pemulihan melanjutkan balasan tersimpan menurut urutan chat melalui pemeriksaan per bagian yang sama. Tes meliputi kelanjutan langsung dan restart setelah receipt retry pertama tersimpan, tanpa membaca Muse atau mengulang bagian terkonfirmasi. Pemeriksaan ulang atas asersi login membedakan kontrol Chats hilang atau bertentangan (isi tidak dibaca, bukan bukti logout) dari logout positif yang menjeda profil dan memberi tahu Owner. Typecheck Node `v24.24.0` dan 41 tes terisolasi terkait lulus. Devo meninjau delta penutup dan menjalankan ulang suite penuh pada revisi akhir: 239/239 lulus. Review lokal 3.4 selesai; penerimaan nyata 3.5 masih terbuka.

Periksa restart, sesi kedaluwarsa, draf, koneksi terputus dan hasil tersimpan yang gagal terkirim. Jangan jalankan ulang pekerjaan Muse untuk memperbaiki pengiriman. Sinyal login awal belum membuktikan perubahan tanpa navigasi. Uji juga kelanjutan yang sah setelah login manual. Acuan: P01.3, R02.3, R03, R04.1–R04.2 untuk satu profil.

**Penerimaan FT01:** cocokkan hasil dengan “Selesai jika” di kartu. Catat bukti alur nyata, simulasi gangguan, batas, cara operasi dan commit pada bagian yang berubah. Jangan tandai lengkap jika keputusan yang memengaruhi hasil atau integrasi wajib masih terbuka.

## Titik masuk teknis

- Dari root `bridgemuse`, gunakan `export PATH="$PWD/.tools/node24/bin:$PATH"` (Node 24.24.0). Typecheck: `npm run typecheck`. Instalasi bila diperlukan saja: `npm ci --ignore-scripts --allow-remote=root` (npm 12). Jangan ubah konfigurasi global.
- `npm run open-profile -- 01` adalah launcher, bukan bot. CLI dan recovery memakai [jalur sesi yang sama](../src/browser/browser-session.ts). Jangan menjalankan pengendali kedua. Gunakan Xfce `:90` dan binding privat. `01` nama profil; M1 nama fondasi.
- [Akses](../src/config/account-access.ts) dari konfigurasi tepercaya. [SQLite](../src/database/bridge-store.ts): `openBridgeStore`, `claimAction` sebelum efek luar, `reconcileAction` setelah pelaksana lama berhenti, `retryDelivery` hanya untuk kegagalan pasti. Konflik revisi: baca ulang.
- **Untuk integrasi yang diizinkan:** gunakan teks sintetis bahasa Inggris pada profil proyek. Jangan membuka riwayat pribadi, mengubah login atau mengganggu sesi lain. Sebelum uji nyata pastikan bot, tujuan uji dan akses yang diizinkan tersedia; bila belum, lanjutkan bagian lokal dan tandai integrasi belum terbukti.
- Uji alur terkait dengan `node --test tests/<modul>/<nama>.test.ts`; untuk regresi semua tes aplikasi gunakan `npm test` (terbatas pada `tests/`). Jangan jalankan `node --test` tanpa path.
