# Sandbox sesi Seneschal (MS1a)

Berkas di direktori ini adalah sandbox sesi LLM Seneschal ([`docs/fase-3-orkestrator.md`](../docs/fase-3-orkestrator.md)
§4.2, §4.4, §4.5). Isinya **sensitif K6**: setiap perubahan butuh persetujuan pemilik. PR MS1a hanya
menambahkan berkas ke repo; **pemasangan di host = MS2 lewat Hermes** (root), bersama jaringan MS1b.
Unit sesi tidak boleh dijalankan untuk sesi nyata sebelum MS1b terpasang (lihat `TODO(MS1b)`).

## Isi

| Berkas repo | Dipasang di host | Isi |
|---|---|---|
| `systemd/seneschal-sesi-{p1,p2,rev,plan}@.service` | `/etc/systemd/system/` | Unit LUAR per slot (nama yang diizinkan polkit): root, tanpa namespace; pra → `systemctl start --wait` kotak → pasca |
| `systemd/seneschal-sesi-.service.d/10-luar.conf` | `/etc/systemd/system/seneschal-sesi-.service.d/` | Drop-in bersama unit luar (MS1b-5) |
| `systemd/seneschal-kotak-{p1,p2,rev,plan}@.service` | `/etc/systemd/system/` | Unit KOTAK (sandbox) per slot; hanya `User=`/`Group=` yang berbeda |
| `systemd/seneschal-kotak-.service.d/10-sandbox.conf` | `/etc/systemd/system/seneschal-kotak-.service.d/` | Drop-in sandbox bersama unit kotak (drop-in awalan: berlaku untuk semua `seneschal-kotak-*`) |
| `systemd/seneschal.slice` | `/etc/systemd/system/` | Batas bersama semua sesi |
| `polkit/10-seneschal.rules` | `/etc/polkit-1/rules.d/` | R1: `seneschal` hanya start/stop unit sesi |
| `tmpfiles.d/seneschal.conf` | `/etc/tmpfiles.d/` | `/run/seneschal/jembatan/<slot>` (J4), `/var/log/seneschal/sesi`, `/var/lib/seneschal` (status daemon, M5b), `/var/cache/seneschal/deps` (cache deps offline, root) |
| `systemd/seneschal.service` (M5b) | `/etc/systemd/system/` | Daemon orkestrator (user `seneschal`); belum di-enable sampai prasyarat M5b terpenuhi |
| `tmpfiles.d/seneschal-pwa.conf` (M5b) | `/etc/tmpfiles.d/` | `/run/seneschal/pwa` (A2); dipasang hanya setelah grup `hermes-pwa` ada |
| `systemd/seneschal-gagal@.service` (M5b) | `/etc/systemd/system/` | Alarm `OnFailure=` unit daemon: satu baris `SENESCHAL_ALARM` di journal (kanal push = M6) |
| `m5b/pasang.sh` (M5b) | — (dijalankan root dari checkout) | Tahap m1–m6 + `mundur` bagian "Pemasangan M5b" |
| `matriks/matriks-daemon.sh` (M5b) | `/usr/local/lib/seneschal/` | Matriks dari DALAM `seneschal.service` (tahap m4, credential dummy) |
| `claude/settings.json`, `claude/CLAUDE.md` | `/usr/local/share/seneschal/claude/` | Berkas pengendali Claude milik root, di-bind read-only ke `CLAUDE_CONFIG_DIR` |
| `periksa-unit.sh` | — | `systemd-analyze verify` tanpa root pada root staging sementara |
| `lib/sesi-lib.mjs` | `/usr/local/lib/seneschal/` | Validator bersama wrapper/helper (slot, UUID, parameter, token, mountinfo) |
| `lib/sesi-wrapper.mjs` | `/usr/local/lib/seneschal/` | `ExecStart` (di bawah `tini`): validasi → bersihkan config → exec `claude` |
| `lib/sesi-helper.mjs` | `/usr/local/lib/seneschal/` | T4: `ExecStartPre`/`ExecStopPost` unit luar (root, namespace host) untuk kepemilikan, project XFS, log, penghapusan |
| `lib/seneschal-peer.c` (M5b, J1) | `/usr/local/lib/seneschal/seneschal-peer` (root 0755, dikompilasi `gcc` tahap m3) | Pemeriksa peer produksi: `SO_PEERCRED` + `SO_PEERPIDFD` + `/proc/<pid>/cgroup` (bagian "Pemeriksa peer produksi") |
| `lib/seneschal-mcp-shim.cjs` (M5b, S7) | `/usr/local/lib/seneschal/bin/seneschal-mcp-shim` (root 0755, tanpa ekstensi) | Shim MCP jembatan mandiri: satu berkas CommonJS, hanya `node:`; terjemahan JS `src/jembatan/{shim,baris}.ts`, suite `test/shim.test.ts` dijalankan terhadap keduanya |
| `lib/resolv-bangun.conf` (review #128) | `/usr/local/lib/seneschal/` (root 0644, tahap 3) | Resolver statis unit build deps (`nameserver 127.0.0.53`, tanpa `search` host), di-bind ke `/run/systemd/resolve/stub-resolv.conf` |
| `lib/egress.mjs`, `systemd/seneschal-egress.service` | `/usr/local/lib/seneschal/`, `/etc/systemd/system/` | MS1b: proxy egress penyisip token API (satu-satunya pemegang token OAuth) |
| `matriks/uji-claude-tiruan.mjs` (PR MS1b-1b) | — (dijalankan di MS2) | Uji biner `claude` asli: mode tunnel + §4.3, tanpa jaringan/token nyata |
| `systemd/var-spool-seneschal.mount` | `/etc/systemd/system/` | Image loop XFS `prjquota` di `/var/spool/seneschal` |
| `spool/siapkan-spool.sh` | — (dijalankan root) | Buat image, mount, direktori, kuota project per slot (idempoten) |
| `matriks/matriks-host.sh` | — (dijalankan root) | Matriks §4.2 sisi host: polkit, socket per slot, dua giliran di unit nyata, akhir sesi |
| `matriks/matriks-sesi.sh` | `/usr/local/lib/seneschal/` | Matriks §4.2 dari dalam unit (dipanggil lewat drop-in instance sementara) |
| `matriks/matriks-claude-palsu.sh` | `/usr/local/lib/seneschal/` (0755) | `claude` palsu yang di-bind ke path biner ter-pin untuk menguji jalur wrapper asli |

## Tata letak di dalam unit

```
/                         ProtectSystem=strict (read-only)
├── home/                 ProtectHome=tmpfs (kosong, read-only)
│   └── sesi/             HOME: tmpfs 512M baru tiap giliran (mode 1777, satu-satunya uid di dalam)
├── tmp/                  tmpfs 1G baru tiap giliran (bukan PrivateTmp: itu memakai disk host, N6)
├── dev/                  PrivateDevices (tanpa /dev/vsock); /dev/shm = tmpfs 64M sendiri (T2)
├── run/                  tmpfs kosong read-only
│   ├── credentials/<unit>/claude-oauth   LoadCredential (ramfs milik systemd, hanya unit ini)
│   └── seneschal/jembatan/<slot>/sock    socket jembatan slot ini (bind read-only direktori)
├── var/                  tmpfs kosong read-only (allowlist: hanya yang di bawah ini)
│   ├── tmp/              tmpfs kosong read-only
│   └── spool/seneschal/sesi/<id>/
│       ├── (masuk/ milik daemon TIDAK terlihat: semua masukan lewat salinan root di siap/, S-1 MS1b-8)
│       ├── siap/         read-only, milik root: salinan parameter, prompt, kapabilitas, penanda akhir,
│       │                 mcp.json dari templat (L6)
│       ├── kerja/        read-write: clone kerja
│       ├── deps/         read-only, opsional (slot pekerja): node_modules jadi dari cache root
│       ├── keluar/       read-write: bundle hasil
│       └── config/       CLAUDE_CONFIG_DIR (read-write: transkrip sesi ini)
│           ├── settings.json, CLAUDE.md, agents/, commands/, skills/   bind read-only dari root
└── usr/local/share/seneschal/netral/   cwd: direktori kosong milik root (Q5)
Tak terjangkau: direktori konfigurasi/rahasia layanan host, /opt, /root, dan direktori tingkat atas
  lain yang bukan bagian pohon sesi (daftar lengkap: 10-sandbox.conf)
```

`/proc` hanya berisi proses sesi itu (`PrivatePIDs=yes` + `ProtectProc=invisible`), PID 1 = `tini`.
`/sys/fs/cgroup` = namespace cgroup unit sendiri, read-only (`ProtectControlGroups=strict`): tanpa itu
`cgroup.procs` layanan host dan unit sesi lain terbaca (PID host, nama unit). Jaringan: hanya `lo`
sendiri (`PrivateNetwork=yes`) sampai MS1b.

`/var` diperlakukan sebagai allowlist (`TemporaryFileSystem=/var:ro` + bind pohon sesi), bukan daftar
tolak: `/var/lib`, `/var/log`, `/var/backups`, `/var/cache`, `/var/crash`, `/var/mail`, `/var/www`,
`/var/snap`, dan spool lain otomatis tertutup, termasuk direktori yang dibuat di masa depan. Di luar
`/var`, `InaccessiblePaths` adalah daftar tolak (awalan `-`, tidak gagal bila jalur tidak ada); `/etc`
umum (passwd, ssl, resolv) tetap terbaca karena dibutuhkan pustaka. Direktori rahasia baru di `/` atau
`/etc` harus ditambahkan ke daftar itu (K6).

## Keputusan dan alasannya

**Satu unit per giliran.** `%i` = id sesi (UUID, sama untuk semua giliran sesi itu). Tiap giliran =
`systemctl start` → wrapper exec `claude -p` → keluar → unit berhenti. HOME, `/tmp`, `/dev/shm`
adalah tmpfs baru setiap start, jadi `~/.bashrc`, `~/.gitconfig`, `~/.npmrc` tidak bertahan ke
giliran berikutnya (N1). Yang bertahan antar-giliran hanya pohon spool sesi itu.

**Stream ke berkas.** `StandardOutput=append:/var/log/seneschal/sesi/%i.stream.jsonl` (stderr
`%i.stderr.log`). Path deterministik dari `%i`, bukan drop-in runtime (polkit hanya start/stop).
Berbeda dari M1a, berkas **tidak dibuat daemon**: berkas `append:` dibuka systemd sebagai root sebelum
sandbox diterapkan, dan `open` itu mengikuti symlink, jadi bila direktorinya bisa ditulis `seneschal`,
daemon yang disusupi bisa membuat root menulis isi sesi ke berkas mana pun. Karena itu direktorinya `root:seneschal 0750`:
hanya root yang membuat berkas, daemon membacanya lewat grup (helper pra mengubah berkas ke
`root:seneschal 0640`). Satu berkas per sesi; giliran ditambahkan di ujung, jadi daemon mencatat
ukuran berkas sebelum `start` (0 bila belum ada) dan membaca dari offset itu (§6.2). Ukuran mengecil = fail-closed
(sesi bisa `ftruncate` fd stdout-nya sendiri). Semua proses unit mati bersama saat unit berhenti
(`KillMode=control-group`), jadi tak ada penulis stream yang tersisa ke giliran berikutnya (P2).

**Henti sesi (P2, P5).** `systemctl stop` unit: cgroup membunuh semua proses termasuk yang `setsid`/
double-fork, tanpa pid yang bisa dipakai ulang. Stop unit luar menghentikan kotak lebih dulu (`BindsTo=` +
`After=` di kotak, `TimeoutStopSec=60`), lalu helper pasca unit luar (`TimeoutStopSec=180` mencakup
penghapusan pohon), lalu SIGKILL. Kotak `RuntimeMaxSec=3600` (luar 3720)
selaras `batasWaktuSesi` (M5a1).

**`PrivateUsers=identity`.** Pemetaan identitas (uid/gid 0–65535 ke dirinya sendiri), jadi pemilik
berkas tidak berubah, tetapi proses sesi tidak berada di init user namespace. Kernel hanya mengizinkan
perubahan project id XFS dari init userns; tanpa ini pemilik berkas bisa memindahkan berkasnya ke
project lain dan lolos kuota spool (N6); matriks MS2 membuktikan `chproj` dari dalam sesi gagal. Tidak
memberi kapabilitas apa pun (`CapabilityBoundingSet=` kosong; `RestrictNamespaces=yes` mencegah sesi
membuat userns sendiri).

**`MemoryDenyWriteExecute=no`.** MDWE systemd menolak `mprotect(PROT_EXEC)` dan `mmap(W|X)`. JIT V8
menulis kode ke halaman RW lalu mengubahnya ke RX, jadi Node/Claude Code (dan JIT JavaScriptCore pada
build native) mati. `--jitless` mematikan WebAssembly dan sangat lambat. Diganti batas lain: seccomp
`@system-service`, `NoNewPrivileges`, tanpa kapabilitas.

**`RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK`.** `AF_UNIX` (jembatan, proxy egress
MS1b), `AF_INET`/`AF_INET6` (alat yang membuka socket loopback
di namespace sesi, mis. test runner; tanpa penerus, keputusan S9), `AF_NETLINK` untuk `getifaddrs` (libuv `os.networkInterfaces`, glibc `AI_ADDRCONFIG`);
di bawah `PrivateNetwork` (MS1b) netlink hanya melihat namespace sesi. MS2 mencoba tanpa `AF_NETLINK`;
bila Claude Code tetap jalan, hapus. `AF_VSOCK` sengaja tidak ada: pada sebagian host perangkat
`/dev/vsock` bisa world-writable, dan vsock tidak terikat namespace jaringan, jadi penutupnya dua lapis: `PrivateDevices=yes` (perangkat tak
ada di `/dev` sesi) dan `socket(AF_VSOCK)` ditolak `EAFNOSUPPORT`.

**`PrivateDevices=yes` dan `/dev/shm` (T2).** `PrivateDevices` membuat `/dev` minimal, tetapi membind
`/dev/shm` host ke dalamnya; `TemporaryFileSystem=/dev/shm` menimpanya. `PrivateIPC=yes` memberi
namespace IPC sendiri (SysV + mqueue). Dicek ulang di matriks MS2.

**Seccomp.** `SystemCallFilter=@system-service`, `SystemCallErrorNumber=EPERM` (syscall di luar daftar
gagal `EPERM` sehingga program bisa memakai jalur cadangan, bukan dibunuh SIGSYS),
`SystemCallArchitectures=native`. `~@privileged`
dan `~@resources` tidak ditambahkan karena tanpa kapabilitas keduanya hampir tak berefek dan berisiko
mematahkan alat build; `ProcSubset=pid` tidak dipakai karena `os.cpus()`/`os.totalmem()` membaca
`/proc` non-pid.

**`/run` kosong.** Tanpa `/run/dbus`, `systemctl`/`systemd-run` dari dalam sesi tidak punya bus sama
sekali (lapis di depan polkit). Juga tanpa `/run/systemd/resolve`: sesi tidak melakukan DNS; API lewat
socket proxy egress. Sesi tidak memuat kredensial apa pun (`/run/credentials` kosong, dicek matriks).

**Kredensial OAuth (K1, L6): hanya di proxy egress.** Berkas root 0600 `/etc/seneschal-sesi/claude-oauth`
(direktori root 0700, tak terbaca daemon maupun sesi) dimuat **hanya** oleh `seneschal-egress.service`
(`LoadCredential`, user `seneschal-egress`). Unit sesi tidak punya `LoadCredential`; lihat bagian
"Jaringan dan token (MS1b)". Cadangan K1 (satu login per slot) = proxy memuat satu kredensial per slot.

**Socket jembatan per slot (J4).** `/run/seneschal/jembatan/<slot>/` milik `seneschal:seneschal-agent-<slot>`,
mode 2750 (setgid). Daemon membuka satu `ServerJembatan` per slot dengan socket `sock` di direktori itu
(registri kapabilitas bersama); socket mewarisi grup slot dan di-`chmod 0660`, sehingga hanya
`seneschal-agent-<slot>` (grup pribadinya) yang bisa `connect`, bukan seluruh grup `seneschal-agent`.
Unit membind **direktori** (bukan berkas socket), jadi socket yang dibuat ulang saat daemon restart tetap
terlihat sesi yang sedang berjalan.

**`seneschal.slice`.** `CPUQuota=200%` menyisakan sedikitnya satu CPU penuh untuk produksi (mengandaikan host
≥ 3 CPU); `MemoryMax=8G` (`MemoryHigh=7G`, tanpa swap) menyisakan sisa RAM untuk produksi. Per sesi: `MemoryMax=4G`,
`CPUQuota=100%`, `TasksMax=512`; empat sesi bersamaan tetap dibatasi slice. tmpfs HOME/`/tmp`/`/dev/shm`
terhitung di `MemoryMax` sesi. `CPUWeight`/`IOWeight=20` (bawaan 100). `ManagedOOMMemoryPressure=kill`
hanya berlaku bila **systemd-oomd** terpasang dan aktif; paket itu opsional dan tidak dipasang.
Tanpa oomd, OOM memcg slice tetap memilih korban di dalam slice, bukan layanan produksi. Keputusan pemilik
7 Des 2026: `systemd-oomd` **tidak** dipasang (`MemoryMax` cukup).

**polkit (R1).** Aturan `10-seneschal.rules` (sebelum aturan distro `50-*`): untuk `subject.user ==
"seneschal"`, `YES` hanya bila `action.id == org.freedesktop.systemd1.manage-units`, `unit` string yang
cocok `^seneschal-sesi-(p1|p2|rev|plan)@[A-Za-z0-9-]+\.service$`, dan `verb` ∈ {`start`, `stop`}; selain
itu `NO` (bukan jatuh ke `auth_admin`). User lain tidak ditangani. Unit yang `failed` dibuang otomatis
(`CollectMode=inactive-or-failed`), jadi `reset-failed` tidak perlu diizinkan. Celah yang perlu
dibuktikan: `systemd-run --unit=seneschal-sesi-p1@x.service -p User=root` memakai aksi yang sama dengan
verb `start`. Instance templat punya berkas fragmen, jadi systemd **diharapkan** menolak unit transien
bernama sama ("already loaded or has a fragment file") walau polkit mengizinkan; ini wajib lulus di
matriks MS2 (L4) sebelum sesi nyata. Dari dalam sesi sendiri tidak ada bus sama sekali (`/run` kosong).

## Wrapper (`lib/sesi-wrapper.mjs`)

**Bahasa: Node tanpa dependensi.** Node sudah ada di host (daemon dan Claude Code memerlukannya) dan
validator yang sama bisa dites vitest. Shell POSIX ditolak karena tidak bisa mengurai JSON tanpa `jq`
dan penanganan newline/NUL di `read` tidak bisa diandalkan. Wrapper hanya mengimpor `node:*` dan
`sesi-lib.mjs` di direktori yang sama (milik root).

**PID 1 (L1): `tini`** (`apt install tini`, Ubuntu universe), bukan wrapper. Node tidak bisa
`waitpid(-1)` untuk yatim yang diwariskan ke PID 1, dan PID 1 di namespace PID mengabaikan sinyal tanpa
handler. `tini -g` me-reap zombie dan meneruskan SIGTERM ke grup proses anak; `KillMode=control-group`
tetap mengirim SIGTERM ke semua proses unit, lalu SIGKILL setelah `TimeoutStopSec` unit itu:
kotak `TimeoutStopSec=60` (tempat `tini` berjalan); unit luar `TimeoutStopSec=180` (mencakup stop kotak + pasca).

**Urutan** (sebagai `seneschal-agent-<slot>`, di dalam sandbox; argumen hanya `%j %i` dari unit):

1. Validasi slot ∈ {`p1`,`p2`,`rev`,`plan`} dan `%i` = UUID huruf kecil; uid 0 ditolak.
2. `siap/akhir` (salinan root oleh pra dari `masuk/akhir`; berkas biasa milik root, `nlink 1`) ada → keluar 0
   tanpa menjalankan apa pun (helper pasca menghapus pohon).
3. `siap/parameter.json` (salinan root oleh pra dari `masuk/parameter.json`; ≤ 64 KiB, `O_NOFOLLOW|O_NONBLOCK`,
   berkas biasa milik root, `nlink 1`; `masuk/` tak di-bind ke sesi):
   `{"versi":1,"jenis":…,"model":…,"effort":…,"giliran":n,"sesi":"<uuid>","skema":{…}?}`. Kunci tak
   dikenal ditolak; `jenis` harus milik slot (`p1`/`p2` pekerja, `rev` reviewer, `plan` perencana);
   `model` cocok allowlist (`opus|sonnet|haiku|fable` atau `claude-<keluarga>-<versi>`); `effort` ∈
   {low, medium, high, xhigh, max}; `giliran` 1–10000 (1 → `--session-id`, >1 → `--resume`); `sesi` = `%i`;
   `skema` (objek polos ≤ 32 KiB, bukan untuk pekerja) → `--json-schema`. Tidak ada jalur argumen bebas.
4. **L6: prompt dan config MCP hanya dari `siap/`** (milik root, dibuat helper pra), tidak pernah dari
   `masuk/` milik daemon. `sh <"$p"` membuka prompt dengan mengikuti symlink, dan claude menjalankan
   perintah yang tertulis di config MCP; bila keduanya dari `masuk/`, daemon yang disusupi bisa menukar
   `prompt.txt` menjadi symlink ke `$CREDENTIALS_DIRECTORY/claude-oauth` (token masuk ke stdin dan bisa
   dipantulkan ke stream) atau memasang perintah MCP yang membaca env/kredensial. `siap/prompt.txt`
   (≤ 1 MiB) dan `siap/mcp.json` harus berkas biasa milik root dengan `nlink == 1`, dan `mcp.json`
   harus **persis** salah satu keluaran templat `isiMcpSesi` (shim jembatan milik root atau kosong).
5. `siap` dan kelima berkas pengendali config harus **mount read-only**, `kerja`/`keluar`/`config` mount
   tulis, dan `masuk` **tidak** terpasang (`MASUK_TERPASANG`) menurut `/proc/self/mountinfo`; kalau tidak,
   berhenti sebelum menyentuh config. `parameter.json` dan penanda `akhir` dibaca dari `siap/` (berkas biasa
   milik root, `nlink == 1`), bukan dari `masuk/`.
6. Bersihkan `CLAUDE_CONFIG_DIR`: yang tersisa hanya kelima bind root dan direktori `projects`
   (transkrip untuk `--resume`), `todos`, `statsig`, `file-history`. `shell-snapshots` dan `session-env`
   **sengaja tidak** diizinkan: kemungkinan di-source ulang pada `--resume`, sehingga sesi bisa menanam
   persistensi ala `~/.bashrc` antar giliran. Bila MS2 membuktikan resume tetap jalan tanpa keduanya
   (atau bahwa isinya tidak dieksekusi), biarkan; bila resume rusak, putuskan ulang dengan bukti.
   Lainnya dihapus tanpa mengikuti symlink, termasuk `.claude.json` (memuat `mcpServers`/alat per
   proyek), `rules/`, `plugins/`, `settings.local.json`, `.credentials.json`. Penghapusan berjalan
   sebagai uid sesi, jadi tak ada eskalasi bila isinya jahat.
7. Tidak ada token (L6). Wrapper tidak membaca kredensial apa pun.
8. `execve("/bin/sh", ["sh","-c",'b=$1; p=$2; shift 2; exec "$b" "$@" <"$p"', "sh", <claude>,
   <prompt>, …argv])`: skrip tetap, semua nilai sebagai parameter posisi, sehingga prompt masuk lewat
   **stdin** (bukan argv) tanpa Node perlu `dup2`. Rantai proses: `tini` → `claude` (sh meng-exec).
   argv = `bangunArgumen` M1b (dites sama persis); alat per jenis tetap di `sesi-lib.mjs` (milik root,
   daemon tidak bisa menambah alat). Env = allowlist: `PATH`, `HOME=/home/sesi`, `TMPDIR`, `LANG`,
   `CLAUDE_CONFIG_DIR`, mode tunnel (`ANTHROPIC_UNIX_SOCKET=/run/seneschal/egress/<slot>/api.sock`,
   `ANTHROPIC_BASE_URL=http://localhost`, `CLAUDE_CODE_OAUTH_TOKEN=ssh-placeholder`), `DISABLE_AUTOUPDATER=1`,
   `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`, identitas git tetap `GIT_{AUTHOR,COMMITTER}_{NAME,EMAIL}` =
   `Seneschal Pekerja` / `seneschal@localhost` (`IDENTITAS_GIT`; env mengalahkan config repo, jadi isi
   `.git/config` tak bisa menggantinya; pilot: commit pertama gagal "Author identity unknown"). Ini **bawaan,
   bukan jaminan**: pekerja ber-`Bash` masih bisa `--author`/`export GIT_AUTHOR_*` (gerbang belum memeriksa
   identitas commit — backlog `IDENTITAS_COMMIT` di `terimaBundle`, review #126). Jalur lokal
   (`PeluncurLokal`) tak memakai wrapper: commit memakai identitas host. Biner: `/usr/local/lib/seneschal/claude/bin/claude`
   (ter-pin, milik root, dipasang MS2). `process.execve` (Node ≥ 22.15) wajib; tanpa itu gagal tertutup.

Galat → satu baris `{"wrapper":"KODE","errno":…}` ke stderr unit (`%i.stderr.log`), keluar 2. Tidak
pernah mencetak isi parameter, prompt, atau token.

Pekerja **tidak** memasang dependensi di sesi (tanpa registry, S9); lint/typecheck/tes offline: bagian
"Dependensi offline pekerja" di bawah.

## Jaringan dan token (MS1b, N4, L6)

**Masalah (L6).** Bila token OAuth ada di env sesi, kode apa pun di sesi bisa membacanya. Daemon yang
disusupi menulis seluruh prompt, jadi ia bisa menyuruh pekerja mencetak `$CLAUDE_CODE_OAUTH_TOKEN` lalu
membacanya dari stream atau `keluar/`. Proxy allowlist tidak menghalangi jalur ini, dan penolakan model
bukan batas keamanan.

**Keputusan: sesi tidak pernah memegang token.** Claude Code punya mode **tunnel** bawaan (dipakai
`claude ssh`): dengan `ANTHROPIC_UNIX_SOCKET=<socket>`, tanpa `ANTHROPIC_AUTH_TOKEN`/`ANTHROPIC_API_KEY`,
dan `CLAUDE_CODE_OAUTH_TOKEN=ssh-placeholder`, semua permintaan API dikirim lewat socket unix itu dan
ujung socket yang menyisipkan kredensial. Dengan `ANTHROPIC_BASE_URL=http://localhost` permintaan inferensi
plaintext di socket (tanpa itu klien mengirim TLS ke socket). Diverifikasi pada biner 2.1.325 dengan server
tiruan, tanpa token nyata dan tanpa jaringan (`matriks/uji-claude-tiruan.mjs`, dijalankan ulang di MS2
terhadap biner ter-pin): `POST /v1/messages?beta=true` datang dengan `Authorization: Bearer
ssh-placeholder` dan `anthropic-beta` sudah memuat `oauth-2025-04-20`; `GET /api/claude_code/policy_limits`
tanpa Authorization; hasil `success`.

**`seneschal-egress.service`** (`lib/egress.mjs`, Node tanpa dependensi, user `seneschal-egress`):

- Satu socket per slot `/run/seneschal/egress/<slot>/api.sock` (direktori 2750
  `seneschal-egress:seneschal-agent-<slot>`, socket 0660): hanya uid slot yang bisa `connect`; daemon
  `seneschal` dan slot lain tidak. Unit sesi mem-bind direktori slotnya saja.
- **Pembeda permintaan sah = izin socket.** Node tak punya `SO_PEERCRED`, jadi identitas = siapa yang bisa
  membuka socket (uid slot, di dalam sandbox). Semua yang berjalan di sesi boleh memakai API (itu memang
  fungsi sesi) tetapi tidak bisa **melihat** token.
- **Allowlist direkam dari biner ter-pin**, bukan ditebak: 2.1.325 dengan argv produksi (`bangunArgv`) untuk
  ketiga jenis sesi, giliran baru dan `--resume`, termasuk `--json-schema`/`--effort` (rekaman lewat uji
  biner asli, PR MS1b-1b). Jalur: persis `POST /v1/messages?beta=true` dan `GET
  /api/claude_code/policy_limits` (yang terakhir tanpa body); selain itu 403, hulu tak disentuh.
  `anthropic-beta`: setiap nilai harus ada di `BETA_IZIN` (11 nilai yang direkam); nilai lain (mis.
  `mcp-client-*`, `web-fetch-*`, `code-execution-*`, `files-api-*`) → 403. Header permintaan: hanya
  `HEADER_IZIN` (nama yang direkam: `accept`, `accept-encoding`, `anthropic-*`, `content-type`, `user-agent`,
  `x-app`, `x-claude-code-session-id`, `x-stainless-*`, `cache-control`, `pragma`) yang diteruskan, selebihnya
  dibuang; `Content-Encoding` selain `identity` → 403 (biner tidak pernah mengirimnya). **Ganti versi biner =
  tinjau ulang jalur, beta, dan header** (gagal-tertutup: yang baru ditolak/dibuang sampai PR K6 menambahkannya;
  `uji-claude-tiruan.mjs` menunjukkan bila ada yang kurang).
- **Server-tool API ditutup di proxy.** Pekerja punya Bash, jadi bisa memanggil socket langsung dengan body
  apa pun; tanpa validasi, `tools:[{type:"web_fetch_*"}]`, `mcp_servers:[{url:…}]`, `container`, atau gambar/
  dokumen `source:{type:"url"}` membuat **Anthropic** menghubungi pihak ketiga membawa data repo. Body
  `POST /v1/messages` di-buffer (≤ 32 MiB), di-parse (gagal parse → 403) dan ditolak (403) bila: ada kunci
  top-level di luar `KUNCI_BODY_IZIN` (rekaman + parameter sampling standar; jadi `mcp_servers`, `container`,
  `betas` ditolak), `tools[]` berisi alat dengan `type` selain kosong/`custom`, atau di mana pun dalam body ada
  blok bertipe `server_tool_use`/`mcp_*`/`container_*`/`web_search*`/`web_fetch*`/`*code_execution*`, atau
  `source` bertipe `url`/`file` atau berkunci `url`/`file_id`. UTF-8 tidak valid → 403 (dekoder ketat).
  **Yang diteruskan adalah objek yang sudah divalidasi, diserialisasi ulang** (`JSON.stringify`) dengan
  `Content-Length` milik proxy, bukan byte mentah: `JSON.parse` mengambil kunci ganda yang terakhir, sedangkan
  parser hulu bisa mengambil yang pertama (mis. `"tools":[{"type":"web_search_…"}],"tools":[]`), jadi byte
  mentah bisa menyelundupkan apa yang tidak divalidasi.
- **Batas memori (satu sesi tak boleh mematikan proxy untuk semua slot).** Proxy melayani keempat slot dalam
  satu proses (`MemoryMax=512M`); heap V8 dibatasi `--max-old-space-size=256` di `ExecStart` (bawaan Node
  dihitung dari RAM fisik host, bukan cgroup, sehingga GC terlambat dan OOM cgroup membunuh semua slot).
  - `bodyByte` **4 MiB**: body terbesar rekaman 2.1.325 ±50 KiB; konteks 200k token ≈ 1 MiB teks ditambah
    beberapa gambar hasil Read (di-resize klien). Body lebih besar → 413 `request_too_large` (`seneschal-egress:
    body melebihi batas 4 MiB …`); ukuran setelah serialisasi ulang juga diperiksa. Biner 2.1.325 menampilkan
    pesannya sendiri (`Request too large (max 32MB) … compact the conversation`, `is_error: true`; angka
    32MB berasal dari klien, batas sebenarnya 4 MiB).
    **Konsekuensi:** membaca PDF/gambar besar (base64 ≈ 1,33 × ukuran berkas) atau percakapan yang sangat
    panjang bisa membuat giliran gagal dengan 413; pekerja harus memecah/mengecilkan lampiran.
  - Sebelum `JSON.parse`, byte dipindai tanpa membangun objek: wadah (`{`/`[` di luar string) ≤ 100 000,
    nilai/kunci (`,`/`:` di luar string) ≤ 300 000, kedalaman ≤ 256 → 413. Rekaman: ±2 000 nilai per
    permintaan. Tanpa batas nilai, satu objek ±8 MiB dengan ±1 juta kunci lolos dan parse+validasi+
    serialisasi ulangnya memakan ±200–250 MB per permintaan.
  - Angka: hanya yang tak terhingga ditolak (`1e400` akan jadi `null` saat serialisasi ulang). Bilangan bulat
    besar dan kunci `constructor`/`prototype` **diizinkan**: bisa muncul di input `tool_use` buatan model,
    dan karena riwayat diputar ulang tiap giliran, menolaknya membuat sesi 403 permanen. Ekspansi angka
    (`9e15`, 4 B → 16 digit) dibatasi batas nilai dan pemeriksaan ukuran pasca-serialisasi (dites). Hanya
    `__proto__` yang ditolak di tingkat mana pun.
  - Izin body besar (≥ 1 MiB) diambil **setelah body diterima lengkap** (parse sinkron) dan ditahan sampai
    body terkirim ke hulu: ≤ 1 per slot, ≤ 4 (= jumlah slot) untuk seluruh proses; lebih → 429 dengan
    `retry-after: 1`. Upload yang menetes tidak memegang izin, jadi satu slot tidak bisa membuat body sah
    slot lain selalu 429 (dites lintas slot).
  - Byte tertahan per slot ≤ 2 × `bodyByte` (8 MiB) dan total ≤ 32 MiB, dihitung dari byte mentah lalu
    disesuaikan ke ukuran hasil serialisasi ulang bila lebih besar (`1e20` → 21 digit; izin body besar juga
    diambil bila hasilnya ≥ 1 MiB); dilepas saat body selesai dikirim ke
    hulu (`finish`), bukan saat respons (yang bisa berjalan bermenit-menit) selesai. Seluruh body harus
    diterima dalam 60 dtk (pewaktu per permintaan + `requestTimeout`/`headersTimeout` server), jadi
    slowloris di satu slot tidak memblok slot lain.
  - **Pipelining ditolak (W3):** permintaan kedua di socket yang masih punya permintaan berjalan memutus
    koneksi (claude tidak memakai pipelining; kedua permintaan batal). Alasannya: di Node 22 respons
    pipelined yang masih antre tidak memancarkan `close` saat socket mati, sehingga anggaran, izin besar,
    dan kapasitasnya tak pernah lepas dan slot 429 permanen sampai restart. Lapis kedua: pelepasan juga
    dipicu `close` socket, sekali per permintaan. Koneksi yang diputus dicatat `499` `aksi: "putus"`. Dites
    per lapis: tiga ronde 1 permintaan tertahan + 7 pipelined lalu putus → anggaran 0, kapasitas 8 utuh,
    sekali dengan lapis 1 dan sekali dengan lapis 1 dimatikan (opsi `ujiIzinkanPipelining`, hanya berlaku
    bila `NODE_ENV=test`; unit egress tanpa `Environment=`, dikunci tes) sehingga lapis 2 terbukti sendiri.
  - **Banjir koneksi (W1):** ≤ 64 koneksi per slot (`maxConnections`, lebih → ditutup seketika), header
    ≤ 16 KiB (lebih → 431; header biner ±1 KiB, `uji-claude-tiruan.mjs` memakai `buatServer` produksi) dan ≤ 10 dtk, `LimitNOFILE=4096`. Tanpa ini ±8000 koneksi
    dengan header 60 KB tanpa `\r\n\r\n` membuat heap habis dalam ±5 dtk dan semua slot mati.
  - Regresi RSS dites di proses anak dengan heap 256 MiB: 12 body jahat 2–4 MiB sekaligus ke 4 slot → puncak
    ±210 MiB (batas 320); 3000 koneksi × 15 KiB header setengah jadi ke p1 → 64 dipertahankan, puncak
    ±90 MiB (batas 200), p2 tetap dilayani.
  - Unit: `StartLimitIntervalSec=0` + `Restart=on-failure`, jadi crash berulang tidak membuat proxy gagal
    permanen.
- `content-type` ke hulu dipaku `application/json` untuk `POST`.
- Header: `Authorization`, `x-api-key`, `cookie`, hop-by-hop, `content-length`/`transfer-encoding`,
  `x-forwarded-*` dari sesi dibuang; `Host: api.anthropic.com`, `Authorization: Bearer <token>` diset proxy;
  `oauth-2025-04-20` dipastikan ada di `anthropic-beta`. Hulu tetap `https://api.anthropic.com`; sertifikat
  diverifikasi dengan bundel CA bawaan Node (bukan penyimpanan sistem). Header jawaban `set-cookie`,
  `authorization`, `proxy-authorization`, hop-by-hop, dan header apa pun yang nilainya memuat token dibuang.
- Batas: 8 permintaan bersamaan per slot (429; kapasitas dibebaskan sekali saat jawaban selesai, hulu galat,
  atau klien putus; klien yang putus membatalkan permintaan hulu dan dicatat 499, bukan 502), aliran hulu yang
  putus di tengah menghancurkan respons ke sesi (`pipeline`, klien tak menggantung), socket hulu boleh idle
  ≤ 300 dtk (aliran SSE mengirim `ping` berkala, jadi thinking panjang tidak memicu batas ini; `API_NYATA=1`
  hanya `max_tokens:1`, jadi pengamatannya di sesi nyata pertama M5b: tak ada 502 `hulu` di log egress),
  diam 10 menit.
  Galat ke sesi berbentuk galat API Anthropic (`permission_error` 403, `request_too_large` 413,
  `rate_limit_error` 429 + `retry-after: 1`, `timeout_error` 408, `api_error` 502) dengan pesan tetap tanpa
  detail; log JSON per permintaan (slot, method, jalur, status)
  tanpa header/token.
- Token dibaca sekali saat start dari `$CREDENTIALS_DIRECTORY/claude-oauth`; rotasi = ganti berkas lalu
  `systemctl restart seneschal-egress`. Unit: `ProtectSystem=strict`, tanpa kapabilitas, `ReadWritePaths`
  hanya `/run/seneschal/egress`, state Seneschal `InaccessiblePaths`, `IPAddressDeny` loopback/privat/
  link-local/CGNAT/ULA (lapis eBPF; IP publik host ditambah di MS2) **kecuali** `IPAddressAllow=127.0.0.53/32`:
  host memakai `hosts: files dns` dengan `resolv.conf` → stub systemd-resolved 127.0.0.53 dan tanpa
  `libnss-resolve`, jadi tanpa pengecualian ini proxy tak bisa resolve dan semua permintaan 502. Proxy
  me-resolve `api.anthropic.com` saat start hanya sebagai diagnostik (log `"dns_hulu":"ok"` atau `"gagal"`,
  proxy tetap berjalan karena resolve terjadi lagi per permintaan).
  Tes vitest memakai hulu tiruan lewat `socketPath`, jadi **tidak pernah menyentuh DNS**; celah itu ditutup
  matriks host (restart unit lalu cek `dns_hulu` dari dalam unit).

**Unit sesi:** `PrivateNetwork=yes` (hanya `lo`), `IPAddressAllow=localhost` + `IPAddressDeny=any` (T1),
tanpa `LoadCredential`, bind `/run/seneschal/egress/%j`. Socket berkas tidak terikat namespace jaringan,
jadi API tetap terjangkau lewat socket sementara IP apa pun tertutup.

**Risiko sisa.** (1) Sesi bisa memakai kuota langganan sesukanya dalam batas jalur, beta, konkurensi, dan
`RuntimeMaxSec` (tidak bisa membawa token keluar). (2) Konten yang dikirim sesi sampai ke Anthropic sebagai
permintaan model (itu fungsi sesi); proxy menolak semua fitur yang membuat Anthropic meneruskannya ke pihak
ketiga (server tool, MCP connector, container, sumber URL), tetapi validasi ini mengikuti skema API yang
dikenal saat 2.1.325 dan harus ditinjau bila API menambah fitur jaringan baru. (3) Klien bisa berubah perilaku antarversi: `uji-claude-tiruan.mjs` wajib
lulus untuk biner ter-pin sebelum MS2 dan setiap pembaruan biner. (4) Registry npm tidak tersedia di sesi
(lihat "Penerus dan registry npm" di bawah).

**Penerus dan registry npm (§8 MS1b, keputusan S9, disetujui pemilik 7 Des 2026).** Desain awal memakai penerus TCP `127.0.0.1` di
namespace sesi ke socket proxy karena Claude Code dianggap hanya bisa memakai proxy HTTP(S). Mode tunnel
(`ANTHROPIC_UNIX_SOCKET`) membuat penerus itu **tidak dibutuhkan** untuk API: sesi tidak punya jalan TCP
keluar sama sekali. Satu-satunya kebutuhan penerus yang tersisa adalah registry npm untuk pekerja (`npm ci`).
Itu sengaja **tidak** dibangun di MS1b: menambah jalan keluar umum (CONNECT allowlist + pemeriksaan SNI T3 +
penolakan IP privat/host + penerus dalam namespace) adalah kanal eksfiltrasi baru ke pihak ketiga, padahal
pekerja tidak wajib memasang dependensi (CI yang menjalankan tes). Akibatnya pekerja tidak bisa `npm ci` di
sesi; ia bekerja pada kode dan mengandalkan CI. Bila pemilik ingin pekerja memasang dependensi, itu milestone
terpisah (desain + review K6) sebelum diaktifkan. Lint/typecheck/tes offline TANPA jalan keluar baru dari sesi:
bagian "Dependensi offline pekerja".

**§4.3 (`--add-dir`).** Pada biner 2.1.325 dengan `--setting-sources user --strict-mcp-config`:
`.claude/skills` (termasuk `allowed-tools: Bash`), `agents`, `commands`, `rules`, `CLAUDE.md`, dan
`.mcp.json` di direktori `--add-dir` (termasuk bersarang, setelah model membaca berkas di sana) **tidak**
masuk ke permintaan model (`uji-claude-tiruan.mjs`). Dokumentasi resmi menyebut skill di `--add-dir` tetap
dimuat pada mode `--bare`; mode itu tidak dipakai. Uji ini masuk matriks MS2 untuk biner ter-pin.

## Dependensi offline pekerja (lint/typecheck/tes tanpa jaringan)

**Masalah (pilot produksi).** Di sandbox `node_modules` tidak ada dan registry tak terjangkau (S9), jadi pekerja
tak bisa menjalankan `biome`/`tsc`/`vitest`: PR pertama gagal CI karena format, satu putaran CI ekstra.

**Kriteria.** Tak ada jaringan dari sandbox; tak ada eksekusi skrip install (`--ignore-scripts`); cache per hash
lockfile dengan batas ukuran/retensi; tak ada jalur tulis bersama antar slot/sesi; lockfile yang diubah agent di
PR tak boleh memicu unduhan dari sandbox.

| Opsi | Penilaian |
|---|---|
| (a) **`node_modules` jadi**, dibangun unit transien `DynamicUser` (pola build m5) dari manifest `main`, di-cache root per hash, bind read-only ke kotak; pekerja menyalin ke clone | **Dipilih.** Sandbox tetap tanpa jaringan; build `--ignore-scripts` di uid sekali pakai; cache milik root, read-only bagi semua slot. Diuji 9 Des (pnpm 12.21.0, salinan ke clone baru, proxy mati): `biome check .` 0,7 dtk, `tsc --noEmit` orchestrator 1,2 dtk, `vitest run` satu berkas 2,3 dtk. Batas: modul native yang butuh skrip install (`better-sqlite3` di cairn: 8 tes gagal) tetap tak tersedia; ±213 MB per sesi masuk kuota slot (8g) |
| (b) store pnpm offline milik root, bind read-only, `pnpm install --offline --frozen-lockfile` di sesi | **Ditolak.** Diuji 9 Des: pnpm 12 gagal `ERR_PNPM_NO_OFFLINE_TARBALL` pada store read-only (indeks `index.db` sqlite tak terbuka read-only, dan install menulis registrasi `projects/` ke store). Store bisa-tulis bersama = jalur tulis antar slot; salinan store per sesi = 211 MB + 213 MB `node_modules`. Lagi pula `pnpm <skrip>`/`pnpm exec` pnpm 12 menjalankan `install --verify-deps-before-run-install` + verifikasi "supply-chain policies" lockfile yang mengunduh tarball → menggantung tanpa jaringan, jadi pnpm memang tak boleh dipanggil di sesi |
| (c) registry lewat proxy egress (CONNECT allowlist + SNI, T3) | **Ditolak** (keputusan pemilik S9): kanal keluar baru dari sandbox ke pihak ketiga, dan lockfile PR (milik agent) bisa memicu unduhan |

**Bertahap.** Tahap 1 (PR #126): rancangan, identitas git tetap (env wrapper), brief pekerja v2 (aturan 8:
format/lint/typecheck/tes lewat `node_modules/.bin/*` langsung, tanpa `npm`/`pnpm`/`npx`/`corepack`; tanpa
`node_modules` → jangan memasang, rapikan format sesuai konfigurasi repo, sebutkan di pesan commit). Tahap 2
(PR ini, K6) memasang cache (a):

1. **Masukan.** Daemon (`manifestDeps`, `git/mirror.ts`) menulis `masuk/deps.json` =
   `{versi:1, berkas:{<jalur>: <isi>}}` dari ujung **`main`** mirror (bukan head PR): `pnpm-lock.yaml`,
   `pnpm-workspace.yaml`, semua `package.json` (akar + direktori tanpa segmen `.`/`node_modules`); ≤ 200 berkas,
   ≤ 4 MiB, hanya bila ruang sesi punya `jalurSesi.deps` (spool sandbox, slot pekerja). Putaran perbaikan tetap
   memakai manifest `main`, jadi lockfile yang diubah agent tak pernah dibangun di mana pun. Tanpa
   `pnpm-lock.yaml` → tanpa deps. Daemon yang disusupi bisa memilih manifest untuk sesi yang memang sudah ia
   kendalikan (ia juga memilih bundle basis); kunci cache dihitung root dari isi. Manifest/lockfile bisa memicu
   eksekusi kode atau menyalin berkas lewat pnpm walau `--ignore-scripts` (corepack `packageManager` ber-URL,
   pnpmfile lewat `configDependencies`, registry alternatif, dependensi/resolusi `file:`/`directory:`/`tarball:`).
   **Batas keamanan = isolasi unit build** (review #128 r1–r2): jaringan publik saja (privat, link-local, CGNAT,
   ULA, multicast, loopback selain stub DNS 127.0.0.53 ditutup) dan isolasi berkas/proses SAMA dengan kotak
   (`InaccessiblePaths` kotak, `/var` + `/run` tmpfs read-only dengan hanya `stub-resolv.conf` di-bind,
   `ProtectHome=tmpfs`, `PrivatePIDs` + `ProtectProc=invisible`, `ProtectControlGroups=strict`, `PrivateIPC`,
   `/dev/shm` tmpfs; resolver = `resolv-bangun.conf` statis milik root tanpa `search` host), sehingga berkas yang
   tak terbaca kotak tak bisa disalin ke cache; matriks host `DEPS_NYATA` membuktikannya. Sisa yang diterima:
   build memakai namespace jaringan host (wajib untuk registry), jadi `/proc/net`, `/sys/class/net`, dan
   abstract socket host terlihat oleh kode build (review #128 r3). **Lapis tambahan** (`periksaManifestAman`, `DEPS_TIDAK_VALID` = sesi tanpa deps):
   `packageManager` hanya `pnpm@x.y.z[+sha…]`; `pnpm-workspace.yaml` daftar izin kunci tingkat atas (`packages`,
   `allowBuilds`, `*BuiltDependencies`) tanpa CR/tab/flow/anchor/tag/merge/kunci kompleks/indentasi awal;
   spesifikasi dependensi registry-only (rentang semver, `workspace:` tanpa `..`, alias `npm:`); objek `pnpm`
   hanya `overrides`/`*BuiltDependencies`/`allowBuilds`; lockfile hanya resolusi `{integrity: sha…}`.
2. **Kunci** (`validasiDeps`, `sesi-lib.mjs`): sha256 atas `VERSI_RESEP_DEPS` + arsitektur + `deps.json`
   kanonis (jalur terurut). Jalur divalidasi ulang root (pola sama dengan daemon).
3. **Pra (p1/p2, `siapkanDeps`).** Tautan lama `akar/<slot>/<id>/deps` selalu dihapus dulu (bukan symlink →
   `DIR_TIDAK_VALID`, pra gagal: tanaman di direktori root). Entri lengkap (`<kunci>/.lengkap` milik root) →
   `touch` entri → symlink milik root `akar/<slot>/<id>/deps` → `/var/cache/seneschal/deps/<kunci>/isi`. Tidak
   ada → build sinkron (≤ 150 dtk build + ≤ 60 dtk ekstraksi, di dalam `TimeoutStartSec=300`). Galat apa pun di
   sini → sesi tanpa deps, satu baris `{"deps":"KODE",…}` di `<id>.stderr.log`, **bukan** galat pra.
4. **Build** (`argvBangunDeps`). `systemd-run --wait --pipe --collect --expand-environment=no -p DynamicUser=yes`
   + `PrivateTmp`, `ProtectSystem=strict`, `ProtectHome`, `NoNewPrivileges`, `PrivateDevices`, `IPAddressDeny`
   privat/link-local/CGNAT/ULA/multicast (pola build m5), `RuntimeMaxSec`, `MemoryMax=4G`, `TasksMax=512`;
   tanpa direktori bersama. stdin = manifest (ditulis `python3` dengan validasi jalur ulang), lalu
   `corepack pnpm install --frozen-lockfile --ignore-scripts --package-import-method=copy` (tanpa hardlink
   store), stdout = tar aliran `python3 tarfile` (bukan GNU tar: `RestrictSUIDSGID` → `openat2` ENOSYS) langsung
   ke berkas root `.tmp-<kunci>-<acak>.tar`. Batas waktu → `systemctl stop` unit. Unit luar sesi tetap
   `IPAddressDeny=any`/`AF_UNIX` (systemd-run hanya D-Bus).
5. **Ekstraksi root** (`SKRIP_EKSTRAK_DEPS`, `python3 -I -S`, fd direktori cache): hanya berkas/direktori/
   symlink di bawah segmen `node_modules` (awalan tanpa segmen `.`), filter `data` (tanpa jalur absolut/`..`,
   link keluar tujuan, hardlink, device/FIFO, setuid), pemilik dipaksa root, mode 0755/0644, ≤ 1 GiB dan
   ≤ 300 000 entri, ke `.tmp-…/isi`; penanda `.lengkap` lalu `rename` atomik ke `<kunci>`. Dua slot berlomba →
   yang kalah membuang miliknya. Galat → staging dibuang.
6. **Kotak.** `BindReadOnlyPaths=-/var/spool/seneschal/akar/%j/%i/deps:/var/spool/seneschal/sesi/%i/deps`
   (sumber = symlink milik root di direktori root, aman diikuti systemd; `-` = tanpa deps untuk rev/plan atau
   bila pra tak menautkan). Wrapper menolak bila `deps` terpasang tetapi tidak read-only. Tujuan tidak pernah di
   dalam `kerja/` (milik slot: symlink tanaman). Muatan = `isi/` saja (penanda tak terlihat sesi).
7. **Retensi** (`sapuCache`, sesudah tautan dibuat): entri yang dirujuk tautan sesi mana pun
   (`akar/*/*/deps`) dan entri yang baru dipakai tak disentuh; lainnya dibuang bila di luar 3 terbaru (mtime =
   pemakaian terakhir) atau tak dipakai 14 hari → ≤ 3 entri tak dirujuk × ≤ 1 GiB di root fs. Sisa
   `.tmp-*`/`.hapus-*` > 1 jam dibuang. Balapan dengan pra lain yang menautkan entri tua yang sedang dibuang
   hanya membuat sesi itu kehilangan deps (bind `-`), tak pernah membuka akses.
8. **Brief.** Jalur `deps` di bagian Jalur; aturan 2: sesudah clone, bila `<deps>/node_modules` ada, `cp -R
   <deps>/. <kerja>/` (tanpa `-a`: mode direktori clone tak diubah; symlink relatif pnpm tetap symlink;
   ±216 MB untuk repo ini, masuk kuota slot 8g). `node_modules` diabaikan git.
9. **Batas yang diketahui.** Modul native yang butuh skrip install (`better-sqlite3` di cairn) tak punya biner →
   tes yang memakainya gagal di sesi (CI tetap sumber kebenaran). `pnpm <skrip>`/`pnpm exec` tetap dilarang
   (pnpm 12 mencoba jaringan). Uji e2e lokal 9 Des (resep build tanpa `systemd-run`, ekstraksi asli, clone baru
   0700, `cp -R` dengan umask 077, proxy mati): `git status` bersih, `biome check .`, `tsc --noEmit`, `vitest run`
   lulus.

**Pemasangan tahap 2** (jalur "Pembaruan setelah MS2"): tahap 0 → pra-pembaruan → **3** (`sesi-lib.mjs`,
`sesi-helper.mjs`, `sesi-wrapper.mjs`, `resolv-bangun.conf` — wajib bersama tahap 6, SHA sama; `matriks-sesi.sh`) → **6** (drop-in
kotak `10-sandbox.conf` dengan bind `deps`; tmpfiles `seneschal.conf` membuat `/var/cache/seneschal/deps` root
0755 lewat `systemd-tmpfiles --create`) → 9 → 10 → **11** (`DEPS_NYATA=1` untuk slot `p1`: pra membangun cache
nyata dari manifest checkout, butuh `systemd-run`, `/usr/bin/corepack`, `python3` ≥ 3.12.11 / 3.13.4 (filter tarfile `data` dengan tambalan CVE-2025-4517/4138/4330; host 3.14.4),
dan akses registry npm publik dari unit build) → 12. Kode daemon (`manifestDeps`, `jalurSesi.deps`, brief) ikut m5
M5b. Cache terisi malas oleh pra pertama per hash manifest; tak ada tahap pengisian terpisah. Rollback: SHA
sebelumnya untuk tahap 3 + 6; `/var/cache/seneschal/deps` boleh dihapus kapan saja tanpa unit sesi aktif.

## Helper root (`lib/sesi-helper.mjs`, T4)

Satu-satunya kode root di jalur sesi: `ExecStartPre=… pra %j %i` dan `ExecStopPost=… pasca %j %i` di unit
LUAR `seneschal-sesi-<slot>@<id>` (root, tanpa opsi namespace apa pun), yang di antaranya menjalankan
`systemctl start --wait seneschal-kotak-<slot>@<id>` (unit sandbox). Argumen hanya aksi, slot, dan UUID;
argumen lain, slot tak dikenal, UUID salah, bukan root, atau namespace mount bukan milik PID 1 → keluar 1
dengan `{"helper":"KODE"}` di stderr (`BUKAN_NS_HOST`).

**Mengapa unit luar + kotak (MS1b-5, temuan MS2 dan review #56).** Untuk perintah `+`, systemd (diperiksa di
sumber v256 dan v259) hanya melewati User=, kapabilitas, NoNewPrivileges/seccomp/RestrictNamespaces,
ProtectSystem/InaccessiblePaths, PrivatePIDs, PrivateUsers, ProtectProc; ia **tetap** memasang
`TemporaryFileSystem=`, `BindPaths=`/`BindReadOnlyPaths=` (`exec-invoke.c` `apply_mount_namespace`:
`.bind_mounts`/`.temporary_filesystems` tak dijaga `needs_sandboxing`), juga PrivateNetwork/PrivateIPC. Sumber
dan tujuan bind di-resolve **sebagai root dengan mengikuti symlink**, dan titik mount yang hilang dibuat
(`namespace.c` chase + `mkdir_parents` + `make_mount_point_inode_from_path`). Akibatnya (1) pra sebagai
`ExecStartPre=+` gagal sebelum jalan (226/NAMESPACE, sumber `config` belum ada) dan melihat `/var` tmpfs
read-only; (2) lebih parah, setiap namespace yang dibuat sebelum pra mengunci pohon membiarkan **daemon**
(pohon `<id>` miliknya sebelum giliran pertama) atau **sesi** (isi `config` miliknya di antara giliran: tujuan
`config/settings.json` dll. bersarang di dalamnya) menyuruh root membuat inode di jalur host mana pun, mis.
`config/settings.json` → symlink ke `/etc/systemd/system/ssh.service` = unit kosong (masked). Upaya pertama PR
ini (nsenter + sumber `-`) tidak menutup (2).

Perbaikan (review r1 + r2):
- **Unit luar tanpa satu pun opsi namespace** menjalankan pra di namespace host, lalu baru men-start unit kotak
  (`systemctl start --wait`, butuh bus sistem/dbus-broker aktif); pasca berjalan sesudah kotak berhenti.
- **Kotak bisa di-(re)start tanpa pra** (r2: `systemctl start --job-mode=restart-dependencies` unit luar
  me-restart dependensi `BindsTo=`; verb polkit tetap `start`), jadi setiap pembuatan namespace kotak harus aman
  terhadap keadaan pohon apa pun. Karena itu sumber `siap/kerja/keluar/config` ada di
  `akar/<slot>/<id>` (root:seneschal 0750; `akar/` dan `akar/<slot>/` root 0711: daemon tak bisa membuat
  entri), dibuat hanya oleh pra slot itu tanpa mengikuti symlink; placeholder berkas pengendali di `config`
  milik root dan selama sesi berupa titik mount (sesi tak bisa menukarnya: EBUSY). Tak ada sumber bind
  **spool** milik daemon (socket jembatan `/run/seneschal/jembatan/%j` tetap milik daemon, J4): `masuk/` tidak di-bind sejak MS1b-8 (S-1 review #56; pra menyalin parameter, prompt, kapabilitas,
  dan penanda akhir ke `siap/`). Tujuan semua bind ada di tmpfs `/var` buatan
  systemd (`namespace.c` v259: mount diurutkan prefiks-dulu dan diterapkan berurutan di bawah root staging).
  Pohon dihapus → sumber hilang → kotak gagal start.
- **Klaim slot sebelum mutasi apa pun:** `<id>` milik daemon hanya boleh berisi `masuk/`
  (`POHON_TIDAK_VALID`); `akar/<lain>/<id>` sudah ada, atau `<id>` sudah terkunci tetapi
  `akar/<slot>/<id>` belum ada → `SLOT_BEDA` (dicek ulang sesudah mkdir: dua pra yang berlomba sama-sama gagal).
  pasca hanya bekerja bila `akar/<slot>/<id>` slotnya ada, jadi pasca slot lain tak bisa menghapus/mengubah
  pohon slot yang aktif.
- `RefuseManualStart=` di kotak tidak dipakai: unit luar men-start kotak dengan `systemctl start` (= start
  manual), jadi alur sah ikut tertolak; `RefuseManualStop=` juga memblok rollback/matriks. Lapisannya adalah
  polkit (daemon tak bisa start/stop kotak) dan butir di atas.
- polkit (R1) tetap hanya `seneschal-sesi-*`: daemon tak bisa men-start kotak langsung, dan
  `ignore-dependencies` tak melewati pra (pra = `ExecStartPre` unit luar). Wrapper tetap menolak bind yang
  hilang (`BIND_RO_HILANG`/`BIND_HILANG`) sebagai lapis kedua.

Galat ditulis sebagai satu baris JSON `{"helper":"KODE","errno",…,"detail"}` ke stderr (berkas
`<id>.stderr.log`, dibaca daemon/matriks) **dan** stdout (journal unit luar), agar kegagalan pra/pasca terlihat
di `journalctl -u seneschal-sesi-<slot>@<id>` (MS2 p3: journal hanya berisi `status=1/FAILURE`). `detail` =
program eksternal + status + ekor stderr-nya (≤ 240 karakter, karakter kontrol dibuang); tak memuat isi
berkas sesi.

**Tanpa mengikuti symlink.** Node tidak punya `openat`, jadi setiap langkah membuka direktori dengan
`O_DIRECTORY|O_NOFOLLOW` lalu membuka anaknya lewat `/proc/self/fd/<fd>/<nama>` + `O_NOFOLLOW`
(setara `openat`, pola yang sama dengan `src/git/dirfd.ts`). Kepemilikan/mode diubah dengan
`fchown`/`fchmod` pada fd yang sudah diperiksa (`fstat`: jenis, pemilik, `nlink == 1`), tidak pernah
lewat path. Program eksternal (`python3` untuk ioctl project, `rm`) menerima direktori sebagai fd 3 yang diwariskan
(`/proc/self/fd/3/…`), tanpa shell dan dengan env kosong. Dipilih Node, bukan C kecil, agar satu bahasa
dengan wrapper dan bisa dites vitest tanpa toolchain; shell (`find -P`/`chown -h`) tidak bisa
memeriksa-lalu-mengubah objek yang sama tanpa celah TOCTOU.

**pra** (setiap giliran, idempoten):

1. `getent passwd seneschal-agent-<slot>` dan `seneschal` (uid/gid > 0 dan berbeda).
2. `/var/spool/seneschal` harus titik mount **XFS** dengan `prjquota`/`pquota` di opsi superblock
   (`/proc/self/mountinfo`; XFS tanpa kuota project = gagal), milik root tanpa tulis g/o; `sesi/` harus
   `root:seneschal 1770`; `sesi/<id>/` milik `seneschal` (sebelum giliran pertama) atau root (sesudahnya),
   tanpa tulis g/o (`<id>/masuk` dibuat daemon lebih dulu).
   - **Sebelum mutasi apa pun:** `<id>` hanya boleh berisi `masuk/` (`POHON_TIDAK_VALID`), lalu **klaim
     slot**: `akar/<slot>/<id>` dibuat (atau sudah ada milik root); `akar/<lain>/<id>` ada, atau `<id>`
     sudah terkunci tetapi sumber slot ini belum ada → `SLOT_BEDA` (pra slot lain tak menyentuh pohon slot
     aktif: tanpa chproj/chown masuk/siap).
   - **Kunci pohon** sebelum langkah lain: `fchown`/`fchmod` `<id>` → `root:seneschal 0750` pada fd yang
     sudah diperiksa, lalu nama `sesi/<id>` dibuka ulang dan harus inode yang sama (`POHON_BERUBAH`).
     Model ancaman: **daemon yang disusupi tidak boleh membuat root mem-bind jalur host ke sesi.** systemd
     me-resolve sumber bind kotak saat kotak start; bila daemon masih bisa menulis `<id>`, ia bisa menukar
     `masuk` dengan symlink (mis. ke `/etc/cairn`). Sumber lain ada di `akar/<slot>/<id>` (root).
     Setelah dikunci, entri `<id>` hanya bisa diubah root, dan sticky bit `sesi/` mencegah daemon mengganti
     nama atau menghapus `<id>`; daemon tetap bisa membuat sesi baru dan membaca pohon. Urutannya: daemon
     membuat `sesi/<id>/masuk` dan mengisinya → giliran pertama mengunci `<id>` → antar giliran daemon
     hanya menulis **isi** `masuk/` (miliknya; isi bukan sumber bind, dan wrapper menolak symlink di sana).
3. Project id slot + `PROJINHERIT` pada `<id>` lewat ioctl `FS_IOC_FSGETXATTR`/`FS_IOC_FSSETXATTR` langsung
   pada fd (python3 `fcntl.ioctl`, fd 3 diwariskan; nilai dibaca ulang dan diverifikasi). Bukan `xfs_io`:
   sejak xfsprogs 6.18 `chattr` memakai syscall `file_getattr`/`file_setattr` pada **jalur** dengan
   `AT_SYMLINK_NOFOLLOW` (`io/attr.c`, `libfrog/file_attr.c`), sehingga `/proc/self/fd/3` menunjuk magic link
   procfs itu sendiri → `EOPNOTSUPP` (penyebab MS2 percobaan 3: `XFS_GAGAL`). Dilakukan sebelum subdirektori
   dibuat, sehingga
   isi baru mewarisi project id slot (`p1`=1001, `p2`=1002, `rev`=1003, `plan`=1004; batas per project
   diatur sekali saat pasang). Kuota per slot, bukan per sesi (lihat Risiko sisa S1).
4. `masuk/`: milik `seneschal`, grup slot, 0750; setiap entri harus berkas biasa milik `seneschal`
   dengan satu tautan (symlink, hardlink, FIFO, subdirektori → gagal), lalu grup slot 0640. Kapabilitas
   jembatan jadi terbaca **hanya** uid slot (J3; grup pribadi slot hanya berisi user itu), dan sesi tak
   bisa menulis `masuk` (bind read-only + izin), jadi TOCTOU `lstat(dir)`→`open` di penerbitan
   kapabilitas ditutup izin direktori.
   `masuk/` dibuat daemon sebelum `<id>` diberi project, jadi direktori `masuk/` (+`PROJINHERIT`) dan
   setiap berkasnya ikut di-`chproj` ke project slot: isi `masuk/` terhitung kuota slot.
   - **`siap/`** (`root:<slot> 0750`, di `akar/<slot>/<id>`): salinan root `masuk/prompt.txt` →
     `siap/prompt.txt`, `masuk/parameter.json` → `siap/parameter.json`, penanda `masuk/akhir` →
     `siap/akhir`, dan `masuk/jembatan.<id>.kap` → `siap/jembatan.kap` (dibaca lewat fd tanpa mengikuti
     symlink, berkas biasa milik `seneschal`, `nlink == 1`, prompt ≤ 1 MiB, parameter/akhir ≤ 64 KiB,
     kapabilitas ≤ 256 B), plus
     `siap/mcp.json` dari templat tetap `isiMcpSesi`: hanya server `cairn` =
     `/usr/local/lib/seneschal/bin/seneschal-mcp-shim --socket /run/seneschal/jembatan/<slot>/sock
     --kap-file <siap>/jembatan.kap`, atau tanpa server bila tak ada kapabilitas. Berkas `root:<slot> 0640`
     ditulis baru (`O_EXCL|O_NOFOLLOW`); salinan yang sumbernya hilang dihapus. `masuk/mcp.json` (bila ada)
     diabaikan. Shim dipasang root di path itu bersama daemon (M5b): `install -o root -g root -m 0755
     deploy/lib/seneschal-mcp-shim.cjs /usr/local/lib/seneschal/bin/seneschal-mcp-shim` (direktori `bin/` root
     0755); sebelum itu config berisi shim yang belum ada dan jembatan tidak jalan (fail-closed). Matriks 1c
     memeriksa jalur milik root, impor hanya `node:`, dan shim bisa dijalankan uid slot (kode 2 tanpa
     argumen); `WAJIB_SHIM=1` (M5b) menggagalkan matriks bila shim tak terpasang.
   - **Bundle (Z15, M5a2-13):** `masuk/basis.bundle` (pekerja/perencana) dan `masuk/review.bundle`
     (reviewer) → `siap/<nama>` `root:<slot> 0640`, disalin berpotongan 1 MiB (tanpa memuat ke memori),
     sumber berkas biasa milik `seneschal`, `nlink == 1`, ≤ 64 MiB (`MAKS.bundle`; lebih, atau tumbuh saat
     disalin → `BUNDLE_TIDAK_VALID`, salinan parsial dihapus); sumber hilang → salinan lama dihapus. Bundle
     ikut kuota slot (masuk dan siap). `masuk/` tetap **tidak** di-bind (S17).
5. `akar/<slot>/<id>/` → `root:seneschal 0750` (+project slot), di dalamnya `kerja/` (slot, 0700; **`rev`/`plan`:
   slot:`seneschal` 0750**, Z15), `keluar/` (slot:`seneschal`, 0750),
   `config/` (slot, 0700): dibuat bila belum ada; yang sudah ada harus milik uid slot **ini**.
   **Clone `rev`/`plan` (Z15):** sesi reviewer (tanpa Bash, Z11) dan perencana (alat baca saja) tak bisa
   meng-clone sendiri. Bila penanda root `akar/<slot>/<id>/klon.selesai` belum ada dan `siap/review.bundle`
   (rev) / `siap/basis.bundle` (plan) ada, pra menjalankan git **sebagai uid slot** (bukan root: kerentanan git saat
   checkout isi PR tidak berjalan dengan hak root) dengan cwd = fd `kerja/`, bundle = fd `siap/`, env N3a
   (`GIT_CONFIG_NOSYSTEM`, `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_LFS_SKIP_SMUDGE`, tanpa prompt) dan
   `-c core.hooksPath=/dev/null -c core.symlinks=false -c core.fsmonitor=false -c gc.auto=0 -c protocol.allow=never
   -c protocol.file.allow=always -c transfer.fsckObjects=true`: bundle wajib **tepat satu** ref selain HEAD,
   `init` + `fetch` ref itu + `checkout --detach <ujung>`, HEAD diverifikasi. Clone dikerjakan di
   `akar/<slot>/.klon-<id>-<acak>` (**#116**, bukan di `<id>`: git me-resolve cwd ke jalur absolut — `stat`
   getcwd saat discovery, `realpath` gitdir/work tree di `init`/`fetch`/`checkout`/`rev-parse` — dan uid slot tak
   bisa menelusuri `<id>` root:seneschal 0750; `akar/`, `akar/<slot>` root 0711 bisa ditelusuri tanpa listing;
   staging dibuat root, project XFS slot lebih dulu, lalu slot 0700) dan sesudah HEAD terverifikasi di-rename root
   menjadi `<id>/kerja`, baru penanda `klon.selesai` (root 0400, `O_EXCL`) ditulis; tanpa penanda, sisa staging
   `.klon-<id>-*` (id ini saja; juga dibuang saat pohon dihapus), `.klon-*` lama di `<id>`, dan `kerja/` lama (sisa clone gagal, atau `kerja/` giliran
   `rev`/`plan` sebelumnya yang berjalan tanpa bundle: dibuat kosong, kotak sempat start) dibuang dulu, dalam
   anggaran waktu yang sama (W1 #88: dulu `kerja/` tak kosong = lewati, sehingga
   `.git` sisa git yang gagal sesudah `init` membuat giliran berikut start dengan HEAD unborn). Galat git atau
   verifikasi → `KLON_GAGAL` (unit tak start), dan tetap gagal bila diulang dengan bundle yang sama. Penghapusan
   sisa itu dan semua perintah git berbagi satu anggaran 240 dtk (`BATAS_KLON_MS`), di bawah `TimeoutStartSec=300`
   unit luar: anggaran sudah habis sebelum suatu langkah → `KLON_GAGAL`; `rm` sisa yang terputus batas sisa
   anggarannya (atau gagal) → `HAPUS_GAGAL` (unit tak start; sisanya dibuang pra berikutnya). Klien
   `systemctl start`/`stop` daemon (`BATAS_SYSTEMCTL_JOB_MS`) 540 dtk = 300 + `TimeoutStopSec=180` + 60. Unit luar
   `IPAddressDeny=any` + `RestrictAddressFamilies=AF_UNIX` (eBPF + seccomp, **bukan** namespace mount): git
   yang memproses isi PR tak punya jaringan IP. Sesudah penanda ada, bundle tak disalin lagi ke `siap/`
   (C5). Giliran berikutnya tak meng-clone ulang. Pekerja (`p1`/`p2`) meng-clone sendiri dari
   `siap/basis.bundle` (brief aturan 2). Sisa: clone milik root baca-saja (Z15 "idealnya") dan clone milik
   uid slot (bukan root baca-saja) = M5b (C7). **HEAD untuk daemon (Z18, W2 #111):** daemon tak menjalankan git
   pada clone slot (`safe.directory` ditolak: `.git/config` milik sesi = eksekusi perintah sebagai daemon);
   pra menghapus `akar/<slot>/<id>/klon.head`, pasca (tanpa git) membaca `kerja/.git/HEAD` lewat fd dan
   mencatat HEAD lepas `<40 hex>` ke berkas itu (root:seneschal 0440). Bukan HEAD lepas/symlink/tak terbaca →
   tanpa berkas → daemon `KLON_BERUBAH`. Prasyarat: `/usr/bin/git` ≥ 2.32 (tahap 1 memeriksanya).
6. Titik bind di `config/` (`settings.json`, `CLAUDE.md` 0444; `agents/`, `commands/`, `skills/` 0555)
   dibuat milik root. Yang sudah ada tapi bukan milik root, symlink, atau jenis salah → gagal (tanpa
   ini, symlink di titik bind bisa membelokkan mount ke berkas milik sesi). Selama giliran semuanya
   titik mount, jadi sesi tak bisa menghapus/mengganti (`EBUSY`); antar giliran tak ada proses sesi.
7. `/var/log/seneschal/sesi/<id>.{stream.jsonl,stderr.log}` (dibuka PID 1 untuk unit ini): berkas biasa
   milik root → `root:seneschal 0640`.

**pasca** (`ExecStopPost` unit luar). Unit luar lebih dulu menjalankan `systemctl stop` kotak dan
menunggunya: `stop --job-mode=ignore-dependencies` unit luar tidak menghentikan kotak, jadi tanpa ini pasca bisa
berjalan saat sesi masih hidup; bila stop gagal, pasca tidak dijalankan. Hanya bila `akar/<slot>/<id>` slot ini
ada. Tiap langkah dicoba walau langkah lain gagal; galat pertama dilaporkan:

1. Tambah satu baris `<id>.status.jsonl` (`root:seneschal 0640`): `{"waktu","hasil","kode","status"}`
   dari `$SERVICE_RESULT`/`$EXIT_CODE`/`$EXIT_STATUS` unit luar (hanya kode `systemctl --wait`: 0/1),
   ditambah `"kotak":{"hasil","kode","status"}` = `Result`/`ExecMainCode`/`ExecMainStatus` unit kotak (mis.
   `timeout` dari `RuntimeMaxSec`, `oom-kill`, `signal`); kotak tanpa `CollectMode`, dibaca lalu `reset-failed`.
   Nilai tak dikenal → `null`. Ini sumber tepercaya status giliran bagi daemon.
2. `keluar/` → slot:`seneschal` 0750, berkas biasa satu-tautan milik slot → 0640, agar daemon bisa
   mengambil bundle (`ambilBundle` tetap `O_NOFOLLOW`, menolak hardlink). Symlink/FIFO dibiarkan.
3. `masuk/akhir` berkas biasa milik `seneschal` → `masuk/akhir` dihapus lebih dulu, `sesi/<id>`
   di-rename atomik (O(1)) ke nama **unik** `sesi/.hapus-<id>-<16 hex acak>`, lalu
   `rm -rf --one-file-system -- /proc/self/fd/3/<nama itu>` (GNU `rm` memakai fts fisik + `openat`, tidak
   mengikuti symlink). Tidak ada penghapusan lain sebelum rename, jadi `.hapus-<id>` besar yang ditanam
   daemon tidak bisa membuat pasca terbunuh sebelum nama sesi hilang; `.hapus-*` lain tidak disentuh.
   `TimeoutStopSec=180` unit luar mencakup `ExecStopPost`; bila `rm` tetap terputus, sisanya **hanya** disapu M5a3
   (helper tidak menyapu; daemon tak bisa menghapusnya sendiri karena milik root), lihat S1. Daemon mengakhiri sesi dengan menulis `masuk/akhir` lalu `start` sekali lagi:
   wrapper langsung keluar 0, pasca menghapus pohon. Daemon melakukannya otomatis sesudah sesi selesai dan lewat sapuan berkala (lihat "Siklus hidup pohon sesi" di bagian Spool XFS berkuota). Unit `deactivating` dihitung aktif oleh
   `SumberUnit` (U2), jadi slot tidak dipakai ulang sebelum penghapusan selesai.

**Kepemilikan (L3, Q5, J3).** Host: `/var/spool/seneschal` root 0755; `sesi/` `root:seneschal 1770`;
`sesi/<id>/` `root:seneschal 0750` setelah giliran pertama (induk `CLAUDE_CONFIG_DIR` tak bisa ditulis
uid sesi maupun daemon; di dalam unit induknya tmpfs read-only milik root); `masuk/` `seneschal:<slot>` 0750; `kerja/`, `config/` milik slot 0700;
`keluar/` slot:`seneschal` 0750. cwd = `/usr/local/share/seneschal/netral` milik root 0555, kosong,
read-only bagi sesi (Q5), terpisah dari clone (`kerja`) sesuai `validasiPembatas` M1b.

## Spool XFS berkuota (N6)

`/var/lib/seneschal-spool/spool.img` (root 0700, dibuat `fallocate`, jadi ruangnya dipesan di root fs
dan tak tumbuh diam-diam) → `mkfs.xfs` → `var-spool-seneschal.mount` di `/var/spool/seneschal` dengan
`loop,prjquota,nodev,nosuid,noatime`. Terpisah dari filesystem DB Cairn: spool penuh tidak memengaruhi
produksi, dan kuota project membuat satu sesi penuh tidak memengaruhi sesi lain.

- Project id: 1001–1004 = slot `p1`,`p2`,`rev`,`plan` (diset helper pra pada `<id>` + `PROJINHERIT`);
  1000 = `karantina/` milik daemon. Kuota per slot (bawaan 8g, `ihard` 1 000 000 inode), karantina
  setengahnya. Penuh → `ENOSPC` di sesi itu saja.
- Lolos kuota dengan `chproj` pada berkas sendiri ditutup `PrivateUsers=identity` (lihat di atas);
  hardlink lintas project ditolak XFS (`EXDEV`) dan hardlink ke berkas milik orang lain ditolak
  `fs.protected_hardlinks=1` (aktif di host).
- **Tanpa `noexec`**: pekerja menjalankan `node_modules/.bin/*` (`npm test`) dan skrip repo dari clone
  di spool. `noexec` hanya memblok `execve` langsung; `node x.js`/`sh x.sh` lewat interpreter di
  `/usr` tetap jalan, jadi tidak menambah batas nyata dan mematahkan alur sah. `nosuid,nodev` tetap
  (bersama `NoNewPrivileges`, `RestrictSUIDSGID`). `/dev/shm` sesi tetap `noexec`.
- Unit sesi `RequiresMountsFor=/var/spool/seneschal`, dan helper pra menolak bila `/var/spool/seneschal`
  bukan titik mount XFS (tidak pernah menulis sesi ke root fs bila mount gagal).
- **Siklus hidup pohon sesi (`sesi/<id>`).** Daemon memakai satu giliran per sesi (`lanjut: false`; putaran
  perbaikan = sesi baru), jadi sesi yang sudah selesai tak pernah di-`--resume`. Pohon diakhiri di dua jalur
  (`src/daemon/pohon.ts`), keduanya best effort dan tak pernah menggagalkan alur. Pohon yang sudah dikunci pra
  (ada `akar/<slot>/<id>`) diakhiri dengan `masuk/akhir` + `start` yang sama dengan probe (`akhiriPohonSesi`:
  mutex slot proses + slot wajib kosong menurut systemd). Pohon yang tak pernah dikunci pra (tak ada
  `akar/<slot>/<id>`, masih milik daemon; mis. giliran DIJEDA/DIBATALKAN/MASUK_GAGAL) dihapus langsung di bawah
  mutex slot (hanya bila pohon milik uid daemon dan tak ada `akar` di slot mana pun), tanpa menjalankan pra
  penuh (salin bundle/clone/deps) hanya untuk menghapus. Sebelum `masuk/akhir` ditulis pada pohon terkunci,
  `masuk/deps.json`, `basis.bundle`, `review.bundle` milik daemon dibuang (helper pra menoleransi yang hilang)
  agar akhir tak memicu pembangunan deps/penyalinan bundle. Slot yang dipegang akhir pohon terlihat oleh
  penjadwal dan probe sebagai terisi, dan unit akhir tak dihitung sebagai sesi berjalan di audit `henti_plafon`.
  1. **Sesudah alur sesi selesai** (pekerja/reviewer/perencana): `SiklusDaemon` memanggil hook sesudah SELURUH
     alur selesai (bundle keluaran sudah diterima dan stream/status sudah dibaca; `keluar/` milik slot, jadi
     `hasil.bundle` biasanya tertinggal dan tak dijadikan syarat di sini) dan selagi sesi masih terdaftar
     berjalan, jadi slot tak dipakai ulang di tengah akhir. Hanya bila status mencatat sesi selesai (hasil apa
     pun) di slot itu. Tanpa jalur ini pohon pekerja (cache deps ±200 MiB) menumpuk sampai kuota XFS slot
     penuh (`ENOSPC`).
  2. **Sapuan** saat daemon start (latar, tak menahan start) lalu tiap 10 menit, untuk direktori asli
     `sesi/<uuid>` (symlink diabaikan) yang: (a) tercatat selesai (hasil apa pun) ≥ 10 menit (≥ 24 jam bila
     `keluar/hasil.bundle` masih ada); (b) tak dikenal status dan lebih tua dari 24 jam (sisa crash/probe); atau
     (c) tercatat belum selesai tetapi dimulai > 24 jam lalu, tanpa unit dan bukan sesi berjalan (sisa crash
     daemon). TIDAK PERNAH menyentuh sesi berjalan di proses ini, slot yang dipegang sesi berjalan (termasuk yang
     masih bersiap tanpa unit, dan probe di `plan`), atau sesi yang punya unit sesi aktif/activating/deactivating.
     Maks 4 akhir per sapuan, terlama dulu; hasil `slot_sibuk` tak memakan batas dan tak dicatat per pohon;
     pohon yang gagal di-backoff per sesi di memori (10 menit, berlipat, plafon 6 jam). Penjaga (sesi/slot berjalan, daftar
     unit) dibaca ulang sebelum tiap pohon. Daftar unit tak terbaca → sapuan dilewati.
  Jejak di journal (tanpa rahasia): `pohon_sesi_diakhiri` (`sumber` `setelah_sesi`|`sapuan`, `sebab`
  `selesai`|`yatim`|`terputus`, `slot`, `sesi`, `hasil` `diakhiri`|`gagal`; jalur 1 juga `slot_sibuk`),
  `pohon_sesi_sapuan` (ringkasan), `pohon_sesi_sapuan_galat`. `.hapus-*` (penghapusan terputus) tetap bukan
  bagian sapuan ini.

## Pemeriksa peer produksi (J1, J4): spesifikasi, MS1a-lanjutan

Sisi daemon **ada** sejak M5b-5 PR-2 (`PemeriksaPeerHelper`, `JembatanSlot`); **helper C ada**
(`lib/seneschal-peer.c`), dikompilasi `gcc` dan dipasang **tahap m3** M5b (bagian "Pemasangan M5b"). Tanpa
helper terpasang setiap koneksi jembatan **dan PWA** ditolak `PEER_DITOLAK` (gagal-tertutup; sesi tetap jalan
tanpa tool `mcp__cairn`) — itu gejala produksi 9 Des (helper belum pernah dibuat). Kapabilitas terikat unit **kotak** (`/seneschal.slice/seneschal-kotak-<slot>@<id>.service`, tempat `claude` dan
shim berjalan), bukan unit luar. Spesifikasi:

- **Helper** `/usr/local/lib/seneschal/seneschal-peer` (C, ±80 baris, milik root 0755, **berjalan
  sebagai `seneschal`**: `SO_PEERCRED`/`SO_PEERPIDFD` tidak butuh hak khusus dan `/proc/<pid>/cgroup`
  host terbaca karena unit daemon tanpa `ProtectProc=invisible`, L5). Masukan: socket koneksi sebagai
  fd 3 (diwariskan daemon, `stdio[3]`), tanpa argumen. Langkah: `getsockopt(3, SOL_SOCKET,
  SO_PEERCRED)` → `uid`, `pid`; `getsockopt(3, SOL_SOCKET, SO_PEERPIDFD)` → `pidfd` (kernel ≥ 6.5;
  host 7.0); `Pid:` dari `/proc/self/fdinfo/<pidfd>` harus = `pid` (bukan 0/-1: proses sudah mati);
  baca `/proc/<pid>/cgroup` (≤ 4 KiB, `O_NOFOLLOW`); lalu `poll(pidfd, POLLIN, 0)` harus **tidak**
  siap (proses masih hidup) dan `Pid:` fdinfo dibaca ulang tetap sama, sehingga isi cgroup terbukti
  milik proses yang sama dengan `SO_PEERCRED` (menutup race pid-reuse L5). Keluaran satu baris JSON
  `{"uid":n,"pid":n,"cgroup":"<isi mentah>"}` ke stdout, keluar 0; gagal apa pun → tanpa keluaran,
  keluar 1. Batas waktu 1 dtk ditegakkan daemon.
- **Implementasi** (`lib/seneschal-peer.c`): fd 3 wajib socket `AF_UNIX` (`fstat` + `SO_DOMAIN`), tanpa argumen;
  semua buffer berukuran tetap (tanpa alokasi), setiap nilai kembali diperiksa, `/proc/self/fdinfo/<pidfd>` dan
  `/proc/<pid>/cgroup` dibuka `O_NOFOLLOW`; isi cgroup > 4096 byte atau kosong → gagal. Escape JSON: `"` dan `\`,
  `\n \r \t \b \f`, byte kontrol lain dan `0x7f` → `\u00XX`; byte ≥ 0x80 juga `\u00XX` per byte (keluaran
  selalu ASCII satu baris; jalur non-ASCII tak pernah cocok dengan pola `cgroupPwa`/unit kotak). Keluaran
  ditulis sekali di akhir (tak ada keluaran parsial pada jalur gagal). Isi cgroup penuh kontrol bisa melampaui
  batas keluaran 8 KiB `PemeriksaPeerHelper` → ditolak (gagal-tertutup). Flag build (m3, `PEER_CFLAGS` di
  `m5b/fungsi.sh`): `-O2 -Wall -Wextra -Werror -D_FORTIFY_SOURCE=2 -fstack-protector-strong -fPIE -pie
  -Wl,-z,relro,-z,now`. Kait tes `-DSENESCHAL_PEER_UJI_CGROUP` (berkas pengganti `/proc/<pid>/cgroup`, untuk
  menguji escape/batas) hanya dipakai `test/deploy-peer.test.ts`, tak pernah build m3.
- **Unit daemon** mengizinkannya: tanpa `NoExecPaths`/`ExecPaths`, `/usr/local/lib/seneschal` tak di
  `InaccessiblePaths`, syscall helper (`execve`, `getsockopt`, `openat`/`read`, `poll`, `write`) ⊂
  `@system-service`, `RestrictAddressFamilies` tak memengaruhi `getsockopt` pada socket yang sudah ada, dan tanpa
  `ProtectProc=invisible`/`ProcSubset=pid` (L5/U2) sehingga `/proc/<pid>/cgroup` uid lain terbaca. Dibuktikan
  ujung-ke-ujung oleh gerbang m6 (op `status` ke `pwa.sock` dari uid PWA di cgroup unit PWA).
- **`PemeriksaPeerHelper`** (TypeScript, `src/jembatan/peer.ts`): spawn helper per koneksi dengan fd
  socket di `stdio[3]`, keluaran ≤ 8 KiB → `bentukPeer` + `jalurCgroup` yang sudah ada. **Batas
  `periksa` bersamaan** (bawaan 8): kelebihan langsung `null` (ditolak) tanpa fork, sehingga banjir
  koneksi tidak menghasilkan banjir proses; `periksa` = satu fork+exec (puluhan ms).
- **Izin socket per slot (J4)** sudah ditetapkan di sini (tmpfiles + bind direktori slot): hanya uid
  slot yang bisa `connect`, jadi peer tak berhak dari slot lain tidak bisa menempati slot koneksi
  maupun antrean `periksa`. Daemon membuka satu `ServerJembatan` per slot di
  `/run/seneschal/jembatan/<slot>/sock` (`modeSocket` 0660) dengan satu `RegistriKapabilitas` bersama.

## Unit daemon `seneschal.service` (M5b)

Daemon berjalan sebagai user `seneschal` (bukan root) dengan hardening penuh; skor
`systemd-analyze security --offline` **1.7 OK** (egress 1.5). Unit ini **belum di-enable**: titik masuk
`seneschal daemon` (siklus, #90) belum ada di main; lihat prasyarat di bawah.

- **Titik masuk (kontrak dengan #90/M5a2):** `node … /usr/local/lib/seneschal/orkestrator/dist/bin/seneschal.js
  daemon --status-dir /var/lib/seneschal` (`dist/` hasil `tsc` paket orkestrator, tanpa dependensi runtime;
  dipasang root 0755/0644). Konfigurasi non-rahasia lain (URL Cairn `http://127.0.0.1:7420`, repo K5) lewat
  drop-in milik root `seneschal.service.d/20-konfig.conf` (`Environment=`), **tak pernah** berisi rahasia:
  `SENESCHAL_REPO` (repo terdaftar K5, wajib), `SENESCHAL_PROJECT` (`PRJ-n`, wajib), `SENESCHAL_CAIRN_URL`
  (hanya `http://127.0.0.1:<port>`, bukan `localhost`; bawaan `http://127.0.0.1:7420`), `SENESCHAL_INTERVAL_DETIK`
  (5–3600, bawaan 30; jeda SESUDAH langkah selesai), `SENESCHAL_HENTI_DETIK` (1–590, bawaan 540: tunggu langkah
  berjalan saat SIGTERM, di bawah batas stop unit daemon 600 dtk). Salah → keluar 2 `KONFIG_DAEMON_TIDAK_VALID`. Env
  berisi `GH_TOKEN`/`GITHUB_TOKEN`/`CAIRN_TOKEN`/SEMUA `ANTHROPIC_*`/`CLAUDE_CODE_*` → keluar 1 `RAHASIA_DI_ENV`
  (lapis kedua `UnsetEnvironment=`). Perakitan produksi (M5b-5) menambah: `SENESCHAL_AKUN_GITHUB` (login GitHub
  token daemon, wajib), `SENESCHAL_CAIRN_MC2` (`0`/`1`, bawaan 0), `SENESCHAL_SESI_PER_HARI` (0–10000, bawaan 20),
  `SENESCHAL_WORKFLOW_CI` (opsional), `SENESCHAL_AMBANG_MINGGUAN_MAKS` (plafon kuota mingguan, bulat 1–100, bawaan 80),
  `SENESCHAL_PROBE_PER_HARI` (anggaran probe kuota per hari, bulat 0–1000, bawaan 24), `SENESCHAL_LEPAS_BILA_AMBANG_DINAIKKAN` (`0`/`1`, bawaan 0; lihat "Ambang kuota mingguan runtime"). Spool/unit sesi+kotak per slot, direktori `/run/seneschal/jembatan/<slot>`,
  atau user `seneschal-agent-<slot>` (uid unik, dari `/etc/passwd`) belum ada → keluar 1
  `PERAKITAN_TIDAK_LENGKAP` sebelum `daemon.lock` diambil. Server PWA (PR-3) hanya dipasang bila `/run/seneschal/pwa`
  ada; bila ada, user `SENESCHAL_PWA_USER` (bawaan `hermes-pwa`) wajib ada di `/etc/passwd`, dan
  `SENESCHAL_PWA_CGROUP` (opsional, mis. `/system.slice/hermes-client.service`) mengikat peer ke unit PWA (A3). Daemon membuat `log/`, `netral/`, `mirror/` (0700) di
  bawah direktori status.
- **Urutan start (#98, `mulaiDaemon`):** `daemon.lock` → buka status (backoff SQLite sibuk) → alarm status baru
  → satu putaran rekonsiliasi antrean (di-await) → server PWA/jembatan → timer (`langkah()` pertama segera,
  berikutnya `SENESCHAL_INTERVAL_DETIK` sesudah langkah selesai; tak pernah tumpang tindih) → rekonsiliasi start
  di latar (tak tuntas → alarm `REKONSILIASI_START`). Galat rekonsiliasi langkah 4 **ditelan** (dicatat): latar
  mengulangnya sampai tuntas/batas lease lalu alarm; keluar di sini hanya membuat systemd me-restart dengan galat
  sama. Daemon tak menulis `jeda.json`.
- **Henti (review #107):** SIGTERM/SIGINT/**SIGHUP** pertama = henti (juga SELAMA start: yang sudah diambil
  dilepas, tanpa server/timer, keluar 0). Timer berhenti, rekonsiliasi latar di-abort, lalu langkah berjalan +
  latar + server ditunggu dalam SATU anggaran `SENESCHAL_HENTI_DETIK`. Bersih → status ditutup, kunci dilepas,
  keluar 0. Anggaran habis → status/kunci **tidak** dilepas selagi kerja mungkin masih jalan, keluar 1; bin
  selalu `process.exit` sesudah henti, kunci instans (fcntl) dilepas kernel saat proses keluar (tak ada jendela
  dua instans, #98). Sinyal kedua = keluar paksa.
- **Galat global:** `unhandledRejection`/`uncaughtException` dan penjadwal timer yang melempar → SATU baris
  journal `{"kejadian":"daemon_galat_global","kode":…}` (tanpa pesan/stack) dan keluar **70**; `Restart=on-failure`
  menyalakan ulang (maks 5/10 menit). Kode keluar: 0 henti bersih, 1 galat start/henti tak bersih, 2
  konfigurasi, 70 galat global, **13** = Node sendiri: event loop kosong selagi top-level await bin belum
  selesai (mis. `langkah()` menunggu janji yang tak pernah selesai tanpa I/O/timer hidup) — gagal bagi systemd
  (`Restart=on-failure`), di journal tanpa baris `daemon_galat_global`.
- **Credential:** `$CREDENTIALS_DIRECTORY` wajib berawalan `/run/credentials/`; tiap berkas `O_NOFOLLOW`, berkas
  biasa ≤ 4 KiB, satu baris token, pemilik root atau uid daemon, tanpa izin "lain" (`mode & 0o007 = 0`). Tahap
  **m4** mencatat bentuk nyata di VPS (baris `# credential <nama>: <user>:<grup> <mode>` di log matriks daemon)
  dan memeriksa aturan yang sama; bila berbeda, laporkan sebelum m5.
- **Rahasia (S13):** `LoadCredential=github-token:/etc/seneschal/github-token`,
  `cairn-agent-token:/etc/seneschal/cairn-agent-token`, `cairn-system-token:/etc/seneschal/cairn-system-token`
  (semua root:root 0600, direktori root 0700). Daemon membaca **hanya** `$CREDENTIALS_DIRECTORY/<nama>`,
  tak pernah env/argv; token GitHub diteruskan ke `gh` lewat env proses anak (`GH_TOKEN`, titik injeksi
  `KlienGithub`), tidak ke git (env N3a). Unit tanpa `Environment=`/`EnvironmentFile=` (dites).
- **Berkas:** `ProtectSystem=strict`, `ProtectHome=yes`, `PrivateTmp=yes`; tulis **hanya**
  `/var/lib/seneschal` (status §6.2, `daemon.lock` #98, `jeda.json`, SQLite, `mirror/`), `/var/spool/seneschal/sesi`
  (`masuk/` sesi), `/var/spool/seneschal/karantina` (bundle masuk, seneschal 0700, project XFS 1000),
  `/run/seneschal/jembatan` (socket per slot) dan `/run/seneschal/pwa` (opsional: di-bind hanya bila sudah
  ada saat unit start, jadi setelah `seneschal-pwa.conf` + `systemd-tmpfiles --create` daemon **di-restart**);
  `InaccessiblePaths` `/etc/seneschal` (setelah PID 1 memuat credential), `/etc/seneschal-sesi`, `/etc/cairn`,
  `/var/lib/seneschal-spool`. `/var/spool/seneschal/akar` sengaja **read-only, tidak ditutup** (review #101
  W1): daemon membaca `keluar/` (bundle hasil, `root:seneschal` 0750) dan `klon.head` rev/plan (Z18, W2 #111);
  izin berkas menutup sisanya (`akar/`, `akar/<slot>` root 0711; `siap/` `root:<slot>` 0750; `config/` slot
  0700). Log sesi `/var/log/seneschal` dibaca lewat grup.
- **`gh`/git tanpa HOME:** user `seneschal` ber-HOME `/nonexistent` dan unit `ProtectHome=yes`; `KlienGithub`
  membangun env `gh` dari nol, jadi titik masuk (#90) **wajib** mengisi `envTambahan` dengan
  `GH_CONFIG_DIR=/var/lib/seneschal/gh` (dan `XDG_CONFIG_HOME`/`XDG_CACHE_HOME` di bawah `/var/lib/seneschal`)
  selain `GH_TOKEN` dari credential; `Environment=` unit tak sampai ke `gh`.
- **`/proc`:** **tanpa** `ProtectProc=invisible` (L5: pemeriksa peer jembatan/PWA membaca
  `/proc/<pid>/cgroup` milik uid slot/PWA lewat `SO_PEERPIDFD`) dan **tanpa** `ProcSubset=pid` (U2:
  `/proc/pressure`). Tanpa `PrivateUsers` (polkit menilai uid asli) dan tanpa `MemoryDenyWriteExecute` (JIT V8).
- **Jaringan:** `RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6`. AF_UNIX untuk socket jembatan/PWA dan
  D-Bus (`systemctl start/stop` unit sesi, polkit R1); AF_INET/AF_INET6 **perlu** untuk Cairn
  (`127.0.0.1:7420`, loopback) dan GitHub (`gh`/`git` HTTPS ke `api.github.com`/`github.com`). Daemon tidak
  lewat proxy egress: proxy itu khusus API Anthropic milik sesi (N4), dan daemon tak pernah memanggil API
  LLM. `IPAddressDeny` menutup link-local (metadata cloud `169.254.169.254`), multicast, privat, CGNAT, ULA;
  loopback (Cairn, stub DNS `127.0.0.53`) dan internet publik (rentang IP GitHub berubah, tak di-allowlist)
  tetap terbuka.
- **Hidup-mati:** `Restart=on-failure`, `RestartSec=10`, maks 5 start dalam 10 menit (lalu `failed`, bukan
  loop). `KillMode=mixed`; unit daemon `TimeoutStopSec=600` = plafon kendali PWA (`BATAS_SYSTEMCTL_JOB_MS` 540 + 60):
  operasi kendali yang sedang berjalan (stop unit sesi) boleh selesai; unit sesi ada di cgroup sendiri,
  jadi tetap berjalan saat daemon restart (§6.2). `MemoryMax=2G`, heap V8 1 GiB, `TasksMax=256`.
- **Kunci satu-instans (#98):** `daemon.lock` di direktori status (`/var/lib/seneschal`, 0700 milik
  `seneschal`, dibuat tmpfiles) diambil daemon sendiri sebelum membuka status; tak perlu `flock` di unit.
- **Jeda awal:** `jeda.json` tak ada = **terjeda** (§6.2); instalasi baru mulai terjeda sampai pemilik
  `lanjut` dari HP (PWA, U3) atau `seneschal lanjut --status-dir /var/lib/seneschal` sebagai `seneschal`.
- **Polkit R1 (dicek ulang M5b):** `10-seneschal.rules` mengizinkan user `seneschal` HANYA verb
  `start`/`stop` pada `seneschal-sesi-(p1|p2|rev|plan)@<id>.service`; `PenghentiSesiSystemd`/peluncur memakai
  persis itu (`systemctl --no-ask-password start|stop`). Kueri (`list-units`, `show`, `is-active`) tak butuh
  polkit. `NoNewPrivileges=yes` tak mengganggu: keputusan polkit dibuat `polkitd`, bukan proses daemon.

### Penagihan dan kuota langganan (riset ToS `claude -p`, M5b)

Sesi wajib memakai **OAuth langganan** pemilik, tak pernah API berbayar. Yang sudah ditegakkan (deploy):

- **Tanpa `--bare`:** mode bare tak membaca OAuth (rencana hulu: jadi bawaan `-p`). `bangunArgv` tak pernah
  memberinya (dites), biner dipaku 2.1.325 + sha256 (S8), dan claude-palsu matriks menolak argv ber-`--bare`.
  **Setiap upgrade biner** = PR baru + `uji-claude-tiruan.mjs` + matriks ulang (perilaku bawaan bisa berubah).
- **Tanpa variabel penagihan di env:** env claude = allowlist wrapper (`bangunEnv`, dites persis; tanpa
  `ANTHROPIC_API_KEY`/`ANTHROPIC_AUTH_TOKEN`; `ANTHROPIC_BASE_URL` hanya `http://localhost` mode tunnel).
  Lapis kedua: unit kotak, luar, daemon, dan egress `UnsetEnvironment=ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN
  ANTHROPIC_BASE_URL CLAUDE_CODE_OAUTH_TOKEN CLAUDE_CODE_USE_BEDROCK CLAUDE_CODE_USE_VERTEX` (dites), dan
  matriks memeriksa `systemctl show-environment` bersih serta env claude asli (claude-palsu: tanpa API key,
  Bedrock/Vertex, `apiKeyHelper`).
- **Satu-satunya kredensial ke hulu = token OAuth:** proxy egress membuang header klien di luar allowlist
  (termasuk `x-api-key`) dan selalu menyisipkan `Authorization: Bearer <setup-token>` + beta OAuth (dites);
  tahap 5 MS2 menolak token selain format `sk-ant-oat01-…`. Matriks `API_NYATA=1` mengirim `x-api-key`
  palsu dan tetap wajib 200, lalu mencatat header `anthropic-ratelimit-unified-*` (khas langganan) sebagai
  bukti tambahan (tanpa header itu: catatan PERHATIAN untuk pemilik, bukan gagal).
- **Usage credits akun: OFF** (per riset orkestrator). Pemilik memeriksanya ulang di pengaturan akun Claude
  sebelum sesi nyata pertama dan setiap upgrade biner, dan **tidak menyalakannya**: dengan credits menyala,
  pemakaian di atas batas langganan bisa ditagih tanpa terlihat dari host.

Belum ditegakkan (kode daemon/egress; prasyarat M5a2/M5a3/M5b, lihat tabel):

- **Rate limit headless (DITEGAKKAN, M5a2-23 + review #108):** `bacaStream` membaca `rate_limit_event`
  (`status`, `resetsAt` detik epoch, `rateLimitType`; di akar event atau di `rate_limit_info`); hanya
  `status: "rejected"` = limit. Limit + result yang TIDAK benar-benar bersih (exit 0 + `success` kosong,
  `success` berteks "usage limit reached" tanpa keluaran terstruktur yang diwajibkan, `is_error`, keluar non-nol)
  → kode giliran `BATAS_LAJU` (bukan sukses, bukan `KELUARAN_TIDAK_ADA`/`RENCANA_TIDAK_ADA` permanen, bukan
  `HASIL_GAGAL`); aturan sama untuk resume sesudah restart. Siklus daemon: `BATAS_LAJU` tak menghabiskan
  coba/putaran/batas sesi perencana; penjadwal tak memulai sesi apa pun sampai `resetsAt` (tanpa info 30 menit;
  minimal 5 menit berlipat per limit beruntun, plafon 6 jam; plafon total 8 hari) + SATU alarm `BATAS_LAJU` per
  episode; antrean merge (tanpa LLM) tetap jalan. Jeda hanya di memori proses (restart = sesi berikutnya kena
  limit lagi lalu jeda lagi) dan belum tampil di status PWA.
- **Cadangan kuota pemilik (DIGANTIKAN oleh "Ambang kuota mingguan runtime" di bawah; `GET /api/oauth/usage` terbukti 403 untuk setup-token dan TIDAK dipakai daemon; usul di bawah hanya catatan sejarah):** `GET https://api.anthropic.com/api/oauth/usage` (Bearer token OAuth yang sama,
  `anthropic-beta: oauth-2025-04-20`) → `five_hour.utilization`, `seven_day.utilization`; daemon berhenti
  mengambil kerja baru di ambang terkonfigurasi (pemilik kini memakai **40% mingguan** untuk pengembangan).
  Token hanya dipegang egress (L6, `LoadCredential=claude-oauth`); daemon **tidak** membaca token OAuth
  sesi maupun `/etc/seneschal-sesi`. **Usul desain (M5a2-23, perlu keputusan):**
  1. `seneschal-egress` menambah socket baca terpisah `/run/seneschal/kuota/kuota.sock` (root:seneschal
     0660, TIDAK di-bind ke sesi) dengan SATU rute `GET /kuota` yang memanggil
     `GET https://api.anthropic.com/api/oauth/usage` memakai token egress dan mengembalikan HANYA angka
     `{five_hour: {utilization, resets_at}, seven_day: {utilization, resets_at}}` (tanpa header/badan hulu
     lain); cache ≥ 60 dtk di egress (tak bisa dipakai membanjiri hulu).
  2. Daemon membaca socket itu sebelum menjadwalkan (cache sama), dan tak memulai sesi baru bila
     `seven_day.utilization` ≥ ambang (`SENESCHAL_KUOTA_MINGGUAN_PERSEN`, kini 40 untuk pengembangan) atau
     `five_hour` ≥ 90; jeda sampai `resets_at` + satu alarm (jalur yang sama dengan `BATAS_LAJU`).
     Socket tak terjangkau / jawaban rusak → gagal-tertutup (tak memulai sesi) + alarm.
  3. Alternatif tanpa perubahan egress: hanya `rate_limit_event` (reaktif, sudah ditegakkan) — kuota baru
     terlihat saat sudah habis, jadi ambang 40% tak bisa ditegakkan.
  4. **Belum terbukti** token setup-token ber-scope untuk `/api/oauth/usage`: tahap m6 M5b mengeceknya di
     host (gagal-tertutup; 401/403 → pemilik konfirmasi kuota di HP, `KUOTA-DIKONFIRMASI`). Tanpa scope,
     usul 1–2 tak bisa dipakai dan pilihan tinggal 3 + konfirmasi pemilik. Bila bisa,
     `extra_usage.is_enabled` (usage credits) dicek di jawaban yang sama (m6 sudah menggagalkan gerbang bila
     true).
- **Jejak audit dan kedaluwarsa token:** approval, waktu, dan jumlah sesi per hari dicatat (audit); token
  `setup-token` berlaku ±1 tahun (kini ±7 Des 2027; CLI hanya memperingatkan < 10 hari, tak terlihat di
  headless) → alarm pemilik jauh sebelumnya (mis. 30 hari) dari tanggal pemasangan token yang dicatat root
  saat tahap 5.

### Ambang kuota mingguan runtime (header 7 hari egress + probe)

Daemon menahan sesi BARU saat kuota langganan mingguan mencapai ambang, dan menghentikan paksa semua sesi di plafon.
Keputusan pemilik (final): sumber data **hanya** header jawaban hulu yang dicatat proxy egress; `GET /api/oauth/usage`
(403 untuk setup-token) dan `rate_limit_event` di stdout sesi **tidak** dipakai untuk keputusan pelonggaran.

**1. Egress mencatat bacaan (sumber tepercaya).** Jawaban `POST /v1/messages` membawa
`anthropic-ratelimit-unified-7d-utilization` (PECAHAN 0..1, mis. `0.71`), `…-7d-reset` (epoch detik) dan `…-7d-status`
(`GET /api/claude_code/policy_limits` tidak membawanya). Bila KEDUANYA sah (utilisasi: string numerik ≤ 32 karakter dengan eksponen boleh, mis. `1e-05` atau `0.30000000000000004`, di-parse `Number()`, terhingga, 0..1.5; reset: epoch detik bulat dalam [`dibaca` − 1 hari, `dibaca` + 8 hari]), `egress.mjs` (`bacaKuota7d`, `PenulisKuota`) menulis atomik (sementara di direktori yang sama → fsync →
rename) ke `/run/seneschal/kuota/7d.json`, mode 0640:
`{"versi":1,"utilisasi":0.71,"resetsAt":1797000000,"status":"allowed"|null,"dibaca":<ms epoch jam EGRESS saat header tiba>}`.
Direktori dibuat tmpfiles (`d /run/seneschal/kuota 2750 seneschal-egress seneschal -`, setgid: berkas bergrup `seneschal`
tanpa egress menjadi anggota grup itu) dan masuk `ReadWritePaths` unit egress. Jawaban TANPA header sah tak menimpa bacaan
terakhir (hanya menua). Tulis ≤ 1/dtk, yang TERBARU menang. Gagal tulis tak pernah mengganggu proxy: satu baris log
`{"kuota_tulis":"gagal","errno":…}` tanpa nilai/header/token.

**2. Daemon membaca dan menegakkan (gagal-tertutup).** `bacaBerkasKuota` (`penjadwal/kuota.ts`): `O_NOFOLLOW`, `fstat` pada
fd yang sama, wajib berkas biasa milik uid `seneschal-egress` (dari `/etc/passwd`), bergrup grup daemon, mode persis 0640,
≤ 4 KiB, JSON/bentuk/versi/rentang sah, `dibaca` ≤ 60 dtk di masa depan, `resetsAt` dalam [`dibaca` − 1 hari, `dibaca` + 8 hari] (aturan yang sama di sisi egress dan daemon); penolakan apa pun = bacaan gagal. Cache 60 dtk.

| Keadaan | Aturan |
|---|---|
| `tak_terbaca` | 3 percobaan beruntun gagal memperoleh bacaan segar, ATAU bacaan baik terakhir > 5 menit, ATAU isi berkas tak sah (segera), ATAU belum pernah ada bacaan. Sesi baru ditahan (`KUOTA_TAK_TERBACA`) **tanpa kunci manual**: `lanjut` pemilik hanya menghapus jeda manual dan tak melewati gerbang kuota |
| gerbang sebelum sesi baru | bacaan ≤ 5 menit wajib (`UMUR_MULAI_MS`, sama dengan batas `tak_terbaca`; selang baca ulang berkas tetap 60 dtk, `UMUR_SEGAR_MS`); tak segar → baca ulang berkas → SATU probe → baca ulang; probe tanpa bacaan lebih baru = percobaan gagal. Pelepasan jeda lewat saklar ambang-dinaikkan memakai kesegaran yang sama |
| `ambang` | utilisasi ≥ ambang efektif = min(ambang tersimpan, plafon): sesi baru ditahan (`KUOTA_AMBANG`), sesi berjalan boleh selesai. Dilepas hanya oleh bacaan yang `dibaca`-nya SESUDAH `resetsAt` yang dicatat saat masuk dan < ambang. Selama ditahan dan sebelum `resetsAt` TIDAK ada probe (hemat kuota); sesudahnya probe berjalan lagi dengan aturan biasa. Sesudah reset bacaan masih ≥ ambang → tetap ditahan, `resetsAt` jendela baru dicatat |
| plafon | utilisasi ≥ plafon (`SENESCHAL_AMBANG_MINGGUAN_MAKS`) → semua sesi berjalan dihentikan paksa (batalkan sesi proses daemon + stop unit, jalur `henti_paksa`; TANPA menyentuh jeda manual) + audit `henti_plafon` yang melaporkan unit BERHASIL dihentikan (`jumlah`) vs GAGAL (`gagal`); sesi baru tetap ditahan (`ambang`). Plafon dievaluasi SEBELUM ambang dibaca dari DB (galat DB tak melewatkan henti paksa). **Henti paksa TIDAK terpicu selagi bacaan `tak_terbaca`** (tak ada data tepercaya; sesi berjalan dibiarkan selesai, sesi baru ditahan) |
| sesi berjalan | pemantau kuota punya timer SENDIRI ~60 dtk (`PANTAU_KUOTA_MS`, terpisah dari `SENESCHAL_INTERVAL_DETIK` dan dari langkah lambat Cairn/GitHub/probe) yang membaca ulang berkas (cache 60 dtk, tanpa probe) untuk menegakkan plafon dan memperbarui status; timer itu membaca DENGAN PAKSA (melewati cache) agar kadensnya ±60 dtk, bukan sampai ±120 dtk; siklus juga memanggilnya tiap langkah (memakai cache) |
| restart | jeda ambang (`resetsAt`, ambang saat masuk) disimpan di DB daemon, dalam transaksi yang sama dengan audit `masuk_ambang`/`keluar_ambang`, dan dimuat saat start: sesudah deploy/crash/OOM/reboot daemon tetap menahan sesi, tidak memprobe sebelum `resetsAt`, dan tidak menulis audit masuk ganda. Bacaan saat masuk (utilisasi, `resetsAt`, `dibaca`) ikut disimpan: sesudah reboot (`/run` tmpfs, `7d.json` hilang) PWA v4 tetap mendapat balasan sah dengan bacaan itu dan umur sebenarnya. Gagal menyimpan = jeda tetap berlaku di memori (gagal-tertutup), persist dicoba ulang tiap siklus sampai berhasil (audit masuk baru tertulis saat berhasil); jeda tersimpan yang TAK BISA dimuat (galat DB) = keadaan tak dikenal: sesi baru ditahan tanpa probe sampai DB pulih. Status `tak_terbaca` yang sudah diaudit juga disimpan, sehingga tak diaudit ulang tiap restart |

Jeda manual (`jeda.json`) independen: modul kuota tidak pernah menyetel/menghapusnya. Gerbang kuota diperiksa SEBELUM
`harian.catatMulai()`: sesi yang ditahan kuota tidak memakai `SESI_PER_HARI`. Ambang tersimpan di DB daemon (awal 60,
rentang 1..plafon); root menurunkan plafon di bawah nilai tersimpan → ambang efektif = plafon dan status menampilkan keduanya.

**3. Probe.** Dijalankan daemon HANYA bila ada sesi yang akan dimulai dan bacaan tak segar. Satu giliran haiku:
`-p --model haiku --max-turns 1 --tools "" --strict-mcp-config --setting-sources user --no-session-persistence
--output-format stream-json --verbose`, prompt tetap lewat stdin, tanpa repo (`kerja/` kosong: pra tanpa `basis.bundle`),
lewat egress yang SAMA (mode tunnel, token placeholder). Keluaran sesi dibuang dan tak dipakai; hanya header yang dicatat egress.
Prompt, model, dan flag ada di KODE ROOT (`sesi-lib.mjs`: `PROMPT_PROBE`, `MODEL_PROBE`, `ARGV_PROBE`); daemon hanya
menulis `parameter.json` `{"jenis":"probe","model":"haiku","effort":"low","giliran":1,…}` dan `prompt.txt`, dan wrapper
menolak selain itu (`JENIS_TIDAK_VALID` di slot selain `plan`, `MODEL_TIDAK_VALID`, `EFFORT_TIDAK_VALID`,
`GILIRAN_TIDAK_VALID`, `SKEMA_TIDAK_VALID`, `PROMPT_TIDAK_VALID` bila prompt ≠ konstanta).
**Pilihan peluncuran: unit `seneschal-sesi-plan@`/`seneschal-kotak-plan@` yang sudah ada (jenis `probe` hanya sah di
slot `plan`).** Tanpa unit, user, direktori socket egress/jembatan, atau aturan polkit baru; sandbox, kuota XFS slot, dan
`IPAddressDeny` kotak sama dengan perencana; slot `plan` tak berisi repo (pra tak meng-clone tanpa bundle) dan alatnya
dikosongkan flag, jadi probe lebih sempit dari perencana. Paling banyak satu probe (mutex slot per proses + syarat slot
kosong menurut systemd): slot `plan` terisi (perencana jalan) → `SLOT_AKTIF`, probe ditunda. Opsi lain yang ditolak:
slot/unit khusus (menambah user, socket egress, polkit, kuota: permukaan root baru) dan memakai slot `rev`
(bersaing dengan reviewer, yang lebih sering jalan daripada perencana). Sesudah giliran, daemon mengakhiri pohon sesi
(`masuk/akhir` + `start` sekali lagi: wrapper keluar 0, pasca menghapus pohon); gagal = sisa disapu rekonsiliasi M5a3.
Probe memblokir langkah siklus selama berjalan (batas `BATAS_WAKTU_PROBE_MS` 120 dtk); sesudah gerbang lolos, tabel slot dan gerbang sumber daya dibaca ULANG dan keputusan dihitung ulang (tak memakai yang basi). Probe gagal (galat, atau tanpa bacaan lebih baru) → backoff eksponensial 1, 2, 4, 8 … menit (plafon 60 menit; di memori, direset probe berhasil) agar 24 probe tidak habis dalam menit saat gangguan; selama backoff tanpa anggaran dan tanpa hitungan gagal. Di atas backoff berlaku jarak minimum 10 menit antar peluncuran probe (`JEDA_PROBE_MIN_MS`, konstanta tanpa env; juga sesudah probe berhasil), supaya kegagalan start beruntun tak menguras anggaran 24/hari dalam ~30 menit; probe yang ditunda karenanya tanpa anggaran dan tanpa hitungan gagal. Slot `plan` dipegang perencana (proses ini atau unit aktif) → probe DITUNDA tanpa memakai anggaran dan tanpa dihitung gagal; probe tak pernah merebut slot dari perencana (bila keduanya menunggu, probe adalah prasyarat gerbang dan selesai penuh dulu dalam siklus yang sama sebelum perencana dimulai). Pohon sesi probe diakhiri di SEMUA jalur (sukses, timeout/batal lewat `masuk/akhir` + start; start gagal dengan menghapus sisa milik daemon, atau `akhir` bila pra sempat mengunci). Anggaran: `SENESCHAL_PROBE_PER_HARI` (0..1000, bawaan 24; root, tak bisa diubah dari UI), penghitung terpisah
`probe-harian.json` di direktori status (batas hari WIB, tulis atomik + kunci, pola `harian.json`; rusak = habis hari
itu). Habis → tak ada probe → bacaan menua → `tak_terbaca` sesudah 5 menit → sesi baru ditahan (gagal-tertutup).

**4. Audit.** Tabel `audit_kuota` (hanya-tambah; pemicu menolak UPDATE/DELETE; tambahan aditif, `user_version` tetap 1) +
baris journal `catat({kejadian: "kuota_…"})` untuk: `ambang_diubah` (lama, baru, uid peer), `masuk_ambang`,
`keluar_ambang` (sebab `reset` | `ambang_diubah`), `henti_plafon` (jumlah sesi), `tak_terbaca_masuk`/`tak_terbaca_keluar`.
Tanpa rahasia (angka, kode tetap, uid). `henti_plafon` mencatat `jumlah` (berhasil) dan `gagal`; sesi probe tak dihitung sebagai sesi berjalan, dan audit ditulis SEKALI per episode plafon (henti paksa tetap dicoba tiap lintasan), baris baru hanya bila hasilnya berubah material (jumlah dihentikan/gagal/galat daftar; hasil yang gagal ditulis disimpan (hanya yang terbaru) HANYA di memori dan dicoba lagi tiap lintasan plafon tanpa baris ganda, tiap perubahan hasil (termasuk kembali ke hasil lama) dijurnal dalam jatah per episode, dan tulis terlambat ditandai `kuota_audit_pulih`; hilang saat daemon restart, dan dibuang bila episode berakhir: bacaan < plafon atau lewat `resetsAt`), maks 10 baris per episode (memori: sesudah restart satu baris tambahan wajar); episode berakhir oleh bacaan < plafon atau lewat `resetsAt`; bila henti paksa/daftar unit gagal, audit tetap ditulis dengan sebab `daftar_unit_gagal`. Tahap m6 memeriksa `/run/seneschal/kuota` (`seneschal-egress:seneschal` 2750) dan, bila ada, `7d.json` (pemilik/grup/mode 640/bentuk, tanpa mencetak nilai); belum ada = info, bukan gagal.

**5. Tafsiran yang perlu dikonfirmasi pemilik (root `SENESCHAL_LEPAS_BILA_AMBANG_DINAIKKAN`, `0`/`1`, BAWAAN 0 = mati).** Bila `1`: ambang DINAIKKAN di atas utilisasi segar saat jeda ambang → langsung lepas
(audit `keluar_ambang` sebab `ambang_diubah`), dan probe boleh sebelum `resetsAt` bila bacaan terakhir sudah di bawah ambang baru.
Seluruhnya di satu opsi (`lepasBilaAmbangDinaikkan`, `daemon/gerbang-kuota.ts`). Bila `1`, sesudah reboot host (`/run` kosong, tanpa bacaan di memori) izin probe sebelum `resetsAt` memakai bacaan yang tersimpan bersama jeda (ambang dinaikkan di atas ambang saat masuk DAN utilisasi tersimpan < ambang baru); pelepasan tetap menuntut bacaan SEGAR dari probe di bawah ambang. Bila `0` (bawaan): menaikkan ambang tak pernah melepas jeda dan tak pernah mengizinkan probe sebelum `resetsAt`; jeda hanya lepas lewat reset jendela. Bentuk jawaban PWA v4 tak berubah.

**6. PWA v4** (`docs/api-pwa.md` §Kuota mingguan): op `kuota` (baca) dan `atur_ambang` (tulis, `{ambang: 1..plafon}`, laju
kendali, audit dengan uid peer). Bentuk jawaban v1–v3 tak berubah.

**Konfigurasi root** (drop-in `20-konfig.conf`, argumen m5 `AMBANG_MINGGUAN_MAKS=<1..100>`, `PROBE_PER_HARI=<0..1000>`, dan `LEPAS_BILA_AMBANG_DINAIKKAN=<0|1>`;
tanpa argumen = kunci tak ditulis, bawaan daemon 80, 24, dan 0 berlaku, jadi instalasi yang ada tetap jalan). Tahap m6 TIDAK
membaca kunci ini: ambang 40% m6 tetap cadangan SEKALI untuk pemilik (argumen ke-4), bukan ambang runtime daemon.

**Rencana deploy (host yang sudah terpasang).** Tidak ada user, grup, atau paket baru. Yang berubah:

| Berkas | Dipasang oleh | Efek |
|---|---|---|
| `lib/egress.mjs` | MS2 tahap 3 (`install … deploy/lib/…`) | berlaku setelah restart egress (tahap 7) |
| `systemd/seneschal-egress.service` (`ReadWritePaths` + `/run/seneschal/kuota`) | tahap 6 (+ `daemon-reload`) | berlaku setelah restart egress (tahap 7) |
| `tmpfiles.d/seneschal.conf` (`/run/seneschal/kuota` 2750 `seneschal-egress:seneschal`) | tahap 6 (`systemd-tmpfiles --create`), juga m3 | direktori WAJIB ada sebelum egress di-(re)start; egress yang terlanjur start tanpa direktori harus di-restart |
| `lib/sesi-lib.mjs`, `lib/sesi-wrapper.mjs` (jenis `probe`) | tahap 3 | berlaku di giliran sesi berikutnya (tanpa restart) |
| kode orkestrator (`dist/`) + drop-in `20-konfig.conf` | m5 (tahap m4 lebih dulu bila perlu) | daemon baru; start terjeda |

**Verifikasi probe di host (tahap 11, `API_NYATA=1`).** `lib/sesi-lib.mjs` `ARGV_PROBE` belum direkam ulang di `matriks/uji-claude-tiruan.mjs` (alat itu butuh biner claude ter-pin dan tak bisa dijalankan offline/di PR ini); allowlist egress (`JALUR_IZIN`, `BETA_IZIN`, `KUNCI_BODY_IZIN`) direkam dari argv `bangunArgv` ketiga jenis sesi, dan flag probe (`--tools ""`, `--max-turns 1`, `--no-session-persistence`) bisa mengubah body/beta. Karena itu setelah deploy WAJIB satu probe nyata dicek: sesudah tahap 11 (`API_NYATA=1`), jalankan satu probe lewat daemon (atau `matriks-sesi.sh` dengan jenis `probe` di slot `plan`) dan pastikan (a) egress tak menjawab 403/413 (`journalctl -u seneschal-egress`: status 200 untuk `POST /v1/messages`), (b) `/run/seneschal/kuota/7d.json` ada dengan `seneschal-egress:seneschal` mode 0640, JSON `{versi,utilisasi,resetsAt,status,dibaca}`, `resetsAt` dalam [dibaca − 1 hari, dibaca + 8 hari]. Bila 403: tinjau allowlist (PR K6) sebelum `lanjut`; daemon tetap gagal-tertutup.

Urutan: tahap 0 → blok pra-pembaruan → **3 → 6 → 7** → 9 → 10 → 11 → (daemon di-stop selama pembaruan) m4 → **m5** → 12.
Tahap 7 wajib (restart egress), dengan direktori kuota sudah ada dari tahap 6 (tmpfiles WAJIB jalan SEBELUM egress di-(re)start).
Unit egress memakai `ReadWritePaths=… -/run/seneschal/kuota` (awalan `-`): tanpa direktori itu egress TETAP start, tetapi di bawah
`ProtectSystem=strict` jalur itu tetap read-only bagi instans egress tersebut, jadi tulis bacaan gagal (gagal-tertutup: sesi baru
ditahan `KUOTA_TAK_TERBACA`) sampai egress di-restart. Bila egress terlanjur start sebelum direktori ada, jalankan
`systemd-tmpfiles --create` lalu **restart egress**. `sesi-helper.mjs` tak berubah. Egress lama + daemon baru = bacaan tak pernah ada → sesi baru ditahan
`KUOTA_TAK_TERBACA` (gagal-tertutup, bukan galat). Rollback: kode daemon lama (`pulihkan` `.kode`) mengabaikan tabel/berkas
baru; egress baru dengan daemon lama tak berbahaya (hanya menulis berkas yang tak dibaca).

**Prasyarat M5b yang belum terpenuhi (per `main` saat dokumen ini ditulis):**

| Prasyarat | Status / pemilik |
|---|---|
| Titik masuk `seneschal daemon --status-dir` + pemuatan credential dari `$CREDENTIALS_DIRECTORY` | **siklus hidup + credential + konfigurasi ada** (M5a2-22, `src/daemon/masuk.ts`); **perakitan produksi inti ada** (M5b-5 PR-1, `src/daemon/perakitan.ts`: ruang spool Z18, peluncur systemd per slot, klien GitHub/Cairn); **jembatan MCP per slot ada** (PR-2: socket `/run/seneschal/jembatan/<slot>/sock`, kapabilitas pekerja p1/p2, ledger token agent; helper peer C ada, dipasang m3); **server PWA + `henti_paksa` ada** (PR-3: `/run/seneschal/pwa/pwa.sock` bila direktorinya ada, henti paksa = jeda dulu lalu batalkan sesi lalu stop unit) |
| Kunci satu-instans `daemon.lock`, rekonsiliasi saat start | **selesai** #98 (M5a3) + urutan start #107 |
| Shim jembatan mandiri milik root (S7) di `/usr/local/lib/seneschal/bin/seneschal-mcp-shim` | **selesai** #102 (`lib/seneschal-mcp-shim.cjs`); susulan tes #104; dipasang oleh prosedur M5b-3 |
| Prosedur pemasangan M5b untuk Hermes (tahap, jalur pembaruan MS2 #88/#97/#100, matriks, gerbang persetujuan) | bagian "Pemasangan M5b": m1–m6 + rollback (termasuk kode, S6) siap; gerbang kode m5 lolos sejak #111 + #112 + #113 |
| Helper pemeriksa peer jembatan/PWA (C, J1/J4; "Pemeriksa peer produksi") | **ada** (`lib/seneschal-peer.c`), dipasang tahap m3; tanpa helper setiap koneksi jembatan/PWA ditolak (gagal-tertutup), sesi tetap jalan tanpa `mcp__cairn` |
| PWA: grup `hermes-pwa`, `cgroupPwa` unit PWA persis (A3), adaptor `PenyediaPwa` tersambung | MG/MP deploy |
| Akhir pohon sesi sesudah sesi selesai + sapuan pohon sesi selesai/yatim (`src/daemon/pohon.ts`) | **ada** (susulan bug pohon pekerja tak diakhiri) |
| Sapuan M5a3 sisa (sumber kotak yatim, `.hapus-*`) | M5a3 |
| Cairn produksi mendukung field MC2 (`mc2: true`, W2) | deploy Cairn MC-D |
| Token Cairn `agent` + `system` sebagai berkas root 0600 di `/etc/seneschal` | pemilik (saat tahap M5b) |
| Cek ToS/kuota `claude -p` | orkestrator: riset selesai; butir deploy di atas sudah ditegakkan |
| Daemon: `rate_limit_event` + exit 0/`success`/hasil kosong = limit → jeda antrean sampai `resetsAt` + alarm | M5a2/M5a3 (kode daemon) |
| Cadangan kuota mingguan (ambang runtime) | **ada**: header 7 hari dicatat egress + gerbang daemon + probe + PWA v4 (bagian "Ambang kuota mingguan runtime"); `/api/oauth/usage` tidak dipakai |
| Alarm kedaluwarsa token setup-token (±7 Des 2027) dari tanggal pasang yang dicatat root; jejak audit sesi/approval | M5b (deploy: catat tanggal) + daemon (alarm, audit) |
| Usage credits akun tetap OFF | pemilik; gerbang eksplisit tahap m6 (`CREDITS-OFF`), cek ulang tiap upgrade biner |
| Persetujuan pemilik atas laporan MS2 sebelum sesi nyata pertama | pemilik; gerbang eksplisit tahap m6 (`MS2-DISETUJUI`) |
| `envTambahan` `gh`: `GH_CONFIG_DIR`/`XDG_*` di bawah `/var/lib/seneschal` + `GH_TOKEN` dari credential | #90 (titik masuk) |
| Notifikasi bila unit daemon `failed` | **sebagian**: `OnFailure=seneschal-gagal@%n.service` → alarm journal (tahap m3); kanal push ke HP = M6 |
| Matriks unit daemon nyata dengan credential dummy (review #101) | **siap**: tahap m4 (`deploy/matriks/matriks-daemon.sh`); dijalankan Hermes |
| Pengetatan `SystemCallFilter=~@privileged @resources` (daemon memanggil git/gh/systemctl) | dicoba setelah m4 lulus dengan unit apa adanya, sebagai PR terpisah + m4 ulang |

## Matriks uji (MS2, L4)

Dijalankan root setelah pemasangan, **hanya sebelum produksi**: `sh deploy/matriks/matriks-host.sh p1`
(ulang untuk `rev`). Skrip menolak berjalan bila ada unit sesi aktif, karena menurunkan kuota slot
sementara ke 64m; saat keluar kuota dipulihkan ke nilai yang **terpasang** sebelumnya (dibaca dari
`xfs_quota report`; tak terbaca → skrip tidak mulai). Fungsi `cek`/`tolak`/`tidak_ada` ada di
`matriks/matriks-fungsi.sh` (dipakai kedua skrip dan dites vitest): `tolak` memeriksa perintah inti di
balik pembungkus (`sen`, `runuser -u … --`), dan uji tulis memeriksa jalurnya ada lebih dulu sehingga
ENOENT (bind hilang) tidak pernah lulus. Keluaran `ok - …`/`not ok - …`, kode keluar
0 hanya bila semua lulus. Perintah yang tidak ada (kode 127) = **gagal**, bukan "ditolak"; penolakan
polkit dicocokkan dengan pesannya (`Access denied`/`Interactive authentication required`/`not
authorized`; untuk L4 juga "already loaded or has a fragment file"), bukan sekadar kode keluar ≠ 0.

| Bagian | Isi |
|---|---|
| polkit (R1) sebagai `seneschal` | `set-property`, `restart`, `kill`, `reset-failed`, `enable`, `link`, `daemon-reload`, start unit lain, start/stop unit Seneschal yang ada tetapi tak cocok R1 (`var-spool-seneschal.mount`, `seneschal.slice`; penolakan harus dari polkit, bukan "not found"), `systemd-run --unit=seneschal-sesi-<slot>@<uuid>.service -p User=root` (L4), start unit kotak `seneschal-kotak-<slot>@<uuid>` langsung (melewati pra), `systemd-run -p User=root` transient, baca token OAuth → semua gagal; start/stop unit sesi → berhasil |
| Socket (J4) | hanya `seneschal-agent-<slot>` yang bisa masuk `/run/seneschal/jembatan/<slot>` |
| Jaringan dari dalam sesi | hanya `lo`; `1.1.1.1:443`, `169.254.169.254:80`, DNS `api.anthropic.com` gagal; **setiap IP host (semua antarmuka + `IP_PUBLIK`) × setiap port TCP yang listen di host** tak terjangkau (loopback produksi, tailnet, docker, hairpin publik); semua socket abstrak host (`ss -xl`) tak terjangkau; socket daemon host (mis. container runtime, VPN mesh, portmapper) dan bus sistem tak terlihat |
| Proxy egress dari dalam sesi | lewat `api.sock` slot: jalur lain, `count_tokens`, `mcp_servers`, alat `web_fetch`, gambar dari URL, beta di luar allowlist, body bukan JSON → 403 di proxy (tak memakai kuota; potongan ini dites vitest terhadap proxy nyata) |
| Proxy egress | `IP_PUBLIK` = IP keluar host (ifconfig.me dan ipify); `IPAddressDeny` mencakup `IP_PUBLIK` + IP global host (cek cakupan subnet: systemd merampingkan /32 yang tercakup), dan efektif (dibuktikan matriks di host, MS2): UDP `sendto` dari proses yang dipindah sementara (≤ 3 dtk) ke cgroup unit egress ke tiap IP itu → EPERM sinkron dari filter eBPF, kontrol dari luar cgroup terkirim; ControlGroup unit harus persis `/system.slice/seneschal-egress.service` (unit tak aktif → `not ok`, tak ada proses yang ditulis ke cgroup root). Memindahkan proses ke cgroup unit adalah pengecualian disengaja untuk uji ini (bukan model scope/`Delegate=`); TCP tidak dipakai karena SYN yang dibuang eBPF dikirim ulang kernel (timeout, bukan EPERM); opsional `API_NYATA=1` → 200; restart `seneschal-egress`, aktif, `"dns_hulu":"ok"` dari dalam unit (DNS lewat 127.0.0.53), empat `api.sock` `660 seneschal-egress:seneschal-agent-<slot>`; `seneschal` tidak bisa `connect` ke socket egress mana pun |
| Dari dalam unit (`matriks-sesi.sh`, dua giliran) | semua perintah uji ada; daftar jalur tak terjangkau dibaca dari drop-in terpasang (satu sumber, ≥ 20 jalur); cgroup namespace sendiri, `/sys/fs/cgroup/system.slice` tak ada, `cgroup.procs` hanya proses sesi, `/sys/fs/cgroup` read-only; `/var` hanya `spool` dan `tmp`, `/var/tmp` kosong read-only, jalur host tambahan tak terbaca; hanya antarmuka `lo`, koneksi keluar gagal; bukan root, `NoNewPrivs`, kapabilitas kosong, seccomp, userns bukan init, PID 1 = tini, `/proc` hanya proses sesi; rahasia/state tak terbaca; spool hanya sesi ini; `masuk` tak terlihat (tak di-bind, MS1b-8), tulis `settings.json`/`skills` gagal, hapus titik bind gagal, tulis `kerja` berhasil, cwd read-only; HOME/`/tmp`/`/dev/shm` tmpfs, `~/.bashrc` giliran 1 tak terlihat di giliran 2; penanda `/dev/shm` dan segmen SysV host tak terlihat; `/dev/vsock` tak ada dan `AF_VSOCK` ditolak; `unshare -U/-n` gagal; tanpa bus sistem, `systemd-run -p User=root` dan `systemctl start` gagal (L4); socket hanya jembatan + egress slot (egress slot lain tak terlihat); tanpa kredensial sama sekali (`CREDENTIALS_DIRECTORY` kosong, `/run/credentials` kosong, `/etc/seneschal-sesi` tak terjangkau); kuota → `ENOSPC`, `chproj 0` gagal |
| Penguncian pohon | `sesi/<id>` = `root:seneschal 0750` setelah giliran; `mv` pohon oleh `seneschal` ditolak (sticky) |
| Wrapper asli (giliran 3) | drop-in instance mem-bind `matriks-claude-palsu.sh` ke `/usr/local/lib/seneschal/claude/bin/claude`; ExecStart asli: `periksaBindRo` pada mountinfo nyata, argv (`--setting-sources user`, `--mcp-config` = `siap/mcp.json` milik root dari templat, `--resume`), stdin = salinan root `siap/prompt.txt`, `masuk/mcp.json` jahat diabaikan, cwd netral, PPID 1, hanya placeholder tunnel (tanpa token nyata), env tanpa variabel systemd, `.claude.json`/`rules/`/`session-env/` tertanam dihapus, transkrip `projects/` tetap, `settings.json` read-only |
| Sisi host setelah giliran | status `success` tiga baris, stream `root:seneschal 0640` |
| Akhir sesi | `masuk/akhir` + start → wrapper keluar 0, pohon sesi terhapus, tanpa sisa `.hapus-<id>-*` (glob) |
| `siap/` buatan daemon | sesi kedua dengan `siap/` dibuat `seneschal` di `<id>` sebelum giliran pertama → start gagal, stderr helper `POHON_TIDAK_VALID` (`<id>` milik daemon hanya boleh berisi `masuk/`) |
| Symlink daemon sebelum giliran pertama (W1 MS1b-5) | `config/settings.json` → berkas uji dan `config` → direktori uji di `/etc/seneschal-uji-<uuid>` → start gagal, `POHON_TIDAK_VALID`, berkas/direktori uji **tidak** tercipta, kotak tak pernah start |
| Lintas slot + restart tanpa pra (W1 r2) | kotak slot ini tidur (drop-in instance matriks); daemon menulis `akhir` lalu start slot lain dengan id sama → `SLOT_BEDA`, pohon slot ini tetap ada, `akar/<lain>/<id>` tak tercipta; pohon `<id>` dihapus (simulasi root) dan ditanam ulang daemon dengan symlink ke `/etc/seneschal-uji-<uuid>`, lalu `start --job-mode=restart-dependencies` unit luar → kotak di-restart tanpa pra (`InvocationID` berubah), **tak ada inode tercipta**, dan `masuk` yang ditanam sebagai symlink ke `/etc` tak ada di namespace kotak; stop unit luar menghentikan kotak |
| Clone Z15 (hanya `rev`, bagian 9) | bundle valid → `HEAD` clone = ujung ref, symlink PR jadi berkas biasa, `klon.selesai` root 0400; bundle berprasyarat (`list-heads` lolos, `fetch` gagal sesudah `init`) → `KLON_GAGAL` dua kali berturut-turut, tanpa `.git` sisa, tanpa penanda, tanpa `.klon-*` (juga staging `akar/rev/.klon-<id>-*`, #116); unit luar `IPAddressDeny` = `0.0.0.0/0 ::/0` dan `RestrictAddressFamilies` = `AF_UNIX`, dan instance uji (pra/pasca dikosongkan, `ExecStart` = python UDP ke `IP_PUBLIK`) lewat `systemctl start --wait` (root) keluar 0 + penanda `ditolak` di `/run` = socket IP ditolak dari konteks unit luar (#116: bukan `ExecMainCode`, yang hilang karena unit luar `CollectMode=inactive-or-failed` di-GC sesudah sukses) |

Perilaku Claude §4.3 (`CLAUDE.md`/skill/agents/commands/rules/`.mcp.json` di `--add-dir` tidak dimuat) dan
mode tunnel diuji `uji-claude-tiruan.mjs` terhadap biner ter-pin (tahap 10 MS2), bukan skrip ini.

## Urutan pemasangan MS2 (bahan prompt Hermes)

**Aturan pakai** (pola runbook deploy: blok bertahap, urut, dijalankan apa adanya):

- Semua sebagai root. Jalankan **satu blok per kali, urut, apa adanya**; hanya placeholder `__TS__` (dicetak
  tahap 0), `__SHA__`/`__IP__` (tahap 0), `__N__` (tahap 8), `__REPO_LAIN__` (semua blok tahap 5), dan `__DIR_RAHASIA__` (hanya varian `--dari` tahap 5) yang diganti. Placeholder yang lupa diganti →
  `GAGAL: placeholder …`. Tiap blok adalah subshell `( set -eu; umask 022 … )`: galat menghentikan
  blok, bukan shell Hermes. Logika tiap tahap ada di `deploy/ms2/pasang.sh` (+ `fungsi.sh`, dites vitest),
  yang memverifikasi checkout = `SHA` dan bersih sebelum apa pun.
- Setiap galat mencetak `GAGAL: …` (keluar tak terduga juga, lewat trap). **Jangan** memperbaiki dengan perintah
  manual; laporkan keluarannya. Rollback hanya bila pemilik memintanya.
- Blok yang selesai mencetak `TAHAP <n> OK` (dicatat di `/root/seneschal-ms2-<TS>.tahap`); tahap 12 mencetak
  ringkasan untuk dibaca dari HP. Log tahap 10–11 di `/root/seneschal-ms2-<TS>-*.log`.
- Checkout di `/var/tmp/seneschal-ms2-<TS>.<acak>/co` (bukan `/tmp`, yang tmpfs), dihapus di tahap 12.
  `pasang.sh` menolak berjalan bila induk, checkout, atau `.git` bukan milik root tanpa tulis g/o, ada berkas
  milik non-root di checkout, atau checkout ≠ `SHA`/tidak bersih.

**Nilai dari pemilik:** `REPO_LAIN` (untuk `__REPO_LAIN__`, tahap 5: repo privat lain milik pemilik berformat `owner/nama`
yang **tidak boleh** terjangkau token GitHub daemon; harus repo sungguhan, bukan nama karangan), `SHA` (commit `main` yang disetujui, 40 heks), `IP_HARAP` (IP publik host; saat
cutover `<IP_HOST>`, jangan disalin buta), token OAuth (`claude setup-token`), token GitHub daemon.

**Tahap 0 — variabel dan checkout.** Repo PUBLIK: clone sebagai root (tanpa kredensial dan tanpa prompt;
bila clone gagal, skrip berhenti gagal-tertutup). Direktori induk dibuat `mktemp -d` (nama acak, atomik, milik root 0755): jalur yang bisa
ditebak dari argv `git clone` di `/proc` tak bisa ditanam lebih dulu oleh user lokal. Semua git memakai
`-c safe.directory=` (daftar dikosongkan: cek kepemilikan berlaku walau ada `safe.directory=*` global), tanpa
fsmonitor/hook. Galat menghapus direktori itu.
```sh
(
set -eu
umask 022
cd /root
SHA=__SHA__
IP_HARAP=__IP__
case "$SHA $IP_HARAP" in *__*) echo "GAGAL: placeholder __SHA__/__IP__ belum diganti"; exit 1 ;; esac
REMOTE=https://github.com/adamramadhn/seneschal-oss
TS=$(date -u +%Y%m%dT%H%M%SZ)
ENVF=/root/seneschal-ms2-$TS.env
echo "$SHA" | grep -Eq '^[0-9a-f]{40}$' || { echo "GAGAL: SHA bukan 40 heks"; exit 1; }
echo "$IP_HARAP" | grep -Eq '^[0-9]{1,3}(\.[0-9]{1,3}){3}$' || { echo "GAGAL: IP_HARAP bukan IPv4"; exit 1; }
[ ! -e "$ENVF" ] || { echo "GAGAL: $ENVF sudah ada"; exit 1; }
B=$(mktemp -d "/var/tmp/seneschal-ms2-$TS.XXXXXXXX") || { echo "GAGAL: mktemp di /var/tmp"; exit 1; }
CO=$B/co
gagal() { echo "GAGAL: $*; $B dihapus"; rm -rf "$B"; exit 1; }
chmod 0755 "$B" || gagal "chmod $B"
G="git -c safe.directory= -c core.fsmonitor= -c core.hooksPath=/dev/null"
GIT_TERMINAL_PROMPT=0 GIT_ASKPASS= SSH_ASKPASS= timeout 300 $G clone --quiet --no-checkout "$REMOTE" "$CO" ||
  gagal "clone gagal (jaringan atau GitHub tak terjangkau; repo publik, tanpa kredensial); laporkan ke pemilik"
[ "$(stat -c %u "$B") $(stat -c %u "$CO")" = "0 0" ] || gagal "$B/$CO bukan milik root"
$G -C "$CO" checkout --quiet --detach "$SHA" || gagal "SHA tidak ada di repo"
[ "$($G -C "$CO" rev-parse HEAD)" = "$SHA" ] || gagal "HEAD checkout bukan SHA"
$G -C "$CO" merge-base --is-ancestor "$SHA" origin/main || gagal "SHA bukan bagian dari main"
(umask 077 && printf "TS='%s'\nSHA='%s'\nB='%s'\nCO='%s'\nIP_HARAP='%s'\n" "$TS" "$SHA" "$B" "$CO" "$IP_HARAP" >"$ENVF") ||
  gagal "tulis $ENVF"
echo "TS=$TS B=$B"
echo "TAHAP 0 OK" | tee -a "/root/seneschal-ms2-$TS.tahap"
)
```

**Tahap 1 — prasyarat.** systemd ≥ 257, Node ≥ 22.15 (`process.execve`), `tini` + `xfsprogs`: `apt-get -s` dulu, ditolak bila ada `Remv` atau upgrade paket terpasang, lalu
`apt-get install --no-install-recommends` (`NEEDRESTART_SUSPEND=1`; `xfsprogs` memicu `update-initramfs`,
jadi `/boot` harus punya ≥ 200 MiB kosong); alat tahap berikut (`bwrap`, `unshare`,
`curl`, `gh`, `ip`, `ss`, `python3`, …), `fs.protected_hardlinks=1`, `df -h /`. `systemd-oomd` **tidak**
dipasang (keputusan pemilik 7 Des 2026).
```sh
(
set -eu
umask 022
cd /root
E=/root/seneschal-ms2-__TS__.env
case $E in *__*) echo "GAGAL: placeholder __TS__ belum diganti"; exit 1 ;; esac
[ -r "$E" ] || { echo "GAGAL: $E tidak ada (tahap 0?)"; exit 1; }
. "$E"
B=${B:-} CO=${CO:-}
[ -n "$B" ] || { echo "GAGAL: B kosong di $E (berkas variabel lama? ulangi tahap 0)"; exit 1; }
[ -d "$B" ] && [ ! -L "$B" ] && [ "$(stat -c '%u %a' "$B")" = "0 755" ] || { echo "GAGAL: $B hilang atau bukan root 0755"; exit 1; }
[ -d "$CO" ] || { echo "GAGAL: checkout $CO tidak ada"; exit 1; }
sh "$CO/deploy/ms2/pasang.sh" "$E" 1
echo "TAHAP 1 OK" | tee -a "/root/seneschal-ms2-$TS.tahap"
)
```
**Tahap 2 — user dan grup** `seneschal`, `seneschal-agent-{p1,p2,rev,plan}` (grup tambahan `seneschal-agent`, tak
dipakai untuk izin; J4), `seneschal-egress`.
```sh
(
set -eu
umask 022
cd /root
E=/root/seneschal-ms2-__TS__.env
case $E in *__*) echo "GAGAL: placeholder __TS__ belum diganti"; exit 1 ;; esac
[ -r "$E" ] || { echo "GAGAL: $E tidak ada (tahap 0?)"; exit 1; }
. "$E"
B=${B:-} CO=${CO:-}
[ -n "$B" ] || { echo "GAGAL: B kosong di $E (berkas variabel lama? ulangi tahap 0)"; exit 1; }
[ -d "$B" ] && [ ! -L "$B" ] && [ "$(stat -c '%u %a' "$B")" = "0 755" ] || { echo "GAGAL: $B hilang atau bukan root 0755"; exit 1; }
[ -d "$CO" ] || { echo "GAGAL: checkout $CO tidak ada"; exit 1; }
sh "$CO/deploy/ms2/pasang.sh" "$E" 2
echo "TAHAP 2 OK" | tee -a "/root/seneschal-ms2-$TS.tahap"
)
```
**Tahap 3 — berkas milik root:** `deploy/lib/*`, berkas `deploy/matriks/` untuk dalam unit (termasuk
`matriks-daemon.sh`, M5b), shim jembatan S7 (#102) ke `/usr/local/lib/seneschal/bin/seneschal-mcp-shim` (root
0755, induk root 0755), `deploy/claude/{settings.json,CLAUDE.md}`, direktori netral, README.
```sh
(
set -eu
umask 022
cd /root
E=/root/seneschal-ms2-__TS__.env
case $E in *__*) echo "GAGAL: placeholder __TS__ belum diganti"; exit 1 ;; esac
[ -r "$E" ] || { echo "GAGAL: $E tidak ada (tahap 0?)"; exit 1; }
. "$E"
B=${B:-} CO=${CO:-}
[ -n "$B" ] || { echo "GAGAL: B kosong di $E (berkas variabel lama? ulangi tahap 0)"; exit 1; }
[ -d "$B" ] && [ ! -L "$B" ] && [ "$(stat -c '%u %a' "$B")" = "0 755" ] || { echo "GAGAL: $B hilang atau bukan root 0755"; exit 1; }
[ -d "$CO" ] || { echo "GAGAL: checkout $CO tidak ada"; exit 1; }
sh "$CO/deploy/ms2/pasang.sh" "$E" 3
echo "TAHAP 3 OK" | tee -a "/root/seneschal-ms2-$TS.tahap"
)
```
**Tahap 4 — biner `claude` ter-pin.** Sumber = npm global root
`/usr/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe` (2.1.325, biner yang merekam allowlist proxy
dan diuji). Urutan: sha256 sumber = `deploy/claude/claude-2.1.325.sha256` → `install` ke
`/usr/local/lib/seneschal/claude/bin/claude` (induk 0755) → sha256 tujuan → setiap komponen jalur milik root,
o+rx, tanpa tulis g/o → baru `--version` = `2.1.325 (Claude Code)`. Biner belum terverifikasi tak pernah
dijalankan. npm global bisa diperbarui pemakai lain; sesi memakai salinan ini; pembaruan versi = PR baru
(rekam ulang allowlist, sha256 baru, `uji-claude-tiruan.mjs` lulus).
```sh
(
set -eu
umask 022
cd /root
E=/root/seneschal-ms2-__TS__.env
case $E in *__*) echo "GAGAL: placeholder __TS__ belum diganti"; exit 1 ;; esac
[ -r "$E" ] || { echo "GAGAL: $E tidak ada (tahap 0?)"; exit 1; }
. "$E"
B=${B:-} CO=${CO:-}
[ -n "$B" ] || { echo "GAGAL: B kosong di $E (berkas variabel lama? ulangi tahap 0)"; exit 1; }
[ -d "$B" ] && [ ! -L "$B" ] && [ "$(stat -c '%u %a' "$B")" = "0 755" ] || { echo "GAGAL: $B hilang atau bukan root 0755"; exit 1; }
[ -d "$CO" ] || { echo "GAGAL: checkout $CO tidak ada"; exit 1; }
sh "$CO/deploy/ms2/pasang.sh" "$E" 4
echo "TAHAP 4 OK" | tee -a "/root/seneschal-ms2-$TS.tahap"
)
```
**Tahap 5 — token.** Isi token tak pernah dicetak, ditempel di perintah, atau masuk riwayat shell. Hermes
menaruh salinan dari kanal rahasianya (vault/berkas dari pemilik) di `/root/seneschal-ms2-oauth.tmp` dan
`/root/seneschal-ms2-github.tmp` (root 0600, mis. `install -m 0600` dari berkas vault). **Opsi orkestrator:**
salinan dari pemilik disiapkan orkestrator di `__DIR_RAHASIA__/{oauth,github}` (direktori rahasia di home pengguna `agent`; milik `agent` 0600,
direktori 0700); jalankan blok varian `--dari` di bawah: skrip hanya **membaca** keduanya ke salinan `/root`
(dibuka tanpa mengikuti symlink, diperiksa: direktori 0700 dan berkas biasa tanpa izin g/o, milik `agent`,
≤ 4 KiB) dan **tidak** menghapus/`shred` apa pun di `/home/agent` (symlink bisa mengarahkan `shred` ke berkas
lain); orkestrator yang menghapus sumbernya setelah tahap 5. Skrip lalu memeriksa
format dan seluruh izin GitHub **memakai salinan**, memasang ke tujuan **hanya bila semua lulus**, lalu
`shred -u` kedua salinan. **Mengulang tahap 5 setelah token terpasang** (mis. MS2 diulang dari tahap 0 dengan SHA baru)
tanpa salinan/sumber: pakai blok "Tahap 5 (ulang; token sudah terpasang)" di bawah — hanya memeriksa berkas terpasang
(mode, format, izin GitHub); blok pertama dan varian `--dari` butuh salinan/sumber.
- GAGAL sebelum pemasangan **meninggalkan salinan** di `/root` (sengaja, agar bisa diperiksa/diulang): ulangi
  tahap 5 dengan salinan baru, atau `shred -u /root/seneschal-ms2-*.tmp` bila batal.
- `shred` di ext4 ber-journal (dan SSD) tidak menjamin data terhapus secara fisik; perlindungan utamanya izin
  root 0600 dan pencabutan token bila host diragukan.
- **OAuth** (K1, L6) → `/etc/seneschal-sesi/claude-oauth` root 0600, direktori root 0700; dimuat hanya oleh
  `seneschal-egress.service` (`LoadCredential=`). Isi = satu token `sk-ant-oat01-…` (20–400 karakter), boleh
  satu newline akhir. Catat tanggal pembuatan (berlaku satu tahun).
- **GitHub daemon** (K5) → `/etc/seneschal/github-token` **root:root 0600**, direktori root 0700. Daemon (M5b)
  memuatnya lewat `LoadCredential=`, jadi user `seneschal` dan subprosesnya tak bisa membaca berkas langsung;
  sesi dan proxy: `InaccessiblePaths=/etc/seneschal`. Fine-grained (`github_pat_…`), repo `seneschal-oss` +
  `hermes-client-oss` saja: Contents RW, Pull requests RW, Actions read, Commit statuses read; **tanpa
  Workflows/Administration**. **Tanpa Checks**: izin Checks tidak tersedia untuk fine-grained PAT (hanya
  GitHub App; `check-runs` → 403 `Resource not accessible by personal access token`), jadi gerbang CI memakai
  Actions API (§10.3 S14). Dicek tanpa operasi tulis (`gh api` dengan `GH_TOKEN` env sementara) untuk
  **kedua** repo (publik, jadi 200 hanya membuktikan token VALID, bukan hak tulisnya; Contents RW/Pull requests RW/Actions read per repo `-oss` ditegaskan pemilik di pengaturan token): repo, `commits/HEAD` (Contents), `pulls` (Pull requests), `actions/runs?head_sha=<SHA>`
  (Actions), status `commits/HEAD` (Commit statuses) → 200; repo privat lain → 404 (repo lama pra-migrasi tak dipersyaratkan 404: dicabut belakangan, setelah pemasangan ini). Repo itu dibaca dari env **`SENESCHAL_CEK_REPO_LAIN`** (`owner/nama`,
  `^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$`), nilainya `__REPO_LAIN__` dari pemilik: repo privat sungguhan yang tak boleh
  terjangkau token. Tak ada nilai bawaan (repo karangan selalu 404 sehingga cek jadi hampa); env kosong atau salah
  format → `GAGAL` di awal tahap 5, sebelum salinan/pemasangan apa pun, tanpa mencetak nilainya. Blok tahap 5
  menyetelnya lewat awalan perintah (`SENESCHAL_CEK_REPO_LAIN="$R" sh …`), jadi tetap sampai ke `pasang.sh`
  walau env induk dibuang (`sudo`, `env -i`, pembungkus).
  Workflows/Administration = pernyataan pemilik.
```sh
(
set -eu
umask 022
cd /root
E=/root/seneschal-ms2-__TS__.env
case $E in *__*) echo "GAGAL: placeholder __TS__ belum diganti"; exit 1 ;; esac
R=__REPO_LAIN__
case $R in *__*) echo "GAGAL: placeholder __REPO_LAIN__ belum diganti"; exit 1 ;; esac
[ -r "$E" ] || { echo "GAGAL: $E tidak ada (tahap 0?)"; exit 1; }
. "$E"
B=${B:-} CO=${CO:-}
[ -n "$B" ] || { echo "GAGAL: B kosong di $E (berkas variabel lama? ulangi tahap 0)"; exit 1; }
[ -d "$B" ] && [ ! -L "$B" ] && [ "$(stat -c '%u %a' "$B")" = "0 755" ] || { echo "GAGAL: $B hilang atau bukan root 0755"; exit 1; }
[ -d "$CO" ] || { echo "GAGAL: checkout $CO tidak ada"; exit 1; }
SENESCHAL_CEK_REPO_LAIN="$R" sh "$CO/deploy/ms2/pasang.sh" "$E" 5 /root/seneschal-ms2-oauth.tmp /root/seneschal-ms2-github.tmp
echo "TAHAP 5 OK" | tee -a "/root/seneschal-ms2-$TS.tahap"
)
```
Varian `--dari` (sumber disiapkan orkestrator; ganti hanya `__TS__`, `__DIR_RAHASIA__`, dan `__REPO_LAIN__`):
```sh
(
set -eu
umask 022
cd /root
E=/root/seneschal-ms2-__TS__.env
case $E in *__*) echo "GAGAL: placeholder __TS__ belum diganti"; exit 1 ;; esac
R=__REPO_LAIN__
case $R in *__*) echo "GAGAL: placeholder __REPO_LAIN__ belum diganti"; exit 1 ;; esac
D=__DIR_RAHASIA__
case $D in *__*) echo "GAGAL: placeholder __DIR_RAHASIA__ belum diganti"; exit 1 ;; esac
[ -r "$E" ] || { echo "GAGAL: $E tidak ada (tahap 0?)"; exit 1; }
. "$E"
B=${B:-} CO=${CO:-}
[ -n "$B" ] || { echo "GAGAL: B kosong di $E (berkas variabel lama? ulangi tahap 0)"; exit 1; }
[ -d "$B" ] && [ ! -L "$B" ] && [ "$(stat -c '%u %a' "$B")" = "0 755" ] || { echo "GAGAL: $B hilang atau bukan root 0755"; exit 1; }
[ -d "$CO" ] || { echo "GAGAL: checkout $CO tidak ada"; exit 1; }
SENESCHAL_CEK_REPO_LAIN="$R" sh "$CO/deploy/ms2/pasang.sh" "$E" 5 --dari "$D" agent
echo "TAHAP 5 OK" | tee -a "/root/seneschal-ms2-$TS.tahap"
)
```
Tahap 5 (ulang; token sudah terpasang — hanya pemeriksaan, tanpa salinan/sumber; ganti hanya `__TS__` dan `__REPO_LAIN__`):
```sh
(
set -eu
umask 022
cd /root
E=/root/seneschal-ms2-__TS__.env
case $E in *__*) echo "GAGAL: placeholder __TS__ belum diganti"; exit 1 ;; esac
R=__REPO_LAIN__
case $R in *__*) echo "GAGAL: placeholder __REPO_LAIN__ belum diganti"; exit 1 ;; esac
[ -r "$E" ] || { echo "GAGAL: $E tidak ada (tahap 0?)"; exit 1; }
. "$E"
B=${B:-} CO=${CO:-}
[ -n "$B" ] || { echo "GAGAL: B kosong di $E (berkas variabel lama? ulangi tahap 0)"; exit 1; }
[ -d "$B" ] && [ ! -L "$B" ] && [ "$(stat -c '%u %a' "$B")" = "0 755" ] || { echo "GAGAL: $B hilang atau bukan root 0755"; exit 1; }
[ -d "$CO" ] || { echo "GAGAL: checkout $CO tidak ada"; exit 1; }
SENESCHAL_CEK_REPO_LAIN="$R" sh "$CO/deploy/ms2/pasang.sh" "$E" 5
echo "TAHAP 5 OK" | tee -a "/root/seneschal-ms2-$TS.tahap"
)
```

**Tahap 6 — systemd, tmpfiles, polkit** (unit luar `seneschal-sesi-*` + drop-in `10-luar.conf`, unit kotak `seneschal-kotak-*` + drop-in sandbox, slice, unit egress — belum dinyalakan; drop-in sandbox lama di `seneschal-sesi-.service.d` dibuang),
`daemon-reload`. polkitd memuat ulang aturan otomatis.
```sh
(
set -eu
umask 022
cd /root
E=/root/seneschal-ms2-__TS__.env
case $E in *__*) echo "GAGAL: placeholder __TS__ belum diganti"; exit 1 ;; esac
[ -r "$E" ] || { echo "GAGAL: $E tidak ada (tahap 0?)"; exit 1; }
. "$E"
B=${B:-} CO=${CO:-}
[ -n "$B" ] || { echo "GAGAL: B kosong di $E (berkas variabel lama? ulangi tahap 0)"; exit 1; }
[ -d "$B" ] && [ ! -L "$B" ] && [ "$(stat -c '%u %a' "$B")" = "0 755" ] || { echo "GAGAL: $B hilang atau bukan root 0755"; exit 1; }
[ -d "$CO" ] || { echo "GAGAL: checkout $CO tidak ada"; exit 1; }
sh "$CO/deploy/ms2/pasang.sh" "$E" 6
echo "TAHAP 6 OK" | tee -a "/root/seneschal-ms2-$TS.tahap"
)
```
**Tahap 7 — proxy egress + `IPAddressDeny` IP host.** IP publik dua sumber (ifconfig.me, ipify) harus =
`IP_HARAP`; IPv6 `temporary` → berhenti; drop-in `20-ip-host.conf`; enable + **restart**; lalu tunggu ≤ 20 dtk
sampai empat `api.sock` **baru** (mtime ≥ waktu restart; socket basi tak dihitung), lalu setelah jeda 3 dtk
(> `RestartSec`) unit masih aktif dengan `MainPID` yang sama seperti tepat setelah restart (tanpa crash/restart
sendiri), selain itu `GAGAL: egress tidak siap` + 20 baris journal.
**Bila IP host berubah** (IPv4 publik baru setelah stop/start instance, alamat global baru, mis. bridge
docker): ulangi tahap 7 **hanya saat tak ada unit sesi aktif** (`systemctl list-units 'seneschal-sesi-*@*'`
kosong), karena restart egress memutus aliran semua slot. Tidak ada pemicu otomatis; risikonya rendah karena
host hulu dikunci di kode (`api.anthropic.com`, TLS terverifikasi) dan daftar ini lapis kedua proxy.
```sh
(
set -eu
umask 022
cd /root
E=/root/seneschal-ms2-__TS__.env
case $E in *__*) echo "GAGAL: placeholder __TS__ belum diganti"; exit 1 ;; esac
[ -r "$E" ] || { echo "GAGAL: $E tidak ada (tahap 0?)"; exit 1; }
. "$E"
B=${B:-} CO=${CO:-}
[ -n "$B" ] || { echo "GAGAL: B kosong di $E (berkas variabel lama? ulangi tahap 0)"; exit 1; }
[ -d "$B" ] && [ ! -L "$B" ] && [ "$(stat -c '%u %a' "$B")" = "0 755" ] || { echo "GAGAL: $B hilang atau bukan root 0755"; exit 1; }
[ -d "$CO" ] || { echo "GAGAL: checkout $CO tidak ada"; exit 1; }
sh "$CO/deploy/ms2/pasang.sh" "$E" 7
echo "TAHAP 7 OK" | tee -a "/root/seneschal-ms2-$TS.tahap"
)
```
**Tahap 8 — spool XFS berkuota.** Ganti `<n>` (GiB). Bila image belum ada: `<n>` GiB ≤ ruang kosong root fs
dikurangi 20% ukurannya (`df -B1`), selain itu GAGAL dengan `<n>` maksimum. Image dibuat dengan nama sementara
lalu di-rename, jadi `fallocate` ENOSPC tidak meninggalkan image setengah jadi (cukup ulangi dengan `<n>` lebih
kecil; sisa `.baru` dari putus keras dibuang di awal tahap); `mkfs.xfs` tanpa `-f`.
```sh
(
set -eu
umask 022
cd /root
E=/root/seneschal-ms2-__TS__.env
case $E in *__*) echo "GAGAL: placeholder __TS__ belum diganti"; exit 1 ;; esac
[ -r "$E" ] || { echo "GAGAL: $E tidak ada (tahap 0?)"; exit 1; }
. "$E"
B=${B:-} CO=${CO:-}
[ -n "$B" ] || { echo "GAGAL: B kosong di $E (berkas variabel lama? ulangi tahap 0)"; exit 1; }
[ -d "$B" ] && [ ! -L "$B" ] && [ "$(stat -c '%u %a' "$B")" = "0 755" ] || { echo "GAGAL: $B hilang atau bukan root 0755"; exit 1; }
[ -d "$CO" ] || { echo "GAGAL: checkout $CO tidak ada"; exit 1; }
N=__N__
case $N in '' | *[!0-9]*) echo "GAGAL: ganti __N__ dengan ukuran spool GiB (angka)"; exit 1 ;; esac
sh "$CO/deploy/ms2/pasang.sh" "$E" 8 "${N}G"
echo "TAHAP 8 OK" | tee -a "/root/seneschal-ms2-$TS.tahap"
)
```
**Tahap 9 — verifikasi statis.** `systemd-analyze verify --recursive-errors=no` unit luar, unit kotak, slice,
egress, mount spool tanpa keluaran (peringatan unit dependensi host, mis. `xfs_scrub_all` bawaan xfsprogs lewat
`timers.target`, diabaikan; unit Seneschal tetap diperiksa); `DropInPaths` unit luar persis `10-luar.conf` dan
kotak persis `10-sandbox.conf`, tanpa drop-in instance sisa (matriks lama memasang `ExecStart=` di drop-in
instance unit sesi, yang kini akan jalan sebagai root tanpa sandbox; tahap 6 menghapusnya); skor
`systemd-analyze security` unit **kotak** dicatat (unit luar sengaja root tanpa namespace). GAGAL:
**laporkan, jangan perbaiki**.
```sh
(
set -eu
umask 022
cd /root
E=/root/seneschal-ms2-__TS__.env
case $E in *__*) echo "GAGAL: placeholder __TS__ belum diganti"; exit 1 ;; esac
[ -r "$E" ] || { echo "GAGAL: $E tidak ada (tahap 0?)"; exit 1; }
. "$E"
B=${B:-} CO=${CO:-}
[ -n "$B" ] || { echo "GAGAL: B kosong di $E (berkas variabel lama? ulangi tahap 0)"; exit 1; }
[ -d "$B" ] && [ ! -L "$B" ] && [ "$(stat -c '%u %a' "$B")" = "0 755" ] || { echo "GAGAL: $B hilang atau bukan root 0755"; exit 1; }
[ -d "$CO" ] || { echo "GAGAL: checkout $CO tidak ada"; exit 1; }
sh "$CO/deploy/ms2/pasang.sh" "$E" 9
echo "TAHAP 9 OK" | tee -a "/root/seneschal-ms2-$TS.tahap"
)
```
**Tahap 10 — uji biner ter-pin (§4.3 dan mode tunnel).** `uji-claude-tiruan.mjs` di `unshare --net` (skrip
menolak bila ada antarmuka selain `lo`), tanpa jaringan/token nyata; argv/env produksi untuk ketiga jenis sesi,
giliran baru dan `--resume`, lewat proxy dengan seluruh validasinya. Baris `ok - … §4.3 tidak dimuat
PENANDA_{SKILL,CLAUDEMD,AGENT,COMMAND,RULES,MCP}_ADD_DIR` per giliran (skill, `CLAUDE.md` termasuk bersarang,
agents, commands, rules, `.mcp.json` di `--add-dir` tak masuk permintaan model).
```sh
(
set -eu
umask 022
cd /root
E=/root/seneschal-ms2-__TS__.env
case $E in *__*) echo "GAGAL: placeholder __TS__ belum diganti"; exit 1 ;; esac
[ -r "$E" ] || { echo "GAGAL: $E tidak ada (tahap 0?)"; exit 1; }
. "$E"
B=${B:-} CO=${CO:-}
[ -n "$B" ] || { echo "GAGAL: B kosong di $E (berkas variabel lama? ulangi tahap 0)"; exit 1; }
[ -d "$B" ] && [ ! -L "$B" ] && [ "$(stat -c '%u %a' "$B")" = "0 755" ] || { echo "GAGAL: $B hilang atau bukan root 0755"; exit 1; }
[ -d "$CO" ] || { echo "GAGAL: checkout $CO tidak ada"; exit 1; }
sh "$CO/deploy/ms2/pasang.sh" "$E" 10
echo "TAHAP 10 OK" | tee -a "/root/seneschal-ms2-$TS.tahap"
)
```
**Tahap 11 — matriks §4.2** `p1` (dengan `API_NYATA=1`, disetujui pemilik 7 Des 2026) dan `rev`; hanya sebelum
produksi. Termasuk polkit R1, J4, isolasi dari dalam unit, wrapper asli, resolve DNS `api.anthropic.com` dari
dalam unit egress, `IP_PUBLIK` dua sumber, `IPAddressDeny` dibuktikan eBPF (UDP → EPERM), API nyata 200. Cek
shim jembatan (S7) **wajib** (`WAJIB_SHIM=1`, shim dipasang tahap 3 sejak #102). Bila yang gagal hanya
`IPAddressDeny` karena IP host baru: ulangi tahap 7 lalu tahap 11.
```sh
(
set -eu
umask 022
cd /root
E=/root/seneschal-ms2-__TS__.env
case $E in *__*) echo "GAGAL: placeholder __TS__ belum diganti"; exit 1 ;; esac
[ -r "$E" ] || { echo "GAGAL: $E tidak ada (tahap 0?)"; exit 1; }
. "$E"
B=${B:-} CO=${CO:-}
[ -n "$B" ] || { echo "GAGAL: B kosong di $E (berkas variabel lama? ulangi tahap 0)"; exit 1; }
[ -d "$B" ] && [ ! -L "$B" ] && [ "$(stat -c '%u %a' "$B")" = "0 755" ] || { echo "GAGAL: $B hilang atau bukan root 0755"; exit 1; }
[ -d "$CO" ] || { echo "GAGAL: checkout $CO tidak ada"; exit 1; }
sh "$CO/deploy/ms2/pasang.sh" "$E" 11
echo "TAHAP 11 OK" | tee -a "/root/seneschal-ms2-$TS.tahap"
)
```
**Tahap 12 — ringkasan dan pembersihan.** Daftar tahap, versi + sha256 claude, skor security, jumlah `ok` dan
`selesai gagal=0` tiap log; egress harus aktif (bila tidak: GAGAL dan checkout **belum** dihapus); checkout
dihapus (log tetap di `/root`). Laporkan seluruh keluarannya; semua `TAHAP 0..11 OK` dan setiap
`selesai gagal=0` = siap untuk persetujuan pemilik sebelum sesi nyata pertama (M5b).
```sh
(
set -eu
umask 022
cd /root
E=/root/seneschal-ms2-__TS__.env
case $E in *__*) echo "GAGAL: placeholder __TS__ belum diganti"; exit 1 ;; esac
[ -r "$E" ] || { echo "GAGAL: $E tidak ada (tahap 0?)"; exit 1; }
. "$E"
B=${B:-} CO=${CO:-}
[ -n "$B" ] || { echo "GAGAL: B kosong di $E (berkas variabel lama? ulangi tahap 0)"; exit 1; }
[ -d "$B" ] && [ ! -L "$B" ] && [ "$(stat -c '%u %a' "$B")" = "0 755" ] || { echo "GAGAL: $B hilang atau bukan root 0755"; exit 1; }
[ -d "$CO" ] || { echo "GAGAL: checkout $CO tidak ada"; exit 1; }
sh "$CO/deploy/ms2/pasang.sh" "$E" 12
echo "TAHAP 12 OK" | tee -a "/root/seneschal-ms2-$TS.tahap"
)
```

### Pembaruan setelah MS2 (MS1b-8 dan sesudahnya)

Untuk perubahan berkas root/unit tanpa perubahan token, IP, spool, atau biner (mis. MS1b-8: kotak tanpa bind
`masuk`), **jangan** ulangi MS2 penuh. Blok yang dipakai sama persis dengan blok MS2 di atas (idempoten,
`( set -eu; umask 022 … )`, `GAGAL:` berhenti). **Urutan lengkap:**
tahap 0 → blok pra-pembaruan → 3 → 6 → 9 → 10 → 11 → 12. Tahap 0 hanya membuat checkout dan berkas variabel (tak menyentuh unit), jadi
blok pra-pembaruan memakai `TS`-nya dan mencatat hasilnya ke `.tahap`. Tahap 12 **wajib** (menghapus
checkout di `/var/tmp`).

Blok pra-pembaruan (gagal-tertutup; ganti hanya `__TS__`) juga memeriksa prasyarat yang ditambahkan sesudah
MS2 (kini `/usr/bin/git` ≥ 2.32, sama dengan tahap 1). Unit `failed` ikut terdaftar dan **menolak**;
membersihkannya (`systemctl reset-failed …`) adalah keputusan pemilik setelah melihat penyebabnya. Saat M5b
(daemon berjalan) **hentikan daemon dulu**: belum ada kunci antara cek ini dan tahap 3–9, jadi daemon yang
hidup bisa memulai sesi di tengah pembaruan.
```sh
(
set -eu
umask 022
cd /root
E=/root/seneschal-ms2-__TS__.env
case $E in *__*) echo "GAGAL: placeholder __TS__ belum diganti"; exit 1 ;; esac
[ -r "$E" ] || { echo "GAGAL: $E tidak ada (tahap 0 gagal atau belum dijalankan)"; exit 1; }
. "$E"
# Prasyarat M5a2-13 (#88): helper pra meng-clone rev/plan dengan /usr/bin/git >= 2.32 (GIT_CONFIG_GLOBAL).
gv=$(/usr/bin/git --version 2>/dev/null | awk '{ print $3 }') || gv=
[ -n "$gv" ] && [ "$(printf '%s\n2.32\n' "$gv" | sort -V | head -n 1)" = 2.32 ] ||
  { echo "GAGAL: /usr/bin/git ${gv:-tidak ada} < 2.32 (clone rev/plan oleh pra, Z15)"; exit 1; }
aktif=$(systemctl list-units --plain --no-legend 'seneschal-sesi-*@*' 'seneschal-kotak-*@*') ||
  { echo "GAGAL: systemctl list-units"; exit 1; }
[ -z "$aktif" ] || { printf 'GAGAL: masih ada unit sesi/kotak termuat (aktif/failed):\n%s\n' "$aktif"; exit 1; }
echo "TAHAP pra-pembaruan OK" | tee -a "/root/seneschal-ms2-$TS.tahap"
)
```

| Tahap | Untuk apa |
|---|---|
| 0 | checkout baru pada `SHA` yang disetujui (`TS` baru, `IP_HARAP` sama) |
| pra-pembaruan | blok di atas: tak ada unit sesi/kotak termuat |
| 3 | pasang ulang `deploy/lib/*` (**wajib sebelum/bersama m5**: `sesi-helper.mjs` #111 mencatat `klon.head`), berkas matriks, shim S7, `deploy/claude/*` |
| 6 | pasang ulang unit luar/kotak + drop-in, tmpfiles, polkit, buang drop-in lama/instance, `daemon-reload` |
| 7 | hanya bila unit egress/`egress.mjs` berubah atau IP host berubah (wajib untuk #101: `UnsetEnvironment` egress): IP dua sumber, drop-in IP, restart egress |
| 9 | `systemd-analyze verify` + `DropInPaths` persis + skor security kotak |
| 10 | `uji-claude-tiruan.mjs` (biner tak berubah, tetapi wrapper/proxy bisa berubah) |
| 11 | matriks `p1` (`API_NYATA=1`) dan `rev`, `WAJIB_SHIM=1` |
| 12 | ringkasan + hapus checkout (wajib) |

Tahap 6 dan 9 **wajib** bila unit/drop-in berubah (mis. M5a2-13 #88: `10-luar.conf` mendapat
`IPAddressDeny=any`, `RestrictAddressFamilies=AF_UNIX`, `TimeoutStartSec=300`); tahap 11 slot `rev` kini juga
menguji clone Z15 (matriks bagian 9). Prasyarat baru (M5a2-13: `/usr/bin/git` ≥ 2.32) diperiksa blok
pra-pembaruan (`GAGAL:` bila kurang); prasyarat berikutnya ditambahkan ke blok itu juga.
**#101/#102 (M5b-1/2):** unit egress, kotak, dan luar mendapat `UnsetEnvironment` (penagihan) → tahap 6, **7**
(restart egress), dan 9 wajib; shim S7 dipasang tahap 3 dan diuji tahap 11 (`WAJIB_SHIM=1`). Urutan untuk
memasang #88/#97/#100/#101/#102 sekaligus: tahap 0 → blok pra-pembaruan → 3 → 6 → 7 → 9 → 10 → 11, lalu
(bila memasang M5b) bagian "Pemasangan M5b" m1 → m4, lalu 12.
Tahap 1, 2, 4, 5, 7, 8 tidak diulang (prasyarat, user, biner, token, egress/IP, spool tak berubah). Bila
`seneschal-egress` atau `egress.mjs` berubah, tambahkan tahap 7 (restart egress) sebelum 9; bila IP host
berubah, tahap 7 wajib.

**Kriteria lulus jalur pembaruan:** `/root/seneschal-ms2-<TS>.tahap` berisi tepat `TAHAP 0 OK`,
`TAHAP pra-pembaruan OK`, `TAHAP 3/6/9/10/11 OK` (+ `7` bila ditambahkan), dan setiap log tahap 10–11 berakhir
`selesai gagal=0`; laporkan keluaran tahap 12. (Bukan "semua 0..11": tahap lain sengaja tak dijalankan.)

**Rollback jalur pembaruan:** wrapper/helper (tahap 3) dan drop-in unit (tahap 6) harus dari SHA yang
sama; jangan memasang berkas lib dari satu SHA dengan drop-in dari SHA lain. Bila percobaan gagal:

1. Hapus checkout percobaan yang gagal (tahap 12-nya tak jalan, jadi `B` (checkout repo publik, 0755) tertinggal di
   `/var/tmp`) dengan blok berikut, `__TS__` = TS percobaan **gagal** (hanya checkout; bukan blok di bagian Rollback
   di bawah, yang mencopot seluruh pemasangan):
   ```sh
   (
   set -eu
   E=/root/seneschal-ms2-__TS__.env
   case $E in *__*) echo "GAGAL: placeholder __TS__ belum diganti"; exit 1 ;; esac
   [ -r "$E" ] || { echo "GAGAL: $E tidak ada"; exit 1; }
   . "$E"
   case "${B:-}" in "/var/tmp/seneschal-ms2-${TS:-?}".*) ;; *) echo "GAGAL: B tak sah untuk TS ini: '${B:-}'"; exit 1 ;; esac
   rm -rf "$B"
   echo "checkout percobaan gagal $B dihapus"
   )
   ```
2. Jalankan urutan lengkap yang sama dengan `SHA` dari percobaan sebelumnya (MS2 percobaan 5):
   `__SHA__` (diberikan pemilik; bukan diketik dari ingatan) — tahap 0 (TS baru) → blok pra-pembaruan → 3 → 6 → 9 → 10 →
   11 → 12 (tahap 12 wajib agar checkout di `/var/tmp` terhapus).
3. Bila ada unit `failed` (mis. sisa percobaan gagal), blok pra-pembaruan menolak: Hermes **BERHENTI dan
   melapor**; `systemctl reset-failed` hanya atas keputusan pemilik.

### Rollback

**M5b dulu.** Bila M5b pernah dipasang (tahap m3), copot daemon lebih dulu dengan blok Rollback M5b mode
`copot` (bagian "Pemasangan M5b"); daemon tak boleh hidup saat unit sesi dan polkit dicabut. Token Cairn
`/etc/seneschal/cairn-{agent,system}-token` hanya **salinan** (sumbernya `/etc/cairn/cairn.env` tetap dipakai
Cairn): dihapus bersama token GitHub di bawah; **tidak** perlu dicabut di Cairn kecuali pemilik
memutuskan rotasi token Cairn. Blok pertama mencopot M5b; **bila mencetak `GAGAL:`, HENTIKAN rollback
dan laporkan** (jangan jalankan blok kedua: unit sesi dan polkit tak boleh dicabut selagi daemon mungkin hidup).

```sh
(
set -eu
M=/usr/local/lib/seneschal/m5b-mundur.sh
if [ -f "$M" ]; then
  env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin sh "$M" copot ||
    { echo "GAGAL: copot M5b — HENTIKAN rollback, laporkan"; exit 1; }
elif [ -e /etc/systemd/system/seneschal.service ]; then
  echo "GAGAL: seneschal.service ada tanpa $M — HENTIKAN rollback, laporkan"; exit 1
fi
echo "M5b tidak terpasang/dicopot: lanjutkan blok rollback MS2 berikut"
)
```

```sh
systemctl stop 'seneschal-sesi-*@*.service' 'seneschal-kotak-*@*.service'
rm -f /etc/polkit-1/rules.d/10-seneschal.rules          # cabut kuasa seneschal lebih dulu
rm -rf /etc/systemd/system/seneschal-sesi-.service.d /etc/systemd/system/seneschal-kotak-.service.d
rm -f /etc/systemd/system/seneschal-kotak-*@.service
rm -f /etc/systemd/system/seneschal-sesi-*@.service /etc/systemd/system/seneschal.slice
systemctl disable --now var-spool-seneschal.mount ||
  { echo "PERINGATAN: spool sibuk; umount -l (lepas malas: proses yang masih memakainya tetap jalan)";
    fuser -vm /var/spool/seneschal; umount -l /var/spool/seneschal; }
rm -f /etc/systemd/system/var-spool-seneschal.mount
systemctl daemon-reload
systemctl disable --now seneschal-egress.service && rm -f /etc/systemd/system/seneschal-egress.service
rm -rf /etc/systemd/system/seneschal-egress.service.d     # drop-in 20-ip-host.conf
systemctl daemon-reload
rm -f /etc/tmpfiles.d/seneschal.conf && rm -rf /run/seneschal   # setelah egress berhenti (socketnya di sini)
rm -rf /usr/local/lib/seneschal /usr/local/share/seneschal /usr/local/share/doc/seneschal
rm -f /etc/seneschal-sesi/claude-oauth                  # lalu pemilik mencabut token di akun Claude
rm -f /etc/seneschal/github-token                       # lalu pemilik mencabut token GitHub
rm -f /etc/seneschal/cairn-agent-token /etc/seneschal/cairn-system-token   # salinan M5b (sumber: /etc/cairn)
# Checkout yang tertinggal bila tahap 12 tak jalan: jalur B dari berkas variabel (bukan glob).
( E=/root/seneschal-ms2-__TS__.env
  case $E in *__*) echo "GAGAL: placeholder __TS__ belum diganti" ;; *)
    . "$E" && case "${B:-}" in /var/tmp/seneschal-ms2-*) rm -rf "$B" ;; esac ;; esac )
systemctl reset-failed 'seneschal-*'
systemctl daemon-reload
# Opsional, hanya bila pemilik meminta pembersihan total (data/log sesi, user, berkas MS2):
# rm -rf /etc/seneschal /etc/seneschal-sesi /var/spool/seneschal /var/lib/seneschal-spool /var/log/seneschal
# for s in p1 p2 rev plan; do userdel seneschal-agent-$s; done
# userdel seneschal-egress; userdel seneschal; groupdel seneschal-agent
# rm -f /root/seneschal-ms2-*                            # berkas variabel, penanda tahap, log
```

## Ringkasan MS2 untuk pemilik (dasar prompt Hermes)

**Yang hanya bisa dilakukan pemilik (sebelum Hermes mulai):**
1. **`SHA`**: commit `main` yang disetujui (40 heks); Hermes meng-clone repo publik pada SHA itu.
2. **Token OAuth:** jalankan `claude setup-token` (berlaku satu tahun), serahkan lewat kanal rahasia, catat
   tanggal kedaluwarsanya. Pencabutan: pengaturan akun Claude, lalu Hermes mengganti berkas dan me-restart
   `seneschal-egress`.
3. **Token GitHub daemon (K5):** fine-grained, repo `seneschal-oss` + `hermes-client-oss` saja; Contents RW, Pull
   requests RW, Actions read, Commit statuses read; **tanpa Workflows dan Administration**; Checks tidak ada
   untuk fine-grained PAT (gerbang CI lewat Actions API, S14)
   (ditegaskan pemilik; tak bisa dicek otomatis). Diserahkan lewat kanal rahasia; disimpan root:root 0600
   untuk daemon M5b, yang memuatnya lewat `LoadCredential=` (belum dipakai di MS2).
4. **`IP_HARAP`:** IP publik host (saat cutover `<IP_HOST>`); Hermes mendeteksi dan berhenti bila beda.
5. **Keputusan (diambil 7 Des 2026):** `systemd-oomd` tidak dipasang; registry npm tidak tersedia, tanpa
   penerus TCP (S9; `npm ci` di sesi = milestone terpisah); `API_NYATA=1` disetujui.
6. **Persetujuan hasil:** membaca laporan tahap 12 (semua `TAHAP n OK`, setiap `selesai gagal=0`) sebelum
   sesi nyata pertama (M5b).

**Yang dijalankan Hermes (root), satu blok per tahap, berhenti pada `GAGAL:` pertama** (rinci di "Urutan
pemasangan MS2"; tiap blok `( set -eu; umask 022 … )` siap tempel memanggil `deploy/ms2/pasang.sh <env> <n>` dan mencetak `TAHAP n OK`):

| Tahap | Isi |
|---|---|
| 0 | Clone repo publik (root, `GIT_TERMINAL_PROMPT=0`, `safe.directory` dikosongkan, tanpa fsmonitor/hook) ke `mktemp -d /var/tmp/seneschal-ms2-<TS>.XXXXXXXX`/`co` (milik root), `checkout --detach <SHA>`, verifikasi HEAD = SHA dan SHA ⊂ main; berkas variabel `/root/seneschal-ms2-<TS>.env` |
| 1 | Prasyarat: systemd ≥ 257, Node ≥ 22.15 (`process.execve`), `tini`+`xfsprogs` (simulasi apt dulu: tanpa `Remv`/upgrade; `--no-install-recommends`), `bwrap`/`unshare`/`curl`/`gh`/`ip`/`ss`/`python3`/…, `fs.protected_hardlinks=1`, `df -h /` |
| 2 | User/grup: `seneschal`, `seneschal-agent-{p1,p2,rev,plan}`, `seneschal-egress` |
| 3 | Berkas root: `deploy/lib/*` (termasuk `egress.mjs`), tiga berkas `deploy/matriks/` untuk dalam unit, `deploy/claude/{settings.json,CLAUDE.md}`, direktori netral, README |
| 4 | Biner `claude` 2.1.325 dari npm global root → salinan ter-pin `/usr/local/lib/seneschal/claude/bin/claude`; sha256 sumber dan tujuan = `deploy/claude/claude-2.1.325.sha256`, jalur o+rx milik root, baru `--version` = 2.1.325 |
| 5 | Salinan token dari kanal rahasia Hermes di `/root/seneschal-ms2-{oauth,github}.tmp` (0600), atau dibaca (`--dari`, tanpa symlink) dari `__DIR_RAHASIA__/{oauth,github}` yang disiapkan orkestrator; dipasang lalu salinan `/root` di-`shred` (tak pernah ditempel di perintah): OAuth `/etc/seneschal-sesi/claude-oauth` dan GitHub `/etc/seneschal/github-token` (keduanya root:root 0600, direktori 0700), diperiksa tanpa dicetak: format OAuth, akses dua repo, Actions read (`actions/runs?head_sha`), Commit statuses read, repo lain 404; tanpa Workflows/Administration = pernyataan pemilik |
| 6 | Unit sesi, drop-in sandbox, slice, unit egress, tmpfiles, polkit, `daemon-reload` |
| 7 | IP publik dua sumber = `IP_HARAP`, drop-in `20-ip-host.conf`, enable + restart egress, tunggu ≤ 20 dtk empat `api.sock` baru + `NRestarts` tetap; ulangi hanya tanpa sesi aktif bila IP berubah |
| 8 | Spool XFS berkuota `<n>G` (≤ ruang kosong − 20% root fs), kuota slot 8g, `prjquota` |
| 9 | `systemd-analyze verify --recursive-errors=no` (unit luar + kotak dll.) tanpa keluaran; drop-in yang berlaku persis milik Seneschal, tanpa drop-in instance sisa; skor `systemd-analyze security` unit kotak dicatat |
| 10 | `uji-claude-tiruan.mjs` terhadap biner ter-pin di netns kosong: mode tunnel + **§4.3** (skills/agents/commands/rules/CLAUDE.md/.mcp.json di `--add-dir` tak dimuat, baris `ok` per penanda) |
| 11 | Matriks §4.2 `p1` (dengan `API_NYATA=1`) dan `rev`: polkit, J4, isolasi dalam unit, wrapper asli, DNS hulu dari dalam unit egress, `IP_PUBLIK`, eBPF `IPAddressDeny` (UDP → EPERM), API nyata 200 |
| 12 | Ringkasan: daftar tahap, versi+sha256 claude, skor security, jumlah `ok` dan `selesai gagal=0` tiap log; checkout dihapus |

Rollback tersedia (bagian Rollback) bila pemilik memintanya.
**Belum dicakup MS2** (milestone berikut): alat daemon lewat socket jembatan (shim S7 kini dipasang tahap 3
dan diperiksa tahap 11 sejak #102; panggilan alat lewat daemon baru teruji setelah m5 M5b), thinking panjang lewat proxy (diamati di sesi nyata pertama M5b), dan IP host yang
berubah setelah pemasangan (tahap 7 diulang manual saat tak ada sesi aktif).

## Pemasangan M5b (daemon Seneschal, bahan prompt Hermes)

**Aturan pakai** sama dengan MS2 (bagian "Urutan pemasangan MS2"): root, satu blok per kali, urut, apa
adanya; hanya placeholder yang diganti; tiap blok subshell `( set -eu; umask 022 … )` (bukan `pipefail`:
tak ada pipa selain `| tee` penanda tahap, dan blok diuji di `dash`); `GAGAL: …` = berhenti dan laporkan, jangan perbaiki manual; blok yang
lulus mencetak `TAHAP <m> OK` ke `/root/seneschal-ms2-<TS>.tahap`. Logika ada di `deploy/m5b/pasang.sh`
(memakai `deploy/ms2/fungsi.sh`; memverifikasi checkout = `SHA`, bersih, milik root). Checkout, `TS`, `SHA`,
`IP_HARAP` berasal dari **tahap 0 MS2** (SHA wajib ⊂ `main`, IP host dua sumber di tahap 7).

**Rahasia:** M5b tak meminta rahasia baru dari pemilik. Token GitHub daemon sudah dipasang MS2 tahap 5
(`/etc/seneschal/github-token`; pembaruan token = tahap 5 `--dari`, berkas 0600 dari alur `request_secret`,
tanpa TTY). Token Cairn `agent` + `system` disalin root dari `/etc/cairn/cairn.env` (sumber Cairn produksi,
tanpa dicetak) ke `/etc/seneschal/cairn-{agent,system}-token` root 0600. Tak ada token yang
dicetak; tahap m6 hanya mencetak angka utilisasi kuota.

**Urutan.** Perakitan produksi (#111), jembatan per slot (#112), dan server PWA (#113) ada di `main`, jadi
gerbang kode m5 lolos untuk SHA sejak itu. Satu `TS`: tahap 0 → blok pra-pembaruan → **3** → 6 → 7 → 9 → 10 →
11 → **m1 → m2 → m3 → m4 → m5** → 12; m6 (gerbang `lanjut` pertama) dijalankan sesudahnya kapan pun butir
pemilik siap (dari checkout `TS` baru bila 12 sudah menghapusnya); `lanjut` pertama dilakukan pemilik dari HP. **Tahap 3 MS2 WAJIB pada TS yang sama dengan m5** (review #111 S4): `sesi-helper.mjs` berubah
(pasca mencatat `akar/<slot>/<id>/klon.head`, yang dibaca daemon perakitan untuk HEAD clone `rev`/`plan`); m1
menolak bila `deploy/lib/*` terpasang beda dari checkout, dan matriks `rev` (tahap 11) memeriksa `klon.head`.

**Host yang daemonnya sudah aktif** (mengulang M5b pada `TS` baru): m4 menolak selama `seneschal.service`
aktif (`daemon_berhenti`), jadi **`systemctl stop seneschal.service` wajib** (atas izin pemilik) sebelum
mengulang m4; m5 menyalakannya lagi (terjeda). Helper peer J1 dipasang **m3** dan berlaku **segera tanpa
restart daemon** (di-spawn per koneksi), jadi perbaikan `PEER_DITOLAK` cukup m3 dari checkout SHA ber-helper;
gerbang m6 tetap menuntut kode terpasang = SHA `TS` itu (m4 + m5 pada `TS` yang sama).

| Tahap | Isi | Status |
|---|---|---|
| m1 | Prasyarat (baca saja): tahap 11 MS2 lulus pada `TS` ini, user `seneschal`, egress aktif, spool XFS, `/var/lib/seneschal` dan `karantina/` seneschal 0700, token GitHub, shim S7 = checkout + jalur root, `deploy/lib/*` terpasang = checkout (tahap 3), polkit = checkout, Cairn `/health` 200, `gcc` ada (helper peer m3) | siap |
| m2 | Token Cairn agent + system → `/etc/seneschal` (≥ 32 karakter, saling beda dan beda dari owner, `GET /ledger/projects` 200, token acak 401) | siap |
| m3 | Helper peer J1 dikompilasi `gcc` (flag pengerasan) + diuji socketpair di direktori root sementara `/var/tmp` **sebelum** mutasi (gcc tak ada → `GAGAL` tanpa perubahan); cadangan unit lama (+ helper lama) → `/root/seneschal-m5b-<TS>.bak`; `m5b-mundur.sh`; helper dipasang atomik (`install` root:root 0755 ke `.baru` lalu `mv`) di `/usr/local/lib/seneschal/seneschal-peer`, berlaku segera; pasang `seneschal.service` + `seneschal-gagal@.service`; tmpfiles status (+ PWA bila grup `hermes-pwa` ada) → `daemon-reload` → verify → skor security → **enable TANPA start** (`ConditionPathExists` kode orkestrator: start dilewati, bukan gagal, sampai m5) | siap |
| m4 | Matriks unit daemon nyata, credential **dummy** di `/etc/seneschal/matriks-*` (bukan token asli): `LoadCredential` dari `/etc/seneschal` walau `InaccessiblePaths`; izin credential **semantik** (systemd v259: `root:root` 0700/0400 + ACL `user:<uid unit>:r-x`/`r--`, mask tampil di bit grup `stat`): bit other kosong, ACL user bernama hanya uid unit, tanpa grup bernama, group_obj tanpa izin; **uji fungsional** driver root selagi unit jalan (balasan di direktori milik root `/run/seneschal-matriks-kred-<id>`): `nobody` (`setpriv`, tanpa grup) ditolak "Permission denied" yang menyebut jalurnya saat list/baca, `seneschal` bisa membaca; hardening (NoNewPrivs, cap, seccomp); tak ada env penagihan; tulis status/`sesi`/`karantina`; baca `akar/<slot>/<id>/keluar`; akar/`/usr`/`/etc` read-only; `/proc/pressure` dan `/proc` lain terbaca (U2/L5); `AF_NETLINK` ditolak; Cairn loopback 200/401; `gh api` ke GitHub sampai 401 (DNS+TLS tanpa netlink); `git ls-remote` publik; IPAddressDeny diputuskan **driver root** (`ip_bukti`): (a) `systemctl show -P IPAddressDeny` unit mencakup tiap target (python `ipaddress`), (b) UDP `sendto` dari DALAM unit ke 169.254.169.254, 10.0.0.1, 172.16.0.1, 192.168.1.1, 100.64.0.1 (+ ULA bila ada rute IPv6) EPERM, (c) kontrol dari LUAR cgroup sebagai `seneschal` tidak EPERM → "ditolak eBPF"; bila luar juga EPERM (netfilter host, mis. rantai firewall penyedia cloud untuk 169.254.0.0/16) dicatat "tak bisa dibuktikan lewat eBPF, hanya konfigurasi" dan lulus berdasar (a)+(b) (daemon tak menjangkau IP itu sekarang; filter unit yang terkonfigurasi tetap menutupnya bila aturan host berubah); kontrol positif UDP ke `127.0.0.53` diizinkan; wajib tepat 5 bukti IPv4 dan 5 bukti credential (bukan `connect` TCP: drop eBPF pada SYN hanya berujung timeout); polkit: start/stop unit sesi diizinkan di bawah `NoNewPrivileges`, unit lain ditolak; `jeda.json` tak ada/terjeda | siap |
| m5 | m1 + m4 OK dan `deploy/lib/*` terpasang = checkout → gerbang kode (perakitan #111 + jembatan #112 + PWA #113; kurang → MENUNGGU tanpa perubahan) → build `dist/` di unit transien **`DynamicUser`** (uid sekali pakai; sumber tar lewat stdin, dist tar lewat stdout, `pnpm install --frozen-lockfile --ignore-scripts`) → ekstraksi tervalidasi per entri ke staging root + verifikasi ulang `find` (hanya berkas/direktori, tanpa setuid/setgid/tulis g/o, semua root) + `SHA` → **validasi definitif** argumen (`uraiKonfigDaemon` + `uraiKonfigPerakitan` dari dist itu, uid sekali pakai tanpa jaringan) → cadangan kode lama ke `.bak` (S6) → stop → `jeda.json` terjeda → tukar (`mv --exchange` bila ada) → drop-in `20-konfig.conf` → `harian.json` diinisialisasi bila belum ada (instalasi baru; `reset-harian` sebagai `seneschal`, pilot M7) → start → `daemon_mulai` → masih terjeda (selain itu daemon di-stop) | siap (gerbang kode lolos sejak #112 + #113; SHA lebih lama → MENUNGGU tanpa perubahan) |
| m6 | Gerbang sebelum `lanjut` pertama: pernyataan pemilik (laporan MS2 disetujui, usage credits OFF, kuota dikonfirmasi bila endpoint usage menolak setup-token), `id hermes-pwa`, `hermes-client.service` aktif non-root (T5/MG), `/run/seneschal/pwa` 2750, daemon aktif + `/usr/local/lib/seneschal/orkestrator/SHA` = SHA (m6 dari checkout SHA yang sama dengan m5) + drop-in persis `20-konfig.conf` tanpa `EnvironmentFile`, `Environment` hanya `SENESCHAL_*` + `daemon_mulai` di journal invocation ini, `daemon.lock`/`daemon.sqlite` seneschal 0600, direktori jembatan per slot 2750 `seneschal:seneschal-agent-<slot>` + socket-nya, uid user slot unik (passwd), user PWA (`SENESCHAL_PWA_USER`, bawaan `hermes-pwa`) bukan root/daemon/slot, `pwa.sock`, **helper peer J1** berkas biasa root:root 0755 + uji socketpair sebagai `seneschal`, **uji PWA ujung-ke-ujung** (op `status` ke `pwa.sock` sebagai uid PWA di cgroup `hermes-client.service` diterima; kontrol: uid sama di luar cgroup → `PEER_DITOLAK`; `SENESCHAL_PWA_CGROUP` ≠ cgroup unit → not ok), terjeda (`jeda.json` tanpa ikut symlink), `/api/oauth/usage`: `seven_day` < ambang (argumen, bawaan 40%) dan `extra_usage.is_enabled` bukan true (gagal-tertutup) | siap sesudah m5 (juga menunggu butir pemilik dan T5/MG; butir lain bisa dicek lebih dulu) |
| mundur | Rollback mandiri `/usr/local/lib/seneschal/m5b-mundur.sh` (dipasang m3; tak butuh checkout/`TS`): `copot` atau `pulihkan <cadangan>` (helper peer ikut dicopot/dipulihkan) | siap |

**Tahap m1 — prasyarat M5b.**
```sh
(
set -eu
umask 022
cd /root
E=/root/seneschal-ms2-__TS__.env
case $E in *__*) echo "GAGAL: placeholder __TS__ belum diganti"; exit 1 ;; esac
[ -r "$E" ] || { echo "GAGAL: $E tidak ada (tahap 0?)"; exit 1; }
. "$E"
B=${B:-} CO=${CO:-}
[ -n "$B" ] || { echo "GAGAL: B kosong di $E (berkas variabel lama? ulangi tahap 0)"; exit 1; }
[ -d "$B" ] && [ ! -L "$B" ] && [ "$(stat -c '%u %a' "$B")" = "0 755" ] || { echo "GAGAL: $B hilang atau bukan root 0755"; exit 1; }
[ -d "$CO" ] || { echo "GAGAL: checkout $CO tidak ada"; exit 1; }
sh "$CO/deploy/m5b/pasang.sh" "$E" m1
echo "TAHAP m1 OK" | tee -a "/root/seneschal-ms2-$TS.tahap"
)
```
**Tahap m2 — token Cairn ke `/etc/seneschal`.**
```sh
(
set -eu
umask 022
cd /root
E=/root/seneschal-ms2-__TS__.env
case $E in *__*) echo "GAGAL: placeholder __TS__ belum diganti"; exit 1 ;; esac
[ -r "$E" ] || { echo "GAGAL: $E tidak ada (tahap 0?)"; exit 1; }
. "$E"
B=${B:-} CO=${CO:-}
[ -n "$B" ] || { echo "GAGAL: B kosong di $E (berkas variabel lama? ulangi tahap 0)"; exit 1; }
[ -d "$B" ] && [ ! -L "$B" ] && [ "$(stat -c '%u %a' "$B")" = "0 755" ] || { echo "GAGAL: $B hilang atau bukan root 0755"; exit 1; }
[ -d "$CO" ] || { echo "GAGAL: checkout $CO tidak ada"; exit 1; }
sh "$CO/deploy/m5b/pasang.sh" "$E" m2
echo "TAHAP m2 OK" | tee -a "/root/seneschal-ms2-$TS.tahap"
)
```
**Tahap m3 — unit daemon, alarm, tmpfiles; enable tanpa start.** `OnFailure=seneschal-gagal@%n.service`: unit
`failed` → satu baris `SENESCHAL_ALARM unit=… status=failed` di journal (`journalctl -t seneschal-alarm -p
crit`); kanal push ke HP = M6. Setelah grup `hermes-pwa` ada (MG/T5), ulangi m3 agar `/run/seneschal/pwa`
dibuat, lalu restart daemon (bind `-/run/seneschal/pwa` hanya berlaku bila ada saat start).

**Helper peer J1 di m3** (bukan m1: baca saja; bukan m5: m5 menuntut m4 + build + restart terjeda, padahal
helper tak bergantung kode orkestrator dan berlaku tanpa restart): m3 sudah memasang berkas milik root yang
dipakai daemon (`m5b-mundur.sh`, unit) dengan cadangan per `TS`, dan rollback `copot`/`pulihkan` menangani isi
cadangan itu, jadi helper mengikuti pola yang sama. Urutan: `bangun_peer` (gcc + `PEER_CFLAGS`) dan `UJI_PEER_PY`
(socketpair nyata: keluar 0 + JSON = `getuid`/`getpid`/`/proc/self/cgroup` pemanggil; fd 3 bukan socket dan tanpa
fd 3 → keluar 1 tanpa keluaran) di `mktemp -d /var/tmp/seneschal-m3-peer.*` (dibuang trap) → cadangan → mundur →
`install -m 0755 -o root -g root … seneschal-peer.baru` + `mv -f` (atomik; pemeriksaan yang sedang berjalan
memakai berkas lama) → verifikasi berkas biasa root:root 0755.
```sh
(
set -eu
umask 022
cd /root
E=/root/seneschal-ms2-__TS__.env
case $E in *__*) echo "GAGAL: placeholder __TS__ belum diganti"; exit 1 ;; esac
[ -r "$E" ] || { echo "GAGAL: $E tidak ada (tahap 0?)"; exit 1; }
. "$E"
B=${B:-} CO=${CO:-}
[ -n "$B" ] || { echo "GAGAL: B kosong di $E (berkas variabel lama? ulangi tahap 0)"; exit 1; }
[ -d "$B" ] && [ ! -L "$B" ] && [ "$(stat -c '%u %a' "$B")" = "0 755" ] || { echo "GAGAL: $B hilang atau bukan root 0755"; exit 1; }
[ -d "$CO" ] || { echo "GAGAL: checkout $CO tidak ada"; exit 1; }
sh "$CO/deploy/m5b/pasang.sh" "$E" m3
echo "TAHAP m3 OK" | tee -a "/root/seneschal-ms2-$TS.tahap"
)
```
**Tahap m4 — matriks unit daemon (credential dummy).** Matriks yang gagal membuat `seneschal.service` `failed`
→ `OnFailure` → satu baris `SENESCHAL_ALARM unit=seneschal.service status=failed` (crit) di journal: itu
**diharapkan** pada kegagalan matriks (sekaligus bukti alarm bekerja), bukan galat terpisah; m4 sendiri
mengembalikan unit ke `reset-failed`. Daemon harus tidak aktif dan tak ada unit sesi termuat;
drop-in sementara `seneschal.service.d/99-matriks.conf` dihapus lagi (juga saat galat). Log
`/root/seneschal-ms2-<TS>-matriks-daemon.log`, wajib berakhir `selesai gagal=0`.
```sh
(
set -eu
umask 022
cd /root
E=/root/seneschal-ms2-__TS__.env
case $E in *__*) echo "GAGAL: placeholder __TS__ belum diganti"; exit 1 ;; esac
[ -r "$E" ] || { echo "GAGAL: $E tidak ada (tahap 0?)"; exit 1; }
. "$E"
B=${B:-} CO=${CO:-}
[ -n "$B" ] || { echo "GAGAL: B kosong di $E (berkas variabel lama? ulangi tahap 0)"; exit 1; }
[ -d "$B" ] && [ ! -L "$B" ] && [ "$(stat -c '%u %a' "$B")" = "0 755" ] || { echo "GAGAL: $B hilang atau bukan root 0755"; exit 1; }
[ -d "$CO" ] || { echo "GAGAL: checkout $CO tidak ada"; exit 1; }
sh "$CO/deploy/m5b/pasang.sh" "$E" m4
echo "TAHAP m4 OK" | tee -a "/root/seneschal-ms2-$TS.tahap"
)
```
**Tahap m5 — kode orkestrator + start terjeda.** Argumen pemilik, semua non-rahasia
(ditulis ke drop-in `seneschal.service.d/20-konfig.conf` sebagai `SENESCHAL_<KUNCI>`):

- `__REPO__`: repo yang dikelola, repo terdaftar K5 (mis. `adamramadhn/seneschal-oss`);
- `__PROJECT__`: proyek Cairn repo itu (`PRJ-n`);
- `__AKUN_GITHUB__`: **login GitHub pemilik token daemon** (`/etc/seneschal/github-token`), wajib;
- opsional (nilai di blok = bawaan titik masuk): `CAIRN_MC2` `0` (`1` hanya setelah Cairn MC-D), `SESI_PER_HARI`
  `20` (0–10000), `PWA_USER` `hermes-pwa`, `PWA_CGROUP` cgroup persis unit PWA (A3); `WORKFLOW_CI` (nama berkas
  workflow) boleh ditambahkan pemilik sebagai argumen `WORKFLOW_CI=<nama>`.
  `AMBANG_MINGGUAN_MAKS` (plafon kuota mingguan runtime, 1–100, bawaan daemon 80) dan `PROBE_PER_HARI` (anggaran probe, 0–1000,
  bawaan daemon 24) dan `LEPAS_BILA_AMBANG_DINAIKKAN` (`0`/`1`, bawaan 0) juga opsional: tanpa argumen kuncinya tak ditulis (lihat "Ambang kuota mingguan runtime").

Validasi dua lapis: pola di `deploy/m5b/fungsi.sh` (sama dengan titik masuk, dan menjaga isi drop-in) lalu
fungsi `uraiKonfigDaemon` + `uraiKonfigPerakitan` dari `dist/` yang akan dipasang (definitif, termasuk repo
terdaftar). Build berjalan di unit transien `seneschal-bangun-<TS>` dengan **`DynamicUser`** (uid sekali pakai,
`PrivateTmp`, `ProtectSystem=strict`, cgroup dibunuh di akhir), bukan `nobody` (uid bersama: di host ini
dipakai exporter, yang bisa menulis atau mengganti `dist/` selagi build, review #114 W1). Sumber masuk sebagai
tar di stdin, `dist` keluar sebagai tar di stdout ke berkas root (di dalam unit diarsip/diekstrak dengan
`python3` `tarfile`, filter `data`, bukan GNU tar: `DynamicUser` menyiratkan `RestrictSUIDSGID`, yang membalas
`openat2` dengan `ENOSYS`, dan tar 1.35 Ubuntu memakai `openat2` tanpa mundur → "Cannot open: Function not
implemented" saat mengekstrak arsip bertingkat, percobaan 4 M5b; batasan yang sama berlaku di semua unit
ber-`RestrictSUIDSGID` — sesi agen `seneschal-kotak-*`, `seneschal.service`, `seneschal-egress` — jadi `tar -x`
arsip bertingkat di sesi agen gagal `ENOSYS`, pakai `python3 tarfile`); root mengekstraknya sendiri (hanya direktori
dan berkas `.js`/`.d.ts`/`.map` di bawah `dist/`, tanpa symlink/hardlink/device/`..`), lalu staging diperiksa
ulang dengan `find` dan diberi `SHA` (root 0644; m6 dan rollback memverifikasinya). Build butuh jaringan ke
registry npm (pnpm 12.21.0 lewat `corepack`); log `/root/seneschal-ms2-<TS>-m5-bangun.log`. Pengerasan
(susulan #114): pra-cek `systemd-run --wait --pipe` + `DynamicUser` wajib meneruskan kode keluar (3); unit sisa
`seneschal-{bangun,konfig}-<TS>` dari percobaan terputus di-stop dulu; kedua unit `--expand-environment=no`
(systemd ≥ 254 mengekspansi `$X`/`${X}`/`$$` di baris perintah unit; skrip memakai `"$d"` milik `sh`); unit build
`IPAddressDeny=169.254.0.0/16 fe80::/10 224.0.0.0/4 ff00::/8 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10 fc00::/7`
(CIDR eksplisit: `systemd-run -p` di systemd 259 hanya mengenali nama `link-local`/`multicast` bila nilainya satu
kata; dicampur prefix lain → "Failed to parse IP address prefix", percobaan 3 M5b; berkas unit menerima campuran;
metadata cloud `169.254.169.254` tertutup;
loopback/stub DNS `127.0.0.53` dan registry publik tetap) +
`RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6`. `jeda.json`
diperiksa SESUDAH daemon lama berhenti (pemilik bisa `lanjut` dari HP selagi daemon jalan); daemon wajib
**terjeda** saat start dan masih terjeda sesudah `daemon_mulai`, kalau tidak daemon di-stop; m5 menunggu ≤ 180 dtk baris `daemon_mulai` pada invocation itu. Galat (`PERAKITAN_TIDAK_LENGKAP`,
`KONFIG_DAEMON_TIDAK_VALID`, `RAHASIA_DI_ENV`, `KREDENSIAL_TIDAK_VALID`, …) → daemon di-stop, 20 baris journal
invocation itu dicetak (tanpa rahasia), dan petunjuk per kode; rollback `m5b-mundur.sh pulihkan` memulihkan
unit **dan** kode lama (S6). SHA tanpa perakitan/jembatan/PWA (sebelum #111/#112/#113) → m5 berhenti
`GAGAL: MENUNGGU: SHA … belum punya: …` tanpa mengubah apa pun.
```sh
(
set -eu
umask 022
cd /root
E=/root/seneschal-ms2-__TS__.env
case $E in *__*) echo "GAGAL: placeholder __TS__ belum diganti"; exit 1 ;; esac
[ -r "$E" ] || { echo "GAGAL: $E tidak ada (tahap 0?)"; exit 1; }
. "$E"
B=${B:-} CO=${CO:-}
[ -n "$B" ] || { echo "GAGAL: B kosong di $E (berkas variabel lama? ulangi tahap 0)"; exit 1; }
[ -d "$B" ] && [ ! -L "$B" ] && [ "$(stat -c '%u %a' "$B")" = "0 755" ] || { echo "GAGAL: $B hilang atau bukan root 0755"; exit 1; }
[ -d "$CO" ] || { echo "GAGAL: checkout $CO tidak ada"; exit 1; }
P1=__REPO__
P2=__PROJECT__
P3=__AKUN_GITHUB__
case "$P1 $P2 $P3" in *__*) echo "GAGAL: placeholder __REPO__/__PROJECT__/__AKUN_GITHUB__ belum diganti"; exit 1 ;; esac
sh "$CO/deploy/m5b/pasang.sh" "$E" m5 "REPO=$P1" "PROJECT=$P2" "AKUN_GITHUB=$P3" CAIRN_MC2=0 SESI_PER_HARI=20 \
  PWA_USER=hermes-pwa PWA_CGROUP=/system.slice/hermes-client.service
echo "TAHAP m5 OK" | tee -a "/root/seneschal-ms2-$TS.tahap"
)
```
**Tahap m6 — gerbang sebelum `lanjut` pertama (MENUNGGU m5).** Ganti `__MS2_DISETUJUI__` dengan
`MS2-DISETUJUI` **hanya** setelah pemilik menyetujui laporan MS2 secara tertulis, dan `__CREDITS_OFF__` dengan
`CREDITS-OFF` hanya setelah pemilik memastikan usage credits akun Claude **mati** (jangan dinyalakan). Ambang
kuota mingguan `P4` (bilangan bulat 0–100, bawaan 40, dicetak skrip; **bukan** dari env root). 40% adalah
**cadangan untuk pemilik** (pemakaian Claude pribadinya), berbeda dengan aturan pause orkestrator 80%; ambang
runtime daemon memakai mekanisme terpisah: plafon `SENESCHAL_AMBANG_MINGGUAN_MAKS` di `20-konfig.conf` (argumen m5
`AMBANG_MINGGUAN_MAKS`, bawaan 80) + ambang di DB daemon (awal 60; lihat "Ambang kuota mingguan runtime"); m6 sengaja **tidak**
membaca kunci root itu. Di atas ambang → jangan
`lanjut`, laporkan. Kuota dibaca sekali oleh root lewat `GET /api/oauth/usage` dengan token setup-token (tak
dicetak; tanpa proxy env, **tanpa mengikuti redirect** agar header Authorization tak terbawa ke asal lain);
**belum terbukti** token setup-token punya scope untuk endpoint itu. 401/403 bisa berarti token
**kedaluwarsa** atau **tanpa scope**; keduanya gagal-tertutup: pemilik memeriksa kuota
(dan usage credits) di aplikasi Claude di HP, lalu `__KUOTA__` diganti `KUOTA-DIKONFIRMASI`; selain itu
`TANPA` (endpoint wajib menjawab). Bila endpoint menjawab, `extra_usage.is_enabled = true` menggagalkan
gerbang. Daemon **tidak** memakai token OAuth sesi untuk cadangan kuota (desain cadangan kuota daemon
menunggu hasil cek ini; lihat "Penagihan dan kuota langganan"). `lanjut` sendiri
dilakukan pemilik dari HP (PWA), bukan Hermes.

**Uji peer ujung-ke-ujung (J1/A3).** Uji socketpair saja tak membuktikan helper bekerja di **sandbox unit
daemon** (seccomp, `ProtectSystem`, `/proc` uid lain) dan cocok dengan `SENESCHAL_PWA_CGROUP`. m6 karena itu
mengirim op `status` (`PWA_PROBE`, `m5b/fungsi.sh`) ke `/run/seneschal/pwa/pwa.sock` dari proses ber-uid PWA
**di cgroup `hermes-client.service`** = jalur produksi persis: proses root singkat menulis dirinya ke
`cgroup.procs` unit itu lalu `exec setpriv --reuid=<pwa> --init-groups` → probe (≤ 10 dtk; pengecualian
disengaja yang sama dengan bukti eBPF egress di `matriks-host.sh`; `systemd-run --scope` tak bisa masuk cgroup
unit lain, dan menunggu PWA asli menyambung tak deterministik). Wajib `ok:true`. Kontrol negatif: uid sama
dari **luar** cgroup unit → wajib `PEER_DITOLAK` (bila `SENESCHAL_PWA_CGROUP` diset; selain itu dicatat `#`).
Jembatan slot memakai helper yang sama; buktinya = sesi pertama sesudah `lanjut` (`mcp__cairn` tersedia).
```sh
(
set -eu
umask 022
cd /root
E=/root/seneschal-ms2-__TS__.env
case $E in *__*) echo "GAGAL: placeholder __TS__ belum diganti"; exit 1 ;; esac
[ -r "$E" ] || { echo "GAGAL: $E tidak ada (tahap 0?)"; exit 1; }
. "$E"
B=${B:-} CO=${CO:-}
[ -n "$B" ] || { echo "GAGAL: B kosong di $E (berkas variabel lama? ulangi tahap 0)"; exit 1; }
[ -d "$B" ] && [ ! -L "$B" ] && [ "$(stat -c '%u %a' "$B")" = "0 755" ] || { echo "GAGAL: $B hilang atau bukan root 0755"; exit 1; }
[ -d "$CO" ] || { echo "GAGAL: checkout $CO tidak ada"; exit 1; }
P1=__MS2_DISETUJUI__
P2=__CREDITS_OFF__
P3=__KUOTA__
P4=40
case "$P1 $P2 $P3" in *__*) echo "GAGAL: pernyataan pemilik __MS2_DISETUJUI__/__CREDITS_OFF__/__KUOTA__ belum diganti"; exit 1 ;; esac
sh "$CO/deploy/m5b/pasang.sh" "$E" m6 "$P1" "$P2" "$P3" "$P4"
echo "TAHAP m6 OK" | tee -a "/root/seneschal-ms2-$TS.tahap"
)
```
**Rollback M5b** (hanya atas permintaan pemilik). Skrip mandiri `/usr/local/lib/seneschal/m5b-mundur.sh`
(dipasang m3, root 0755) — **tak butuh checkout atau `TS`**, jadi bisa dijalankan kapan pun setelah tahap 12:

- `copot` = daemon M5b **dicopot total**: stop, disable (diverifikasi `UnitFileState`), hapus
  `seneschal.service` + drop-in, `seneschal-gagal@.service`, `seneschal-pwa.conf`, helper peer
  `/usr/local/lib/seneschal/seneschal-peer`, kode `/usr/local/lib/seneschal/orkestrator`; `LoadState` wajib `not-found`.
- `pulihkan /root/seneschal-m5b-<TS>.bak` = kembali ke keadaan **sebelum m3 percobaan `<TS>`**: berkas unit
  lama dari cadangan (tanpa drop-in sementara matriks `99-matriks.conf`; helper peer dari cadangan bila ada,
  selain itu dihapus = belum ada sebelum m3), lalu status enable/aktif lama
  (dicatat m3 di `.status`; nilai di luar yang dikenal → `GAGAL`). Kode orkestrator (S6): `.kode` dicatat m5 =
  keadaan sebelum m5 (`ada` → salinan `<bak>/orkestrator` dipulihkan; `tidak-ada` → kode dihapus); tanpa `.kode`
  (m5 tak jalan pada TS itu) kode yang terpasang dibiarkan. Sisa tukar m5 yang terputus (`<kode>.lama`) selalu
  dibuang (`pulihkan` dan `copot`).
  Cadangan **tanpa** unit lama = sebelum M5b → **sama persis dengan `copot`, termasuk kode dihapus** (kode yang
  tertinggal + m3 berikut = daemon start saat boot). `<TS>` wajib format tahap 0 (`YYYYMMDDTHHMMSSZ`).
- Verifikasi gagal-tertutup: galat `systemctl show` = `GAGAL`; `ActiveState` wajib `inactive`/`failed` dan
  `UnitFileState` `disabled`/kosong **sebelum** berkas apa pun dihapus.

Keduanya membiarkan status `/var/lib/seneschal` dan token (penghapusan = keputusan pemilik, lihat Rollback MS2).
Ganti `__MODE__` dengan `copot` atau `pulihkan`, dan `__CADANGAN__` dengan `/root/seneschal-m5b-<TS>.bak`
(untuk `copot`: `-`). Dipanggil lewat `env -i` agar kait tes skrip tak terwarisi dari env root.
```sh
(
set -eu
umask 022
cd /root
M=/usr/local/lib/seneschal/m5b-mundur.sh
MODE=__MODE__
C=__CADANGAN__
case "$MODE $C" in *__*) echo "GAGAL: placeholder __MODE__/__CADANGAN__ belum diganti"; exit 1 ;; esac
[ -f "$M" ] && [ "$(stat -c '%u %a' "$M")" = "0 755" ] || { echo "GAGAL: $M tak ada/bukan root 0755 (m3 tak pernah jalan?)"; exit 1; }
case $MODE in
copot) env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin sh "$M" copot ;;
pulihkan) env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin sh "$M" pulihkan "$C" ;;
*) echo "GAGAL: MODE harus copot atau pulihkan"; exit 1 ;;
esac
echo "MUNDUR M5b $MODE OK" | tee -a /root/seneschal-m5b-mundur.log
)
```

### Runbook alarm `ALUR_REPO_LAIN`

- **Arti:** tabel alur di status daemon berisi baris untuk repo yang BUKAN `SENESCHAL_REPO` (mis. baris lama
  pra-migrasi). Daemon hanya memproses alur repo terkonfigurasi di semua fase, jadi baris itu dilewati dan
  tidak pernah dihapus. Jurnal memuat `alur_repo_lain_dilewati` (task, repo baris) dan alarm membawa `repoAlur`;
  keduanya muncul sekali per task per proses (restart mengulanginya).
- **Seharusnya tidak terjadi:** instalasi baru hanya mengelola repo `-oss`. Muncul berarti status daemon
  diwarisi dari instalasi lama atau `SENESCHAL_REPO` diubah.
- **Penyelesaian:** (1) pastikan `SENESCHAL_REPO` memang repo yang dikehendaki. (2) Bila baris itu sisa lama,
  batalkan task-nya di Cairn: bila task itu bertanda repo terkonfigurasi, daemon (`hentikanDibatalkan`)
  menghentikan baris lamanya pada siklus berikut; selain itu baris tak berbahaya (hanya dilewati) dan pemilik
  memutuskan: biarkan, atau jalankan daemon terpisah untuk repo itu. Jangan menyunting
  basis data status secara manual.

### Pembaruan kode daemon: PWA v3 `arahan` (skema status aditif)

Tanpa perubahan unit, tmpfiles, polkit, env, atau token: kode daemon dipasang seperti pembaruan kode lain (m4 → m5
pada `TS` baru; daemon start terjeda). Saat pertama membuka `daemon.sqlite`, daemon menambah kolom
`permintaan.kunci` (NULL untuk baris lama) + indeks `UNIQUE permintaan_kunci` di dalam transaksi pembukaan yang sama;
`user_version` **tetap 1**, jadi rollback kode (`pulihkan` `.kode`) aman: daemon lama membuka DB yang sama (memeriksa
versi + tabel; kolom tambahan diabaikan karena semua INSERT/SELECT-nya menyebut kolom). Berkas `daemon.sqlite` tak
bisa ditulis → daemon tak start (`STATUS_TAK_TERBUKA`, sama dengan sebelumnya). Urutan dengan `hermes-client` bebas
(docs/api-pwa.md §Versi). Arahan diterima walau terjeda; perencana baru jalan sesudah `lanjut` dan memakai jatah
harian (slot `plan`, unit `seneschal-sesi-plan@`/`seneschal-kotak-plan@` dan direktori jembatan `plan` sudah wajib
sejak M5b: `periksaPerakitan`, matriks host, gerbang m6). Catatan: sesi perencana belum menerima kapabilitas
jembatan `mcp__cairn` (mcp.json kosong dari helper, `daemon/jembatan.ts`) dan siklus belum mengirim digest proyek,
jadi perencana menyusun rencana dari repo (`main` + AGENTS.md/README) dan teks arahan saja.

## Risiko sisa dan catatan (tercatat juga di §10.3)

- **Loopback daemon terbuka penuh (M5b, review #101).** `IPAddressDeny` unit daemon tak menutup loopback,
  karena Cairn (`127.0.0.1:7420`) dan stub DNS (`127.0.0.53`) ada di sana; akibatnya daemon juga bisa
  menjangkau layanan loopback lain di host, bukan hanya Cairn.
  `IPAddressAllow`/`Deny` systemd tak bisa membatasi per port. Daemon adalah kode deterministik milik
  pemilik (bukan sesi LLM), jadi diterima sebagai risiko sisa; opsi pengetatan: aturan nftables per uid
  `seneschal` (pola R1 T5: `meta skuid` + allowlist `127.0.0.1:7420` dan `127.0.0.53:53`).
- **Token GitHub daemon hanya lewat `LoadCredential=` (syarat unit daemon M5b; kini di `systemd/seneschal.service`).** Berkas
  `/etc/seneschal/github-token` root:root 0600 (direktori root 0700); unit daemon M5b wajib memuatnya dengan
  `LoadCredential=github-token:/etc/seneschal/github-token` dan membaca `$CREDENTIALS_DIRECTORY`, bukan
  `EnvironmentFile=`/izin grup, sehingga user `seneschal` dan subprosesnya tak bisa membaca berkas langsung.
  Unit sesi dan proxy tetap `InaccessiblePaths=/etc/seneschal`.
- **Sumber kotak yatim** (MS1b-5): `akar/<slot>/<id>` tanpa `sesi/<id>` (pasca tak bisa membaca `akhir`)
  tertinggal sampai sapuan M5a3; tak bisa disalahgunakan (milik root, slot tetap).
- **Kuota per slot, bukan per sesi** (§4.5 menyebut per direktori sesi). Project id = slot; satu sesi per
  slot, jadi efeknya sama selama sesi selesai diakhiri. Pohon sesi kini diakhiri daemon sesudah sesi selesai dan
  disapu berkala (lihat "Siklus hidup pohon sesi"), sehingga hanya sisa yang gagal diakhiri (dengan backoff)
  yang masih memakan kuota slot. Yang BELUM ditangani: `.hapus-*` (penghapusan terputus; butuh unit pembersih
  root M5a3, helper sesi tidak menyapunya) dan `akar/<slot>/<id>` yatim tanpa `sesi/<id>`. Isi `masuk/` ikut
  kuota slot (di-`chproj` saat pra). Kuota per sesi sungguhan butuh project id per sesi + `limit` saat
  pra; ditunda sampai ada kebutuhan.
- **Log stream/stderr/status di root fs tanpa batas ukuran.** `/var/log/seneschal/sesi/` berada di root
  fs, dan sesi menulis stdout/stderr sesukanya dalam batas `RuntimeMaxSec`. tmpfiles membersihkan setelah
  30 hari, tetapi satu sesi bisa mengisi disk. Rencana: daemon memantau ukuran berkas stream (sudah
  membaca dengan batas byte) dan menghentikan unit di atas ambang (M5a2), ditambah `logrotate`/kuota
  untuk direktori itu (MS2/M5b). Sampai itu, PSI/`statvfs` M5a1 menunda sesi baru saat disk menipis.
  Rotasi direktori itu **wajib rename/`create`, tanpa `copytruncate`**: tail ulang daemon (`lanjutDari`)
  mendeteksi berkas yang diganti (dev+ino) atau dipotong di bawah offset, tetapi tidak truncate lalu tulis
  ulang yang melewati offset pada inode yang sama (review #85 C1).
- **polkit tidak melihat `--job-mode` (R1).** Aturan memeriksa `unit` dan `verb` saja; `seneschal` bisa
  memanggil `start`/`stop` unit sesi dengan mode job apa pun, termasuk `flush` (membatalkan job lain yang
  sedang antre di systemd, DoS terbatas) dan `ignore-dependencies` (melewati `RequiresMountsFor`; helper
  pra tetap menolak spool yang bukan XFS berkuota). Tidak memberi eskalasi hak, dicatat sebagai risiko
  sisa; daemon hanya memakai mode bawaan (`mulaiUnitSesi`/`PenghentiSesiSystemd`).
- **Matriks menurunkan kuota slot ke 64m** dan menulis drop-in instance sementara: hanya sebelum
  produksi (skrip menolak bila ada unit sesi aktif; kuota dipulihkan saat keluar).
- **`shell-snapshots`/`session-env` dikeluarkan dari allowlist config** sampai MS2 membuktikan aman.
- **Jaringan:** sesi `PrivateNetwork=yes` + `IPAddressDeny=any` (hanya `lo`); satu-satunya jalan keluar adalah
  `api.sock` ke proxy egress (MS1b). Tanpa registry npm (S9): `npm ci`/`pnpm install` di sesi gagal, pekerja
  mengandalkan CI untuk tes yang butuh dependensi; bila dibutuhkan = milestone terpisah.
- **DoS lintas slot di proxy (S11).** Satu proses melayani empat slot: parse/validasi/serialisasi ulang JSON
  sinkron (≤ 4 MiB, beberapa puluh ms) memblok event loop untuk slot lain, `MemoryMax=512M`/heap 256 MiB
  dan `LimitNOFILE` dibagi, crash (OOM) memutus semua slot (restart 2 dtk). Dibatasi per slot (8 permintaan,
  64 koneksi, 8 MiB tertahan, 1 body besar), bukan diisolasi; proses per slot = opsi bila terbukti perlu.
- **Shim jembatan (S7)** dipasang root pada tahap 3 MS2 dan diperiksa matriks-host (milik root sampai `/`,
  tanpa tulis g/o, impor hanya `node:`; `WAJIB_SHIM=1` menggagalkan matriks bila tak terpasang). Alat daemon
  lewat socket jembatan belum diuji matriks.

## Verifikasi tanpa root

```sh
sh deploy/periksa-unit.sh          # systemd-analyze verify, keluaran apa pun = gagal
pnpm --filter @seneschal/orchestrator test   # termasuk test/deploy-*.test.ts (polkit, isi unit)
```

**Hanya untuk pengembang dan CI, bukan Hermes:** perintah di atas menjalankan kode repo. Hermes tidak
menjalankannya sebagai root, dan tes repo tidak dijalankan di VPS di luar sandbox untuk PR tulisan agent
(butir Y7 review M3a); di MS2 Hermes hanya menjalankan `deploy/ms2/pasang.sh` dari checkout `SHA` yang disetujui pemilik.

`periksa-unit.sh` menyalin unit ke root staging sementara dan membuat berkas tiruan untuk executable
(`tini`, `node`, wrapper, helper) agar verify bisa memeriksa path. Yang **tidak** bisa dicek tanpa host
nyata: keberadaan user `seneschal-agent-<slot>`, berkas bind/kredensial, mount spool, dan perilaku
namespace. Semua itu = matriks MS2.
