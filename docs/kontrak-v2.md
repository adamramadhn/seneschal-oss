# Kontrak v2: orkestrator dan ledger

Dokumen ini dibuat ulang pada 6 Desember 2026. Versi lama hanya ada di sandbox percakapan
sebelumnya dan tidak tersimpan di VPS, jadi penomoran bagiannya (mis. "bagian 4", "bagian 13" yang
dirujuk komentar kode dan `packages/cairn/README.md`) **tidak bisa dicocokkan** dengan dokumen ini.

Rincian teknis yang selalu terbaru ada di kode dan di:

- [`packages/cairn/README.md`](../packages/cairn/README.md): API REST, peran, MCP, contoh `curl`.
- [`docs/keputusan-desain.md`](keputusan-desain.md): keputusan desain Cairn bernomor (1–37).
- [`docs/kartu-approval.md`](kartu-approval.md): skema kartu approval.
- `docs/ledger.md` di repo hermes-client: layar `/ledger` dan proxy-nya.

Bila dokumen ini berbeda dengan kode, **kode yang benar**; perbaiki dokumen ini.

## Cara membaca

Setiap pernyataan ditandai sumbernya:

| Tanda | Arti |
|---|---|
| **[kode]** | Diverifikasi dari kode/tes di `main` seneschal atau hermes-client (commit rilis saat itu) saat dokumen ini ditulis |
| **[handoff]** | Keputusan atau status dari serah-terima pemilik (5 Desember 2026); tidak bisa diverifikasi dari repo |
| **[laporan]** | Status operasional yang dilaporkan sesi orkestrator setelah verifikasi read-only di VPS; penulis dokumen ini tidak memeriksanya ulang |

## 1. Tujuan dan nama

**[handoff]** Sistem pengembangan berbasis AI yang self-hosted dan tertutup, untuk menggantikan
T3 Code dan, bertahap, sebagian Hermes Agent. Prinsipnya: agent mengerjakan, manusia memutuskan di
titik spesifikasi, kontrak API, dan area sensitif. Merge berjalan otomatis setelah gerbang lulus.
Status hidup di ledger persisten: approval tidak hilang, pending terlacak, urutan PR/merge dijaga.

| Nama | Peran | Lokasi |
|---|---|---|
| **Seneschal** | Orkestrator: memecah pekerjaan, menjalankan agent, mengelola antrean merge | Monorepo ini; paket `packages/orchestrator` (Fase 3) dan `packages/runner` (Fase 5) **belum ada** **[kode]** |
| **Cairn** | Ledger: satu SQLite berisi project, task, pending, approval, antrean, kunci repo, event | `packages/cairn` (`@seneschal/cairn`) **[kode]** |
| **hermes-client** | PWA Next.js; layar `/ledger` untuk pemilik memutuskan approval dari HP, plus Web Push approval baru | Repo terpisah **[kode]** |
| **Hermes Agent** | Devops/infra/DNS; satu-satunya jalur deploy | Di luar repo **[handoff]** |

## 2. Batas tanggung jawab

| Komponen | Boleh | Tidak boleh |
|---|---|---|
| **Cairn** | Menegakkan aturan status task, approval, pending/waiver, antrean, kunci repo **di kode**, apa pun pintu masuknya (REST atau MCP) **[kode]** | Memanggil LLM; menyimpan token di event/log/pesan galat **[kode]** |
| **Agent** (sesi Claude Code, nanti orkestrator) | Membuat project/task/pending/approval, transisi task (kecuali ke `merged`), resolve pending, enqueue, lewat token `agent` **[kode]** | Memutuskan approval, transisi antrean, memegang kunci repo **[kode]**; deploy, merge tanpa gerbang, menyentuh service/nginx/env/token produksi **[handoff]** |
| **Proses antrean** (peran `system`) | Kunci repo, transisi antrean `ci`/`merged`/`halted`, task ke `merged` **[kode]** | Memutuskan approval **[kode]** |
| **Pemilik** (peran `owner`, lewat hermes-client) | Memutuskan approval termasuk waiver `tunda`, requeue item yang halted **[kode]** | Transisi antrean atau memindah task ke `merged` **[kode]** |
| **Hermes** | Deploy dan infra, dengan rencana yang disetujui pemilik lebih dulu **[handoff]** | Mencetak token **[handoff]** |

## 3. Kontrak API Cairn yang berlaku

Semua bagian ini **[kode]** kecuali disebut lain.

### 3.1 Transport dan autentikasi

- REST (Hono), bind `127.0.0.1` secara bawaan (`CAIRN_HOST`), port bawaan 7420. Di produksi Cairn
  hanya loopback; runner lokal milik pemilik nanti tetap tidak membuka Cairn ke jaringan **[handoff]**.
- Peran ditentukan **hanya** dari `Authorization: Bearer <token>`. `X-Cairn-Actor` hanya dicatat ke
  `event.pelaku` dan `diputuskan_oleh`, tidak pernah untuk otorisasi.
- Token: `owner`, `system`, `agent` wajib; `readonly` opsional. Masing-masing ≥ 32 karakter dan
  saling berbeda, atau server menolak start. Perbandingan: SHA-256 kedua sisi lalu `timingSafeEqual`.
- `readonly` ditolak untuk metode selain GET/HEAD sebelum body dibaca, dan izin dicek lagi di service.
  **[laporan]** Token readonly belum dibuat di produksi; pemilik membuatnya sendiri bila perlu.

### 3.2 Matriks izin

| Aksi | owner | system | agent | readonly |
|---|:-:|:-:|:-:|:-:|
| Semua GET | ✓ | ✓ | ✓ | ✓ |
| Buat project/task/pending/approval, transisi task (kecuali `merged`), resolve pending, enqueue | ✓ | ✓ | ✓ | |
| Memutuskan approval (termasuk `tunda`) | ✓ | | | |
| Requeue item antrean yang halted | ✓ | | | |
| Antrean `ci`/`merged`/`halted`, kunci repo, task ke `merged` | | ✓ | | |

Pelanggaran → `403 TERLARANG`. Sumber: `IZIN` di `packages/cairn/src/domain/peran.ts`.

### 3.3 Endpoint

| Metode | Rute | Peran |
|---|---|---|
| GET | `/health` | tanpa token |
| GET/POST | `/ledger/projects`, GET `/ledger/projects/{id}` | GET semua; POST owner/system/agent |
| GET | `/ledger/projects/{id}/digest`, `/ledger/projects/{id}/release-gate` | semua |
| GET/POST | `/ledger/tasks?project=`, GET `/ledger/tasks/{id}` | GET semua; POST owner/system/agent |
| POST | `/ledger/tasks/{id}/transition` `{status}` | owner/system/agent; `merged` hanya system |
| GET/POST | `/ledger/approvals?status=&project=`, GET `/ledger/approvals/{id}` | GET semua; POST owner/system/agent |
| POST | `/ledger/approvals/{id}/decide` `{keputusan, catatan?, versi?}` | owner |
| GET/POST | `/ledger/pending?project=&status=`, GET `/ledger/pending/{id}` | GET semua; POST owner/system/agent |
| POST | `/ledger/pending/{id}/resolve` `{pr}` | owner/system/agent |
| GET/POST | `/ledger/queue?project=`, GET `/ledger/queue/{task}` | GET semua; POST (enqueue) owner/system/agent |
| POST | `/ledger/queue/{task}/transition` `{status: ci\|merged\|halted, token?, alasan?}` | system |
| POST | `/ledger/queue/{task}/requeue` | owner |
| GET | `/ledger/locks` | semua |
| POST | `/ledger/locks/acquire` · `/heartbeat` · `/release` | system |
| GET | `/ledger/events?since=<id\|ISO>&limit=` (maks 1000) | semua |

Token `readonly` ditolak (403 `TERLARANG`) pada semua POST.

Galat: `{"error": {"kode", "pesan", "detail"}}` dengan `PERMINTAAN` (permintaan yang ditolak
framework HTTP dengan status < 500, biasanya 400; pesan generik, `detail.ref` tercatat di log server;
body JSON rusak **bukan** kasus ini, melainkan 422 `VALIDASI`), 401
`TIDAK_TEROTENTIKASI`, 403 `TERLARANG`, 404 `TIDAK_DITEMUKAN`, 409 `KONFLIK`/`GERBANG`, 413
`TERLALU_BESAR`, 422 `VALIDASI`. Galat validasi skema membawa `detail.masalah` (`[{path, pesan}]`). Galat tak terduga
hanya menjawab `500 INTERNAL` dengan `detail.ref` yang juga tercatat di log server.

Body setiap POST `/ledger/*` dibatasi `CAIRN_BODY_MAKS_KB` KiB (bilangan bulat 1..1024, bawaan 64;
nilai lain membuat server menolak start). Lebih dari itu → 413 `TERLALU_BESAR` dengan
`detail.maks_byte`. Batas diperiksa sesudah token (401) dan peran readonly (403), sebelum body
diparse atau di-hash Idempotency-Key, jadi 413 tidak menyimpan apa pun. `Content-Length` di atas
batas ditolak tanpa membaca body; body chunked/tanpa `Content-Length` dihitung saat dibaca. GET
tidak terpengaruh. Proxy hermes-client tetap membatasi 16 KB lebih dulu (§3.8) **[kode; keputusan-desain 37]**.

`depends_on` (buat task, enqueue) dibatasi 100 ID per permintaan **dan** 100 dependensi total per
task (gabungan yang tersimpan + baru; lebih dari itu 422 `VALIDASI`). Daftar `depends_on` hasil GET
selalu ≤ 100, jadi dapat dikirim ulang apa adanya pada replay enqueue idempoten (tetap 201).

Pesan dan `detail` galat disaring sebelum dikirim: URL, IP, `host:port`, host internal, kredensial
`user:pass@host`, path sistem berkas, dan baris stack diganti penanda atau dihapus. Teks dipotong
2000 karakter sebelum disaring, dan setiap pola dibatasi agar linear (tahan ReDoS). Pelaku
`peran:email` hanya utuh di kunci detail pelaku (`diputuskan_oleh`, `resolved_oleh`).

### 3.4 Approval

- Jenis: `spec`, `kontrak`, `sensitif` (wajib `task`), `tunda` (waiver; wajib `pending_id` dan
  `gerbang` `task`|`rilis`). Kartu berupa string atau objek bebas; kunci yang dibaca hermes-client
  ada di [`kartu-approval.md`](kartu-approval.md).
- **Tidak kedaluwarsa.** Selama approval terakhir per jenis masih `waiting` atau ditolak, task
  `blocked`; status asalnya disimpan di `resume_status`.
- Masuk `build` butuh approval `spec` **dan** `kontrak` terakhir yang disetujui. Mundur ke `spec`
  membatalkan spec + kontrak; mundur ke `desain`/`kontrak` membatalkan kontrak.
- Setiap approval membawa `versi` (16 heks pertama SHA-256 dari status, keputusan, catatan,
  waktu/pemutus, dan pengganti) dan `digantikan_oleh` (approval non-batal lebih baru untuk task +
  jenis yang sama; `tunda`: pending + gerbang yang sama), dihitung saat dibaca.

**`POST /ledger/approvals/{id}/decide`**, urutan pemeriksaan:

| # | Kondisi | Hasil |
|---|---|---|
| 0 | Token bukan owner; body tidak lolos skema (termasuk `versi` bukan 16 heks) | 403 `TERLARANG`; 422 `VALIDASI` |
| 1 | `CAIRN_DECIDE_WAJIB_VERSI=1` dan `versi` tidak dikirim | 422, `detail.aturan: versi_wajib` |
| 2 | Approval tidak ada | 404 `TIDAK_DITEMUKAN` |
| 3 | `versi` dikirim tetapi beda dengan versi sekarang | 409, `aturan: versi_basi` |
| 4 | Approval tidak `waiting` (sudah diputuskan/dibatalkan) | 409, `aturan: bukan_waiting` |
| 5 | Approval sudah digantikan | 409, `aturan: digantikan` |
| 6 | Tolak, atau Setuju pada `tunda`, tanpa catatan (kosong/spasi) | 422, `aturan: catatan_wajib` |

Urutan sesuai `decide()` di `packages/cairn/src/service/approvals.ts`: `versi_wajib` diperiksa
**sebelum** pembacaan approval, jadi pada approval yang tidak ada dan tanpa `versi` (flag aktif)
jawabannya 422, bukan 404.

Detail 409 memuat keadaan sekarang: `status`, `keputusan`, `diputuskan_oleh`, `digantikan_oleh`,
`versi`. Setuju pada spec/kontrak/sensitif boleh tanpa catatan.

**[laporan]** `CAIRN_DECIDE_WAJIB_VERSI=1` **aktif di produksi** sejak deploy 6 Desember 2026,
setelah hermes-client yang mengirim `versi` ter-deploy. Akibatnya setiap klien yang memutuskan
approval dengan token owner (kini hanya proxy hermes-client; skrip owner bila ada) wajib mengirim
`versi`. MCP tidak terdampak: ia memakai token agent dan tidak punya tool decide (§3.7). Rollback
flag: hapus variabelnya lalu restart Cairn (tidak perlu rollback PWA), dilakukan **lewat Hermes dengan
rencana yang disetujui pemilik**; ini bukan langkah yang boleh dijalankan sesi agent (§5.1).

### 3.5 Idempotency-Key

- Berlaku untuk semua POST pembuat (project, task, pending, approval, queue; status 201) **dan**
  `/decide` (status 200).
- Kunci + isi sama → respons tersimpan, header `Idempotent-Replayed: true`, tanpa efek ganda. Kunci
  sama dengan isi atau rute lain → 422. Hanya respons sukses yang disimpan.
- Hash = metode + path + body mentah. Kunci dicakup **per peran**, jadi klien wajib membuat kunci unik
  per operasi (mis. UUID).
- Entri disimpan `CAIRN_IDEMPOTENCY_HARI` hari (desimal 0..3650, bawaan 30, `0` = selamanya),
  dibersihkan saat start lalu tiap 6 jam.

### 3.6 Pending, antrean, kunci

- Pending wajib ber-ID `PND-n`; penanda di kode `TODO(PND-n)`. `blocking_for`: `rilis`, `none`, atau
  `task:T-n`. `task:X` menahan X masuk `review`; `rilis` dan `task:*` menahan gerbang rilis.
  Waiver **hanya** lewat approval `tunda` yang disetujui owner; pending tetap open.
- Antrean: satu item per task, enqueue hanya untuk task `review` yang tidak blocked. Item `ready`
  bila semua `depends_on` merged. `ci` hanya untuk item `ready` terdepan per repo, satu `ci` per repo,
  dengan token kunci repo yang sah. `halted` menular ke semua turunan; requeue hanya pada akarnya.
- Kunci repo: lease bawaan 900 dtk (5–3600) + heartbeat; token kunci tidak pernah muncul di GET.

### 3.7 MCP

`cairn-mcp` (stdio) memanggil REST dengan token **agent**, tidak membuka file SQLite. Tool:
`cairn_list_waiting_approvals`, `cairn_create_pending`, `cairn_resolve_pending`, `cairn_enqueue_pr`,
`cairn_get_digest`. Tidak ada tool untuk memutuskan approval.

### 3.8 Proxy hermes-client (konsumen owner)

**[kode, hermes-client, commit rilis saat itu]** Browser tidak pernah memegang token Cairn. Proxy
`/api/ledger/[...path]` memverifikasi JWT Cloudflare Access + allowlist email pemilik, hanya
mengizinkan GET `overview`/`summary`, GET `push-status` (dijawab lokal dari status pemantau push,
tanpa memanggil Cairn) dan `POST approvals/{APR-n}/decide`, mewajibkan `Idempotency-Key` dan body
≤ 16 KB, dan menetapkan `X-Cairn-Actor: owner:<email>`. `versi` yang dikirim tetapi tidak berbentuk
16 heks (huruf kecil) **ditolak 422 oleh proxy** (`kind: validation`) dan tidak sampai ke Cairn;
`versi` yang berbentuk valid diteruskan apa adanya. Untuk 409 `versi_basi`/`digantikan`/`bukan_waiting`, UI menutup dialog,
memuat ulang data, dan **tidak** mencoba ulang otomatis.

## 4. Hasil fase

| Fase | Isi | Status |
|---|---|---|
| 0 | Audit, backup Hermes terverifikasi restore, peer link runner | Selesai **[handoff]** |
| 1 | Cairn dibangun dan dideploy sebagai service loopback; penyempurnaan lewat seneschal PR #1–#5 | Selesai **[handoff]**. Produksi kini di versi terakhir yang ter-deploy, sebelum Backlog Cairn 2 di bawah **[laporan]** |
| 2 | Layar `/ledger` di hermes-client (PR #1), uji end-to-end APR-1 dari HP, allowlist email + verifikasi JWT proxy autentikasi, dua putaran review independen | Selesai **[handoff]** |
| 2+ | Web Push approval baru (hermes-client PR #2), perbaikan skrip deploy (PR #4), CI Node 22 (PR #3), `versi` + penanganan 409 (PR #5) | Deploy gabungan 6 Desember 2026, uji HP lulus **[laporan]** |
| Backlog Cairn | Peran readonly, catatan wajib di Cairn, Idempotency-Key di `/decide`, penyaringan host internal di pesan galat, `versi`/`digantikan_oleh`, tahan ReDoS | Selesai di `main` **[kode]** |
| Backlog Cairn 2 | Batas `depends_on` per permintaan dan issue validasi, penyaringan kredensial melampaui batas pola (seneschal PR #6), Kontrak v2 (PR #7), batas total `depends_on` per task + koreksi kontrak (PR #8) | **MERGED di `main`, BELUM ter-deploy**: produksi Cairn masih di versi sebelum perubahan ini **[laporan]** |
| Batas body Cairn | Batas ukuran body POST di Cairn sendiri (`CAIRN_BODY_MAKS_KB`, bawaan 64 KiB, 413 `TERLALU_BESAR`; keputusan-desain 37; seneschal PR #11) | **MERGED di `main`, BELUM ter-deploy**: produksi Cairn masih di versi sebelum perubahan ini **[laporan]** |

Hardening yang sudah dikerjakan **[handoff]**: token MCP dirotasi; akses publik berada di balik
proxy terautentikasi; layanan host yang tidak perlu dimatikan dan sisa konfigurasi lama dibersihkan;
origin klien divalidasi; kredensial layanan yang tidak dipakai dihapus; backup berjadwal.

## 5. Keputusan yang sudah diambil

Semua **[handoff]** kecuali disebut lain.

1. **Deploy hanya lewat Hermes**, dengan rencana yang disetujui pemilik lebih dulu, backup dan
   rollback satu langkah, restart sebagai proses terlepas. Sesi Claude Code tidak pernah deploy dan
   tidak menyentuh direktori aplikasi produksi, service/unit, nginx, atau env/token produksi.
2. **Merge-gate**: CI hijau, review independen "AMAN DIMERGE" dari sesi yang **bukan** penulis
   perbaikan, merge commit tanpa bypass. Pemilik mendelegasikan development, PR, dan merge ke sesi
   orkestrator (5 Desember 2026); pemilik tetap dibutuhkan untuk deploy/infra, token/kunci, login
   OAuth, uji fisik di HP, DNS/Cloudflare, dan sinyal cutover.
3. **Satu penulis per worktree.** Sesi reviewer read-only dan menyerang dengan tes sendiri.
4. **Kunci privat backup (age) disimpan offline oleh pemilik**, tidak pernah di VPS. Backup Cairn
   terenkripsi age.
5. **Semua repo baru private.**
6. **Cairn loopback.** Akses dari luar hanya lewat proxy hermes-client (autentikasi + allowlist).
   Runner nanti terhubung lewat jaringan privat tanpa membuka Cairn.
7. **Token/kunci tidak pernah ditempel di chat, dicetak di laporan, atau di-commit.**
8. **Tes daemon tidak berjalan sebagai root** di lokasi sistem bawaan: pakai user dan path sementara,
   batasi CPU/memori, matikan proses uji setelahnya (pelajaran dari insiden sebelumnya).
9. **Tes memakai Cairn lokal** berdata palsu dan token acak.
10. **Layanan akses jarak jauh yang tidak perlu tetap mati**; T3 dipakai lewat jaringan privat dan diganti paling akhir.
11. **DNS lama tidak disentuh** tanpa perintah eksplisit pemilik.
12. **Provider model cadangan gratis ditunda** (risiko data dipakai untuk pelatihan).
13. **Digest proyek dihitung saat dibaca**, deterministik, tanpa LLM **[kode; keputusan-desain 27]**.
14. **Approval tidak kedaluwarsa**; waiver hanya lewat approval `tunda` **[kode]**.
15. **Model kerja**: Opus effort tinggi untuk rencana, keamanan, dan review; Sonnet untuk
    implementasi rutin.

## 6. Fase berikutnya

1. **Cutover agent non-root.** Sesi agent berjalan sebagai user tanpa hak root dengan unit system
   sendiri, login OAuth baru, dan token GitHub fine-grained (Contents RW, Pull requests RW, Actions
   read, 90 hari) yang dipasang pemilik sendiri. Matriks verifikasi mencakup "agent tidak bisa membaca
   file env token owner", dengan rollback per langkah. Didahului uji instance di port lain.
   **Menunggu sinyal "mulai" dari pemilik.** Inilah yang memberi pembatas teknis nyata bagi sesi agent.
2. **Fase 3: orkestrator** (dimulai dengan sesi desain khusus). Rencana awal:
   - Claude Code headless (`stream-json`) + skill + MCP Cairn (prefix `cairn_`).
   - Driver "orch" di hermes-client (`src/lib/gateway/`), tidak meniru protokol Hermes.
   - Kunci repo per repo dengan lease/heartbeat (sudah ada di Cairn **[kode]**), satu worktree per task.
   - Trunk-based: push ke `main` hanya lewat antrean.
   - Gerbang merge: tes penerimaan dari spesifikasi, reviewer agent wajib dengan model terkuat, PR
     kecil, staging + rollback, area sensitif butuh approval manusia; pemindai `TODO` wajib
     `PND-n` (fase 4).
3. **Fase 5: runner lokal milik pemilik** (lewat jaringan privat; Cairn tetap loopback), porting skill Hermes
   bertahap, T3 diganti paling akhir.

## 7. Belum diverifikasi / terbuka

- **ToS dan batas laju langganan Claude** untuk orkestrator kustom (Fase 3). Belum dicek.
- **Restore backup Cairn di runner lokal pemilik** (dekripsi age + `integrity_check`) belum dikonfirmasi pemilik;
  catatan pemulihan dan salinan tambahan kunci privat juga belum.
- **Token readonly** belum dibuat di produksi **[laporan]**.
- Batas `depends_on` (100) dan jumlah issue validasi (20) sudah MERGED di seneschal PR #6,
  batas total per task di PR #8, dan batas body POST Cairn (§3.3), tetapi
  **belum ter-deploy**: produksi Cairn masih di versi sebelum perubahan ini, jadi di produksi batas itu belum berlaku
  (body POST kini hanya dibatasi proxy hermes-client 16 KB) sampai Hermes men-deploy dengan rencana
  yang disetujui pemilik.
- Isi dokumen kontrak lama (penomoran bagian, rincian yang tidak terbawa ke handoff) tidak bisa
  dipulihkan; bila ada salinannya, bandingkan dengan dokumen ini.
- Pernyataan bertanda **[laporan]** dan **[handoff]** tidak diverifikasi ulang oleh penulis dokumen ini.
