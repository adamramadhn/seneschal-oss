# Kontrak API daemon ↔ PWA (MP, v1 + v2 + v3)

Antarmuka antara daemon Seneschal dan backend PWA (`hermes-client`, §6.3). Tipe dan validator:
[`packages/orchestrator/src/pwa/kontrak.ts`](../packages/orchestrator/src/pwa/kontrak.ts).

## Cakupan

| Ada (v1, v2, v3) | Tidak ada |
|---|---|
| Baca status: jeda, batas harian, slot dan sesi pemegangnya, anomali slot | **Approval** dalam bentuk apa pun: tetap hanya lewat `/ledger` Cairn (K4) |
| Baca daftar task/PR yang sedang ditangani daemon (≤ 200); v2: plus repo, putaran, kode terakhir | Chat perencana (percakapan bolak-balik dengan perencana) |
| Kendali §6.1/U3: jeda, lanjut, reset batas harian, henti paksa (per slot, atau `semua` = jeda lalu henti) | Log, stream sesi, teks bebas apa pun dari daemon atau agent |
| v3: **arahan baru** pemilik → permintaan perencanaan `P-n` (perencana menyusun task + kartu spec/kontrak di Cairn, disetujui di `/ledger`); daftar ≤ 50 permintaan terbaru | Teks arahan di jawaban mana pun (hanya dikirim PWA → daemon) |

Jawaban hanya berisi id, enum, angka, SHA, dan waktu: tidak ada teks bebas, jadi tidak ada keluaran agent yang
bisa sampai ke layar pemilik lewat API ini (scrub teks PWA tetap tugas `hermes-client` untuk sumber lain). Satu-satunya
teks bebas di API ini adalah teks arahan pemilik di **permintaan** `arahan` (arah PWA → daemon); daemon menyimpannya
sebagai DATA perencana dan tak pernah mengirimkannya kembali.

## Transport

- Unix socket kedua milik daemon (produksi: `/run/seneschal/pwa/pwa.sock`, catatan deploy di §10.3 blok MP). Tanpa TCP.
- Peer diautentikasi kernel (`SO_PEERCRED`/`SO_PEERPIDFD`): hanya uid user service PWA khusus yang dikonfigurasi
  (bukan root, bukan uid daemon), opsional juga cgroup unit PWA. Selain itu: satu baris `PEER_DITOLAK` lalu ditutup.
- JSON per baris (UTF-8, diakhiri `\n`), satu permintaan → tepat satu jawaban, urut sesuai permintaan pada koneksi itu.
- Autentikasi pemilik (JWT Cloudflare Access, `Origin`/`Sec-Fetch-Site`, R6) dikerjakan `hermes-client` sebelum
  meneruskan; daemon tidak menerima token pemilik dan tidak memercayai klaim identitas di pesan.

## Permintaan

```json
{"v":2,"id":"r-17","op":"henti_paksa","arg":{"slot":"p2"}}
{"v":3,"id":"r-18","op":"arahan","arg":{"teks":"Tambahkan batas ukuran body di /api/x","kunci":"3n7Kq0w-Zp4sYb1c"}}
```

| Kunci | Aturan |
|---|---|
| `v` | Persis `1`, `2`, atau `3` (number). Jawaban memakai versi yang sama (lihat [Versi](#versi)) |
| `id` | String `[A-Za-z0-9_-]{1,64}`, digemakan di jawaban |
| `op` | `status`, `tugas` (baca); `jeda`, `lanjut`, `reset_harian`, `henti_paksa` (kendali); **v3 saja**: `arahan` (tulis), `arahan_daftar` (baca). Op v3 pada `v` 1/2 → `OP_TIDAK_DIKENAL` (perilaku daemon lama) |
| `arg` | **Wajib** untuk `henti_paksa` (`{"slot":"p1"\|"p2"\|"rev"\|"plan"\|"semua"}`; `{}` atau tanpa `arg` ditolak (`ARG_TIDAK_VALID`): "semua" tak pernah tersirat) dan `arahan` (`{"teks":…,"kunci":…}`, lihat [Arahan](#arahan-v3)); op lain tanpa `arg` |

Kunci lain apa pun (termasuk `__proto__`) ditolak. Satu baris maks 4096 byte.

**Henti paksa.** Per slot maupun `semua`: daemon **menjeda dulu** (sama dengan `jeda`; M5b-5: tanpa jeda, task yang
sesinya dihentikan langsung dijadwalkan ulang dan memakai jatah harian lagi), lalu membatalkan sesi slot target milik
daemon (yang belum menyalakan unit tak pernah dimulai), lalu menghentikan unit sesi slot itu (per slot: hanya slot itu;
slot lain yang sedang berjalan dibiarkan). Jeda gagal → tidak ada yang dihentikan. Jawaban `StatusPwa` menunjukkan
`jeda.terjeda: true`; lanjutkan dengan `lanjut` bila perlu.

## Jawaban

```json
{"v":2,"id":"r-17","ok":true,"hasil":{...}}
{"v":2,"id":"r-17","ok":false,"galat":"ARG_TIDAK_VALID"}
```

`id` = `null` bila permintaan tidak bisa diurai sampai `id`. Amplop `v` = versi permintaan bila sudah terbaca dan
didukung; selain itu (`LAJU_TERLAMPAUI` sebelum parse, bukan JSON, `id`/`v` tidak valid, `VERSI_TIDAK_DIDUKUNG`,
`PEER_DITOLAK`, `PESAN_TERLALU_BESAR`) `v` = `1`, yang dipahami PWA lama dan baru. `status` dan semua op kendali mengembalikan
`StatusPwa` sesudah aksi (PWA tidak perlu memanggil `status` lagi):

```json
{
  "jeda": {"terjeda": true, "sebab": "DIJEDA"},
  "harian": {"maks": 20, "sisa": 0, "alasan": "BATAS_HARIAN_HABIS"},
  "slot": [
    {"slot": "p1", "jenis": "pekerja", "sesi": "3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b"},
    {"slot": "p2", "jenis": "pekerja", "sesi": null},
    {"slot": "rev", "jenis": "reviewer", "sesi": null},
    {"slot": "plan", "jenis": "perencana", "sesi": null}
  ],
  "anomaliSlot": false,
  "waktu": "2026-12-07T01:02:03.004Z"
}
```

- `jeda.sebab`: `null` bila tidak terjeda; selain itu `DIJEDA` (pemilik), `BELUM_ADA` (instalasi baru),
  `TAK_TERBACA`/`TAK_DIKENAL` (status rusak: fail-closed, tampilkan sebagai peringatan).
- `harian.alasan`: `null` (wajib `sisa` ≥ 1), `BATAS_HARIAN_HABIS`, atau `BATAS_HARIAN_RUSAK` (keduanya `sisa` = 0);
  `maks` ≤ 10000.
- `slot`: selalu empat entri berurutan `p1`, `p2`, `rev`, `plan`; satu sesi tak pernah di dua slot. `anomaliSlot: true`
  = penjadwal menunda semua.
- Teks `hasil` yang dikirim adalah persis teks yang divalidasi daemon (`serialisasiJawaban`: stringify → parse →
  validasi), jadi `toJSON`/getter di objek daemon tak bisa menyelundupkan kunci atau teks lain.

`StatusPwa` sama persis di v1, v2, dan v3.

`tugas` mengembalikan `{"tugas": [TugasPwa, ...]}` (≤ 200). v1:

```json
{"task": "T-7", "status": "menunggu_review", "slot": null, "pr": 12, "head": "<sha 40 hex>", "diperbarui": "<ISO>"}
```

v2 = kunci v1 **plus** `repo`, `putaran`, `kode` (ketiganya wajib, boleh `null`; kunci lain tetap ditolak):

```json
{"task": "T-7", "status": "berjalan", "slot": "p1", "pr": 12, "head": "<sha 40 hex>", "diperbarui": "<ISO>",
 "repo": "adamramadhn/seneschal-oss", "putaran": 1, "kode": "CI:GAGAL"}
```

- `status` ∈ `antre`, `berjalan`, `menunggu_ci`, `menunggu_review`, `menunggu_pemilik`, `di_antrean_merge`, `selesai`,
  `berhenti`. Sumber: fase alur daemon (§3, `daemon/fase.ts`): `pekerja` → `antre` (menunggu slot/jatah/jeda), `ci`
  → `menunggu_ci`, `review` → `menunggu_review`, `pemilik` → `menunggu_pemilik` (kartu sensitif di `/ledger` Cairn,
  atau langkah pasca-review berikutnya), `antre` → `di_antrean_merge`, `selesai`, `berhenti`; sesi berjalan untuk
  task itu → `berjalan` (+ `slot`). Task tanpa alur (hanya di antrean Cairn) dipetakan dari status antrean.
- `pr`/`head`: dari alur daemon (sumber utama), lalu item antrean Cairn (hanya bila MC2 aktif), lalu catatan PR daemon.
- `repo` (v2): `pemilik/nama` GitHub (`^[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9._-]{1,100}$`), dari alur/item
  antrean, bukan teks bebas; PWA membangun tautan `https://github.com/<repo>/pull/<pr>` darinya.
- `putaran` (v2): 0 = putaran pertama, 1..3 = putaran perbaikan (`MAKS_PUTARAN_ALUR`); `null` = tak ada alur.
- `kode` (v2): kode status tetap daemon terakhir (`^[A-Z0-9_:.-]{1,128}$`, sama dengan `RE_KODE_STATUS`): sebab
  putaran perbaikan (`CI:<kode>`, `REVIEW:PERLU_PERBAIKAN`, `GERBANG:<kode>`), sebab berhenti (`PUTARAN_HABIS`,
  `REVIEW:TOLAK`, `SENSITIF_DITOLAK`, `HALTED:<kode>`, `PR_BEDA`, `HEAD_SAMA`, galat permanen), atau galat sementara
  yang sedang diulang (`KELUAR_NON_NOL`, `BASIS_GAGAL:*`, `CI:<kode>`). `null` sesudah langkah berhasil. Nilai yang
  tak berbentuk kode tetap tidak dikirim (→ `null`).
- v2 juga mewajibkan `slot` ≠ `null` ⇔ `status` = `berjalan`.
- Urutan: `berjalan`, lalu task aktif lain, lalu `selesai`/`berhenti`; dalam kelompok terbaru dulu. Batas 200 hanya
  memotong task terminal lama, jadi hitungan task aktif di PWA (badge aktivitas) utuh.

v3: entri `tugas` sama persis dengan v2.

Detail task, approval, dan teks spec dibaca PWA dari Cairn, bukan dari sini.

## Arahan (v3)

Pemilik memberi arahan dari HP → daemon mencatat **permintaan perencanaan** `P-n` (`StatusDaemon.buatPermintaan`,
status `baru`) → penjadwal memberi giliran slot `plan` → perencana (sandbox) menyusun rencana → daemon menerapkannya
ke Cairn dengan token `system` (task induk + anak, kartu **spec** dan **kontrak** `waiting`) → pemilik menyetujui
kartu di `/ledger` (bukan lewat API ini, K4) → task masuk alur pekerja seperti biasa.

**`arahan`** (tulis), `arg` wajib, kunci persis `teks` dan `kunci`:

| Kunci | Aturan |
|---|---|
| `teks` | String. Dinormalisasi **NFC** oleh daemon (validasi dan penyimpanan memakai hasil NFC). Wajib tak kosong sesudah `trim`; tanpa karakter kontrol (`\p{Cc}`) selain `\n` dan `\t` (jadi `\r` ditolak: PWA mengubah CRLF → LF); tanpa surrogate tunggal. Ukuran = byte UTF-8 dari `JSON.stringify(teks)` **tanpa** dua tanda kutip (yaitu ukurannya di baris permintaan: `\n`, `\t`, `"`, `\` masing-masing 2 byte) **≤ 3000** (`MAKS_BYTE_ARAHAN`); dengan amplop terpanjang (`id`/`kunci` 64) baris tetap < 4096 **dengan andaian klien mengirim UTF-8 mentah** seperti `JSON.stringify` JS (non-ASCII tidak di-escape `\uXXXX`; `hermes-client` begitu). Klien yang meng-escape non-ASCII bisa melewati 4096 untuk teks yang sama: daemon memotong baris > 4096 lebih dulu (`PESAN_TERLALU_BESAR`, koneksi ditutup, op tidak dijalankan), jadi teks terpotong tak pernah diterima. Huruf multibyte, emoji, dan tanda arah (bidi, U+2028/2029) diterima: teks hanya DATA berpagar di brief perencana (karakter format/bidi dinetralkan `kutipData`) |
| `kunci` | `[A-Za-z0-9_-]{16,64}`, id idempoten buatan klien (acak, satu per arahan/draf). Kunci sama + teks sama → `P-n` yang sama (tidak ada permintaan ganda, termasuk sesudah permintaan itu lanjut/selesai). Kunci sama + teks lain → `KUNCI_BENTROK`, tak ada yang dibuat |

`repo` dan `project` **tidak** dikirim klien: daemon memakai konfigurasinya sendiri (`SENESCHAL_REPO`,
`SENESCHAL_PROJECT`; sama dengan yang dipakai penjadwal, yang hanya menjadwalkan permintaan repo daemon). Kunci
asing apa pun di `arg` → `ARG_TIDAK_VALID`.

Jawaban: `{"permintaan":"P-12","status":"baru"}`. `status` ∈ `baru`, `diterapkan`, `gagal`, `dibatalkan`
(`STATUS_PERMINTAAN`) = status permintaan **saat ini** (permintaan baru: `baru`; pengulangan dengan kunci sama bisa
mengembalikan status yang sudah lanjut).

**Antrean penuh.** Paling banyak **10** permintaan `baru` (belum diproses perencana) per repo daemon
(`MAKS_PERMINTAAN_BARU`), dihitung di dalam transaksi yang sama dengan pemeriksaan kunci dan INSERT. Lewat batas →
`ANTREAN_ARAHAN_PENUH` (hasil pasti, tak ada yang dibuat; kirim lagi sesudah perencana memproses antrean).
Pengulangan dengan kunci yang sudah ada tetap mengembalikan `P-n` lamanya dan tidak terkena batas.

Kelas: op tulis dengan **laju arahan sendiri** (3 burst, 20/jam, global untuk user PWA), **terpisah** dari laju
kendali: banjir arahan tidak pernah membuat jeda/lanjut/reset/henti paksa kena `LAJU_TERLAMPAUI`. Tidak masuk antrean
serial kendali (penyedia hanya menulis satu baris SQLite secara sinkron, jadi tak menunggu henti paksa yang bisa
bermenit-menit). Audit di log daemon **tanpa teks dan tanpa hash teks** (sha256 teks pendek bisa ditebak):
`arahan_coba` lalu `arahan_hasil` dengan `kunci`, `byte` (UTF-8), `ukuran` (aturan di atas), hasil (`ok`,
`kunci_bentrok`, `antrean_arahan_penuh`, `gagal_internal`, `batas_waktu`, `laju`, `tidak_valid`), dan `permintaan`
bila ok.

**Jeda dan batas harian.** `arahan` diterima walau daemon terjeda atau jatah harian habis: permintaan hanya dicatat
`baru`. Sesi perencana baru dimulai sesudah `lanjut`, bila ada slot `plan`, jatah harian (satu sesi dari jatah yang
sama dengan pekerja/reviewer), dan gerbang sumber daya mengizinkan (penjadwal yang sama, aging menurut waktu dibuat).
Hasil perencanaan (`diterapkan`/`gagal` + kode) terlihat di `arahan_daftar`; rencana tak sah dilaporkan juga sebagai
alarm `PERENCANAAN:P-n:<kode>` dan **tidak** diulang otomatis (pemilik mengirim arahan baru dengan kunci baru).

**`arahan_daftar`** (baca, tanpa `arg`): `{"arahan":[ArahanPwa, ...]}`, ≤ 50 permintaan terbaru repo daemon (terbaru
dulu), **tanpa teks**:

```json
{"id": "P-12", "status": "diterapkan", "kode": null, "dibuat": "2026-12-10T01:02:03.004Z", "task": "T-40"}
```

- `kode`: kode status tetap akhir (`RE_KODE_STATUS`), mis. `RENCANA_TIDAK_VALID`, `CAIRN_422`,
  `PERENCANA_GAGAL_BERULANG:<kode>`; `null` selain itu.
- `task`: task induk Cairn (`T-n`, epoch berjalan) **hanya** bila `status` = `diterapkan`; selain itu `null`. PWA
  menautkannya ke `/ledger` (kartu spec + kontrak task itu menunggu persetujuan).
- `id` unik di daftar; kunci lain apa pun → `JAWABAN_TIDAK_VALID`.

## Versi

- Daemon melayani **v1, v2, dan v3**. Penyedia selalu menghasilkan bentuk terbaru (v3 = v2 untuk op lama);
  `serialisasiJawaban` memvalidasi bentuk itu persis lebih dulu, lalu untuk permintaan v1 memproyeksikan salinan hasil
  parse `tugas` ke kunci v1 dan memvalidasinya lagi dengan aturan v1. PWA v1/v2 menerima bentuk persis seperti
  sebelumnya (v1/v2 tak mengenal `arahan*`: `OP_TIDAK_DIKENAL`, sama dengan daemon lama).
- PWA baru meminta versi tertingginya. Daemon yang lebih lama menjawab
  `{"v":1,…,"ok":false,"galat":"VERSI_TIDAK_DIDUKUNG"}`: op **tidak** dijalankan (versi diperiksa sebelum op/kendali),
  jadi PWA mundur satu versi (v3 → v2 → v1) dan menandai data menurut versi yang diterima. Untuk `arahan`/
  `arahan_daftar` tidak ada versi mundur: `VERSI_TIDAK_DIDUKUNG` = daemon belum mendukung arahan → UI menyembunyikan
  kotak arahan ("daemon belum mendukung arahan"); `arahan` tidak pernah dijalankan oleh daemon lama.
- Urutan deploy bebas: daemon baru + PWA lama → v1/v2 seperti sebelumnya; daemon lama + PWA baru → v3 ditolak →
  status/tugas mundur ke v2/v1, kotak arahan disembunyikan; keduanya baru → v3.

## Kode galat (tetap)

| Kode | Arti | Koneksi |
|---|---|---|
| `PEER_DITOLAK` | Peer bukan user PWA yang dikonfigurasi | Ditutup |
| `PESAN_TERLALU_BESAR` | Baris > 4096 byte | Ditutup |
| `PROTOKOL_TIDAK_VALID` | Bukan JSON objek, `id` salah, `v` tidak ada, kunci asing | Tetap |
| `VERSI_TIDAK_DIDUKUNG` | `v` ada tetapi bukan `1` | Tetap |
| `OP_TIDAK_DIKENAL` | `op` di luar daftar | Tetap |
| `ARG_TIDAK_VALID` | `arg` pada op selain `henti_paksa`/`arahan`, `henti_paksa` tanpa `arg.slot`, slot tak dikenal, kunci asing di `arg`; v3 `arahan`: `teks`/`kunci` tak ada atau tak sah (aturan [Arahan](#arahan-v3)) | Tetap |
| `KUNCI_BENTROK` | v3 `arahan`: `kunci` sudah dipakai permintaan dengan teks lain; tidak ada permintaan baru (hasil pasti) | Tetap |
| `ANTREAN_ARAHAN_PENUH` | v3 `arahan`: sudah 10 permintaan `baru` menunggu perencana untuk repo daemon; tidak ada permintaan baru (hasil pasti) | Tetap |
| `LAJU_TERLAMPAUI` | Laju umum (30 burst, 120/menit; dihitung **sebelum** parse, jadi `id` = `null`; tidak direset dengan sambung ulang) laju kendali (5 burst, 10/menit), atau laju arahan (3 burst, 20/jam; hanya `arahan`, terpisah dari kendali); semuanya global untuk user PWA | Tetap |
| `BATAS_WAKTU` | Jawaban tidak siap dalam 10 dtk (termasuk antre di belakang kendali lain); operasi daemon TIDAK dibatalkan | Tetap |
| `KENDALI_ANTRE_PENUH` | Sudah 5 op kendali antre/berjalan (daemon lambat); op ini **tidak** dijalankan | Tetap |
| `GAGAL_INTERNAL` | Daemon gagal; tanpa teks/stack | Tetap |
| `JAWABAN_TIDAK_VALID` | Jawaban daemon tak lolos validasi kontrak atau terlalu besar (tidak diteruskan) | Tetap |

**Hasil kendali tidak pasti.** `BATAS_WAKTU`, `GAGAL_INTERNAL`, dan `JAWABAN_TIDAK_VALID` pada op kendali tidak
berarti aksi tidak terjadi: aksi mungkin sudah atau masih dijalankan daemon. PWA wajib membaca `status` lagi dan
tidak mengulang otomatis. Kendali dijalankan berurutan lintas koneksi menurut operasi daemon yang sebenarnya (yang
berikutnya menunggu yang sebelumnya selesai; plafon 600 dtk (`BATAS_SYSTEMCTL_JOB_MS` + 60) per operasi dihitung sejak operasi itu mulai, bukan
sejak masuk antrean); jeda/lanjut idempoten, henti paksa slot kosong bukan galat. Setiap kendali diaudit di log daemon (percobaan, lalu hasil).

**Hasil `arahan` tidak pasti** (`BATAS_WAKTU`, `GAGAL_INTERNAL`, `JAWABAN_TIDAK_VALID`): permintaan mungkin sudah
tercatat. PWA membaca `arahan_daftar` lagi dan **tidak** mengulang otomatis; pengulangan manual oleh pemilik memakai
**kunci yang sama** (idempoten: paling banyak satu `P-n` per kunci). `KUNCI_BENTROK`, `ANTREAN_ARAHAN_PENUH`, `ARG_TIDAK_VALID`, dan
`LAJU_TERLAMPAUI` adalah hasil pasti (tak ada yang dibuat).

## Perubahan kontrak

Menambah op atau kunci jawaban = versi baru (`v: 4` berikutnya) dan dokumen ini diperbarui; daemon tetap melayani
versi lama yang masih dipakai PWA terpasang. Daemon memvalidasi bentuk persis
permintaan dan jawabannya sendiri; `hermes-client` (M6) wajib memvalidasi jawaban dengan aturan yang sama, jadi
perubahan diam-diam gagal tertutup di kedua sisi.
