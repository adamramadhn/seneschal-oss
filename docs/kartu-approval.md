# Skema kartu approval

Cairn menyimpan `approval.kartu` apa adanya: string atau objek bebas (`skemaApprovalBaru`).
Dokumen ini menetapkan **kunci yang ditulis agent/orkestrator** agar layar `/ledger` di
hermes-client bisa menampilkan kartu berformat tetap:

> Proyek + digest 2 kalimat · Keputusan · Konteks · Opsi · Dampak · Pending terkait

Cairn tidak memvalidasi kunci ini, dan client harus tetap toleran terhadap kartu yang tidak
lengkap atau berbentuk lain.

## Kunci

| Kunci | Tipe | Wajib | Isi |
|---|---|:-:|---|
| `keputusan` | string | ya | Pertanyaan yang harus dijawab owner, satu kalimat ("Setujui spec lupa kata sandi via email?") |
| `konteks` | string | disarankan | Mengapa keputusan ini muncul sekarang; fakta, bukan opini |
| `opsi` | string atau string[] | disarankan | Pilihan yang tersedia, dengan rekomendasi bila ada ("A: … (disarankan)") |
| `dampak` | string | disarankan | Apa yang berubah atau tertahan untuk tiap pilihan |
| `digest` | string | tidak | Ringkasan proyek **2 kalimat** khusus kartu ini. Bila kosong, client memakai baris Tujuan + Kondisi dari digest live dan memberinya label "ringkasan otomatis" |
| `pending_terkait` | string[] (`PND-n`) | tidak | Pending lain yang relevan. Nilai yang bukan `PND-n` diabaikan |

Yang **tidak** perlu ditulis di kartu karena diambil dari Cairn:

- **Proyek**: nama dari `project.nama`.
- **Pending terkait** juga otomatis mencakup `approval.pending` (approval `tunda`) dan pending
  open dengan `blocking_for: task:<approval.task>`.

## Contoh

```json
{
  "task": "T-6",
  "jenis": "spec",
  "kartu": {
    "digest": "Kerangka hampir siap rilis pertama. Login sudah merged; tabel user tertahan CI.",
    "keputusan": "Setujui spec alur lupa kata sandi via email?",
    "konteks": "Klien minta reset mandiri; tanpa ini admin reset manual tiap minggu.",
    "opsi": ["A: tautan sekali pakai 30 menit (disarankan)", "B: kode 6 digit via email", "C: tunda ke fase 2"],
    "dampak": "A/B menambah satu tabel token + template email; C tidak menambah pekerjaan.",
    "pending_terkait": ["PND-2"]
  }
}
```

Waiver (`tunda`) memakai kunci yang sama. Untuk waiver, owner **wajib** mengisi catatan saat
menyetujui (aturan hermes-client, juga ditegakkan Cairn sejak keputusan-desain 32), jadi `dampak` sebaiknya menjelaskan risiko melanjutkan
tanpa pending selesai.

## Kunci terstruktur Seneschal (Fase 3)

Ditulis **kode daemon** Seneschal dengan token `system` (spec, kontrak, dan sensitif), bukan teks
bebas LLM, dan dibaca gerbang merge ([`fase-3-orkestrator.md`](fase-3-orkestrator.md) §5.4–5.5).
Kartu tetap memuat kunci umum di atas.

| Kunci | Tipe | Jenis approval | Isi |
|---|---|---|---|
| `cakupan.berkas` | string[] (glob) | kontrak | Berkas yang boleh disentuh PR. Diff di luar ini → approval kontrak baru |
| `cakupan.maks_baris` | number | kontrak | Batas baris berubah di luar lockfile/tes; bawaan 400 |
| `anak` | `{task, judul, cakupan}[]` | kontrak (induk) | Anak yang **diharapkan** daemon, dengan cakupan per anak (`cakupan.berkas`, `cakupan.maks_baris`). Cairn mencocokkannya dengan task ber-`induk` = task ini dalam transaksi pembuatan dan menyimpan snapshot di kolom `approval.anak` (beda → 409). Yang mewarisi = anggota snapshot itu, bukan isi kartu |
| `pr` | number | sensitif | Nomor PR |
| `head_sha` | string (40 heks) | sensitif | SHA yang disetujui; gerbang hanya menerima approval bila sama dengan SHA yang di-merge |
| `basis_sha` | string (40 heks) | sensitif | Basis diff |
| `berkas_sensitif` | string[] | sensitif | Path sensitif yang tersentuh, PERSIS (data gerbang, dibandingkan dengan diff head; bukan untuk dirender mentah). Rename = dua entri hapus + tambah (`--no-renames`, fase-3 §10.3 Y2), bukan `lama → baru` |
| `rincian_sensitif` | `{path, status, mode_lama, mode_baru, tambah, hapus, aneh[]}[]` | sensitif | Per berkas sensitif: status `A`/`D`/`M`/`T`, mode lama/baru, baris, kode `aneh` (symlink, path kontrol, biner, …). `path` mentah: render wajib meng-escape |
| `diffstat` | string | sensitif | Ringkasan per berkas `path \| +a -h` (maks 200 baris + total), path sudah di-escape |
| `tautan_diff` | string (URL github.com) | sensitif | Compare `basis_sha...head_sha` |
| `review` | `{sesi, hash_brief, sha}` | sensitif | Bukti putusan reviewer AMAN untuk `head_sha` yang diikat kartu. Gerbang menolak kartu bila putusan terkini untuk SHA itu berbeda (review ulang) atau bukan AMAN |
| `ci` | `{nama, run, attempt, job}[]` | sensitif | Bukti CI hijau (job wajib Actions: id run, `run_attempt`, id job) untuk `head_sha`. Re-run sesudah approval → kartu basi |

**Teks tampil (review #59 W1).** Karena klien saat ini hanya merender teks (`konteks`, dll.), daemon
menulis di `konteks`/`diffstat`/`keputusan`/`opsi`/`dampak` dengan karakter tak tampak di-escape menjadi
`\u{XXXX}` yang terlihat: kontrol (termasuk newline di dalam path/judul), format (bidi `U+202E`, ZWSP),
`U+2028/2029`, default-ignorable, surrogate tunggal, tanda kombinasi, private use, belum ditetapkan,
dan spasi non-ASCII. Path dari diff ditampilkan DIKUTIP ala JSON (`"…"`, `\"`, `\\`) dengan semua selain
ASCII cetak ditulis `\u{XXXX}`; judul anak dan glob juga dikutip. `konteks`/`dampak` hanya berisi teks
daemon (data agent tak pernah masuk ke sana). Kartu sensitif menampilkan SEMUA berkas
sensitif di `konteks` (satu baris per berkas, entri aneh ditandai `⚠ aneh: <kode>`); bila tak muat
(> 300 berkas atau kartu > 56 KiB, batas body Cairn 64 KiB) kartu TIDAK dibuat (`KARTU_TERLALU_BESAR`),
bukan dipotong. Render ML wajib menerapkan escape yang sama untuk kunci terstruktur.

Gerbang hanya memercayai kunci ini pada approval dengan `dibuat_peran = system` (perubahan Cairn
MC2); daftar anak yang mewarisi selalu diambil dari kolom snapshot `approval.anak` (MC1), bukan dari
kartu. Client lama mengabaikan objek bersarang (`cakupan`, `anak`), jadi daemon juga menulis
ringkasannya sebagai teks di `konteks`; render penuh (anak dari snapshot, label `dibuat_peran`)
adalah milestone ML di hermes-client. Teks kartu dirender sebagai teks, bukan HTML.

## Toleransi client

- Kartu berupa string → seluruh string dianggap `keputusan`.
- Kunci hilang atau bertipe salah → ditampilkan "tidak diisi".
- Angka dan boolean diubah ke teks. Objek bersarang diabaikan.
