# @seneschal/orchestrator

Orkestrator Seneschal (Fase 3, [`docs/fase-3-orkestrator.md`](../../docs/fase-3-orkestrator.md)).
Milestone **M1a** (runner satu giliran sesi Claude Code headless + CLI `seneschal kerjakan`),
**M1b** (pembatas sesi + brief dari mirror), dan **M5a1** (penjadwal + kendali, lihat bagian Penjadwal).

## Pemakaian

```sh
seneschal kerjakan T-12 --brief brief.md --log-dir /var/lib/seneschal/log \
  --cwd <dir netral> --clone <dir clone> [--mcp-config <berkas>] [--model sonnet] [--effort medium] [--allowed-tools Read,Glob,Grep] \
  [--timeout 3600] [--session <uuid> [--resume]]
```

- `T-<n>` divalidasi `^T-[1-9][0-9]*$`. Isi `--brief` dikirim lewat **stdin**, bukan argv.
- Tanpa `--session`: UUID baru, giliran pertama (`--session-id`). Dengan `--session <uuid>`: giliran
  pertama dengan UUID itu; tambah `--resume` untuk giliran berikutnya (`--resume <uuid>`). Tidak pernah keduanya.
- `--cwd` = direktori netral milik daemon (cwd proses `claude`); `--clone` = clone kerja, masuk hanya lewat
  `--add-dir`. Keduanya wajib, absolut, kanonik (tanpa symlink), dan `--cwd` bukan/ tidak di dalam clone.
  Tanpa `--mcp-config`, runner menulis config MCP kosong (`{"mcpServers":{}}`, 0600) di `--log-dir`.
- Biner `claude`: `SENESCHAL_CLAUDE_BIN` (bawaan `claude` di `PATH`).
- stdout: satu JSON ringkas (task, session_id, status, kode_galat, biaya, ringkasan ≤ 500 karakter,
  path berkas stream). stderr: satu baris JSON per kejadian (`giliran_mulai`, `batas_waktu`,
  `giliran_selesai`), tanpa isi prompt/stream. Kode keluar: 0 selesai, 1 giliran gagal, 2 salah pakai.
  Sinyal kedua (henti paksa): stdout tetap berakhir dengan satu baris JSON
  `{"status":"gagal","kode_galat":"DIBATALKAN","paksa":true}` (tanpa field stream), kode keluar 1.

## Rancangan

| Bagian | Berkas | Catatan |
|---|---|---|
| Pembangun argumen | `src/argumen.ts` | argv selalu memuat `--setting-sources user`, `--strict-mcp-config --mcp-config <berkas daemon>`, `--add-dir <clone>`. Tidak ada argumen bebas: hanya opsi bertipe (model, effort, alat, UUID sesi, path pembatas, `skemaJson` → `--json-schema`). `--output-format`, `--allowedTools`, `--setting-sources`, `--mcp-config`, `--permission-mode`, `--dangerously-*`, dan `--` tak bisa ditimpa atau disisipkan |
| Pembatas sesi | `src/pembatas.ts` | `validasiPembatas`: `cwdNetral`, `clone`, `mcpConfig` harus absolut dan kanonik (`realpath` = path, jadi tak ada symlink di komponen mana pun), jenis sesuai (direktori/direktori/berkas biasa), `cwdNetral` ≠ clone dan tidak di dalamnya, `mcpConfig` tidak di dalam clone. `tulisConfigMcp`/`isiConfigMcp` = pembuat config MCP milik daemon (`O_EXCL\|O_NOFOLLOW`, 0600) |
| Brief dari mirror | `src/brief.ts` | `bacaBriefDariMirror`: blob dari repo bare lewat `git ls-tree` + `git cat-file` (tanpa checkout/filter/hook), env git tetap N3a, spawn tanpa shell, batas waktu, batas stdout, batas ukuran blob. Symlink/gitlink di posisi mana pun pada path ditolak. Util git ini milik modul sendiri; penyatuan dengan util M1c = tindak lanjut |
| Berkas stream/stderr | `src/berkas.ts` | dibuat daemon lebih dulu, `O_EXCL\|O_NOFOLLOW\|O_APPEND`, 0600; direktori log symlink/bukan direktori ditolak (N2) |
| Peluncur | `src/peluncur.ts` | antarmuka `Peluncur`; `PeluncurLokal` = `spawn` (`shell:false`, `detached`, fd berkas jadi stdout/stderr). MS1a menggantinya dengan unit systemd (`StandardOutput=append:`) |
| Env proses | `bangunEnv` | allowlist `PATH`, `HOME`, `LANG`, `CLAUDE_CONFIG_DIR` (bila diberikan); `process.env` tidak diwarisi |
| Batas waktu & pembatalan | `PeluncurLokal` | batas 1–86400 dtk (CLI: bilangan bulat), divalidasi juga oleh peluncur. Lewat batas atau `AbortSignal` (CLI: SIGINT/SIGTERM/SIGHUP) selagi pemimpin hidup → SIGTERM ke grup, tenggang (5 dtk), SIGKILL. Sinyal kedua ke CLI → SIGKILL grup seketika lalu keluar. Pemimpin keluar → ukuran stream dicatat, sisa grup (yatim) langsung di-SIGKILL tanpa tenggang; pembaca hanya sampai ukuran itu, dan berkas yang bertambah sesudahnya (diamati ±150 ms, termasuk penulis di luar grup lewat `setsid`) = `PENULIS_TERSISA` |
| Pembaca stream | `src/stream.ts` | terpisah dari proses: baca dari `offset` per baris (tail ulang setelah restart daemon, §6.2); batas ukuran baris, byte, dan jumlah baris |
| Runner | `src/runner.ts` | `kerjakanGiliran()` merangkai semuanya dan memetakan hasil ke kode galat |

**Stream tidak bisa diautentikasi.** stdout adalah berkas yang diwarisi seluruh keturunan `claude`, jadi
keturunan mana pun bisa menulis `result` palsu, termasuk di sela pemimpin menulis `result` lalu keluar atau
di antara `exit` dan `close`. Itu bukan celah kecil yang tinggal ditambal: ketiga pertahanan ini saling
melengkapi, tak ada yang cukup sendiri. (1) Runner menghitung semua baris `type:"result"`; lebih dari satu =
`HASIL_GANDA` (fail-closed, tidak ada yang dipercaya). (2) Grup proses dibunuh begitu pemimpin keluar dan
pembaca berhenti di ukuran saat keluar. (3) Penulis di luar grup → `PENULIS_TERSISA`. **Sisa risiko:** keturunan
yang menulis satu `result` palsu sementara pemimpin sendiri tak pernah menulis `result` (tetapi keluar 0) tak
terdeteksi oleh stream; penutupnya cgroup per unit (MS1a: semua proses unit mati bersama, tak ada penulis
tersisa) dan tidak ada alasan sah bagi `claude` keluar 0 tanpa `result`.

Isi stream **tak tepercaya**: hanya `session_id` (init/result; harus sama dengan UUID yang diminta) dan
field ringkas `result` (`subtype`, `is_error`, `result` dipotong, `num_turns`, `duration_ms`,
`total_cost_usd`, tiap tipe divalidasi) yang diambil. JSON rusak diabaikan dan dihitung.

Kode galat tetap: `ARGUMEN_TIDAK_VALID`, `DIR_LOG_TIDAK_VALID`, `BERKAS_LOG_ADA`,
`BERKAS_STREAM_TIDAK_VALID`, `SPAWN_GAGAL`, `BATAS_WAKTU`, `KELUAR_NON_NOL`, `TANPA_HASIL`,
`SESI_TIDAK_COCOK`, `BARIS_TERLALU_PANJANG`, `HASIL_GAGAL`, `HASIL_GANDA`, `STREAM_TERPOTONG`, `DIBATALKAN`, `PENULIS_TERSISA`,
`BRIEF_TIDAK_ADA`, `BRIEF_SYMLINK`, `BRIEF_GITLINK`, `BRIEF_BUKAN_BLOB`, `BRIEF_TERLALU_BESAR`, `BRIEF_GIT_GAGAL`, `GALAT_INTERNAL`.
`selesai` hanya bila proses keluar 0, `session_id` stream terbukti sama dengan yang diminta, tepat satu `result`, stream tidak terpotong (`STREAM_TERPOTONG`), dan `result` itu ber-`subtype: success` tanpa `is_error`.
CLI menyembunyikan `subtype`/`ringkasan`/biaya/turn bila kodenya `SESI_TIDAK_COCOK`, `PENULIS_TERSISA`, `HASIL_GANDA`, atau `STREAM_TERPOTONG`.
Tail ulang (M5a3): `bacaStream(path, { lanjutDari })` melanjutkan dari ringkasan sebelumnya (hitungan, anggaran byte absolut, baris buangan yang berlanjut); berkas lain (dev+ino) atau berkas yang dipotong di bawah offset → `BERKAS_STREAM_TIDAK_VALID`.

## Penjadwal dan kendali (M5a1)

Modul `src/penjadwal/`, fungsi deterministik yang diuji lokal tanpa systemd/Claude. Dikerjakan sebagai dua
PR bertumpuk (batas 400 baris): bagian 1 = status lokal, jeda, batas harian, pembersih; bagian 2 = slot,
gerbang sumber daya (PSI/disk), keputusan penjadwal.

**Status lokal (§6.2).** Berkas JSON berversi di direktori status (`/var/lib/seneschal` di produksi, jalur
diberikan pemanggil; tes memakai direktori sementara). Dipilih berkas, bukan SQLite: lebih kecil, tanpa
dependensi baru, dan status ini hanya dua berkas kecil. Aturan tunggalnya: **kehilangan atau kerusakan status hanya
boleh menghasilkan fail-closed (terjeda/habis), tidak pernah membuat gerbang lolos.**

| Bagian | Berkas | Catatan |
|---|---|---|
| Tulis/baca atomik | `statusatomik.ts` | Direktori harus absolut, kanonik (tanpa symlink), milik uid proses, mode 0700 (longgar ditolak; `siapkanDirStatus` membuat 0700). Tulis: berkas `.tmp` di direktori yang sama (`O_EXCL\|O_NOFOLLOW`, 0600) → fsync berkas → rename → fsync direktori. Crash di tengah menyisakan `.tmp` yang tak pernah dibaca. Baca: `O_NOFOLLOW\|O_NONBLOCK`, hanya berkas biasa ≤ 4 KiB milik uid proses; galat apa pun = tak terbaca |
| Jeda | `jeda.ts` | `jeda.json` `{"versi":1,"terjeda":bool,"diubah":ISO}`. Hanya bentuk persis itu yang dipercaya; tak ada (instalasi baru), tak terbaca, sampah, versi/kunci tak dikenal → **terjeda**. `KendaliJeda`: `jeda()`, `lanjut()`, `baca()`, predikat `bolehMulaiSesi()` dan `bolehMerge()`. Sesi yang sedang jalan tidak dihentikan oleh jeda; henti paksa = antarmuka (eksekusi M5a2/M5a3) |
| Batas harian | `harian.ts` | `harian.json` `{"versi":1,"hari":"YYYY-MM-DD","sesi":n,"disegel":bool}`. **Hari = tanggal WIB (UTC+7 tetap)**: pemilik di Indonesia, reset tengah malam WIB. Bawaan 20 sesi/hari (semua jenis sesi), diatur lewat konstruktor (≤ `BATAS_MAKS_HARIAN` = 10.000 (alias `MAKS_SESI_HARIAN`) = batas `harian.maks` kontrak PWA). `periksa()` murni baca; `catatMulai()` menaikkan hitungan sebelum sesi dimulai dan **melempar bila tulis gagal** (sesi tak boleh dimulai). Hilang/rusak/tak dikenal/hari di berkas lebih baru dari jam (jam mundur) → `BATAS_HARIAN_RUSAK`; berkas hilang/rusak disegel (best effort) untuk hari itu, **pulih sendiri di hari WIB berikutnya**; `reset()` pemilik hanya mempercepat. `maks = 0` selalu habis (juga di hari baru), dan `catatMulai()` tak pernah menulis sesi di atas batas. Jeda terpisah: instalasi baru (tanpa `jeda.json`) tetap **terjeda sampai `lanjut()`**, dan berkas harian yang belum ada ikut disegel untuk hari pertama (habis sampai besok atau `reset-harian`). Penulis tunggal = daemon (operasi sinkron, tanpa kunci antar proses) |
| CLI kendali | `penjadwal/cli.ts` | `seneschal jeda\|lanjut\|status-jeda\|reset-harian --status-dir <dir>` (dijalankan sebagai `seneschal`, pemilik direktori status 0700; `periksaDirStatus` PALING AWAL, direktori tak sah → keluar 1 `DIR_STATUS_TIDAK_VALID` tanpa menulis, susulan #94). Maks harian dibaca dari `harian-maks.json` yang ditulis daemon saat start (`simpanMaksHarian`, dipanggil titik masuk daemon M5a2 #90; tak ada → 20), jadi CLI memakai angka yang sama dengan daemon. Berkas itu dibaca SEBELUM menulis apa pun (#91 S3); rusak → `jeda`/`lanjut`/`status-jeda` tetap berlaku dan keluar 0 dengan `harian` = `{boleh:false, alasan:"BATAS_HARIAN_RUSAK"}`, `reset-harian` keluar 1 (`MAKS_HARIAN_RUSAK`) tanpa menulis. Keluaran JSON ringkas `{perintah, jeda, harian}` (harian dibaca dengan `intip()`: tanpa menyegel); kode 0 ok, 1 galat tulis/direktori, 2 salah pakai. Ini jalur lokal sementara: **antarmuka daemon ↔ PWA (MP) untuk `lanjut`/`reset` tetap dibutuhkan sebelum M5b**, tombol jeda pemilik lewat PWA (§6.3) |
| Durasi sesi | `harian.ts` | `batasWaktuSesi(diminta?, maks=3600)`: bilangan bulat dalam [1, maks] untuk `batasWaktuDetik` runner; selaras `RuntimeMaxSec`. Permintaan tak valid ditolak, tidak dilonggarkan |
| Pembersih config MCP (Q4) | `bersih.ts` | `bersihkanConfigMcpGiliran(dirLog, task, sesiId)` menghapus `<task>.<sesi>.<giliran>.mcp.json` buatan runner (berkas biasa saja; symlink/direktori/pola lain tak disentuh). Runner tidak diubah: **pemanggilan dicatat untuk M5a2**, setelah tiap `kerjakanGiliran` dan saat pemulihan (M5a3) |
| Slot | `slot.ts` | `p1`,`p2` (pekerja), `rev` (reviewer), `plan` (perencana); satu sesi per slot. K1: maks 2 pekerja + 1 reviewer. **Perencana dihitung terpisah, maks 1** (sesi pendek, interaktif): tak bersaing dengan pekerja/reviewer untuk slot, tetapi tetap lewat gerbang sumber daya dan menghabiskan batas harian (puncak 4 sesi). `TabelSlot`: `alokasi`/`alokasiJenis`/`lepas` idempoten (id sama → no-op, id lain → `SLOT_TERISI`, id yang sudah memegang slot lain → `ID_GANDA`, slot/jenis/id tak dikenal → `KONFIG_TIDAK_VALID`; hanya pemegang yang bisa melepas). `rekonstruksiSlot(SumberUnit)` menyalin daftar sekali (getter/Proxy yang melempar → `UNIT_TAK_TERBACA`) lalu membangun ulang tabel dari unit `seneschal-sesi-<slot>@<id>.service` aktif (§6.2); nama berawalan itu yang tak terurai, dua unit di satu slot, satu id di dua slot, atau elemen bukan string → `anomali` (penjadwal menunda semua, `SLOT_ANOMALI`); sumber gagal atau hasilnya bukan larik (mis. string tunggal) → `UNIT_TAK_TERBACA`. `PenghentiSesi` = antarmuka henti sesi (P5: cgroup, bukan `kill(-pid)`) |
| systemd (MS1a) | `systemd.ts` | `SumberUnitSystemd` (`systemctl list-units --type=service --state=active,activating,deactivating,reloading --plain --no-legend --no-pager --full 'seneschal-sesi-*@*'`, kolom pertama per baris; gagal → `UNIT_TAK_TERBACA`), `PenghentiSesiSystemd` (`systemctl --no-ask-password stop -- <unit>`: cgroup membunuh semua proses unit; `paksa` = stop yang sama karena polkit R1 hanya izinkan `start`/`stop`), `mulaiUnitSesi` (`start`). `systemctl` lewat `execFile` (argv, tanpa shell, env tetap, batas waktu 30 dtk, keluaran 1 MiB); nama unit dari slot + UUID huruf kecil (selaras polkit dan helper `deploy/`); gagal → `SYSTEMCTL_GAGAL`. Pemakaian oleh alur sesi = M5a2 |
| Gerbang sumber daya | `sumberdaya.ts` | Sebelum memulai sesi dan sebelum menerima bundle (§4.5). PSI `/proc/pressure/{cpu,memory}` baris `some` (`avg10`, `avg60`; field tak dikenal diabaikan) dan ruang kosong `statfs` (`bavail`) untuk spool (`/var/spool/seneschal`) dan status (`/var/lib/seneschal`), keduanya konfigurabel. Bawaan: CPU avg10 ≤ 70 / avg60 ≤ 50; memori avg10 ≤ 15 / avg60 ≤ 8; ruang ≥ 2 GiB dan ≥ 10%. Sumber lewat antarmuka `SumberSumberDaya` (tes memakai fixture). Hasil `boleh` atau `tunda` + daftar alasan tetap berurutan: `PSI_TAK_TERBACA`, `PSI_CPU_TINGGI`, `PSI_MEM_TINGGI`, `DISK_PENUH`, `DISK_TAK_TERBACA`. Berkas/nilai tak terbaca atau ngawur → tunda. Konfigurasi tak valid (persen di luar [0,100], byte negatif/NaN, path relatif) dilempar sebagai `KONFIG_TIDAK_VALID`, tidak dilonggarkan: **pemanggil (M5a2) menganggapnya tunda**. `bebasByte > totalByte` = `DISK_TAK_TERBACA` |
| Keputusan | `keputusan.ts` | `putuskan(masukan)`: fungsi murni, **tak pernah melempar**. Masukan: status jeda, slot kosong per jenis (bulat dalam [0, `KAPASITAS`]) + anomali, hasil gerbang, hasil harian, antrean `{id, jenis, prioritas, urutan, masukMs?}`, opsional `berjalan[]` (task yang sesinya sedang jalan), `maksMulai` (bawaan 1 per siklus, ≤ 64) dan `sekarangMs` (aging). Keluaran: satu keputusan `mulai`/`tunda`+alasan per entri di antara `MAKS_ANTREAN` (10.000) pertama; entri sesudahnya tak disalin/dibaca dan diwakili SATU keputusan terakhir `{aksi:"tunda", task: LABEL_ANTREAN_LEBIH ("#10000+"), alasan:"MASUKAN_TIDAK_VALID"}` (#91 S2), jadi biaya O(`MAKS_ANTREAN` log `MAKS_ANTREAN`) berapa pun panjang lariknya dan "deterministik, tak bergantung urutan" hanya berlaku untuk antrean ≤ `MAKS_ANTREAN`. Urutan: jenis `reviewer` → `perencana` → `pekerja`, lalu (prioritas efektif, urutan, id), jadi deterministik, FIFO per jenis, dan jatah harian yang menipis tak dihabiskan pekerja sebelum reviewer. **Aging (U1):** tiap `AGING_MS` (30 menit) menunggu menurunkan prioritas efektif 1 (maks `AGING_MAKS`), sehingga task prioritas rendah tak menunggu tanpa batas; `masukMs` di masa depan tak memberi keuntungan. Syarat global menunda semua dengan satu alasan menurut prioritas: `DIJEDA` → gerbang (hanya kode `PSI_*`/`DISK_*`) → `SLOT_ANOMALI` → batas harian (hanya `BATAS_HARIAN_*`); lalu `SEDANG_BERJALAN`, slot kosong per jenis (`SLOT_PENUH`), sisa harian (`BATAS_HARIAN_HABIS`), dan `maksMulai` (`BATAS_SIKLUS`) membatasi `mulai`. Id ganda: yang pertama dinilai, sisanya `TASK_GANDA`. **Masukan tak sesuai tipe selalu tunda**: field masukan dan entri dibaca **sekali** (getter berubah-ubah tak bisa lolos lalu berganti; `berjalan` disalin sekali lalu salinan itu yang divalidasi dan dipakai, larik berlubang = rusak); `berjalan` disalin paling banyak `MAKS_ANTREAN` + 1 entri, lebih → `STATUS_TIDAK_VALID` (#91 S1, larik berlubang raksasa tak disalin utuh), null/primitif ditolak tanpa membaca field; `prioritas` bilangan bulat [0, 1.000.000], `urutan` bilangan bulat ≥ 0; `masukMs` opsional (bilangan bulat aman): tanpa `masukMs` entri tak mendapat aging, jadi pemanggil SEBAIKNYA mengisinya untuk task yang bisa menunggu lama; entri dengan `jenis` bukan milik `KAPASITAS`, id bukan `T-n` (pekerja/reviewer) atau `P-n` (perencana, permintaan pemilik), prioritas/urutan bukan bilangan terhingga, atau getter yang melempar → `MASUKAN_TIDAK_VALID` (di belakang entri sah; id tak sah ditampilkan sebagai penanda `#<indeks>`, tak pernah `undefined`); jeda selain `terjeda:false` → `DIJEDA`; masukan global yang melempar, gerbang tunda tanpa alasan/alasan di luar PSI/DISK, `anomaliSlot` bukan boolean, `sisa`/slot kosong bukan bilangan bulat dalam batasnya → `STATUS_TIDAK_VALID`. Pemanggil membaca ulang gerbang dan memanggil `catatMulai()` per sesi yang benar-benar dimulai |

## MB — jembatan MCP berkapabilitas (`src/jembatan/`)

Cairn untuk sesi ([§4.4](../../docs/fase-3-orkestrator.md)): token `agent` Cairn **tidak pernah** sampai
ke sesi. Daemon membuka unix socket; sesi hanya memegang *kapabilitas* sempit; semua penegakan ada di
sisi daemon (server), bukan di shim.

| Bagian | Berkas | Catatan |
|---|---|---|
| Kapabilitas | `kapabilitas.ts` | `RegistriKapabilitas.terbitkan()`: token 32 byte acak (64 hex), ditulis ke spool masuk (0600, `O_EXCL\|O_NOFOLLOW`, direktori symlink ditolak); memori hanya menyimpan sidik SHA-256 + uid slot, nama unit `seneschal-sesi-<slot>@<id>.service`, task, project (dari daemon), kedaluwarsa, batas laju. `cari()` membandingkan sidik dengan `timingSafeEqual` ke semua rekam tanpa keluar dini. `cabut()` saat sesi selesai (hapus memori + berkas); kedaluwarsa dicabut malas |
| Peer (R2) | `peer.ts`, `kapabilitas.ts` | antarmuka `PemeriksaPeer` → `{uid, pid, cgroup}`; diterima hanya bila uid = uid slot **dan** `/proc/<pid>/cgroup` (cgroup v2 murni, satu baris `0::/…`) = jalur **persis** `<awalan>/<unit pemilik>` (awalan bawaan `/seneschal.slice`, dikonfigurasi di `RegistriKapabilitas`). Unit bernama sama di `user.slice` (`systemd-run --user`), slice lain, atau bersarang lebih dalam ditolak. Bentuk keluaran pemeriksa divalidasi (uid/pid bilangan bulat ≥ 0, cgroup string ≤ 4 KiB); pemeriksa yang melempar, bukan Promise, atau menggantung → `PEER_DITOLAK`/diputus |
| Server | `server.ts` | JSON per baris di unix socket. Baris pertama jabat tangan `{"kap":"<token>"}` → `{"ok":true}` atau `{"galat":KODE}` lalu tutup; sesudahnya JSON-RPC 2.0 MCP: `initialize`, `ping`, `tools/list`, `tools/call` (notifikasi diabaikan; batch ditolak). Sebelum jabat tangan: peer yang bukan pemilik kapabilitas terdaftar mana pun ditolak seketika; koneksi dihitung per kapabilitas (4) sejak peer terbukti pemilik; batas **mutlak** jabat tangan 3 dtk (termasuk `periksa`; mengirim lambat tak memperpanjang); koneksi yang ditolak dihancurkan segera setelah balasan tertulis (`end(pesan, () => destroy())`), jadi tak menahan slot walau klien tak menutup sisinya; timer 1 dtk hanya cadangan bila `finish` tak datang. Sesudah jabat tangan: ukuran pesan 64 KiB (termasuk baris tanpa newline), idle 2 menit, total koneksi 256 (batas fd cadangan; koneksi pra-`periksa` hanya memakai satu fd dan yang ditolak langsung dibebaskan). Tulis dengan backpressure: baca dijeda sampai `drain`, koneksi dihancurkan bila buffer tulis > 1 MiB. `id` JSON-RPC: string ≤ 128 atau angka. Kapabilitas dicek ulang tiap pesan (dicabut/kedaluwarsa → putus). Sapuan berkala (`sapuMs`, 100 ms–60 dtk, galat ditelan) memanggil `RegistriKapabilitas.sapu()` atas SELURUH registri (kapabilitas kedaluwarsa tanpa koneksi ikut dicabut beserta berkasnya, #93 S2) lalu memutus koneksi yang objek kapabilitasnya tak lagi sah (kapabilitas terbit ulang ber-id sama tak menghidupkan koneksi lama) |
| Tool | `tool.ts` | daftar tertutup: `cairn_get_task`, `cairn_get_approvals` (hanya milik task itu), `cairn_get_digest` (project task itu), `cairn_create_pending`. Hasil dibatasi `MAKS_HASIL_BYTE` (256 KiB JSON; setelah dibungkus teks MCP ≤ ~512 KiB < batas tulis 1 MiB): daftar dipotong per item (`{terpotong, total, item}`), nilai lain jadi teks JSON ≤ 32 K karakter (`{terpotong, teks}`), sehingga satu balasan sah tak pernah memutus koneksi. Input divalidasi ketat (objek polos, field tak dikenal ditolak, string tak kosong berbatas). `task_asal`/`project` dipaksa dari kapabilitas (input yang berbeda → `CAKUPAN_DITOLAK`); `blocking_for` ∈ {`task:<task itu>`, `none`, `rilis`}. Tak ada approval/transisi/enqueue/resolve (`TOOL_DITOLAK`). Kunci idempoten `create_pending` = hash(kapabilitas, isi), jadi percobaan ulang tidak menggandakan PND |
| Laju | `laju.ts` | token bucket per kapabilitas (bawaan 10 burst, 30/menit; dipakai bersama semua koneksi sesi) + total `create_pending` per sesi (bawaan 10, dihitung saat dikirim, tak pulih) → `LAJU_TERLAMPAUI`. Selain itu bucket murah untuk **setiap** pesan pasca jabat tangan (bawaan 60 burst, 600/menit; ping, list, baris rusak, notifikasi) → galat JSON-RPC `LAJU_TERLAMPAUI` yang memantulkan `id` asli (string ≤ 128 atau angka; baris > 2 KiB tak di-parse → `id: null`); notifikasi tanpa `id` tak dibalas. Urutan `tools/call`: laju → tool dikenal → skema → cakupan → ledger |
| Baris | `baris.ts` | `PemotongBaris`: pemotong baris berbatas yang dipakai server dan shim. Sisa baris yang belum lengkap disalin ke SATU buffer akumulasi yang kapasitasnya digandakan (maks `maks + 1`), jadi memori ≤ ±2×maks per pemotong berapa pun jumlah potongan (data byte-per-byte pun; menyimpan tiap potongan sebagai objek `Buffer` memakan ±230× dan bisa OOM lewat ratusan koneksi yang menetes), kerja linear, tak ada potongan socket yang ditahan. Baris utuh dalam satu potongan dikembalikan sebagai tampilan (tanpa salinan); baris lintas-potongan sebagai salinan mandiri. Lewat batas → `raksasa`, sisa data diabaikan |
| Shim | `shim.ts`, `src/bin/seneschal-mcp-shim.ts` | biner `seneschal-mcp-shim` = server MCP stdio untuk sesi. `--socket <path> --kap-file <path>` (atau env `SENESCHAL_JEMBATAN_SOCKET`/`SENESCHAL_JEMBATAN_KAP`). Membaca kapabilitas (berkas biasa, `O_NOFOLLOW`, ≤ 256 B, 64 hex), jabat tangan, lalu meneruskan baris JSON-RPC dua arah tanpa mengurai isinya. Tak tepercaya: penegakan tetap di server. Batas baris stdin 64 KiB / server 1 MiB (lebih → keluar 6); backpressure kedua sisi (sisi yang lambat → sumbernya dijeda, tak ada buffer tak terbatas); EOF stdin → tutup sisi tulis, teruskan sisa jawaban, keluar 0; socket tutup lebih dulu → keluar 7. **Retry dengan backoff** (50 ms digandakan, maks 1 dtk, total 4 dtk; tiap percobaan dibatasi `min(jabatMs, sisa waktu total)`) untuk `EAGAIN`/`ECONNRESET`/`ECONNREFUSED`/`ENOENT`/`EPIPE`/putus sebelum jawaban; galat jabat tangan dari server (`KAP_TIDAK_SAH`, `PEER_DITOLAK`, …) tak diulang. Notifikasi `notifications/keepalive` tiap 45 dtk agar sesi idle tak diputus idle server (2 menit). Stderr hanya `{"shim":KODE}` (dan `{"shim":"DITOLAK","kode":KODE_SERVER}` bila kodenya `[A-Z_]{1,40}`), tak pernah isi kapabilitas |
| Resolve | `resolve.ts` | `perluResolve(pending, fakta)` murni dan fail-closed: resolve hanya bila pending `open`, PR merged **dan** `TODO(PND-n)` tak ada lagi di `main` mirror (`todoTersisa === false`); fakta/pending `null`, `undefined`, atau bukan boolean sejati → tidak (tanpa melempar). Antarmuka `PemindaiTodo` (pemindai sebenarnya M3a, **harus toleran varian** `TODO( PND-1 )`, huruf kecil, spasi, komentar blok; salah menganggap TODO hilang = resolve terlalu dini) + `PemindaiTodoPalsu`; `kumpulkanFakta` mengubah galat pemindai jadi `null`. Dipanggil daemon saja; tak diimpor tool/server jembatan |
| Ledger | `KlienLedger` (`tool.ts`) | antarmuka tipis (`ambilTask`, `daftarApproval`, `ambilDigest`, `buatPending`); adaptor HTTP ke Cairn memakai token `agent` milik daemon menyusul. Galat ledger → `CAIRN_GAGAL`; detail hanya ke `catat` (log daemon), tanpa respons/stack/URL ke sesi |

Kode keluar shim: 0 selesai (EOF stdin), 2 salah pakai, 3 kapabilitas tak terbaca/tak valid, 4 gagal
konek (setelah retry), 5 ditolak server, 6 protokol/baris terlalu besar, 7 socket/stdout putus.

Kode galat tetap ke sesi: `KAP_TIDAK_SAH`, `PEER_DITOLAK`, `TOOL_DITOLAK`, `CAKUPAN_DITOLAK`,
`LAJU_TERLAMPAUI`, `INPUT_TIDAK_VALID`, `CAIRN_GAGAL`, `PESAN_TERLALU_BESAR`. Galat tool dikembalikan
sebagai hasil MCP `isError` berisi `{"kode":…}`; galat protokol sebagai galat JSON-RPC bermakna tetap.

Tanpa SDK MCP: orchestrator belum punya dependensi runtime, dan permukaan yang dibutuhkan (empat
metode JSON-RPC) lebih kecil daripada SDK + zod yang harus diaudit. Validasi tulisan tangan.

### Pengikatan peer: analisis (R2, L5)

Node murni tidak mengekspos `SO_PEERCRED` (uid/pid peer) maupun `SO_PEERPIDFD`.

| Opsi | Putusan |
|---|---|
| Addon native | Tidak diizinkan |
| `/proc/net/unix` | Hanya inode + path, tanpa pid/uid peer; tak bisa dipakai |
| `ss -xp` | Perlu melihat fd proses uid lain (root/`CAP_SYS_PTRACE`); daemon `seneschal` non-root tak bisa. Mencocokkan inode ujung-ujung juga rapuh/berpacu |
| **Helper eksternal kecil** (C, milik root, ±40 baris) | **Rencana produksi.** Daemon men-spawn helper dengan fd koneksi diwariskan (`stdio: [..., fd]`); helper memanggil `getsockopt(SO_PEERCRED)` dan `SO_PEERPIDFD` (kernel ≥ 6.5; host 7.0), membaca `/proc/<pid>/cgroup`, lalu memastikan pidfd **masih hidup** (poll) setelah membaca; keluaran satu baris `uid pid cgroup`. Memperbaiki race pid-reuse **L5**: pid yang dipakai ulang sesudah `SO_PEERCRED` tak lolos karena pidfd menunjuk proses yang persis sama. Satu fork per koneksi, dibatasi `maksKoneksi` |

**Status: pemeriksa produksi BELUM ada.** `ServerJembatan` default-deny: tanpa `peer` yang diberikan
ia memakai `PemeriksaTolakSemua` (semua koneksi → `PEER_DITOLAK`), sehingga jembatan tidak bisa
terpasang setengah aman. Implementasi `PemeriksaPeerHelper` + helper-nya adalah **prasyarat MS1a/MS2**
(dicatat sebagai tindak lanjut; belum ada baris milestone). Catatan pasang: unit daemon **tanpa**
`ProtectProc=invisible`/`hidepid` agar `/proc/<pid>/cgroup` proses sesi (uid lain) terbaca; direktori
socket milik grup `seneschal-agent` (mode 2750, socket 0660). Kepemilikan/ACL berkas kapabilitas di
spool masuk agar terbaca uid slot (daemon non-root membuatnya 0600 miliknya) juga urusan MS1a (mis.
ACL `u:seneschal-agent-<slot>:r`). Sesi membaca tokennya sendiri **secara sengaja**; yang mencegah
kebocoran dipakai sesi/unit lain adalah pengikatan uid + cgroup di atas.

### Ditunda (tercatat dari review PR #13)

- **MS1a/MS2**: `PemeriksaPeerHelper` (SO_PEERPIDFD), ACL/kepemilikan berkas kapabilitas, dan TOCTOU
  `lstat(dir)` → `open` di `tulisBaru` (`kapabilitas.ts`; direktori spool milik daemon/root, jadi
  ditutup oleh izin direktori, bukan kode).
- **PR bertumpuk berikutnya**: baris §8 untuk pemeriksa peer produksi; pemutusan **aktif** koneksi
  terbuka saat `cabut` (kini koneksi lama gugur saat pesan berikutnya atau idle, dan tak bisa dipakai).
- **ML** (render `/ledger`): karakter kontrol di `judul`/`alasan` `create_pending` tidak disaring di
  jembatan.
- **Slot koneksi bukan jaminan mutlak.** Peer tak berhak yang membuka koneksi tetap menempati satu slot
  selama `periksa` berjalan, jadi slot terpakai ≈ laju koneksi × latensi `periksa` (hukum Little); yang
  ditolak dibebaskan seketika setelah balasan tertulis, tanpa menunggu klien. Dengan `periksa` produksi
  berupa fork helper (puluhan ms) laju serangan puluhan ribu koneksi/dtk masih bisa menjenuhkan
  `maksKoneksi` (256) maupun backlog `listen` (`somaxconn`), dan koneksi sah akan tertunda/ditolak.
  Mitigasi di MS1a: `periksa` produksi yang cepat, batas `periksa` bersamaan (antrean berbatas yang
  menolak kelebihan tanpa fork), serta izin socket per slot (grup/ACL) sehingga hanya uid slot yang bisa
  `connect`, bukan seluruh grup `seneschal-agent`.

## M1c: git sisi daemon (`src/git/`, pustaka; belum ada CLI)

Bagian 1–3 dari 3 PR M1c (§2.3 desain): util git, mirror, pengambilan bundle sebagai data, karantina, push/PR/log CI.

| Bagian | Berkas | Catatan |
|---|---|---|
| Git tetap (N3a, L8) | `jalankan.ts` | `jalankanGit`: tanpa shell, grup proses sendiri, batas waktu dan batas keluaran (membunuh grup). Env allowlist (`process.env` tak diwarisi): `GIT_NO_REPLACE_OBJECTS=1`, `GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_LFS_SKIP_SMUDGE=1`, `GIT_TERMINAL_PROMPT=0`, `GIT_ALLOW_PROTOCOL=file:https`. `-c` tetap: `core.hooksPath=/dev/null`, `credential.helper=` (kosong), `core.packedGitLimit`/`packedGitWindowSize`/`pack.windowMemory`/`deltaBaseCacheLimit` diturunkan dari batas memori (L8), `pack.threads=1`, `*.unpackLimit=1`, `core.bigFileThreshold` (objek besar di-stream) |
| Batas memori | `jalankan.ts` | `RLIMIT_AS` lewat `prlimit` (util-linux). **Fail-closed**: tanpa `prlimit` semua git (dan `terimaBundle`) ditolak `BATAS_MEMORI_TIDAK_ADA`, kecuali opt-out eksplisit `tanpaBatasMemoriHanyaTes: true` (hanya tes). Node tak bisa `setrlimit`; batas via unit/cgroup = MS1a. Puncak memori = jumlah proses git yang berjalan bersamaan × `RLIMIT_AS` (bukan satu batas global). Nilai `undefined` di `konfigGit` dibuang, tidak menimpa bawaan |
| Kredensial | `helperKredensial` | titik injeksi (nilai masuk **argv** lewat `-c`: JANGAN taruh token di sana, pakai helper yang membaca dari berkas/env di luar argumen; mitigasi tambahan `PrivatePIDs` di MS1a): `credential.https://github.com.helper=<helper>`; tanpa itu tak ada kredensial. Token asli tidak ada di repo/tes |
| Mirror | `mirror.ts` | repo bare milik daemon: `siapkanMirror`, `segarkanMirror` (fetch `cabang`, objek di-fsck saat masuk), `bundleBasis` (bundle `cabang` + `HEAD` ke spool `masuk/` sesi supaya `git clone` dari bundle langsung checkout; sesi tak melihat `masuk/` — helper pra menyalinnya ke `siap/` atau meng-clone ke `kerja/`, M5a2, docs §10.3 S17), `manifestDeps` (`deps.json` untuk cache deps offline: `package.json` + `pnpm-lock.yaml` + `pnpm-workspace.yaml` dari ujung `cabang`, bukan head PR; `null` bila bukan repo pnpm / > 200 berkas / > 4 MiB; deploy/README "Dependensi offline pekerja") |
| Ambil bundle (N2) | `bundle.ts`, `dirfd.ts` | `ambilBundle`: direktori keluar dibuka `O_DIRECTORY\|O_NOFOLLOW`, berkas dibuka relatif fd itu (`/proc/self/fd/<fd>/<nama>`, `O_NOFOLLOW\|O_NONBLOCK`), `fstat` harus berkas biasa, ukuran ≤ batas (juga saat membaca: berkas bisa tumbuh), lalu disalin ke `tujuan` milik daemon (`O_EXCL`, 0600). Symlink, FIFO (tidak memblok), direktori, berkas raksasa ditolak |

| Karantina (N3d) | `karantina.ts` | `terimaBundle`: salin (N2) ke subdirektori sementara milik daemon → repo bare TERPISAH (mirror hanya dibaca lewat `alternates`, tak pernah ditulis) → `bundle verify` → `bundle list-heads`: tepat satu ref `refs/heads/seneschal/T-n` → fetch dengan `transfer.fsckObjects` (fsck ketat tiap objek masuk) → tip harus commit, basis leluhur tip → batas commit (`rev-list --max-count`) → `rev-list --objects` dibatasi jumlah, lalu `cat-file --batch-check` dibatasi ukuran per objek → promosi (`fetch` dari karantina) ke `refs/karantina/T-n` di mirror. Subdirektori selalu dihapus |
| Batas bawaan | `BATAS_BUNDLE` | bundle 64 MiB, objek 8 MiB, **total tak terkompresi 256 MiB** (`TOTAL_TERLALU_BESAR`; delta kecil bisa mengembang), 20 000 objek, 500 commit; bisa diganti per panggilan. Perubahan di `.github/workflows/**` pada commit mana pun → `WORKFLOW_DILARANG` (token tanpa izin Workflows, §2.3 butir 7) |
| Push/PR/CI (`src/github/klien.ts`) | `KlienGitHub` / `KlienGh` | antarmuka kecil, implementasi `gh` (biner dapat dikonfigurasi, `gh` tanpa shell dengan env allowlist + `envTambahan` untuk `GH_TOKEN`/`GH_CONFIG_DIR`). `push`: `git push -- <url> refs/karantina/T-n:refs/heads/seneschal/T-n` dari mirror, TANPA `+`/force, jadi non-fast-forward ditolak remote (`PUSH_DITOLAK`). `bukaPR`: satu task = satu PR TERBUKA (PR terbuka untuk branch itu dikembalikan; PR tertutup/merged tidak dipakai ulang, PR baru dibuat dan gh menolak bila tak ada commit baru → `GH_GAGAL`); judul satu baris tanpa karakter kontrol ≤ 256, badan ≤ 60 000 tanpa karakter kontrol selain `\n`/`\t`, `--base main --head seneschal/T-n`, badan lewat stdin. `logCI(task, headSha)`: ≤ 20 run untuk commit itu (`--commit`, opsional `--workflow <workflowCI>`; lebih, atau `headSha` hasil berbeda → `GH_GAGAL`); cabang dan SHA tiap run wajib sama (`headBranch`/`headSha`), event selain `pull_request`/`push` diabaikan, per (`workflowDatabaseId`, event) hanya run TERBARU menurut `databaseId` menurun (kegagalan lama tak menutupi re-run sukses; run `push` sukses tak menutupi run `pull_request` gagal untuk SHA sama, #93 S1; `databaseId` ganda / `workflowDatabaseId` tak sah → `GH_GAGAL`); dipilih yang benar-benar gagal (`failure`/`timed_out`/`startup_failure`, dengan log), lalu yang berjalan, lalu non-sukses lain (`skipped`/`cancelled`/…, tanpa log), lalu sukses (#20, #78). Produksi WAJIB mengisi `workflowCI` (nama berkas workflow CI); hanya run selesai non-sukses yang diambil `--log-failed`, dipotong ke EKOR `batasLogByte` (64 KiB), ANSI/OSC/karakter kontrol dibuang, hasil bertanda `takTepercaya: true`. Tidak ada merge/`--admin`: itu M2a2 |

Bom kompresi: ukuran asli objek tak bisa diukur sebelum di-inflate, jadi ia dibatasi memori (`RLIMIT_AS`; objek > `core.bigFileThreshold` di-stream, tidak di-buffer), WAKTU per perintah git, dan ukuran per objek diperiksa SEBELUM promosi ke mirror. Disk tidak membengkak: pack tetap pack (`unpackLimit=1`), hanya bundle terkompresi yang ditulis.
Bundle harus berisi persis satu ref (tanpa `HEAD`, tanpa `--all`): buat dengan `git bundle create out.bundle <basis>..seneschal/T-n`.

`dirfd.ts` (`bukaDir`, `bukaBerkasDi`) adalah helper bersama. `bukaDir(path, { milikDaemon: true })` juga mengecek pemilik = euid dan tanpa izin tulis g/o (untuk direktori log/karantina).

Kode galat tetap (`GalatGit.kode`; stderr git hanya di `detail` untuk log daemon, tidak pernah ke pekerja):
`ARGUMEN_TIDAK_VALID`, `DIR_TIDAK_VALID`, `BUNDLE_BUKAN_BERKAS`, `BUNDLE_TERLALU_BESAR`, `BUNDLE_RUSAK`,
`REF_SALAH`, `BASIS_BUKAN_LELUHUR`, `TANPA_COMMIT`, `COMMIT_TERLALU_BANYAK`, `OBJEK_TERLALU_BANYAK`,
`OBJEK_TERLALU_BESAR`, `FSCK_GAGAL`, `GIT_BATAS_WAKTU`, `GIT_KELUARAN_TERLALU_BESAR`, `GIT_GAGAL`,
`TOTAL_TERLALU_BESAR`, `WORKFLOW_DILARANG`, `BATAS_MEMORI_TIDAK_ADA`, `PUSH_DITOLAK`, `GH_GAGAL`.
Galat non-`GalatGit` (errno Node, TypeError spawn yang pesannya memuat argv) dipetakan di batas publik ke `GIT_GAGAL` dengan `detail` hanya `code`/`name`. Log CI adalah teks tak tepercaya: tulis ke brief dalam blok bertanda, jangan diperlakukan sebagai instruksi.

Tindak lanjut: `berkas.ts` (M1a) masih memakai `lstat` untuk direktori log; ganti ke `bukaDir(..., { milikDaemon: true })`
(menutup TOCTOU dan menambah cek pemilik) disengaja tidak dikerjakan di sini karena menyentuh berkas M1a.
Operasi tulis mirror (`segarkanMirror`, `bundleBasis`, promosi karantina) diserialkan per jalur mirror dalam satu proses (`dalamKunciMirror`); antar-proses TIDAK dikunci (asumsi: satu daemon per mirror). SHA basis dibaca dari bundle jadi. `ambilBundle` menolak hardlink (`nlink != 1`). Sisa `tmp_pack_*` dibersihkan bila segarkan/promosi gagal.
Ditunda: putaran perbaikan pekerja (basis `seneschal/T-n`; `RE_CABANG` melarang `/`) → M5a2; fsck ketat saat `segarkanMirror` pada repo berobjek lama yang cacat (fetch gagal `GIT_GAGAL`; perlu catatan operasional); helper dirfd ke `berkas.ts` M1a.
Mirror tidak di-`gc` (`gc.auto=0`); pemeliharaan terjadwal belum ada. Hanya repo SHA-1.

## M2a1: fungsi gerbang antrean (`src/antrean/`, murni, kode gerbang K6)

Tanpa I/O; masukan = data yang sudah diambil, keluaran = `{ lolos: true }` atau `{ lolos: false, kode }`, tak
pernah melempar. Masukan rusak (tipe salah, field hilang, getter, prototipe asing, Proxy yang melempar, SHA
bukan `^[0-9a-f]{40}$`) → `MASUKAN_TIDAK_VALID`. Field hanya dibaca dari properti data milik sendiri, sekali.

| Fungsi | Lolos hanya bila | Kode |
|---|---|---|
| `evaluasiCI` (§5.2, Actions API sejak M2a3) | tiap nama di `wajib` (persis) = **nama job** yang muncul tepat **sekali** di attempt terbaru run sah, `completed` + `success`. Run sah: path workflow ada di `workflow` (daftar dari `main` mirror), event `push`/`pull_request`, repo dan head repo = `repo`, `head_sha` = `sha`; run `pull_request` juga wajib milik PR `pr` (`head_branch` = `seneschal/<task>`, `pull_requests[]` memuat `pr` dengan base `main`). Run `push` hanya dari branch `main` atau `seneschal/<task>`. Semua run wajib `completed`. Nama wajib ganda tidak dipilih berdasarkan id (fail-closed). Job non-wajib tak memengaruhi. Commit status tak pernah dibaca. `lolos: false` (termasuk `tunggu: true`) = tidak boleh merge | `CI_TANPA_CHECK` (nol run), `CI_CHECK_HILANG`, `CI_MENUNGGU` (job wajib atau run apa pun belum selesai; `tunggu: true`, jadi `CI_BATAS_WAKTU` → halted bila batas habis); `CI_GAGAL` (failure/timed_out/startup_failure), `CI_TIDAK_SUKSES` (neutral, skipped, cancelled, action_required, stale, lainnya), `CI_SHA_SALAH` (run/job untuk SHA lain), `CI_CHECK_ASING` (nama wajib di run asing: workflow tak ada di `main`, event lain, fork, run `pull_request` PR lain), `CI_CHECK_GANDA` (nama wajib > 1 job, final), `CI_PR_TAK_TERIKAT` (run `pull_request` bernama wajib dengan `pull_requests` kosong, final) |
| `verifikasiMetadataPR` (§5.1 butir 8) | `url`/`number` = PR `pr` di `repo` persis, `isCrossRepository=false` + head milik repo itu, base `main`, head `seneschal/<task>`, `headRefOid === sha`, `OPEN`, bukan draft (draft = belum siap, ditolak) | `PR_REPO_SALAH`, `PR_NOMOR_SALAH`, `PR_LINTAS_REPO`, `PR_BASE_SALAH`, `PR_HEAD_SALAH`, `PR_SHA_SALAH`, `PR_TIDAK_TERBUKA`, `PR_DRAFT` |
| `cekPascaMerge` (R4, §5.3) | tepat 2 parent, `^1 ==` ujung `main` terverifikasi, `^2 ==` head lolos gerbang; gagal → pemanggil halted + alarm | `MERGE_BUKAN_MERGE_COMMIT`, `MERGE_PARENT_TERTUKAR`, `MERGE_PARENT1_SALAH`, `MERGE_PARENT2_SALAH` |

Ditunda ke M2b (batas 400 baris): `putusanBerlaku(X, M, fakta)` untuk update-merge (§5.3, termasuk rantai).
Pengambilan data dan re-run flaky: §10.3 butir Z1–Z4 (M2a3, menggantikan V1–V2 check-runs). Bawaan check wajib: `checkWajibBawaan(repo)` (salinan baru).
Nama check bisa ditiru job lain di workflow repo yang sama; penutupnya gerbang 5 (workflow sensitif) dan token
daemon tanpa izin Workflows (K5), bukan fungsi ini.

### M2a2-1: antarmuka gerbang + data GitHub antrean

- `Gerbang` = satu pemeriksa per butir §5.1 (1–8). `jalankanGerbang` lolos hanya bila SEMUA butir lolos;
  pemeriksa hilang/getter/melempar/batas waktu/hasil janggal = gagal. `gerbangBawaan()` menyambung butir 2
  (`evaluasiCI` atas `runCI` + `workflow`, M2a3) dan 8 (`verifikasiMetadataPR`); butir 1, 3–7 `GERBANG_BELUM_ADA` sampai M3a–M3c,
  jadi gerbang bawaan tidak pernah lolos.
- `KlienGitHubAntrean` (dipisah dari `KlienGitHub` pekerja): `metadataPR`, `runCI` (M2a3: workflow run
  `actions/runs?head_sha=` ≤ 50 run lalu job attempt terbaru tiap run, semua halaman ≤ 10; tak
  lengkap/total berubah → `GH_GAGAL`), `merge` (`--merge --match-head-commit`). Izin token: Actions read,
  tanpa Checks (tak tersedia untuk fine-grained PAT, §10.3 S14).
- `MirrorAntrean.workflowMain(main)`: path workflow (`.github/workflows/*.yml|yaml`, blob biasa) di ujung
  `main` terverifikasi; hanya run dari workflow itu yang sah sebagai bukti CI.
- Re-run flaky: hanya attempt terbaru tiap run; nama wajib ganda (dalam satu run atau lintas run sah) =
  `CI_CHECK_GANDA`.

### M2a2-2: langkah proses antrean (`langkahAntrean`, peran `system`)

Satu langkah per repo, idempoten: jeda → kunci → `ci` → harapan PR/head (catatan daemon) → fakta → gerbang →
basis (`perlu_update_merge`, M2b) → cek ulang jeda + approval + kunci → `gh pr merge --match-head-commit` →
`cekPascaMerge` → `merged`. Tak merge di titik gagal mana pun; gagal sesudah merge → halted + alarm, Cairn tak
dipaksa. Kunci dilepas di `finally` (gagal lepas = lease habis). Field MC2 hanya dikirim bila `mc2: true`.

### M2b-1: basis bergerak (update-merge) dan `putusanBerlaku`

Basis bergerak → `mirror.updateMerge`: `merge-tree --write-tree X main` + `commit-tree -p X -p main` di mirror bare
(^1 = X yang di-review, ^2 = `main`, §5.3), ref karantina digeser X → M (CAS), dicatat daemon (`CatatanDaemon`)
SEBELUM push, push fast-forward, transisi `ci` membawa `head_sha` M (MC2b). Konflik → halted; rantai → halted.
`putusanBerlaku(X, M, fakta)` dipakai butir 3 (`pemeriksaReviewer`) dan 5 (`pemeriksaSensitif`, + himpunan berkas
sensitif sama) hanya bila sumber datanya diberikan (M3a–M3c); tanpa sumber tetap `GERBANG_BELUM_ADA`.

### M2b-2: rekonsiliasi crash (`rekonsiliasiAntrean`, §6.2)

Saat start, tiap item `ci`: PR `OPEN` → dibiarkan; `MERGED` → `merged` (Idempotency-Key `merged:<task>:<head>`) hanya
bila catatan merge daemon ada, `mergedBy` = akun daemon, merge commit di `main`, `^1/^2` cocok catatan, dan tree =
`merge-tree ^1 ^2`; selain itu, PR ditutup, atau Cairn menolak → halted + alarm. Tidak pernah merge ulang.

**M5a3-3.**
- **X5:** item `ready`/`waiting` yang PR-nya (`item.pr` atau harapan daemon) sudah `MERGED` = merge di luar antrean (daemon
  hanya merge dari `ci`) → halted `MERGED_TANPA_ANTREAN` + alarm pasca-merge. PR `OPEN`/`CLOSED`/tak diketahui → dibiarkan.
- **Lease:** lease kunci diperpanjang tepat sebelum transisi `merged`, baik di `langkahAntrean` sesudah merge maupun di
  `terimaMergedW1`. Gagal berarti token sudah lewat, dan Cairn menolak transisi apa pun dengan token itu. Hasilnya `galat`
  (`KUNCI_HILANG_PASCA_MERGE` / `KUNCI_HILANG`), bukan halted + alarm `MERGED_DITOLAK_CAIRN` palsu. Item tetap `ci` dengan
  catatan merge, lalu diterima W1 di langkah berikutnya.
- **Baca ulang di bawah kunci (review #98 W1):** `rekonsiliasiAntrean` membaca ulang item sesudah kunci diambil. Status yang berubah
  sejak daftar awal dinilai menurut status terkini; item yang sudah tuntas dibiarkan, tanpa alarm basi.
- **Lease sebelum halted (review #98 C3):** halted pasca-merge dan halted rekonsiliasi memperpanjang lease dulu. Gagal → `galat`,
  tanpa alarm.
- **Pemulihan saat start** (`src/pemulihan/`), dalam urutan wajib:
  1. `kunciInstansDaemon(dir)`: kunci satu-instans seumur proses (referensi kuat tingkat modul, tak lepas oleh GC). `DAEMON_SUDAH_BERJALAN` → keluar.
  2. `bukaStatusDaemon({dir})`: `StatusDaemon.buka` sinkron, bisa memblokir ±5 dtk saat BUSY. `sibuk` diulang dengan backoff
     1 → 30 dtk, ≤ 6 percobaan; galat lain dilempar, dan daemon tak berjalan.
  3. `alarmStatusBaru(status, dir, repo[], alarm)`: `dibuatBaru` → alarm `STATUS_DIBUAT_BARU` per repo (`task` `-`, dicatat `?`
     oleh `alarmJournal`; pasca-merge).
     - Penanda `status-baru.belum-dialarm` dibuat `bukaStatusDaemon` sebelum skema (DB belum ada) dan dihapus hanya bila
       semua alarm terkirim.
     - Hasil `{ perlu, gagal, penandaGagal }`.
  4. Satu putaran `rekonsiliasiAntrean`.
  5. Server dan timer dinyalakan.
  6. `rekonsiliasiStart(k)` di latar: diulang tiap 30 dtk selama ada `kunci_sibuk`/`galat`, paling lama `ttlKunciDetik + 60` dtk.
     Tidak tuntas → `tuntas: false`; item tetap ditangani cabang S2.

**M5a3-4 (sapuan + bukti ber-merek).**
- **Bukti unit berhenti (P5, catatan #95/#85 S-3):** `periksaUnitBerhenti(slot, sesiId)` menjalankan
  `systemctl show -p ActiveState -p ControlGroup` untuk unit luar `seneschal-sesi-<slot>@<id>` dan kotak
  `seneschal-kotak-<slot>@<id>`.
  - Berhenti hanya bila keduanya `inactive`/`failed` dan cgroup-nya tak berpenghuni: `cgroup.events` `populated 0` (seluruh
    subpohon), atau cgroup sudah dihapus (ENOENT) sementara induk teratasnya (mis. `/seneschal.slice`) masih ada. Dengan begitu
    `/sys/fs/cgroup` yang tak ter-mount tak terbaca sebagai "dihapus" (review #105 S2). Identifikasi lewat cgroup, bukan pid mentah.
  - `index.ts` hanya mengekspor `periksaUnitBerhenti(slot, sesiId)` dengan systemd/cgroup asli. Varian berpelaksana pengganti
    (`periksaUnitBerhentiDengan`) hanya untuk tes dan tak diekspor (review #105 S1).
  - Selain itu `UNIT_HIDUP` / `CGROUP_TERISI` / `UNIT_TAK_TERBACA`.
  - Bukti dibekukan, terikat `sesiId`, dan terdaftar di `WeakSet` privat. `putuskanGiliranBerikut`/`jejakDariStream` menolak
    literal, salinan, dan bukti sesi lain (`buktiSah`).
- **Ringkasan stream asli (catatan #95 C1):** `bacaStream` membekukan ringkasannya (dangkal + `hasil`/`identitas`) dan
  mendaftarkannya (`ringkasanAsli`). `jejakDariStream` menolak ringkasan rakitan/cast/salinan, dan `bacaStream({ lanjutDari })`
  hanya menerima ringkasan terdaftar, sehingga brand tak bisa dicuci lewat tail ulang (review #105 B1).
- **Sapuan sisa crash (`src/pemulihan/sapu.ts`; sesudah `kunciInstansDaemon`, sebelum giliran baru):**
  - `sapuConfigMcpYatim(dirLog, sesiHidup)` (Q4): hapus `<task>.<uuid>.<giliran>.mcp.json` yang sesinya tak hidup.
  - `sapuTmpStatus(dir)` (U2): hapus `.<nama>.json.<pid>.<hex12>.tmp` sisa `tulisAtomik` yang berumur ≥ 60 dtk (tmp CLI yang
    sedang menulis tak tersentuh).
  - Keduanya hanya menyentuh berkas biasa berpola persis.
- **Penulis tunggal `jeda.json`/`harian.json` (U2):** `ambilKunciBerkas`/`denganKunciBerkas` (`penjadwal/kunciberkas.ts`) memakai
  kunci eksklusif SQLite (`fcntl`, primitif yang sama dengan `kunciInstansDaemon`) pada `.jeda.lock`/`.harian.lock`.
  - `KendaliJeda.jeda/lanjut`, `PenghitungHarian.catatMulai/reset` menunggu ≤ 2 dtk; gagal → `TULIS_STATUS_GAGAL`.
  - `periksa` (bisa menyegel) dikunci juga; gagal → `BATAS_HARIAN_RUSAK`. `intip` tanpa kunci.
  - Diuji tiga proses `catatMulai` bersamaan tanpa pembaruan hilang.

### M3a-1: fakta diff mirror dan berkas sensitif (`src/gerbang/`)

`ambilFaktaDiff(k, mirror, basis, head)`: diff `basis...head` (merge-base tunggal) dari mirror lewat plumbing
`diff-tree` `--raw -z` + `-p -U0`, `--no-renames --text --no-textconv --no-ext-diff` (N3b; `--numstat` tak dipakai karena
mengabaikan `--text`). Rename = hapus + tambah (kedua path dinilai). Entri aneh (symlink, submodule, ganti tipe, path
non-UTF8/berkarakter kontrol atau format, biner) selalu sensitif. `berkasSensitif(fakta, {repo, tambahan})`:
`POLA_SENSITIF` (K6 + N7 + berkas alat AI, umum) + `POLA_SENSITIF_REPO[repo]` + SEMUA path di luar allowlist
`POLA_NON_SENSITIF_REPO[repo]` (kedua repo: hanya Markdown di `docs/`; dokumen normatif, README, dan tes SENSITIF; repo tak
terdaftar ditolak) + `sensitif_tambahan` (≤ 64), dicocokkan tanpa membedakan huruf. Glob tanpa RegExp (matcher iteratif,
tanpa ReDoS); mode bawaan peka huruf (untuk cakupan).

### M3a-2: ukuran/cakupan dan pemindai TODO

`evaluasiCakupan(fakta, cakupan)`: setiap path (tes/lockfile juga) wajib cocok `cakupan.berkas` (glob PEKA huruf).
Ukuran berkas = maks(baris, ⌈karakter/120⌉); lockfile bebas; `baris + ⌈baris tes/4⌉ ≤ maks_baris` (bawaan 400);
entri aneh apa pun tak terhitung (`takTerhitung`). `pindaiTodo` + `putusanTodo`: di semua berkas kecuali prosa/media, setiap TODO yang dihitung
(lihat §10.3 Y3) wajib persis `TODO(PND-n)` atau `TODO(PND-a, PND-b)` dan semua PND-nya open di Cairn. Batas kerja (Y8): baris > 100.000
karakter → `TODO_BARIS_TERLALU_PANJANG`, total kerja > `MAKS_KERJA_TODO` → `TODO_ANGGARAN_HABIS`; patch > 4 MiB ditolak `ambilFaktaDiff`. `pemindaiTodoMirror` (J6): `git grep` toleran
variasi, daftar, dan multibaris di `main` mirror untuk resolve pending.

## M3c: kartu daemon + approval efektif/sensitif (`src/kartu/`, kode gerbang K6)

| Bagian | Isi |
|---|---|
| `approvalEfektif(task, approvals)` | butir 1 + cakupan butir 4: spec dan kontrak efektif (sendiri, atau warisan lewat keanggotaan snapshot), terakhir non-batal per nomor `APR-n` dari semua pembuat, disetujui, `dibuat_peran = system` (§10.3 G1) |
| `approvalSensitif(...)` | butir 5: approval sensitif terakhir dari semua pembuat, `system`, `head_sha`/`pr` sama, bukti review + CI di kartu = bukti terkini (G2) |
| `kartuSpec`, `kartuKontrak`, `kartuSensitif` | kartu terstruktur buatan daemon (G3); `ajukanKartuSensitif` = bangun + kirim |
| `klienApproval(kirim)` | Cairn dengan token `system` (`KlienCairnHttp.kirimApi`): task, approvals, pending open, buat approval idempoten |
| `gerbangM3c(sumber)` | `Gerbang` dengan butir 1, 3–7 tersambung (butir 7 = `evaluasiPenerimaan`, M5a2: setiap kriteria spec efektif ke-i dinamai `KP-<i>` di baris tes KODE yang ditambahkan diff, di luar fixture/snapshot/docs; penyaring HEURISTIK: hanya baris komentar penuh dan pemanggilan skip satu baris (`skip`/`todo`/`xit`/`.concurrent.skip`/`{ skip: true }`) yang dibuang, jadi butir 7 hanya menjamin penanda ada; kecocokan isi = reviewer v4 butir 6); kriteria anak yang mewarisi = entrinya di `rencana.anak` spec induk); butir 3 = `reviewerTerikat`: putusan `aman` hanya berlaku bila bukti `hashKriteria`/`versiTemplat` = kriteria spec efektif kini dan `VERSI_TEMPLAT_REVIEWER` (review #84 S4); repo/task tak cocok → ditolak (G4). Satu-satunya gerbang yang boleh dipakai penjadwal untuk `langkahAntrean` (W4) |

### M3b: runner reviewer (`src/reviewer/`)

`jalankanReview(o)`: satu giliran reviewer, sesi BARU (`--session-id`), alat `ALAT_REVIEWER` (lihat pengerasan M3b-3
di bawah), skema daemon `SKEMA_KELUARAN_REVIEWER` lewat `--json-schema`.
Keluaran dibaca dari `structured_output` baris `result` (`bacaStream`, objek ≤ 64 KiB) dan divalidasi ulang di sisi
daemon (`validasiKeluaran`): bentuk persis skema (tanpa kunci tambahan, termasuk `__proto__`), putusan
`aman | perlu_perbaikan | tolak`, temuan berkode, `aman` tanpa temuan `wajib`, `perlu_perbaikan`/`tolak` ≥ 1 temuan.
**Pengikatan SHA**: putusan hanya untuk `o.sha` yang daemon serahkan; `sha` laporan model hanya dibandingkan
(beda → `KELUARAN_SHA_BEDA`), HEAD clone diverifikasi sebelum (`KLON_BUKAN_SHA`) dan sesudah giliran (`KLON_BERUBAH`),
dan giliran yang tidak `selesai` (termasuk `HASIL_GANDA`) tidak sah. Sesi reviewer wajib bukan sesi penulis.
`CatatanReview` memuat bukti (hash brief, hash skema, sesi, model, berkas stream) untuk Cairn. `sumberReviewer(cari)` =
`SumberReviewer` gerbang butir 3; head lain dinilai `putusanBerlaku` (M2b), jadi head yang berubah = putusan basi.

Persiapan (M3b-2): `bundleReview(k, mirror, task, sha, tujuan)` membuat bundle review dari mirror milik daemon dengan
TEPAT satu ref (`refs/seneschal-review/<task>` = `sha`, ref sementara dihapus lagi; `list-heads` diverifikasi).
`siapkanCloneReview(k, bundle, task, sha, tujuan)` membuat clone BARU (bukan checkout pekerja): `init` + `fetch` dari
bundle, ujung bundle wajib = `sha` (leluhur di riwayat ditolak), checkout lepas dengan env git daemon (N3a: tanpa
config global/sistem, hook, LFS smudge, filter/diff driver dari `.gitattributes`), HEAD diverifikasi, lalu seluruh pohon
dijadikan baca-saja (`hapusCloneReview` untuk menghapus). `bangunBriefReviewer({task, sha, fakta, aturanRepo?,
kriteria})`: brief dari templat daemon (deterministik, `hash` = sha256), fakta diff dari mirror (`ambilFaktaDiff`
M3a, path di-escape JSON, maks 300 berkas), aturan repo (README/AGENTS.md dari `main`, bukan cabang PR) dan kriteria
penerimaan dikutip sebagai data berpagar. Kriteria (wajib, 1..50) tampil satu baris per `KP-<i>: …` (pemisah
baris di-escape), tak pernah dipotong (tak muat → `KRITERIA_TERPOTONG`); hasil memuat `hashKriteria` +
`versiTemplat` yang disalin `jalankanReview` ke bukti catatan (review #84 S4).

Pengerasan (M3b-3): `jalankanReview` **wajib** `peluncur` sandbox; `PeluncurLokal` (uid daemon, tanpa sandbox) hanya
dengan `lokalDisengaja: true` (tes/pengembangan; jalur lokal bukan untuk PR agent, Y7). `ALAT_REVIEWER` = Read, Glob,
Grep, `mcp__cairn`, **tanpa Bash sama sekali** (`git log --output=<berkas>` lolos aturan prefiks `Bash(git log:*)`), jadi
patch diff disertakan di brief (`ambilPatchReview`: `diff-tree` mirror dengan opsi N3b, ≤ 512 KiB; lebih → `null` dan
putusan `aman` → `DIFF_TIDAK_LENGKAP`). Hash brief dihitung `jalankanReview` sendiri (hash pemanggil yang beda ditolak).
Stream terpotong → `STREAM_TERPOTONG`; bukti memuat model yang diminta dan model dari `system/init`. Brief v2: path
sebagai literal ASCII (`\uXXXX`, ≤ 300 karakter), kontrol/format/bidi di kutipan tampil `\u{…}`, arti pagar dijelaskan,
total ≤ 900 KiB (`BRIEF_TERLALU_BESAR`). Keluaran reviewer dengan kontrol/format/bidi/U+2028-2029 (`\n` hanya di
`ringkasan`/`pesan`) → `KELUARAN_BENTUK_SALAH`.

Pengerasan (M3b-4): opsi `jalankanReview` dibaca SEKALI di awal (getter tak bisa menukar peluncur atau brief di sela
pemeriksaan dan pemakaian); peluncur wajib dan tanpa bawaan, sandbox = daftar izin `daftarkanPeluncurSandbox` di
modul dalam `src/reviewer/sandbox.ts` (tidak diekspor dari `src/index.ts`): menolak Proxy, instance `PeluncurLokal`, dan
`sandbox`/`jalankan` yang bukan properti data milik sendiri, membekukan objek, dan menyimpan fungsi `jalankan` terikat
yang dipakai `jalankanReview` (objek tak dibaca lagi). Selainnya hanya dengan `lokalDisengaja`. `diffLengkap` =
pernyataan pemanggil DAN struktur teks berhash (baris sesudah `JUDUL_PATCH` = pagar, bukan penanda; isi data seperti
AGENTS.md tak memengaruhi). Variation selector/emoji ber-VS di keluaran ditolak (brief v3 memintanya eksplisit; skema
JSON sengaja tanpa `pattern` Unicode karena dukungan validator CLI belum terbukti, MS2). Kelas karakter terlarang (`KELAS_TERLARANG`: kontrol, format, surrogate tunggal, private use,
belum ditetapkan, Default_Ignorable, U+2028/2029, U+2800) dipakai bersama oleh validator keluaran dan kutipan brief. Brief
yang melebihi batas karena patch dibangun ulang tanpa patch (`aman` → `DIFF_TIDAK_LENGKAP`), bukan galat.

## MP: API daemon ↔ PWA (`src/pwa/`)

Kontrak v1/v2/v3 (JSON per baris, op, bentuk jawaban, kode galat): [`docs/api-pwa.md`](../../docs/api-pwa.md). Baca
status/tugas, kendali §6.1/U3 (jeda, lanjut, reset harian, henti paksa), dan v3 arahan baru pemilik (`arahan` →
permintaan perencanaan `P-n`, idempoten per `kunci`, maks 10 `baru` per repo; `arahan_daftar` tanpa teks, `sumberArahanDaemon`);
**approval tidak pernah lewat sini**.

| Bagian | Isi |
|---|---|
| `uraiPermintaan`, `jawabanSah`, `serialisasiJawaban` (`kontrak.ts`) | Permintaan dan jawaban divalidasi bentuk persis; yang dikirim = teks hasil stringify yang divalidasi ulang setelah parse (MP-3 S1); tak sah → `JAWABAN_TIDAK_VALID`, tidak diteruskan |
| `ServerPwa` (`server.ts`) | Unix socket kedua (mode 0660; direktori induk wajib milik daemon, tanpa tulis grup/lain, bukan symlink). Peer lewat `PemeriksaPeer` (`SO_PEERCRED`/`SO_PEERPIDFD`, J1): hanya `uidPwa` persis (wajib > 0 dan ≠ uid daemon, `GalatKonfigPwa`), opsional `cgroupPwa` unit PWA. Tanpa pemeriksa atau tanpa `uidPwa` → semua `PEER_DITOLAK` (default-deny) |
| Batas (`BATAS_PWA_BAWAAN`) | Pola jembatan MB: `PemotongBaris` 4096 byte, maks 8 koneksi, periksa peer 3 dtk, idle 5 menit, backpressure tulis 1 MiB, jawaban ≤ 256 KiB, laju umum 30/120 per menit (global, sebelum parse), kendali global 5/10 per menit, arahan v3 global terpisah 3 burst/20 per jam, jawaban 10 dtk (`BATAS_WAKTU`), plafon kendali 600 dtk per op sejak op mulai (`BATAS_SYSTEMCTL_JOB_MS` + 60; > klien `systemctl` start/stop 540 dtk), antrean kendali maks 5 (`KENDALI_ANTRE_PENUH`) |
| `PenyediaPwa` | Antarmuka sumber jawaban di daemon. Kendali diserialkan lintas koneksi pada operasi penyedia ASLI (batas waktu hanya memutus jawaban klien; plafon per op sejak mulai > `TimeoutStopSec`; `henti()` membatalkan op yang belum mulai). `catat` yang melempar ditelan (tak memutus antrean). `henti_paksa semua` = `jeda()` lalu `hentiPaksa("semua")`. Galat → `GAGAL_INTERNAL` tanpa teks. Audit `catat`: `kendali_coba` sebelum penyedia dipanggil, `kendali_hasil` (ok/gagal/batas_waktu/tidak_valid/terlalu_besar), `kendali_terlambat`, `kendali_plafon`, `kendali_antre_penuh`, `kendali_dibatalkan`; penolakan peer dengan uid/pid; tanpa isi pesan |

Adaptor `PenyediaPwa` dari penjadwal (`KendaliJeda`, `PenghitungHarian`, `rekonstruksiSlot`, `PenghentiSesi`) dan
sumber daftar tugas = PR berikutnya; penjadwal tetap tidak disambung ke `langkahAntrean`. Catatan deploy (user PWA,
direktori socket, pemeriksa peer): §10.3 blok MP (A1–A6).

## M5a2: alur pekerja (`src/alur/pekerja.ts`)

| Bagian | Isi |
|---|---|
| `bangunBriefPekerja` | Templat daemon v2 (§4.1; v2: aturan 8 pemeriksaan offline lewat `node_modules/.bin/*` tanpa `npm`/`pnpm`/`npx`/`corepack` + jalan keluar bila tak tersedia, aturan 9 berkas sementara di `<kerja>/.git/sementara/` dan identitas commit tak diubah; jalur `deps` opsional: aturan 2 menyalin `cp -R <deps>/. <kerja>/` sesudah clone): bagian "Jalur" (bundle masuk, repo kerja, bundle keluar, basis, cabang; jalur sesi divalidasi absolut tanpa spasi/metakarakter), "Aturan daemon" (satu-satunya instruksi: clone dari bundle lalu `checkout -B seneschal/T-n <basis>`, jangan merge/rebase `main` atau ubah `.github/workflows`, tanpa deploy/push/merge/token/jaringan/build berat, cakupan + batas baris, tiap kriteria ke-i dinamai `KP-<i>` di tes (§5.1 butir 7), TODO hanya `TODO(PND-n)`, akhiri dengan `git bundle create <keluar>/hasil.bundle <basis>..seneschal/T-n`). Judul, kriteria (`KP-i: …`), cakupan, aturan repo, temuan reviewer, log CI = data berpagar `«data-<16 heks sha256 data>»` dengan karakter terlarang di-escape. Deterministik; ≤ 256 KiB |
| `langkahPekerja` | Satu putaran: bundle basis (`bundleBasis`; putaran perbaikan 1–3: `bundleKarantina`, head X terakhir) → `masuk/deps.json` dari `manifestDeps` bila `jalurSesi.deps` (usaha terbaik; tanpa manifest = sesi tanpa deps, sisa lama dihapus) → `status.mulaiSesi` (gagal = tak dimulai) → `kerjakanGiliran` → `finally` `bersihkanConfigMcpGiliran` (Q4) + `setelahSesi` (cabut kapabilitas jembatan, J2) → `status.selesaiSesi` (kode tetap) → `terimaBundle` (karantina N2/N3d) → `push` → `bukaPR` (judul `T-n: <judul>`, badan hanya teks daemon) → `status.catatPr` (1 task = 1 PR). Tak pernah melempar: `{aksi: "pr", pr, head, basis, sesi}` atau `{aksi: "gagal", kode}`. Susulan #92: brief (judul = judul PR) divalidasi SEBELUM jalur lanjut dari karantina (`BRIEF_TIDAK_VALID`, tanpa push); karantina dibaca `rev-parse --verify --quiet` dengan hanya keluar 1 = belum ada (kode lain → `BASIS_GAGAL:GIT_GAGAL`, tanpa sesi yang menimpa karantina); jalur lanjut mengembalikan `basis`/`sesi` = `null`; `mcpConfig`/`skemaJson` dari `giliran` diabaikan; `bukaPR` menolak daftar PR sepanjang `--limit` 100 (mungkin terpotong) |
| `siapkanCloneLokal` | Jalur lokal (tes/pengembangan): clone bundle → `checkout -B`; di sandbox dikerjakan pekerja sendiri |
| `bundleKarantina` (`src/git/mirror.ts`) | Bundle `refs/karantina/T-n` + HEAD (HEAD mirror diarahkan sementara di bawah kunci, lalu dikembalikan ke nilai sebelumnya; HEAD yang tertinggal di `refs/karantina/…` karena crash dipulihkan ke `cabangBase`, #92 S3; bawaan = `CABANG_BASE` ("main", `src/git/cabang.ts`), satu sumber dengan `bundleBasis`/`segarkanMirror` dan, sejak susulan #99, juga klien PR (`bukaPR` base; opsi `base` `KlienGh` dihapus), `enqueue` Cairn, metadata PR (`PR_BASE_SALAH`), CI (event push/PR), dan konfirmasi merge. Base selain `main` BELUM didukung (satu konstanta, bukan konfigurasi per repo), dan `langkahPekerja({cabangBase})` meneruskan nilai yang SAMA ke keduanya, susulan #96); ref tak ada → `REF_SALAH` |

Tes: `test/alur-pekerja.test.ts` dengan biner pekerja palsu (`test/pekerja-palsu.mjs`: clone, commit, bundle sesuai brief) dan mirror/karantina git nyata.

## M5a2: status lokal daemon (`src/daemon/status.ts`)

`StatusDaemon` = SQLite `daemon.sqlite` (`node:sqlite`, bawaan Node ≥ 22.13, tanpa dependensi; dimuat malas karena
modul itu mencetak `ExperimentalWarning`) di direktori status 0700 milik daemon (`periksaDirStatus`, sama dengan
`jeda.json`/`harian.json`), berkas 0600, WAL + `synchronous=FULL`, skema `STRICT` ber-`user_version`.

| Data | API | Aturan |
|---|---|---|
| PR per task | `catatPr`, `prTask` | 1 task = 1 PR (§5.4): PR/repo lain untuk task yang sama → `STATUS_KONFLIK` |
| Harapan antrean (W3) | `setelHarapan`, `hapusHarapan`, `harapan` (= `SumberHarapan`) | Head X yang di-review AMAN; butuh PR tercatat. Dicabut saat task kembali ke pekerja |
| Update-merge / merge | `catat`, `terakhir`, `catatMerge`, `merge` (= `CatatanDaemon`) | Terakhir menurut urutan catat (rowid), bukan jam |
| Putusan reviewer (Z13) | `simpanReview`, `review(task, sha)` | Terkini per (task, SHA persis); `sumberReviewer(s.review)` dan `SumberGerbangM3c.review`. JSON catatan wajib sepakat dengan kolom `task`/`sha`/`putusan` |
| Sesi (Z14, U1) | `mulaiSesi` (sebelum start), `selesaiSesi`, `sesiTask`, `sesiPenulis`, `sesiBerjalan` | `sesiPenulis` = SEMUA sesi pekerja task (semua putaran). Id sesi ganda ditolak |
| Permintaan + epoch (H4, #70 C2) | `buatPermintaan` → `P-n`, `permintaan`, `permintaanBaru`, `tandaiPermintaan`, `epochBaru`, `catatIdEpoch`, `idEpoch` | ID Cairn per langkah penerapan (`induk`, `anak:<i>`, `spec`, `kontrak`) dicatat sebelum langkah berikutnya: retensi Idempotency-Key Cairn 30 hari tak membuat task ganda. ID immutable. `epochBaru` mengembalikan ID epoch lama untuk dibatalkan |

**Susulan review #75/#80 (M5a2-7):** berkas baru dibuat `O_CREAT|O_EXCL|O_NOFOLLOW` 0600 sebelum SQLite membukanya
(`-wal`/`-shm` mewarisi modenya). Berkas utama DAN `-wal`/`-shm` (bila ada) wajib berkas biasa milik uid daemon,
`nlink 1`, tanpa izin grup/lain, pemilik wajib baca+tulis (`mode & 0600` = `0600`, susulan #80); pesan galat menyebut berkasnya (pemulihan: pemilik memeriksa/menghapus berkas itu
saat daemon berhenti; `daemon.sqlite` hilang = status kosong, §6.2). Saat dibuka: `journal_mode = WAL` (butuh kunci
eksklusif, langsung BUSY tanpa `busy_timeout` bila proses lain sedang membuka) **diulang** dengan jeda ±50 ms sampai
±5 dtk; lalu `BEGIN IMMEDIATE` + cek `user_version` di dalam transaksi + tulis header nyata (berkas baca-saja →
`STATUS_TAK_TERBUKA`). Dibuktikan LINTAS PROSES (tes: 4 proses × 5 putaran membuka DB baru bersamaan → semua
terbuka, tepat satu membuat skema; mutan tanpa ulang gagal). Kunci dipegang melewati batas → `STATUS_SQL_GAGAL`
(`sibuk`, bisa diulang), bukan `STATUS_TAK_TERBUKA`. `dibuatBaru` = **skema dibuat di pembukaan ini** (berkas kosong
sisa crash pun memicu alarm). Semua galat SQLite dibungkus (`STATUS_KONFLIK` untuk batasan, selain itu
`STATUS_SQL_GAGAL`). `catatIdEpoch` hanya untuk epoch berjalan dari permintaan yang masih `baru`;
`tandaiPermintaan` hanya `baru` → akhir; catatan review lolos `validasiKeluaran` reviewer (batas 512 KiB = lapis
kedua yang kini tak terjangkau validator); kolom ber-CHECK. `dibuatBaru` → alarm pemilik (§6.2). Node ≥ 22.13.
Sisa: penjaga satu penulis antar-proses (`flock`, bersama U2) = M5b. Kontrak titik masuk daemon (M5b, susulan #80):
`StatusDaemon.buka` dipanggil SEBELUM server jembatan/PWA dan timer siklus dimulai; `STATUS_SQL_GAGAL` dengan
`sibuk = true` → ulang dengan backoff (proses lain memegang kunci), galat lain → daemon tak start (dilaporkan).

**Gagal-tertutup (§6.2):** berkas hilang → status kosong (harapan tak ada → halted, putusan tak ada → review
ulang, sesi diulang); tak pernah membuat gerbang lolos. Baris berbentuk tak sah → `STATUS_RUSAK` (tak dipercaya);
berkas asing/versi tak dikenal → `STATUS_VERSI_TAK_DIKENAL`/`STATUS_TAK_TERBUKA` (daemon tak berjalan, pemilik
memeriksa; tidak ditimpa). Masukan tak sah → `STATUS_MASUKAN_TIDAK_VALID`. Penulis tunggal = proses daemon.

## M5a2: alur perencanaan (`src/daemon/perencanaan.ts`)

`langkahPerencanaan` (H4): permintaan `P-n` berstatus `baru` → rencana tersimpan untuk epoch berjalan, atau satu sesi
perencana (bundle basis `main`, `bangunBriefPerencana`, `mulaiSesi` sebelum giliran, `jalankanPerencanaan` dengan
peluncur sandbox `plan`, `finally` bersihkan config MCP + cabut kapabilitas) lalu rencana SAH disimpan
(`simpanRencana`, immutable per epoch) → `terapkanRencana` (`percobaan` = epoch; `idAda` = ID tercatat dipakai ulang,
`catatId` mencatat tiap ID baru sebelum langkah berikutnya: Idempotency-Key Cairn hanya 30 hari) → permintaan
`diterapkan`. **Permanen** (permintaan `gagal` + kode, tak diulang, dilaporkan): rencana/brief tak sah dari keluaran agent
(`RENCANA_*`, `KELUARAN_BENTUK_SALAH`, `STREAM_TERPOTONG`, `KLON_BERUBAH`), kartu tak muat, 409 `anak_beda`
(`KONTRAK_ANAK_BEDA`, `GalatCairn.aturan`), Cairn 4xx lain selain 401/403/408/429 (`CAIRN_<status>`), ID tercatat
rusak (`ID_TERCATAT_RUSAK`). **Sementara**: Cairn 5xx/jaringan/401/403/408/429, git, status → diulang; galat
infrastruktur sesi perencana (spawn/slot aktif, systemctl, unit, penulis tersisa, keluar non-nol, batas waktu, clone
bukan basis, lemparan peluncur) diulang sampai `MAKS_SESI_PERENCANA_GAGAL` (3) sesi tak `SELESAI` per epoch (sesi
yang tak pernah ditandai selesai karena crash ikut dihitung), lalu permanen `PERENCANA_GAGAL_BERULANG:<kode>` (review
#86 W1/S1/S3). `sesiId` wajib UUID baru per panggilan (kunci utama tabel `sesi`); kapabilitas sesi hanya diterbitkan
di dalam giliran, jadi `setelahSesi` hanya dipanggil bila giliran dimulai (#86 S2). `simpanRencana` hanya selama
permintaan `baru`; `diterapkan` ditandai bersyarat epoch penerapan.
Kartu spec: ringkasan multibaris tampil per baris `  > …` (#70 C4); `bukti.basis` masuk sidik (#70 C3).

## M5a2: alur review → kartu sensitif → enqueue (`src/alur/review.ts`)

| Bagian | Isi |
|---|---|
| `nilaiCI` | §3 "CI → review": `runCI(X)` + workflow di ujung `main` mirror, dinilai `evaluasiCI`/`buktiCI` (sama dengan gerbang butir 2). `hijau` (+ bukti, ujung `main`), `menunggu` (berjalan/fakta gagal), `gagal` (final → pekerja dengan log CI) `galat` (#81 W2): `MASUKAN_TIDAK_VALID` (data `gh` rusak, `wajib` kosong) = infrastruktur, tak menghabiskan putaran pekerja; pemanggil mengulang terbatas lalu lapor operator |
| `langkahReview` | Fakta diff `main...X` + patch dari mirror, kriteria spec efektif dari Cairn lewat `kriteriaEfektif` (larik `approvalEfektif(...).kriteria`, task ber-`id` sama, repo sama; sumber yang SAMA dengan gerbang butir 3/7; gagal → tanpa sesi), brief `bangunBriefReviewer` (yang menomori `KP-<i>`; catatan terikat `hashKriteria`/`versiTemplat`), `bundleReview` ke `masuk/review.bundle` (+ `siapkanClone` lokal; sandbox: helper root, Z15), `mulaiSesi` (gagal = tak dimulai), `jalankanReview` dengan `sesiPenulis` = SEMUA sesi pekerja (Z14), `finally` bersihkan config MCP + cabut kapabilitas, putusan SAH disimpan per SHA (Z13; tak tersimpan → gagal, review diulang). Tak pernah melempar |
| `langkahPascaReview` | Putusan AMAN untuk X → berkas sensitif (K6) → kartu sensitif `system` (idempoten: isi sama = APR sama, aman tiap siklus) → `approvalSensitif` yang sama dengan gerbang butir 5: lolos → `setelHarapan` + `enqueue(task, X, [], pr)`; menunggu → `menunggu_pemilik`; ditolak → `ditolak_pemilik`; kode lain (kartu `agent` lebih baru, kartu dibatalkan, bukti basi) → gagal untuk dilaporkan. Tanpa berkas sensitif → langsung antre. **Enqueue hanya sesudah approval**: butir 5 yang gagal pada item `ci` = halted, bukan menunggu Sebelum kartu/enqueue (#81): `reviewTerikat` (SATU fungsi dengan gerbang butir 3: AMAN untuk task+SHA, task Cairn ber-id sama, `hashKriteria` kriteria spec efektif KINI + `VERSI_TEMPLAT_REVIEWER`; basi → `review_ulang`), lalu butir 1/4/6/7 `gerbangM3c` atas diff X (cakupan/TODO/KP-i gagal → `perbaikan` `<BUTIR>:<kode>`, kembali ke pekerja, bukan item `halted`); himpunan berkas kartu yang disetujui = berkas sensitif diff (C6). Tanpa `depends_on` (C5); kartu identik dibuat ulang sesudah 30 hari idempotensi Cairn (C4) |
| `kodeReviewSementara` | #81 S1 (pola #86 W1): `gagal` membawa `sementara` (awalan `<BUTIR>:` praGerbang dibuang dulu, #81 S-a). Spec/kontrak terakhir masih `waiting` (`APPROVAL_MENUNGGU`) BUKAN gagal: `langkahReview` dan `langkahPascaReview` mengembalikan `menunggu_pemilik` (pasca: `kartu: null`) tanpa sesi/kartu/coba; sesudah disetujui catatan lama = `REVIEW_BASI` → `review_ulang` (#81 W1-lanjutan). TOCTOU spec disetujui di antara `reviewTerikat` dan enqueue: gerbang antrean butir 3 menilai ulang dengan fungsi yang sama. Permanen untuk head ini: isi PR/agent/data (`DIFF_TIDAK_LENGKAP`, `KRITERIA_TERPOTONG`, `TASK_REPO_BEDA`, `KARTU_TERLALU_BESAR`, `HEAD_BUKAN_KARANTINA`, `KELUARAN_*`, `STREAM_TERPOTONG`, `KLON_BERUBAH`, `PENERIMAAN_*`/`APPROVAL_*`/`SENSITIF_*`/`CAKUPAN_*`, …); lainnya (spawn, batas waktu, keluar non-nol, status, fakta, Cairn, jaringan) sementara, diulang terbatas. `langkahReview` juga: X wajib = ujung `refs/karantina/T-n` (C3), `review.bundle` sisa dihapus sebelum dibuat (S4), kapabilitas hanya di dalam giliran (C1). Sisa: `aturanRepo` dibaca dari `main` mirror oleh pemanggil (Z16, C2) |

Tes: `test/alur-review.test.ts` (mirror git nyata + reviewer palsu; Cairn asli in-process untuk kartu/approval/enqueue).

## M5a2: peluncur systemd (`src/penjadwal/peluncur-systemd.ts`)

`buatPeluncurSystemd({slot})` = `Peluncur` produksi: satu giliran = unit `seneschal-sesi-<slot>@<sesi>.service`.
Daemon menulis `masuk/parameter.json` (`{versi:1, jenis milik slot, model, effort, giliran, sesi, skema?}`; giliran 1
= baru, > 1 = resume) dan `masuk/prompt.txt` secara atomik (tmp `O_EXCL|O_NOFOLLOW` → rename), mencatat offset
`<sesi>.stream.jsonl`/`<sesi>.status.jsonl`, `systemctl start` (polkit R1), menunggu `is-active` bukan
active/activating/deactivating/reloading (gagal baca = masih aktif), lalu menyalin bagian stream giliran ini ke berkas
runner (≤ 64 MiB, lebih = gagal) dan menilai **tepat satu** baris status baru dari pasca (`kotak.kode/status`;
`timeout` → `batas_waktu`; tak ada/lebih/rusak → keluar 255, gagal-tertutup). argv runner tidak dipakai wrapper:
hanya model/effort/sesi/skema yang diambil dan divalidasi ulang (skema untuk slot pekerja ditolak). Batas waktu/abort
→ `systemctl stop` (cgroup, P5). `daftarkanPeluncurSystemd("rev"|"plan")` mendaftarkannya sebagai sandbox slot
itu (Z19, H2) dengan konfigurasi produksi saja (tanpa suntikan); pendaftaran kedua slot yang sama di satu proses
melempar.

Pengerasan review #87: satu giliran per slot per proses (mutex lintas instans; paralel → `SLOT_AKTIF`); sebelum
`start`, slot wajib kosong menurut `list-units` (`rekonstruksiSlot`: unit di slot/anomali → `SLOT_AKTIF`, tak
terbaca → `UNIT_TAK_TERBACA`, tanpa `start`, karena `start` pada unit aktif = no-op exit 0); abort/`sinyalPaksa`
didengar sebelum `start`; klien `start`/`stop` `BATAS_SYSTEMCTL_JOB_MS` = 540 dtk (≥ `TimeoutStartSec=300` +
`TimeoutStopSec=180` unit luar + 60, diselaraskan #88; dijaga `deploy-unit.test.ts`), `start` berkode null → stop + tunggu + `SYSTEMCTL_GAGAL`; unit masih hidup setelah stop +
tenggang → `penulisTersisa` (runner `PENULIS_TERSISA`); prompt > 1 MiB → `PROMPT_TERLALU_BESAR`; tmp `masuk/`
bersufiks acak dan dihapus saat galat; baca stream dialokasikan sebesar data; peta giliran ≤ 1024 sesi.

Sisa (belum di PR ini): clone review/perencana dari bundle oleh helper root dan baca HEAD clone sandbox oleh daemon
(Z15/Z18, PR deploy); penanda masuk/akhir giliran di spool dan kapabilitas jembatan MCP per sesi (ditulis daemon ke
`masuk/` sebelum `start`, dicabut sesudahnya); pembersihan entri peta giliran saat sesi berakhir (kini hanya dibatasi
ukurannya).

## M5a2: adaptor PWA + alarm (`src/daemon/pwa.ts`)

| Bagian | Isi |
|---|---|
| `PenyediaPwaDaemon` | `PenyediaPwa` (A5) di atas kendali M5a1: `jeda`/`lanjut` = `KendaliJeda` lalu **dibaca ulang** (tulis gagal atau status tak sesuai → melempar → `GAGAL_INTERNAL`; `henti_paksa semua` tak pernah jalan tanpa jeda tercatat), `reset_harian` = `PenghitungHarian.reset`, harian di status lewat `intip` (tanpa menyegel), slot = `rekonstruksiSlot` (unit tak terbaca → melempar), `henti_paksa` (M5b-5 PR-3) = jeda tercatat dulu (gagal → tak ada yang dihentikan), `batalkan` (`SiklusDaemon.batalkanSesi`), lalu `PenghentiSesi` (produksi `PenghentiSesiSystemd`, stop unit) untuk SEMUA unit sesi di slot target menurut daftar unit mentah (termasuk unit anomali: dua unit satu slot, satu id dua slot), paralel (`allSettled`), galat pertama dilempar; sesudahnya dibaca ulang: unit target tersisa atau nama sesi tak terurai → `SLOT_ANOMALI` (bukan ok palsu) |
| `sumberTugasDaemon` | Item antrean Cairn (status → `antre`/`di_antrean_merge`/`selesai`/`berhenti` lewat `Object.hasOwn`; status tak dikenal = entri itu saja dibuang; PR dari item atau `pr()` divalidasi bilangan bulat > 0, selain itu null) + sesi berjalan daemon (`berjalan`, slot, didahulukan); hanya id/enum/angka/SHA/waktu (A6), entri rusak dilewati, terbaru dulu, ≤ 200 |
| `alarmJournal` | `Alarm` (W3) ke journal: `{kejadian: "alarm", repo, task, kode, pascaMerge}`; hanya string asli yang cocok pola (non-string → penanda tetap); tak pernah melempar |

## M5a2: mesin status alur (`src/daemon/fase.ts`, tabel `alur` di `StatusDaemon`)

`transisiAlur(alur, peristiwa)` (murni): `pekerja` (putaran n) → `ci` (PR, head X) → `review` → `pemilik` (kartu
sensitif) → `antre` → `selesai`; `berhenti` terminal dengan kode tetap (dilaporkan, tak dilanjutkan otomatis). CI gagal
atau putusan `perlu_perbaikan` → putaran perbaikan berikutnya dengan basis head X (maks 3 putaran perbaikan = putaran
0..3, paling banyak 4 sesi pekerja; lalu `PUTARAN_HABIS`); putusan `tolak` → berhenti `REVIEW:TOLAK` (#89 C2);
kegagalan infrastruktur berturut-turut dalam satu fase → berhenti sesudah `MAKS_COBA_ALUR` (3, selaras perencana, #89
S4); PR lain untuk task yang sama → `PR_BEDA` (1 task = 1 PR). `ci_hijau`/`ci_gagal`/`putusan` membawa `head`: hasil
untuk head lain (basi) → `null` (#89 S3). Alur masukan tak sah (`alurSah`, #89 C4), peristiwa di fase yang salah, atau
berbentuk salah → `null` (pemanggil mencatat, status tak berubah). Kode = SATU pola huruf besar `RE_KODE_STATUS`,
setiap awalan (`CI:`, `HALTED:`) dipotong 128 (#89 S1). `StatusDaemon`: `mulaiAlur` (idempoten; repo lain →
`STATUS_KONFLIK`, #89 C1), `alur`, `daftarAlur(fase?)` urut masuk, dan **`terapkanAlur(task, peristiwa)`** (#89 W1):
baris dibaca dan transisi dihitung `transisiAlur` DI DALAM satu transaksi, lalu ditulis dengan compare-and-swap semua
kolom lama; tak ada API yang menulis alur bebas dari pemanggil (terminal tak bergerak, putaran tak mundur, PR tak
berganti). Skema v1 tanpa salah satu tabel yang diharapkan (DB lama sebelum `permintaan`/`alur`) →
`STATUS_VERSI_TAK_DIKENAL` (#89 S2). Susulan #81:
`galat_sementara` (CI tak terbaca `MASUKAN_TIDAK_VALID`, pasca-review sementara) = ulang terbatas `MAKS_COBA_ALUR`
di fase `ci`/`pemilik` tanpa menghabiskan putaran pekerja; `review_ulang` (catatan basi, `REVIEW_BASI`) `pemilik` →
`review`; `pasca_perbaikan` (butir gerbang cakupan/TODO/KP-i gagal untuk X) → putaran perbaikan
`GERBANG:<BUTIR>:<kode>`; pasca-review gagal permanen → `berhenti` + alarm. Spec/kontrak baru masih `waiting` (#81 W1-lanjutan): alur
`review` tak dijadwalkan (tanpa slot/jatah harian/coba) dan `menunggu_pemilik` dari review/pasca tak mengubah fase;
sesudah disetujui catatan lama `REVIEW_BASI` → `review_ulang`. Runner meneruskan alasan peluncur
(`SPAWN_GAGAL:<alasan>`, catatan #86); perencanaan tak menghitung `SPAWN_GAGAL:SLOT_AKTIF`/`:UNIT_TAK_TERBACA` ke
batas sesi gagal, dan `tolak()` terikat epoch yang dinilai.

## M5a2: siklus daemon (`src/daemon/siklus.ts`)

`SiklusDaemon.langkah()` (§3, §6.1), satu repo + satu proyek per instans:
1. **Temukan**: task repo yang approval spec + kontraknya efektif (`approvalEfektif`) dinaikkan ke `build` satu
   langkah demi satu (Cairn menegakkan gerbang) lalu didaftarkan di tabel `alur`.
2. **Tanpa slot**: `ci` → `nilaiCI` (hijau → `review`, gagal → putaran baru); `pemilik` → CI + catatan review
   untuk head X, task ke `review` (syarat antrean Cairn), `langkahPascaReview` (kartu sensitif idempoten →
   enqueue sesudah approval); `antre` → `langkahAntrean` dengan **`gerbangM3c` saja** (W4).
3. **Penjadwal**: `putuskan` atas alur `pekerja`/`review` dan permintaan `baru` (perencana) dengan `berjalan[]`,
   slot dari `rekonstruksiSlot` (bawaan lokal: sesi siklus ini; produksi `SumberUnitSystemd`), jeda, harian,
   sumber daya (galat = tunda). Tiap `mulai`: alokasi slot → `catatMulai()` (gagal/habis = berhenti memulai)
   → sesi latar (`langkahPekerja`/`langkahReview`/`langkahPerencanaan`) → peristiwa → `transisiAlur` (CAS);
   `berhenti` → alarm. `tunggu()` menunggu sesi latar; slot dilepas di `finally` (juga saat galat).
`ruangLokal(akar, git)` = spool lokal untuk tes/pengembangan (produksi: spool sesi systemd + helper pra, Z15).

Uji ujung ke ujung (`test/daemon-siklus.test.ts`): Cairn asli in-process, git nyata (repo bare "GitHub", mirror,
karantina), biner palsu (perencana/reviewer `claude-palsu.mjs`, pekerja `pekerja-palsu.mjs`), GitHub palsu yang
push/merge sungguhan: permintaan → rencana → spec/kontrak disetujui → pekerja → PR → CI → reviewer AMAN → kartu
sensitif disetujui → enqueue → gerbang butir 1–8 → merge di `main`. Juga: putaran perbaikan dengan temuan reviewer,
CI gagal, pemilik menolak (berhenti + alarm), puncak 4 sesi (K1), jeda, batas harian.

**Kontrak final #90 (pencabutan W4):**
- Alur hanya lewat `StatusDaemon.terapkanAlur(task, peristiwa)`; `null` = tak berlaku (dicatat, status tetap);
  `STATUS_KONFLIK`/`STATUS_MASUKAN_TIDAK_VALID` = langkah itu gagal-tertutup (dicatat, diulang siklus berikut).
  `ci_hijau`/`ci_gagal`/`putusan` WAJIB membawa head dari sumbernya (alur CI / SHA catatan reviewer) = head alur;
  bentuk peristiwa divalidasi (kunci persis); putaran ≥ 1 dengan head sama → `HEAD_SAMA`.
- `pekerja_gagal`/`review_gagal`/`galat_sementara` hanya galat infrastruktur (ulang ≤ `MAKS_COBA_ALUR` = 3);
  permanen (`r.sementara === false` dari review/pasca; `ARGUMEN_TIDAK_VALID`/`BRIEF_TIDAK_VALID` pekerja;
  spec/kontrak ditolak/tak ada) → `gagal_permanen`/`pasca_gagal` → `berhenti` + alarm, tak dilanjutkan otomatis.
- Spec/kontrak baru `waiting`: alur `pekerja`/`review` tak dijadwalkan (tanpa slot/jatah/coba/alarm);
  `menunggu_pemilik` (review/pasca, `kartu: null`, juga butir 1 `praGerbang`) tak mengubah fase; disetujui →
  `REVIEW_BASI` → `review_ulang` (fase review, coba 0).
- **Keputusan**: item yang SUDAH di antrean merge saat pemilik mengajukan spec/kontrak baru → gerbang butir 1
  `APPROVAL_MENUNGGU` → `halted` + alarm (bukan menunggu): perubahan spec sesudah enqueue = keputusan pemilik
  baru, task diajukan ulang sesudah spec diputuskan.
- Penjadwal: `masukMs` wajib di setiap entri (alur: `masukMs`; perencana: `dibuatMs` permintaan); slot `plan`
  dicek `rekonstruksiSlot` di tick yang sama sebelum `langkahPerencanaan`, dan `SPAWN_GAGAL:SLOT_AKTIF`/
  `:UNIT_TAK_TERBACA` tak dihitung ke batas sesi gagal perencana; `tolak()` perencanaan terikat epoch.
- `simpanMaksHarian` dipanggil konstruktor `SiklusDaemon` (start daemon); `cabangBase` selain `CABANG_BASE` di
  `langkahPekerja`/`bundleKarantina` → `ARGUMEN_TIDAK_VALID`.

**Review #90 r1:**
- (W1) Tabel slot penjadwal = unit dari `rekonstruksiSlot` + SEMUA sesi `this.jalan` proses ini (unit systemd
  baru ada selama giliran; persiapan/pascaproses tetap memegang slot; bentrok = anomali). `langkah()` tak pernah
  tumpang tindih (panggilan selagi berjalan → `langkah_tumpang`). Spawn `SPAWN_GAGAL:SLOT_AKTIF`/
  `:UNIT_TAK_TERBACA` tak menghabiskan coba pekerja/reviewer (dicatat `slot_sibuk`; jatah harian giliran itu
  tetap terpakai).
- (S1) Alur `antre` dicocokkan dengan item antrean Cairn terbaru task itu: `merged` → `selesai`, `halted` →
  `berhenti` `HALTED:CAIRN_HALTED` (crash sesudah transisi Cairn, halt pemilik lewat Cairn, rekonsiliasi start).
- (S2) Baca CI berhasil sesudah galat baca CI → peristiwa `pulih` (coba direset; hanya bila kode terakhir `CI:`).
- (S3) Putaran perbaikan dari gerbang: kode `GERBANG:<BUTIR>:<kode>` + penjelasan butir masuk brief pekerja.
- Satu lemparan di loop CI/pemilik/antre tak melewatkan task lain (try per task, dicatat).
- **Selama jeda**: penjadwal tak memulai sesi dan antrean tak me-merge, tetapi `temukan`/`pemilik` tetap
  menaikkan task ke `build`, mengajukan kartu sensitif, dan enqueue (merge tetap diblok gerbang jeda antrean).

**Sisa (bukan #90):** titik masuk daemon yang merangkai `SiklusDaemon` dengan urutan start (#98: lease →
`bukaStatusDaemon` → `alarmStatusBaru` → satu putaran `rekonsiliasiAntrean` sinkron → server & timer →
`rekonsiliasiStart` latar) = #98/M5b; rate limit (`rate_limit_event` / hasil kosong subtype `success` → jeda
antrean sampai `resetsAt` + alarm, bukan ulang agresif) = M5b (pemrosesan stream/hasil sesi ada di runner, tak
disentuh #90); `aturanRepo` dibaca dari `main` mirror (Z16).

## M5a2→M5b: titik masuk daemon (`src/daemon/masuk.ts`, `seneschal daemon --status-dir <dir>`)

| Bagian | Isi |
|---|---|
| `uraiKonfigDaemon` | `--status-dir` absolut (satu-satunya opsi) + env drop-in root: `SENESCHAL_REPO` (terdaftar), `SENESCHAL_PROJECT` (`PRJ-n`), `SENESCHAL_CAIRN_URL` (hanya `http://127.0.0.1:<port>`), `SENESCHAL_INTERVAL_DETIK` (5–3600, 30), `SENESCHAL_HENTI_DETIK` (1–590, 540). Salah → `KONFIG_DAEMON_TIDAK_VALID` (keluar 2) |
| `periksaEnvDaemon` | Env berisi rahasia/penagihan (`GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN`, `CAIRN_TOKEN`, SEMUA `ANTHROPIC_*`/`CLAUDE_CODE_*` per awalan) → `RAHASIA_DI_ENV` |
| `bacaKredensial` | `$CREDENTIALS_DIRECTORY/{github-token,cairn-agent-token,cairn-system-token}` (#101), direktori berawalan `/run/credentials/`: `O_NOFOLLOW`, berkas biasa ≤ 4 KiB, satu baris karakter token, pemilik root/uid daemon, `mode & 0o007 = 0`; isi tak pernah di pesan galat/journal |
| `envGhDaemon` | `GH_TOKEN` (credential) + `GH_CONFIG_DIR`/`XDG_CONFIG_HOME`/`XDG_CACHE_HOME` di bawah direktori status |
| `mulaiDaemon` | Urutan #98: kunci instans → `bukaStatusDaemon` → `alarmStatusBaru` → satu putaran `rekonsiliasiAntrean` (await) → server → timer satu-langkah-pada-satu-waktu (pertama segera, berikutnya `intervalMs` SESUDAH selesai; galat langkah dicatat) → `rekonsiliasiStart` di latar (tak tuntas → alarm `REKONSILIASI_START`). Galat/sinyal start → yang sudah diambil dilepas. Galat rekonsiliasi langkah 4 ditelan (latar mengulang). `langkah()` dibungkus (lemparan sinkron tertangkap); penjadwal timer melempar → `padaGalatFatal`. `henti()` idempoten → `{bersih}`: timer berhenti, latar di-abort (`tidur` batal), langkah + latar + server dalam SATU anggaran `batasHentiMs`; habis → status/kunci TIDAK dilepas. Jeda tak diubah (tanpa `jeda.json` = terjeda) |
| `jalankanDaemonCli` | Penangan global `unhandledRejection`/`uncaughtException` → satu baris `{kejadian:"daemon_galat_global", kode}` + keluar 70. env → konfigurasi → credential → penyiap perakitan (SEBELUM kunci/status) → `mulaiDaemon` (sinyal diteruskan: sinyal selama start = lepas, keluar 0) → tunggu sinyal/fatal → `henti()`: bersih 0, anggaran habis 1 (kunci TIDAK dilepas; bin `process.exit`, kernel melepas). `seneschal daemon` memakai `perakitanProduksi()`; `perakitanBelumAda` (`PERAKITAN_BELUM_ADA`) tinggal untuk pemanggil API tanpa perakitan |
| `perakitanProduksi` (M5b-5, `src/daemon/perakitan.ts`) | Bagian sinkron SEBELUM kunci/status: `uraiKonfigPerakitan` (env drop-in root: `SENESCHAL_AKUN_GITHUB` login token daemon K5 wajib, `SENESCHAL_CAIRN_MC2` 0/1 bawaan 0, `SENESCHAL_SESI_PER_HARI` 0–10000 bawaan 20, `SENESCHAL_WORKFLOW_CI` opsional, `SENESCHAL_AMBANG_MINGGUAN_MAKS` plafon kuota mingguan 1–100 bawaan 80, `SENESCHAL_PROBE_PER_HARI` anggaran probe 0–1000 bawaan 24; `SENESCHAL_LEPAS_BILA_AMBANG_DINAIKKAN` (`0`/`1`, bawaan 0; `1` = ambang dinaikkan di atas bacaan segar melepas jeda ambang seketika dan mengizinkan probe sebelum `resetsAt`); peluncuran probe berjarak minimal 20 menit (`JEDA_PROBE_MIN_MS`, konstanta, tanpa env; juga sesudah probe berhasil, di atas backoff); salah → `KONFIG_DAEMON_TIDAK_VALID`; `GerbangKuota` (`src/daemon/gerbang-kuota.ts`) membaca bacaan header 7 hari dari egress dan menahan sesi baru gagal-tertutup, lihat `deploy/README.md` "Ambang kuota mingguan runtime") + `periksaPerakitan` (spool `sesi/`, `karantina/`, `akar/<slot>` keempat slot, unit `seneschal-sesi-<slot>@.service` + `seneschal-kotak-<slot>@.service` di `/etc/systemd/system`; kurang → `PERAKITAN_TIDAK_LENGKAP` keluar 1, daftar jalur saja). `rakit`: `log/`, `netral/`, `mirror/` (0700) di bawah direktori status (ReadWritePaths unit daemon), mirror `https://github.com/<repo>.git`, `KlienGh` (token `gh` hanya di env PROSES ANAK `gh`; W1 #111: `git push`/fetch mirror ke `https://github.com` lewat `kredensialGitDaemon`: token di `<status>/git/kredensial` 0600, helper credential builtin-`sh` yang hanya memuat jalur, jadi token tak pernah di argv/env/log; git siklus tanpa credential), `KlienCairnHttp` (token `cairn-system-token`), peluncur systemd per slot (`peluncurProduksi`: p1/p2 = unit slot itu, rev/plan = sandbox terdaftar slot itu, spool perakitan diteruskan; `giliran()` dengan peluncur per slot tanpa slot tercatat → galat, S1 #111), jeda/harian/gerbang sumber daya/`SumberUnitSystemd`. Daemon tak pernah membaca `/etc/seneschal-sesi` (token OAuth sesi milik egress). Jembatan MCP (PR-2) dan server PWA + `henti_paksa` (PR-3): baris di bawah |
| `JembatanSlot` (M5b-5 PR-2, `src/daemon/jembatan.ts`) | Satu `ServerJembatan` per slot di `/run/seneschal/jembatan/<slot>/sock` (0660, J4), satu `RegistriKapabilitas` bersama, dinyalakan di langkah 5 (`mulaiServer`; gagal satu → semua dihentikan). Ledger tool = `klienLedgerCairn` dengan token **agent** (`cairn-agent-token`). Kapabilitas hanya untuk sesi **pekerja** p1/p2 (task `T-n` dari `siklus.berjalan()`, uid `seneschal-agent-<slot>` dari `/etc/passwd`): `bungkus(slot)` menerbitkannya DI DALAM giliran ke `<spool>/sesi/<id>/masuk/jembatan.<id>.kap` (helper pra menyalin ke `siap/` dan menulis `mcp.json` shim), dicabut sesudah giliran apa pun hasilnya (+ `setelahSesi`). Sesi/task tak dikenal atau penerbitan gagal → `spawn_gagal` `KAP_TIDAK_VALID` tanpa unit. rev/plan: peluncur sandbox utuh, tanpa kapabilitas (`mcp.json` kosong). Kapabilitas terikat unit **kotak** `seneschal-kotak-<slot>@<id>.service` (cgroup tempat `claude`/shim berjalan). Review #112: server slot hanya menerima kapabilitas slotnya (`ServerJembatan.slot`, kapabilitas p1 di socket p2 = `PEER_DITOLAK`); pemeriksa peer PER SLOT dan slot tanpa kapabilitas sah ditolak TANPA fork (rev/plan selalu); `cabut` di semua server; label log = slot kapabilitas; panggilan tool sukses dicatat `tool_ok` (kap, tool, task; tanpa isi); berkas `masuk/jembatan.<id>.kap` basi (crash) dihapus saat start (`kap_basi_dihapus`) |
| Server PWA (M5b-5 PR-3, `perakitanProduksi`) | Dipasang hanya bila `/run/seneschal/pwa` ada (tmpfiles A2 dipasang setelah grup PWA ada); bila ada, user `SENESCHAL_PWA_USER` (bawaan `hermes-pwa`) WAJIB di `/etc/passwd` (bukan root/daemon/slot, R6) → selainnya `PERAKITAN_TIDAK_LENGKAP`. `ServerPwa` di `<dir>/pwa.sock` (0660), `uidPwa`, `cgroupPwa` opsional (`SENESCHAL_PWA_CGROUP`), pemeriksa peer `PemeriksaPeerHelper`, penyedia `PenyediaPwaDaemon` (kendali/harian/unit yang sama dengan siklus, `PenghentiSesiSystemd`, tugas dari antrean Cairn + `sesiBerjalan`, `batalkan` = `SiklusDaemon.batalkanSesi`). Menyala sesudah jembatan di langkah 5; gagal → jembatan dihentikan. Tanpa direktori: journal `pwa_tak_dipasang` |
| `PemeriksaPeerHelper` (J1) | Pemeriksa peer produksi: spawn helper `/usr/local/lib/seneschal/seneschal-peer` per koneksi (FD socket mentah di `stdio[3]`, bukan objek `net.Socket`: Node menjeda stream yang dioper ke `stdio` sehingga jabat tangan tak pernah terbaca, W1 #112; `ServerJembatan` juga `resume()` sesudah pendengar data; timer sendiri menyelesaikan `null` walau cucu proses menahan stdout, S3 #112; tanpa argumen, env kosong, batas 1 dtk, keluaran ≤ 8 KiB, maks 8 bersamaan → kelebihan ditolak tanpa fork). Helper tak ada/gagal → `null` (koneksi ditolak). Helper C-nya sendiri dipasang MS1a |
| `ruangSpool` (Z18) | Jalur SESI (`<spool>/sesi/<id>/{siap/basis.bundle,kerja,keluar}`, = `pohonSesi`) untuk brief/`--add-dir`; jalur HOST yang dibaca daemon: `masuk` = `sesi/<id>/masuk` (dibuat daemon, satu-satunya isi `<id>` yang diterima helper pra), `keluar` = `akar/<slot>/<id>/keluar`, `headPasca` = `akar/<slot>/<id>/klon.head` (W2 #111: HEAD lepas clone rev/plan yang dicatat helper pasca root TANPA git; daemon membacanya sesudah giliran lewat `bacaHeadPasca`, tak pernah menjalankan git pada clone milik slot; cek HEAD sebelum giliran dilewati HANYA bila `cloneSesi`, clone dibuat dan diverifikasi helper pra). `cloneSesi: true` → runner memeriksa bentuk jalur `clone` saja (`Pembatas.cloneSesi`); wrapper kotak membangun `--add-dir`/`--mcp-config` sendiri |

## Rate limit langganan (riset ToS M5b, M5a2-23)

`bacaStream` mengisi `batasLaju` dari `rate_limit_event` (`status`, `resetsAt`, `rateLimitType`; akar event atau
`rate_limit_info`; tak tepercaya, hanya untuk menunda). HANYA `status === "rejected"` = limit kena (status lain/tak
dikenal tak menutupi kode lain; review #108 S1). Aturan (review #108 W1/S3, `kodeDariStream`, SAMA untuk runner dan
pemulihan `jejakDariStream`): limit ditolak → `BATAS_LAJU` KECUALI result benar-benar bersih (satu result `success`,
bukan `is_error`, berisi; giliran ber-skema wajib keluaran terstruktur). Keluar non-nol + limit → `BATAS_LAJU`,
kecuali penulis tersisa (`PENULIS_TERSISA`/`KELUAR_NON_NOL` didahulukan: event bisa dipalsukan penulis lain).
`OpsiGiliran.padaBatasLaju` dipanggil sekali. `KODE_TANPA_COBA` (= slot sibuk + `BATAS_LAJU`) tak menghabiskan coba
pekerja/reviewer maupun batas sesi perencana. `SiklusDaemon` menunda penjadwal sampai `resetsAt` (tanpa info 30
menit) dengan jeda minimal berlipat per `BATAS_LAJU` beruntun (5 menit × 2^(n-1), plafon 6 jam; resetsAt lampau
tak memendekkan), plafon total 8 hari; SATU alarm `BATAS_LAJU` per episode (episode berakhir saat sebuah giliran
benar-benar selesai bukan limit, dari kejadian runner `giliran_selesai`); log `jeda_batas_laju` sekali per jeda;
kejadian sesi `giliran_batas_laju`. Antrean merge tetap jalan. Sisa: jeda hanya di memori, belum tampil di status
PWA (`pwa.ts`, perakitan produksi).

## S4 jeda/henti paksa + Z16 (M5a2-24)

- `OpsiGiliran.bolehMulai` diperiksa runner TEPAT sebelum spawn (`false`/melempar → `DIJEDA`, tanpa proses);
  sinyal yang sudah abort → `DIBATALKAN` tanpa proses. `SiklusDaemon` memberi tiap sesi `AbortController`
  sendiri (`sinyal` giliran) dan `bolehMulai = kendali.bolehMulaiSesi()`: jeda pemilik di antara penjadwalan
  dan start memotong sesi yang belum menyalakan unit; sesi yang sudah berjalan dibiarkan (jeda = tanpa sesi
  baru).
- `SiklusDaemon.batalkanSesi(slot | "semua")`: henti paksa sesi proses ini (sebelum unit menyala = tak dimulai;
  sesudahnya = peluncur menghentikan unit). `DIJEDA`/`DIBATALKAN` masuk `KODE_TANPA_COBA` (bukan galat
  infrastruktur biasa). Disambungkan ke `henti_paksa` PWA oleh perakitan produksi (M5b-5 PR-3): adaptor MENJEDA
  dulu (juga per slot), baru `batalkanSesi`, lalu stop unit, karena sesudah `batalkanSesi` task yang sama
  langsung dijadwalkan ulang bila tidak terjeda (jatah harian terpakai lagi).
- **Jendela jeda (#109 S2):** `bolehMulai` diperiksa tepat sebelum peluncur dipanggil; jeda yang masuk di antara
  cek itu dan `systemctl start` (peluncur systemd: `rekonstruksiSlot` + tulis `masuk/`, ±≤ 100 ms) tetap
  membiarkan unit itu menyala. Sesuai semantik jeda (tanpa sesi BARU sesudah jeda tercatat; sesi berjalan
  dibiarkan); untuk memotongnya pakai henti paksa (sinyal/`batalkanSesi`, yang juga didengar peluncur sebelum
  `start`).
- Z16: aturan repo brief pekerja/reviewer/perencana dibaca dari `main` mirror (`AGENTS.md`, lalu
  `README.md`; blob ≤ 32 KiB); konfigurasi `aturanRepo` hanya penimpa tes/pengembangan.
- Sisa: jatah harian tetap terpakai untuk giliran yang tak dimulai (spawn ditolak, `DIJEDA`, `DIBATALKAN`,
  return awal `sesiPekerja`): `PenghitungHarian` (berkas M5a3-4/M2a1) tak punya API pengembalian jatah.

## Belum ada (milestone berikutnya)

- **MB lanjutan**: adaptor HTTP `KlienLedger` ke Cairn (token `agent` milik daemon); pemanggil
  `perluResolve` + `resolve_pending` di daemon (M5a2).
- **Perilaku `claude` asli** terhadap `--setting-sources user` (apakah `CLAUDE.md`/hook/`.mcp.json` di
  `--add-dir` benar-benar tidak dimuat) **belum terbukti**: tes M1b hanya membuktikan argumen dan cwd lewat
  biner palsu (clone bertanam `CLAUDE.md`, hook, `.mcp.json`). Pembuktian dengan `claude` asli = matriks MS2
  (§4.3); bila gagal, M5b tidak berjalan sampai ada pertahanan pengganti.
- Penyatuan util git `brief.ts` (M1b) dengan util git M1c (`src/git/`).
- **Peluncur systemd (M5a2)**: sandbox MS1a ada di [`deploy/`](../../deploy/README.md) (unit per slot, wrapper,
  helper root, spool berkuota). Peluncur yang memakainya belum ada: daemon menulis `masuk/parameter.json` dan
  `prompt.txt` (helper pra menyalinnya ke `siap/`; `siap/mcp.json` dibuat pra dari templat `isiMcpSesi`, bukan
  ditulis daemon), lalu `mulaiUnitSesi`, dan membaca stream dari `/var/log/seneschal/sesi/<id>.stream.jsonl`
  mulai offset sebelum start (berkas dibuat systemd, bukan daemon). `PeluncurLokal` (tanpa token OAuth) tetap
  untuk uji lokal. Alat per jenis sesi di produksi ditetapkan `deploy/lib/sesi-lib.mjs` (milik root).
- **Pemeriksa peer produksi (J1)**: spesifikasi di `deploy/README.md`; `ServerJembatan` tetap default-deny.
- Integrasi Cairn (task/approval), alur ujung ke ujung (M5a2), pemulihan crash otomatis (M5a3). Sisa catatan review:
  [`docs/fase-3-orkestrator.md` §10.3](../../docs/fase-3-orkestrator.md).

## Uji

`pnpm --filter @seneschal/orchestrator test`. Tes memakai biner `claude` palsu
(`test/claude-palsu.mjs`; skenario = baris pertama prompt), tanpa jaringan dan tanpa memanggil `claude` asli.
Tes git (`test/git/`) memakai repo lokal sementara dan git asli; fixture dihapus setelah tiap tes.
Tes GitHub (`test/github/`) memakai `gh` palsu (`gh-palsu.mjs`, mencatat argv; menolak `merge`/`--admin`) dan remote bare lokal.

## M4: perencana (`src/perencana/`)

| Bagian | Isi |
|---|---|
| `SKEMA_RENCANA`, `validasiRencana(x, repo)` | skema `--json-schema` milik daemon + validasi gagal-tertutup: bentuk ketat, glob M3a, batas Cairn, penanda sensitif tak boleh kurang (§10.3 H1) |
| `bangunBriefPerencana` | templat daemon; permintaan pemilik/digest/aturan repo = data berpagar (H2) |
| `jalankanPerencanaan` | giliran sesi baru di sandbox slot `plan` (wajib), `ALAT_PERENCANA`, HEAD clone = basis sebelum/sesudah; hasil = rencana tervalidasi + bukti (H2) |
| `terapkanRencana` | task induk/anak + kartu spec/kontrak `system` di Cairn, idempoten + epoch; data rencana hanya ditampilkan ber-escape (H3). Penjadwal BELUM disambung (M5a2) |
