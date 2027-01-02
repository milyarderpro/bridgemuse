# BridgeMuse

BridgeMuse menghubungkan percakapan Owner di Telegram dengan chat Muse AI.

## Language

**Chat Mirror**:
Percakapan di Telegram yang mencerminkan pesan baru dan **Message Streaming** dari chat Muse yang terhubung. Pesan spontan dan hasil pekerjaan lama merupakan bagian dari percakapan yang sama.

**Message Identity**:
Identitas yang membedakan satu pesan dari pesan lain di percakapan asalnya. Identitas tetap sama selama **Message Streaming**, sedangkan dua pesan terpisah dengan isi identik memiliki identitas berbeda.

**Message Streaming**:
Proses Muse menampilkan isi satu pesan secara bertahap hingga menjadi **Final Message**.

**Final Message**:
Pesan yang sudah selesai ditulis Muse dan isinya tetap. Progres atau hasil berikutnya merupakan pesan tersendiri.

**Message Part**:
Bagian berurutan dari satu pesan Muse yang terlalu panjang untuk satu kiriman Telegram. Semua bagian merujuk pada **Message Identity** yang sama di Muse.

**Editor Readiness**:
Kesiapan editor chat Muse untuk menerima dan mengirim pesan baru. Pekerjaan Muse yang masih berjalan dapat berlangsung saat editor sudah siap.

**Telegram Readiness**:
Kesiapan bot untuk menerima pesan Owner dan membalasnya di Telegram. Kesiapan ini terpisah dari **Editor Readiness** dan ketersediaan sesi Muse.

**Prompt Delivery**:
Pengiriman satu pesan Owner dari Telegram ke chat Muse yang terhubung. Hasilnya berhasil, terbukti gagal, atau belum dapat dipastikan, terlepas dari kapan Muse menjawab.

**Chat Link**:
Hubungan antara satu ruang percakapan Telegram dan satu chat Muse. Awal hubungan ini menjadi batas antara riwayat lama dan pesan baru dalam **Chat Mirror**.
