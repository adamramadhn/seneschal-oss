/**
 * Penyaring pesan galat yang dikirim ke klien. Menghapus alamat internal (URL, IPv4/IPv6, host:port,
 * host internal tanpa port, localhost), kredensial `user:pass@`, path sistem berkas (termasuk UNC
 * dan dotfile), dan baris stack. Log server tetap memakai galat asli. Data domain (ID, repo
 * `owner/nama`, email, waktu ISO, rute `/ledger/…`) tidak tersentuh. Bila ragu (mis. `1.2.3.4` atau
 * `peran:x@y` di teks bebas), penyaring memilih aman: disensor. Pelaku `peran:email` hanya utuh
 * sebagai nilai kunci detail pelaku (`diputuskan_oleh`, …), lihat `saringNilai`.
 *
 * Kinerja: teks dipotong ke `MAKS` karakter SEBELUM regex dijalankan, dan setiap kuantifier yang
 * bisa mundur (backtrack) dibatasi panjangnya atau hanya mulai di awal deret karakter (lookbehind),
 * sehingga biaya per teks linear dan kecil (lihat test/bench/saring-bench.ts).
 */

const OKTET = "(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
const IPV4 = `(?:${OKTET}\\.){3}${OKTET}`;
const H16 = "[0-9a-f]{1,4}";
/**
 * IPv6 tanpa kurung: bentuk penuh 8 grup, 6 grup + IPv4, atau bentuk ringkas (dengan `::`). Bentuk
 * ringkas wajib memuat angka (`fe80::1`, `::ffff:…`, `2001:db8::7`) agar `a::b`/`dead::beef`
 * tidak dianggap alamat.
 */
const IPV6 = [
  `(?:${H16}:){7}${H16}`,
  `(?:${H16}:){6}${IPV4}`,
  `(?=[0-9a-f:]{0,39}\\d)(?:${H16}(?::${H16}){0,6})?::(?:(?:${H16}:){0,5}${IPV4}|${H16}(?::${H16}){0,6})?`,
].join("|");

/** Akhiran nama host yang hanya dipakai di jaringan internal (tanpa port pun disensor). */
const TLD_INTERNAL =
  "(?:local|localdomain|internal|intranet|lan|corp|home\\.arpa|svc|vcn|oraclevcn\\.com)";

/** Kode galat jaringan Node; token sesudahnya adalah host (`getaddrinfo ENOTFOUND db`). */
const KODE_JARINGAN =
  "(?:ENOTFOUND|EAI_AGAIN|EAI_FAIL|EAI_NONAME|ECONNREFUSED|ECONNRESET|ECONNABORTED|ETIMEDOUT|EHOSTUNREACH|EHOSTDOWN|ENETUNREACH)";

const POLA: [RegExp, string | ((...a: string[]) => string)][] = [
  // Baris stack trace ("    at fn (/path/file.js:1:2)") dihapus seluruhnya.
  [/\r?\n[ \t]*at\s[^\n]*/g, ""],
  [/\bnode:[a-z_/]+/gi, "[internal]"],
  [/\b[a-z][a-z0-9+.-]{0,31}:\/\/[^\s"'<>`)\]]+/gi, "[url]"],
  // Kredensial tanpa skema (`user:pass@db.internal:5432`), termasuk `owner:pass@host`: di teks bebas
  // `peran:x@host` tak bisa dibedakan dari kredensial, jadi selalu disensor. Sandi boleh memuat `@`
  // (`@` terakhir memisahkan host) dan `/` (sandi base64, `pa/ss+w0rd`). Host > 253 karakter tetap
  // dilahap seluruhnya (ekor `[a-z0-9.-]*` tanpa lanjutan yang bisa gagal, jadi tak ada backtracking).
  [
    /(?<![\w.%+-])[\w.%+-]{1,64}:[^\s"'<>`]{1,256}@(?:\[[0-9a-f:.%\w-]{0,64}\]|[a-z0-9.-]{1,253}[a-z0-9.-]*)(?::\d{1,5}\b|(\/))?/gi,
    (_c: string, garis?: string) => `[kredensial]@[host]${garis ?? ""}`,
  ],
  // Bentuk `x:y@host` yang lolos pola di atas (user > 64, sandi > 256, host > 253, atau karakter
  // tak lazim): seluruh token tanpa spasi disensor. Pemeriksaan per token linear (lihat `kredensialLebih`).
  [/\S+/g, (t: string) => (kredensialLebih(t) ? "[kredensial]@[host]" : t)],
  // Path sebelum host:port agar `/app/x.js:10` menjadi `[path]:10`, bukan `/app/[host]`.
  [
    /(?<![\w.-])\/(?:opt|etc|var|home|root|usr|tmp|srv|proc|run|mnt|data|lib|snap|dev|sys|private|Users)(?:\/[^\s"'`,;:)\]]*)?/g,
    "[path]",
  ],
  // Path absolut lain dengan ≥ 2 segmen (`/app/dist/x.js`) atau berekstensi (`/cairn.db`), kecuali
  // rute API `/ledger/…` yang aman ditampilkan.
  [
    /(?<![\w.~-])\/(?!ledger(?:[/\s"'`,;:)\]]|$))[\w.@+~-]{1,255}(?:\/[^\s"'`,;:)\]]*|\.[a-z0-9]{1,8}\b)/gi,
    "[path]",
  ],
  // Dotfile di root (`/.env`, `/.npmrc`).
  [/(?<![\w.~-])\/\.\w[\w.-]{0,254}/g, "[path]"],
  // Path relatif / home: `./data/x`, `../x`, `~/x`.
  [/(?<![\w.~-])(?:\.{1,2}|~)\/[^\s"'`,;:)\]]+/g, "[path]"],
  [/\b[A-Z]:\\[^\s"'`,;)]+/g, "[path]"],
  // UNC Windows (`\\server\share\x`).
  [/(?<![\w\\])\\\\[\w.$-]{1,255}\\[^\s"'`,;)]*/g, "[path]"],
  [/\[[0-9a-f.]{0,64}:[0-9a-f:.]{0,64}(?:%[\w.-]{1,32})?\](?::\d{1,5})?/gi, "[host]"],
  // IPv6 tanpa kurung (sebelum IPv4 agar `::ffff:10.0.0.5` hilang utuh). Butuh `::` atau 8 grup,
  // jadi jam ISO (`T00:00:00`) tidak tersentuh.
  [new RegExp(`(?<![\\w:.])(?:${IPV6})(?:%[\\w.-]{1,32})?(?![\\w:])`, "gi"), "[host]"],
  // IPv4 (oktet ≤ 255). Bukan IP: bagian dari string bertitik lebih panjang (`1.2.3.4.5`), menempel
  // pada huruf (`v1.2.3.4`), atau didahului kata `versi`/`version`. `1.2.3.4` polos tetap disensor
  // (tak bisa dibedakan dari IP), begitu pula `x@1.2.3.4` (bisa `root@10.0.0.5`).
  [
    new RegExp(
      `(?<![\\w.])(?<!\\bversi(?:on)?\\s)${IPV4}(?::\\d{1,5})?(?![\\w]|\\.\\d|:\\d)`,
      "gi",
    ),
    "[host]",
  ],
  [/\blocalhost(?::\d{1,5})?\b/gi, "[host]"],
  // Host bertitik dengan port; hanya mulai di awal deret nama (lookbehind) agar linear.
  [/(?<![\w.-])(?:[a-z0-9-]{1,63}\.){1,127}[a-z][a-z0-9-]{0,62}:\d{1,5}\b/gi, "[host]"],
  // Host tanpa titik dengan port (`cairn:7420`). Port ≥ 2 digit agar `baris:1` tetap terbaca.
  [/(?<![\w.:/@-])[a-z][a-z0-9-]{0,62}:\d{2,5}(?![\w:]|\.\w)/gi, "[host]"],
  // Host internal tanpa port (`cairn.internal`, `db.svc.cluster.local`).
  [
    new RegExp(`(?<![\\w.-])(?:[a-z0-9-]{1,63}\\.){1,127}${TLD_INTERNAL}(?![\\w-]|\\.\\w)`, "gi"),
    "[host]",
  ],
  // Token sesudah kode galat jaringan (`getaddrinfo ENOTFOUND db`), bila belum disensor.
  [new RegExp(`\\b(${KODE_JARINGAN})(\\s+)(?!\\[)[^\\s,;)"'\`]{1,255}`, "g"), "$1$2[host]"],
];

const KARAKTER_USER = /[\w.%+-]/;
const AWAL_HOST = /[a-z0-9[]/i;

/**
 * Apakah token memuat bentuk kredensial `x:y@host`: ada `:` yang didahului karakter user, lalu (sesudah
 * minimal satu karakter sandi) `@` yang diikuti awal nama host. Satu kali lintas, tanpa regex mundur.
 */
function kredensialLebih(t: string): boolean {
  const at = t.lastIndexOf("@");
  if (at < 3 || !AWAL_HOST.test(t[at + 1] ?? "")) return false;
  for (let i = 1; i < at - 1; i++) {
    if (t[i] === ":" && KARAKTER_USER.test(t[i - 1] as string)) return true;
  }
  return false;
}

/** Panjang maksimum teks yang disaring/dikirim. Dipotong SEBELUM regex (batas biaya CPU). */
const MAKS = 2000;
const TERPOTONG = "…[terpotong]";

/**
 * Memotong ke `MAKS` karakter. Token terakhir yang terpotong dibuang seluruhnya: potongan alamat
 * atau kredensial (`user:pa…`) bisa tidak lagi cocok dengan pola dan lolos tanpa disensor.
 */
function potong(s: string): string {
  if (s.length <= MAKS) return s;
  const awal = s.slice(0, MAKS);
  let i = awal.length;
  while (i > 0 && !/\s/.test(awal[i - 1] as string)) i--;
  const kepala = awal.slice(0, i).trimEnd();
  return kepala ? `${kepala} ${TERPOTONG}` : TERPOTONG;
}

export function saringTeks(s: string): string {
  let hasil = potong(s);
  for (const [pola, ganti] of POLA) hasil = hasil.replace(pola, ganti as string);
  return hasil;
}

/** Kunci detail yang nilainya adalah pelaku (diisi Cairn dari `x-cairn-actor`/peran). */
const KUNCI_PELAKU = new Set(["diputuskan_oleh", "resolved_oleh", "pelaku"]);
/**
 * `peran` atau `peran:email` dengan email berbentuk valid (mis. `owner:pemilik@contoh.id`). Domain
 * email ber-TLD internal (`owner:x@db.internal`) tidak dianggap pelaku: bisa membocorkan host.
 */
const PELAKU =
  /^(?:owner|system|agent|readonly)(?::[a-z0-9._%+-]{1,64}@[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63}){0,8}\.[a-z]{2,24})?$/i;
// `(?:^|[.@])`: domain persis `home.arpa` (`owner:x@home.arpa`) tanpa titik di depan juga internal.
const PELAKU_INTERNAL = new RegExp(`(?:^|[.@])${TLD_INTERNAL}$`, "i");
const pelakuSah = (v: string) => PELAKU.test(v) && !PELAKU_INTERNAL.test(v);

/** Kedalaman maksimum `saringNilai`; objek/array lebih dalam diganti penanda, bukan nilai mentah. */
const KEDALAMAN_MAKS = 8;
const TERLALU_DALAM = "[terlalu dalam]";

/**
 * Menyaring semua string di dalam nilai JSON (rekursif; objek/array di bawah kedalaman
 * `KEDALAMAN_MAKS` diganti `TERLALU_DALAM`, tidak dikirim mentah). Pengecualian satu-
 * satunya: nilai berbentuk `PELAKU` pada kunci `KUNCI_PELAKU` (mis. `diputuskan_oleh` di detail 409)
 * dibiarkan utuh, karena berasal dari ledger, bukan dari galat internal.
 */
export function saringNilai(v: unknown, kedalaman = 0, kunci?: string): unknown {
  if (typeof v === "string") {
    if (kunci !== undefined && KUNCI_PELAKU.has(kunci) && pelakuSah(v)) return v;
    return saringTeks(v);
  }
  if (v === null || typeof v !== "object") return v;
  if (kedalaman > KEDALAMAN_MAKS) return TERLALU_DALAM;
  if (Array.isArray(v)) return v.map((x) => saringNilai(x, kedalaman + 1));
  return Object.fromEntries(
    Object.entries(v as Record<string, unknown>).map(([k, x]) => [
      k,
      saringNilai(x, kedalaman + 1, k),
    ]),
  );
}
