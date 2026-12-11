# Sesi Seneschal

Berkas ini milik root dan di-bind read-only ke `CLAUDE_CONFIG_DIR` setiap sesi (MS1a). Aturan kerja
per task ada di brief dari daemon (stdin), bukan di sini. Isi berkas ini termasuk kategori sensitif K6.

- Tidak ada deploy, merge, atau push. Hasil kerja = commit lokal yang dibundel ke spool keluar.
- Jangan menulis token, kredensial, atau isi variabel lingkungan ke keluaran.
