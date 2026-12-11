# Keputusan desain: Cairn (fase 1)

Daftar keputusan yang diambil saat membangun ledger. Yang bertanda **(interpretasi)** adalah
turunan dari jawaban pemilik pada sesi perencanaan; mohon dikonfirmasi atau dikoreksi.

## Stack dan penyimpanan

1. **TypeScript + pnpm workspaces**, paket `@seneschal/cairn` di `packages/cairn`. Paket fase
   berikutnya ditambahkan di `packages/` tanpa memindahkan Cairn.
2. **better-sqlite3** (prebuild linux-arm64 tersedia untuk VPS arm64). WAL, `foreign_keys=ON`,
   `busy_timeout=5000`. Semua tulis memakai `BEGIN IMMEDIATE` agar aman lintas proses.
3. **Migrasi** disematkan sebagai string TS (tidak butuh salin file `.sql` saat build), versi di
   `PRAGMA user_version`, satu transaksi per migrasi. Migrasi 001 sempat diubah sebelum pernah
   dipakai di mana pun; setelah ini migrasi hanya boleh ditambah.
4. **ID mudah dibaca** dari tabel `seq`: `PRJ-n`, `T-n`, `PND-n`, `APR-n`. Penanda kode: `TODO(PND-n)`.
5. **Event append-only** ditegakkan trigger SQLite (UPDATE/DELETE ditolak). Setiap perubahan state
   menulis event di transaksi yang sama. `event.pelaku` dari `X-Cairn-Actor`, `event.peran` dari token.
6. **Hono** untuk HTTP (diuji tanpa port lewat `app.request`), **zod** untuk validasi di lapisan
   service, sehingga aturan berlaku apa pun pintu masuknya.

## Otorisasi

7. **Tiga token peran** (owner, system, agent), minimal 32 karakter dan saling berbeda; server menolak
   start bila tidak terpenuhi. Pembandingan: kedua sisi di-hash SHA-256 lalu `timingSafeEqual` (panjang
   tidak bocor), semua peran selalu dibandingkan. Token tidak pernah masuk event, log, atau pesan error
   (ada uji yang memindai event, idempotensi, respons, log, dan galat konfigurasi). Server bind ke
   127.0.0.1 secara default.
8. Izin dicek di **service**, bukan hanya di HTTP. Owner dan system juga boleh aksi agent; owner
   **tidak** boleh transisi antrean atau memindah task ke merged; system **tidak** boleh memutuskan
   approval.
9. **Server MCP adalah klien REST** dengan token agent, tidak membuka file DB. Agent yang punya shell
   tetap terbentur 403 di REST; user agent juga tidak perlu izin tulis ke file SQLite.
9a. **Peran `readonly`** (backlog Desember 2026): token keempat yang opsional (`CAIRN_TOKEN_READONLY`),
    aturan panjang/beda sama dengan token lain, hanya izin `baca`. Ditolak di middleware untuk metode
    selain GET/HEAD (sebelum body dibaca) dan di service lewat matriks izin. Bila tidak dikonfigurasi,
    perbandingan tetap dijalankan terhadap nilai acak per proses agar waktu seragam.
9b. **Pesan galat disaring** sebelum ke klien (REST dan MCP): alamat internal, path sistem, dan stack
    dibuang; galat tak terduga hanya membawa `ref` yang juga dicatat di log server bersama galat aslinya.
    Teks dipotong ke 2000 karakter sebelum regex dan setiap pola dibatasi agar linear (tanpa ReDoS);
    `peran:x@host` di teks bebas diperlakukan sebagai kredensial, pelaku hanya utuh di kunci detail
    pelaku (`diputuskan_oleh`, `resolved_oleh`).

## Task dan approval

10. `blocked` **diturunkan**, tidak bisa dituju manual. Fungsi rekonsiliasi menghitung penyebab blok
    setelah setiap perubahan; status asal disimpan di `resume_status`, alasan di `alasan_blocked`.
11. **Approval terakhir (non-batal) per jenis** yang berlaku. `waiting` atau `tolak` → task blocked;
    approval baru menggantikan yang ditolak.
12. Task yang blocked tidak bisa maju, tetapi **boleh mundur** (mis. untuk merevisi spec).
13. **(interpretasi)** Mundur ke `desain` juga membatalkan approval kontrak, karena tahap kontrak
    harus dilalui ulang. Ringkasnya: target ≤ spec membatalkan spec + kontrak; target ≤ kontrak
    membatalkan kontrak. Approval `sensitif` tidak dibatalkan.
14. Approval yang dibatalkan setelah diputuskan **tetap menyimpan keputusannya** sebagai riwayat.
15. `merged` hanya dari `review`, hanya oleh system, dan final. Task yang ada di antrean **wajib**
    merge lewat antrean (transisi langsung ditolak).
16. Approval untuk task yang sudah merged ditolak.
16a. **Task dibatalkan (Desember 2026, skema 4).** Status akhir `dibatalkan`, di luar alur seperti
    `merged`, untuk task yang tak akan dikerjakan (kasus nyata: T-2/T-3 duplikat pilot yang selesai
    lewat T-4). Hanya lewat `POST /ledger/tasks/{id}/cancel` dengan `alasan` wajib (bukan lewat
    `transition`, agar alasan tak pernah hilang). Peran owner (PWA) dan system (orkestrator); agent
    tidak, karena menutup task adalah keputusan produk, setara memutuskan approval. Tidak bisa dibuka
    lagi: buat task baru. Anak atau dependen yang masih aktif **menolak** pembatalan (bukan kaskade):
    kaskade diam-diam bisa menutup pekerjaan yang masih diinginkan, dan dependen tak akan pernah
    `ready` tanpa task ini. Item antrean `ci` menolak (merge mungkin sedang berjalan); item lain
    di-halt. Approval `waiting` ikut dibatalkan (tak ada lagi yang menunggu keputusan); approval yang
    sudah diputuskan dan pending tetap sebagai jejak. Snapshot anak approval kontrak tetap memuat anak
    yang dibatalkan (tak ada perubahan aturan `anak_beda`).

## Pending dan waiver

17. Pending ke task `task:X` hanya boleh bila X satu project dan belum merged.
18. **(interpretasi)** Gerbang rilis ditahan oleh pending open dengan `blocking_for` **rilis atau
    task:\*** tanpa waiver rilis (dari jawaban: "tetap menahan gerbang rilis kecuali di-waive eksplisit
    untuk rilis"). `none` tidak menahan apa pun. Pending `task:X` dengan X `dibatalkan` tidak menahan
    (X tak akan dirilis); pending itu tetap open sampai di-resolve.
19. Waiver **hanya** lewat approval `tunda` yang disetujui owner (tidak ada endpoint waiver langsung).
    Gerbang waiver: `task` (hanya untuk pending `task:X`, approval otomatis tertaut ke X) atau `rilis`
    (approval tanpa task).
20. **(interpretasi)** Approval `tunda` gerbang task yang masih `waiting` ikut memblok X, konsisten
    dengan "tanpa keputusan berarti blocked". Jika ditolak, X tetap blocked selama pending open.
21. Resolve pending wajib PR, idempoten untuk PR yang sama, dan membatalkan approval `tunda` yang
    masih menunggu untuk pending itu.

## Antrean dan kunci

22. Satu item antrean per task. Enqueue hanya untuk task `review` yang tidak blocked; enqueue ulang
    dengan parameter sama idempoten. `depends_on` digabung ke dependensi task (cek siklus, satu project).
23. Penularan `halted` **transitif lewat graf task**, termasuk melewati task yang tidak di antrean.
    `halted_by` menyimpan akar penyebab (akar dengan urutan masuk paling awal bila lebih dari satu).
    Requeue (owner) hanya pada akar; turunan pulih bila tak ada lagi leluhur yang halted.
24. "Merge berurutan": `ci` hanya untuk item `ready` terdepan (urutan masuk) di repo-nya, hanya satu
    `ci` per repo, dan butuh token kunci repo yang sah. `merged` juga butuh token yang lease-nya belum
    lewat. `halted` dari `ci` butuh token; dari waiting/ready tidak.
25. Task yang mundur saat item-nya waiting/ready membuat item halted (dan menular); saat `ci` ditolak.
26. Kunci: lease bawaan 900 detik (5–3600). Heartbeat dengan lease yang sudah lewat ditolak (ambil ulang).
    Kunci kedaluwarsa boleh direbut (event `kunci.direbut`). Token tidak pernah muncul di `GET /locks`.
    Helper `denganKunciRepo` (menunggu, heartbeat, selalu melepas) disediakan untuk proses antrean.

## Digest, idempotensi, event

27. **Digest dihitung saat dibaca** (keputusan pemilik, mengubah aturan 4.5): deterministik, tanpa LLM,
    selalu terkini (task per status, antrean per status, lima keputusan terakhir, pending terbuka,
    approval menunggu). Bila lebih dari 200 kata, tujuan dipotong lebih dulu; catatan keputusan 12 kata.
28. `project.digest` hanya **snapshot historis** yang ditulis saat merge (event `project.digest_snapshot`);
    respons digest menyertakan `digest` (live), `snapshot`, dan `snapshot_diperbarui`. Tidak ada snapshot
    saat project dibuat.
29. **Idempotency-Key** berlaku untuk semua POST pembuat (project, task, pending, approval, queue),
    dicakup per peran, hash = metode + path + body mentah. Hanya respons sukses yang disimpan.
    Pemeriksaan dan penyimpanan atomik dengan pembuatan. Record lebih tua dari
    `CAIRN_IDEMPOTENCY_HARI` (desimal 0..3650, bawaan 30) dihapus saat server start lalu tiap 6 jam, per batch 500,
    tanpa indeks/migrasi (pindaian murah, bukan per permintaan). Cakupan per peran berarti dua
    klien berperan sama dengan kunci sama saling replay; klien wajib membuat kunci unik.
30. `GET /events?since=` menerima ID event (kursor, disarankan) atau waktu ISO; maksimal 1000 per halaman.

31. **cairn-backup**: SQLite online backup lewat API better-sqlite3 (sumber dibuka readonly), menolak
    menimpa, lalu `integrity_check` + `foreign_key_check` pada salinan; salinan gagal dibiarkan untuk
    diselidiki dan perintah keluar kode 1.

## Keputusan approval (backlog Desember 2026)

32. **Catatan wajib ditegakkan di Cairn** (sebelumnya hanya UI + proxy hermes-client): semua Tolak, dan
    Setuju pada waiver `tunda`. Setuju pada spec/kontrak/sensitif tetap boleh tanpa catatan (aturan
    asli `docs/ledger.md` hermes-client). Catatan kosong/spasi disimpan sebagai `null`.
33. **Approval yang digantikan tidak bisa diputuskan.** `digantikan_oleh` dihitung saat dibaca (tanpa
    kolom baru): approval non-batal terbaru dengan nomor lebih besar untuk task + jenis yang sama
    (tunda: pending + gerbang). Menutup keputusan "diam-diam tanpa efek" dari tampilan basi.
34. **`versi` approval** = 16 heks pertama SHA-256 dari state yang bisa berubah (status, keputusan,
    catatan, waktu/pelaku keputusan, pengganti). Kartu tidak bisa diubah setelah dibuat, jadi versi
    cukup mewakili "yang dilihat pemutus". Dikirim balik opsional; `CAIRN_DECIDE_WAJIB_VERSI=1`
    mewajibkannya setelah semua klien siap (bertahap). Tanpa migrasi skema.
35. **Idempotency-Key pada `/decide`** memakai mekanisme yang sama dengan POST pembuat (no. 29), status
    200. Kunci yang sama untuk approval lain atau isi lain → 422.
36. **`digantikan_oleh` dihitung O(N)** (sebelumnya subquery berkorelasi, kuadratik): daftar memakai
    satu agregat "approval non-batal bernomor tertinggi per kunci", `get` memakai kueri satu kunci.
    Semantik dan nilai `versi` identik dengan rumus lama (diuji terhadap kueri lama pada data acak).

## Batas ukuran body (Desember 2026)

37. **Cairn membatasi body POST sendiri** (sebelumnya hanya proxy hermes-client, 16 KB): bawaan
    64 KiB, `CAIRN_BODY_MAKS_KB` bilangan bulat 1..1024 (nilai lain → server menolak start). Klien
    lain (MCP, system, runner nanti) tidak lewat proxy, jadi batas harus ada di Cairn. Urutan:
    token (401) → readonly (403) → batas body → parse JSON → hash Idempotency-Key, sehingga 413
    tidak membocorkan apa pun ke pemanggil tanpa token dan tidak menyimpan entri idempotensi.
    `Content-Length` di atas batas ditolak tanpa membaca body; selain itu byte dihitung saat dibaca
    (chunked, tanpa `Content-Length`). Sisa body tidak dibaca; 413 membawa `Connection: close` agar
    klien keep-alive tidak memakai ulang soket yang masih berisi sisa body. Pembaca sendiri (`src/http/body.ts`), bukan hono/body-limit,
    karena hono/body-limit mempercayai `Content-Length` tanpa menghitung. Kode galat baru
    **`TERLALU_BESAR`** (413) dengan `detail.maks_byte`, bukan `PERMINTAAN`: `PERMINTAAN` adalah
    galat framework yang generik dan hanya membawa `ref`, sedangkan batas ini aturan Cairn yang
    sengaja dan bisa ditindaklanjuti klien (perkecil body), sama seperti kode domain lain.

## Di luar fase 1 (sesuai kesepakatan)

- Pemindai `TODO` yang mewajibkan rujukan `PND-n` (fase 4, gerbang merge).
- Ekspor berkala ke teks di repo dan penjadwalan backup (hanya perintahnya yang ada).
- Auth passkey di endpoint approval (bagian 11), deploy ke VPS, layanan systemd.
