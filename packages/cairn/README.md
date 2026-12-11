# Cairn (`@seneschal/cairn`)

Ledger Seneschal: satu file SQLite berisi project, task, pending, approval, antrean, dan event.
Aturan bagian 4 dan 13 kontrak ditegakkan **di kode**, bukan oleh agent. Agent hanya bisa
mengubah ledger lewat REST/MCP dengan token perannya.

## Menjalankan

```sh
pnpm --filter @seneschal/cairn build

export CAIRN_DB=/var/lib/seneschal/cairn.db        # default ./cairn.db
export CAIRN_HOST=127.0.0.1 CAIRN_PORT=7420        # default
export CAIRN_TOKEN_OWNER=$(openssl rand -hex 32)   # tiga token wajib, ≥ 32 karakter, berbeda
export CAIRN_TOKEN_SYSTEM=$(openssl rand -hex 32)
export CAIRN_TOKEN_AGENT=$(openssl rand -hex 32)
# opsional: export CAIRN_TOKEN_READONLY=$(openssl rand -hex 32)   # peran baca saja
# opsional: export CAIRN_BODY_MAKS_KB=64          # batas body POST (KiB, bulat 1..1024)

node packages/cairn/dist/bin/migrate.js   # opsional; server juga menjalankan migrasi saat start
node packages/cairn/dist/bin/server.js
```

Server bind ke `127.0.0.1` secara default; ubah `CAIRN_HOST` hanya dengan sengaja.

### Mode pengembangan

Mode pengembangan tanpa build: `pnpm --filter @seneschal/cairn dev:server`.

### Backup

```sh
CAIRN_DB=/var/lib/seneschal/cairn.db node packages/cairn/dist/bin/backup.js /backup/cairn-$(date +%F).db
```

Memakai SQLite online backup (aman saat server berjalan), menolak menimpa file yang ada, lalu
menjalankan `integrity_check` dan `foreign_key_check` pada salinan; keluar dengan kode 1 bila gagal.
Binari: `cairn-backup <tujuan>`.

### Migrasi skema 4 (task `dibatalkan`)

Skema 4 menambah status task akhir `dibatalkan` (`POST /ledger/tasks/{id}/cancel`). Urutan pasang:
Cairn dulu (migrasi 3 → 4), baru daemon orkestrator. Daemon lama tidak mengenali status ini, jadi
jangan menutup task selama daemon lama masih berjalan tanpa jeda.

| Hal | Nilai |
|---|---|
| Dari → ke | `user_version` 3 → 4 |
| Isi | tabel `task` dibangun ulang (CHECK status tidak bisa di-ALTER di SQLite): kolom baru `alasan_dibatalkan` (NULL untuk semua baris lama), CHECK status + pasangan status/alasan, trigger `task_dibatalkan_akhir` dan `task_merged_tidak_dibatalkan`; indeks dan trigger lama dibuat ulang; rowid dipertahankan |
| Keamanan | `foreign_keys` dimatikan hanya selama transaksi migrasi; `foreign_key_check` wajib kosong sebelum commit, kalau tidak rollback dan DB tetap skema 3 (server gagal start, ledger utuh) |
| Waktu | sebanding jumlah task (ratusan baris: milidetik) |
| Diuji | `packages/cairn/test/migrasi-batal.test.ts` (data skema 3 berisi induk/anak, dependensi, antrean ber-PR, berkas WAL nyata) |

Rollback = pulihkan backup skema 3 + kode lama (tulisan sesudahnya hilang). Kode lama bisa membuka DB
skema 4, tetapi penjaga "versi DB = versi kode" sengaja menolaknya; jangan dilonggarkan tanpa
keputusan pemilik. Pada kode lama, task yang sudah dibatalkan tetap terkunci oleh trigger DB (respons
500, bukan 409).

## Peran dan token

Peran ditentukan **hanya** dari token (`Authorization: Bearer <token>`). Header `X-Cairn-Actor`
dicatat apa adanya ke `event.pelaku` dan tidak pernah dipakai untuk otorisasi.

| Aksi | owner | system | agent | readonly |
|---|:-:|:-:|:-:|:-:|
| Baca semua (semua rute GET) | ✓ | ✓ | ✓ | ✓ |
| Buat project/task/pending/approval, transisi task (kecuali ke merged), resolve pending, enqueue | ✓ | ✓ | ✓ | |
| Memutuskan approval (termasuk waiver `tunda`) | ✓ | | | |
| Requeue item antrean yang halted | ✓ | | | |
| Transisi antrean `ci` / `merged` / `halted`, kunci repo, task ke `merged` | | ✓ | | |
| Membatalkan task (status akhir `dibatalkan`) | ✓ | ✓ | | |

Pelanggaran menghasilkan `403 TERLARANG`. Peran `readonly` ditolak untuk metode apa pun selain
GET/HEAD sebelum body dibaca, dan izin tulis juga dicek lagi di service.

### Token readonly (opsional)

Untuk dasbor, pemantau, atau agent yang cukup membaca. Tidak aktif bila `CAIRN_TOKEN_READONLY`
kosong/tidak di-set. Bila di-set: minimal 32 karakter dan berbeda dari tiga token lain (server
menolak start bila tidak). Cara menambahkannya di produksi (dikerjakan pemilik sendiri lewat SSH;
jangan tempel token ke chat, commit, atau log):

1. Buat token di server: `openssl rand -hex 32`.
2. Tambahkan baris `CAIRN_TOKEN_READONLY=<token>` ke file environment service Cairn yang sama
   dengan tiga token lain (file milik root, mode `0600`).
3. Restart service Cairn, lalu cek: `GET /ledger/projects` dengan token itu → 200, dan
   `POST /ledger/projects` → 403.
4. Berikan token hanya ke klien baca (mis. `CAIRN_TOKEN` untuk `cairn-mcp` yang hanya membaca).
   Mencabut = hapus baris itu + restart.

## Pesan galat

Pesan dan `detail` galat yang dikirim ke klien disaring: URL, IP, `host:port`, host internal
(`*.internal`, `*.local`, `*.svc`, …, token sesudah `ENOTFOUND`/`ECONNREFUSED`/…), `localhost`,
kredensial `user:pass@host` (termasuk `owner:x@host` di teks bebas), path sistem berkas (`/opt`,
`/etc`, `/var`, `/root`, `/.env`, UNC `\\server\share`, …), dan baris stack diganti
`[kredensial]`/`[url]`/`[host]`/`[path]` atau dihapus. Pelaku `peran:email` hanya dibiarkan utuh
sebagai nilai kunci detail pelaku (`diputuskan_oleh`, `resolved_oleh`). Teks dipotong ke 2000
karakter (`…[terpotong]`) sebelum disaring, dan id lebih dari 64 karakter tidak digemakan di pesan
404, sehingga biaya penyaring tetap kecil terhadap input adversarial. Galat tak terduga hanya menjawab `500 {"kode":"INTERNAL","detail":{"ref":"<uuid>"}}`;
galat lengkap ada di log server dengan `ref` yang sama. `cairn-mcp` juga tidak meneruskan alamat
Cairn ke agent saat jaringan gagal (detail di stderr server MCP). Token dibandingkan dengan perbandingan waktu-konstan
(di-hash lalu `timingSafeEqual`) dan tidak pernah masuk ke event, log, atau pesan error.

## Aturan yang ditegakkan

- **Gerbang status task**: `spec → desain → kontrak → build → review → merged`, maju satu langkah.
  Masuk `build` butuh approval `spec` **dan** `kontrak` terakhir yang disetujui. `merged` final.
  Mundur ke `spec` membatalkan approval spec + kontrak; mundur ke `desain`/`kontrak` membatalkan kontrak.
- **Task dibatalkan** (skema 4). Status akhir di luar alur untuk task yang tidak akan dikerjakan
  (duplikat, terbengkalai): `POST /ledger/tasks/{id}/cancel {"alasan": "..."}`, hanya owner/system,
  dari status non-merged mana pun (termasuk `blocked`). `alasan` wajib, ≤ 500 karakter, satu baris
  (tanpa karakter kontrol/bidi), disimpan di `alasan_dibatalkan` (null untuk task lain). Tidak bisa
  dibuka lagi (buat task baru), juga ditegakkan trigger DB. Dalam satu transaksi: approval `waiting`
  milik task → `dibatalkan`; item antrean waiting/ready → `halted` (alasan pembatalan); item `ci` →
  **409** `aturan: antrean_ci`. Ditolak **409** bila task `merged` (`sudah_merged`), masih punya anak
  aktif (`anak_aktif`, batalkan anak dulu) atau dependen aktif (`dependen_aktif`). Kirim ulang dengan
  alasan sama = 200 apa adanya; alasan lain → 409 `task_dibatalkan`. Sesudahnya task tidak bisa
  ditransisi, menerima approval/pending/dependensi/anak, atau masuk antrean (409 `task_dibatalkan`);
  pending `task:X` untuk X dibatalkan tidak lagi menahan gerbang rilis. Daemon seneschal tidak pernah
  menjadwalkan task dibatalkan.
- **Approval tidak kedaluwarsa.** Selama ada approval `waiting` (atau ditolak) untuk sebuah task,
  task itu `blocked` dan status asalnya disimpan di `resume_status`. Setelah disetujui, task kembali.
- **Pewarisan approval induk → anak** (fase-3 §5.5, MC1). `induk` opsional saat membuat task,
  immutable, satu tingkat, satu project. Approval kontrak induk menyimpan snapshot
  `anak: [{task, judul, cakupan}]` yang diisi Cairn dalam transaksi pembuatan; body wajib membawa
  `anak: [{task, cakupan}]` yang himpunannya sama dengan anak di ledger (absen = `[]`), beda →
  **409** `KONFLIK` `aturan: anak_beda`. Anak mewarisi spec + kontrak induk hanya bila tercantum di
  snapshot approval kontrak induk terakhir (non-batal, nomor `APR-n`) dan `warisan_dicabut` false;
  approval spec/kontrak milik anak sendiri mengalahkan warisan. Anak yang mundur ke
  `spec`/`desain`/`kontrak` kehilangan warisan permanen. Perubahan approval/status induk
  merekonsiliasi semua anak: anak yang warisannya menunggu/ditolak, atau yang di `build`/`review`
  tanpa approval efektif, menjadi `blocked`. Urutan selalu dari nomor ID, tidak dari jam.
- **Jejak peran dan PR/SHA** (MC2). `approval.dibuat_peran` = peran token pembuat (null untuk approval
  lama). Antrean menyimpan `pr` dan `head_sha` (opsional; saat enqueue hanya dari token system; head
  berganti lewat transisi, termasuk `ci` → `ci` oleh pemegang kunci, bukan enqueue ulang) serta
  `merge_sha` (hanya peran system, hanya saat `merged`). Transisi antrean menerima `Idempotency-Key`;
  requeue owner boleh `{"kosongkan": ["pr", "head_sha"]}`.
- **Pending wajib ber-ID** (`PND-n`). `blocking_for: task:X` menahan X masuk `review` (X yang sudah
  `review` turun ke `blocked`). `blocking_for: rilis` atau `task:*` menahan gerbang rilis.
  Waiver hanya lewat approval `tunda` yang disetujui owner; pending tetap open.
- **Antrean**: item `ready` otomatis bila semua `depends_on` sudah `merged`; daftar urut topologis;
  `ci` hanya untuk item `ready` terdepan di repo-nya dan butuh token kunci repo; `halted` menjalar ke
  semua turunan; `merged` menandai task, melepas kunci, dan memperbarui digest.
- **Kunci per repo** (nilai `repo` per task, default dari project) dengan token dan lease + heartbeat.
- **Digest proyek** (≤ 200 kata) dihitung saat dibaca (deterministik, tanpa LLM): tujuan, kondisi task dan
  antrean, lima keputusan terakhir, pending terbuka, approval menunggu. Snapshot historis disimpan
  hanya saat merge (`snapshot` di respons).
- **Event append-only** (trigger SQLite menolak UPDATE/DELETE).

## API REST

Semua rute `/ledger/*` butuh token. Error: `{"error": {"kode", "pesan", "detail"}}` dengan status
401/403/404/409 (`KONFLIK`, `GERBANG`)/413 (`TERLALU_BESAR`)/422. Body POST dibatasi
`CAIRN_BODY_MAKS_KB` KiB (bawaan 64; nilai di luar bilangan bulat 1..1024 membuat server menolak
start); lebih dari itu → **413** `TERLALU_BESAR` dengan `detail.maks_byte`, diperiksa sesudah token
dan peran (tanpa token tetap 401, readonly tetap 403) dan sebelum body diparse atau di-hash
Idempotency-Key. Body chunked/tanpa `Content-Length` dihitung saat dibaca; 413 menutup koneksi
(`Connection: close`). POST pembuat (project, task, pending, approval, queue),
`POST /ledger/approvals/{id}/decide`, dan `POST /ledger/tasks/{id}/cancel` menerima header `Idempotency-Key`: permintaan ulang
dengan kunci + isi sama mengembalikan respons yang sama (header `Idempotent-Replayed: true`) tanpa
efek ganda; kunci sama dengan isi atau rute lain → 422. Hanya respons sukses yang disimpan.
Kunci dicakup **per peran**, bukan per klien: dua klien owner yang memakai kunci sama saling
menerima replay, jadi buat kunci unik per operasi (mis. UUID). Entri disimpan
`CAIRN_IDEMPOTENCY_HARI` hari (desimal biasa 0..3650, bawaan 30, pecahan boleh, `0` = simpan
selamanya; nilai lain seperti `1e9`/`0x1e` membuat server menolak start), dibersihkan saat
server start lalu tiap 6 jam; mengulang kunci yang sudah dibersihkan dieksekusi sebagai permintaan baru.

### Memutuskan approval (`/decide`)

Body: `{keputusan: "setuju" | "tolak", catatan?: string, versi?: string}`. Urutan pemeriksaan:

1. `versi` (opsional) dikirim tetapi beda dengan `versi` approval sekarang → **409** `aturan: versi_basi`.
   `versi` ada di setiap respons approval (GET satu/daftar); berubah bila status, keputusan, atau
   penggantinya berubah. Dengan `CAIRN_DECIDE_WAJIB_VERSI=1`, `versi` wajib (tanpa itu **422**
   `aturan: versi_wajib`); bawaan mati agar klien lama tetap jalan.
2. Approval tidak `waiting` (sudah diputuskan / dibatalkan) → **409** `aturan: bukan_waiting`.
3. Approval sudah **digantikan** approval non-batal yang lebih baru untuk task + jenis yang sama
   (tunda: pending + gerbang yang sama), lihat field `digantikan_oleh` → **409** `aturan: digantikan`.
   Hanya approval terakhir yang berlaku, jadi keputusan atas yang lama tidak akan berpengaruh.
4. **Catatan wajib** untuk semua **Tolak** dan untuk **Setuju pada waiver (`tunda`)** → tanpa catatan
   (kosong/spasi) **422** `aturan: catatan_wajib`. Setuju pada spec/kontrak/sensitif boleh tanpa catatan.

Detail 409 memuat keadaan sekarang (`status`, `keputusan`, `diputuskan_oleh`, `digantikan_oleh`,
`versi`) agar klien bisa menampilkan siapa yang sudah memutuskan.

| Metode | Rute | Peran |
|---|---|---|
| GET | `/health` | tanpa token |
| GET/POST | `/ledger/projects` · GET `/ledger/projects/{id}` | semua |
| GET | `/ledger/projects/{id}/digest` · `/ledger/projects/{id}/release-gate` | semua |
| GET/POST | `/ledger/tasks?project=` · GET `/ledger/tasks/{id}` | semua |
| POST | `/ledger/tasks/{id}/transition` `{status}` | semua; `merged` hanya system |
| POST | `/ledger/tasks/{id}/cancel` `{alasan}` | owner, system |
| GET/POST | `/ledger/approvals?status=&project=` · GET `/ledger/approvals/{id}` | semua |
| POST | `/ledger/approvals/{id}/decide` `{keputusan: setuju\|tolak, catatan?, versi?}` | owner |
| GET/POST | `/ledger/pending?project=&status=` · GET `/ledger/pending/{id}` | semua |
| POST | `/ledger/pending/{id}/resolve` `{pr}` | semua |
| GET/POST | `/ledger/queue?project=` · GET `/ledger/queue/{task}` | semua |
| POST | `/ledger/queue/{task}/transition` `{status: ci\|merged\|halted, token?, alasan?}` | system |
| POST | `/ledger/queue/{task}/requeue` | owner |
| GET | `/ledger/locks` | semua |
| POST | `/ledger/locks/acquire` `{repo, holder, ttl_detik?}` · `/heartbeat` · `/release` `{repo, token}` | system |
| GET | `/ledger/events?since=<id\|ISO>&limit=` | semua |

### Contoh

```sh
C=http://127.0.0.1:7420
A="Authorization: Bearer $CAIRN_TOKEN_AGENT"
O="Authorization: Bearer $CAIRN_TOKEN_OWNER"
S="Authorization: Bearer $CAIRN_TOKEN_SYSTEM"
J="content-type: application/json"

# Project (repo bawaan) dan task (repo bisa diganti per task)
curl -s -X POST $C/ledger/projects -H "$A" -H "$J" -H 'Idempotency-Key: prj-kerangka' \
  -d '{"nama":"Kerangka","tujuan":"Login, satu layar, satu endpoint, satu tabel","repo":"adamramadhn/kerangka-api"}'
curl -s -X POST $C/ledger/tasks -H "$A" -H "$J" -d '{"project":"PRJ-1","judul":"Endpoint login"}'
curl -s -X POST $C/ledger/tasks -H "$A" -H "$J" \
  -d '{"project":"PRJ-1","judul":"Layar login","repo":"adamramadhn/kerangka-web","depends_on":["T-1"]}'

# Approval spec -> task blocked sampai owner memutuskan (tanpa kedaluwarsa)
curl -s -X POST $C/ledger/approvals -H "$A" -H "$J" -H 'Idempotency-Key: apr-spec-t1' \
  -d '{"task":"T-1","jenis":"spec","kartu":{"proyek":"Kerangka","keputusan":"Setujui spec login?","opsi":"A / B"}}'
curl -s "$C/ledger/approvals?status=waiting" -H "$O"
curl -s -X POST $C/ledger/approvals/APR-1/decide -H "$O" -H "$J" -H 'Idempotency-Key: dec-apr1' \
  -d '{"keputusan":"setuju","catatan":"ok"}'
curl -s -X POST $C/ledger/approvals/APR-1/decide -H "$A" -H "$J" -d '{"keputusan":"setuju"}'   # 403

# Transisi; build ditolak (409 GERBANG) tanpa approval kontrak yang disetujui
curl -s -X POST $C/ledger/tasks/T-1/transition -H "$A" -H "$J" -d '{"status":"desain"}'

# Pending sebelum menunda; TODO di kode ditulis TODO(PND-1)
curl -s -X POST $C/ledger/pending -H "$A" -H "$J" -H 'Idempotency-Key: pnd-ratelimit' \
  -d '{"project":"PRJ-1","task_asal":"T-1","judul":"Rate limit login","alasan":"Butuh Redis","blocking_for":"rilis"}'
curl -s $C/ledger/projects/PRJ-1/release-gate -H "$A"
curl -s -X POST $C/ledger/pending/PND-1/resolve -H "$A" -H "$J" -d '{"pr":"adamramadhn/kerangka-api#7"}'

# Waiver: owner mengizinkan task melewati gerbang tanpa pending selesai
# (contoh: PND-2 dibuat dengan blocking_for task:T-1)
curl -s -X POST $C/ledger/approvals -H "$A" -H "$J" \
  -d '{"jenis":"tunda","pending_id":"PND-2","gerbang":"task","kartu":"Lanjut review tanpa audit log?"}'

# Antrean (task berstatus review) lalu proses antrean memegang kunci repo
curl -s -X POST $C/ledger/queue -H "$A" -H "$J" -H 'Idempotency-Key: q-t1' \
  -d '{"task":"T-1","branch":"feat/login","base":"main","depends_on":[]}'
TOKEN=$(curl -s -X POST $C/ledger/locks/acquire -H "$S" -H "$J" \
  -d '{"repo":"adamramadhn/kerangka-api","holder":"antrean@host","ttl_detik":900}' | jq -r .token)
curl -s -X POST $C/ledger/queue/T-1/transition -H "$S" -H "$J" -d "{\"status\":\"ci\",\"token\":\"$TOKEN\"}"
curl -s -X POST $C/ledger/queue/T-1/transition -H "$S" -H "$J" -d "{\"status\":\"merged\",\"token\":\"$TOKEN\"}"

curl -s $C/ledger/projects/PRJ-1/digest -H "$A"
curl -s "$C/ledger/events?since=0&limit=100" -H "$A"
```

## Server MCP

`cairn-mcp` adalah server MCP stdio yang memanggil REST Cairn dengan token **agent**; ia tidak
membuka file SQLite. Tool:

| Tool | Padanan REST |
|---|---|
| `cairn_list_waiting_approvals {project?}` | `GET /ledger/approvals?status=waiting` |
| `cairn_create_pending {project, task_asal, judul, alasan, blocking_for, idempotency_key?}` | `POST /ledger/pending` |
| `cairn_resolve_pending {pending_id, pr}` | `POST /ledger/pending/{id}/resolve` |
| `cairn_enqueue_pr {task, branch, base, depends_on?, idempotency_key?}` | `POST /ledger/queue` |
| `cairn_get_digest {project}` | `GET /ledger/projects/{id}/digest` |

Setiap panggilan pembuat membawa `Idempotency-Key` (dibuat otomatis bila tidak diberikan) dan diulang
dengan kunci yang sama bila jaringan gagal. Tidak ada tool untuk memutuskan approval; REST juga
menolaknya untuk token agent.

Mendaftarkan ke Claude Code:

```sh
claude mcp add cairn \
  -e CAIRN_URL=http://127.0.0.1:7420 \
  -e CAIRN_TOKEN="$CAIRN_TOKEN_AGENT" \
  -e CAIRN_ACTOR=claude@host \
  -- node /path/to/seneschal/packages/cairn/dist/bin/mcp.js
```

atau `.mcp.json`:

```json
{
  "mcpServers": {
    "cairn": {
      "command": "node",
      "args": ["/path/to/seneschal/packages/cairn/dist/bin/mcp.js"],
      "env": { "CAIRN_URL": "http://127.0.0.1:7420", "CAIRN_TOKEN": "<token agent>", "CAIRN_ACTOR": "claude@host" }
    }
  }
}
```

Contoh pemakaian oleh agent: sebelum menunda rate limit, panggil `cairn_create_pending` dengan
`blocking_for: "rilis"`, tulis `TODO(PND-3)` di kode, lalu setelah PR-nya merge panggil
`cairn_resolve_pending {pending_id: "PND-3", pr: "adamramadhn/kerangka-api#9"}`.

## Struktur

```
src/
  db/        koneksi (WAL, foreign_keys, busy_timeout), migrasi (PRAGMA user_version)
  domain/    tipe, error, peran + matriks izin, skema zod
  rules/     logika murni: status task, penyebab blok, graf/topologi, antrean, digest
  service/   Ledger: transaksi, event, project, task, approval, pending, antrean, kunci, digest
  http/      app Hono + autentikasi token peran
  mcp/       klien REST + server MCP
  bin/       cairn-server, cairn-mcp, cairn-migrate
test/        uji vitest per aturan (+ fixture pekerja lintas proses untuk uji kunci)
```
