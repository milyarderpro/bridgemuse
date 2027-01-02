# BridgeMuse

BridgeMuse menghubungkan percakapan Owner di Telegram dengan chat Muse AI.

## Language

**Relay teks**:
Percakapan dua arah antara Owner di Telegram dan chat utama Muse. Cakupannya adalah teks baru selama bot aktif, termasuk balasan yang muncul saat Owner sudah mengirim pertanyaan lain.

**Message Streaming**:
Proses Muse menampilkan isi satu pesan secara bertahap.

**Typing**:
Indikator “sedang mengetik” di Telegram saat Muse mulai merespons pesan yang sudah terkirim dan teks pertama belum muncul.

**Message Part**:
Bagian berurutan dari satu jawaban Muse yang terlalu panjang untuk satu kiriman Telegram. Label di baris terakhir menunjukkan urutan dan jumlah bagian saat itu.

**Editor Readiness**:
Kesiapan editor chat Muse untuk menerima dan mengirim pesan baru. Pekerjaan Muse yang masih berjalan dapat berlangsung saat editor sudah siap.

**Telegram Readiness**:
Kesiapan bot untuk menerima pesan Owner dan membalasnya di Telegram. Kesiapan ini terpisah dari **Editor Readiness** dan ketersediaan sesi Muse.

**Prompt Delivery**:
Pengiriman satu pesan Owner dari Telegram ke chat Muse yang terhubung. Hasilnya berhasil, terbukti gagal, atau belum dapat dipastikan, terlepas dari kapan Muse menjawab.

**Chat Link**:
Hubungan antara satu ruang percakapan Telegram dan satu chat Muse. Dalam **Relay teks**, tampilan saat bot mulai menjadi batas antara riwayat lama dan teks baru.
