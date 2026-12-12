// Validator bersama wrapper dan helper sesi Seneschal (MS1a, docs/fase-3-orkestrator.md §4.2).
// Milik root, /usr/local/lib/seneschal/. Node tanpa dependensi; semua masukan dianggap tak tepercaya.
import { createHash } from "node:crypto";
import { closeSync, fstatSync, constants as K, lstatSync, openSync, readSync } from "node:fs";

/** Slot → jenis sesi (selaras `JENIS_SLOT` di packages/orchestrator/src/penjadwal/slot.ts). */
export const SLOT = Object.freeze({
  p1: "pekerja",
  p2: "pekerja",
  rev: "reviewer",
  plan: "perencana",
});
export const RE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const RE_MODEL =
  /^(?:opus|sonnet|haiku|fable|claude-(?:opus|sonnet|haiku|fable)-[0-9]{1,2}(?:-[0-9]{1,2})?(?:-[0-9]{8})?)$/;
export const EFFORT = Object.freeze(["low", "medium", "high", "xhigh", "max"]);

/** Alat per jenis: milik root, tidak bisa diubah daemon (perubahan = PR K6). */
export const ALAT = Object.freeze({
  pekerja: Object.freeze(["Read", "Glob", "Grep", "Edit", "Write", "Bash", "mcp__cairn"]),
  reviewer: Object.freeze([
    "Read",
    "Glob",
    "Grep",
    "Bash(git diff:*)",
    "Bash(git log:*)",
    "Bash(git show:*)",
    "mcp__cairn",
  ]),
  perencana: Object.freeze(["Read", "Glob", "Grep", "mcp__cairn"]),
});

/**
 * Probe kuota mingguan (milik root, tak bisa diubah daemon; perubahan = PR K6): satu giliran haiku tanpa alat
 * dan tanpa repo yang gunanya HANYA memancing jawaban hulu ber-header kuota 7 hari (egress menulisnya ke
 * `/run/seneschal/kuota/7d.json`); keluaran sesi probe tak dipakai untuk keputusan apa pun. Probe berjalan di
 * unit slot `plan` yang sudah ada (tanpa unit/user/direktori socket baru): parameter.json berjenis `probe`
 * hanya sah di slot ini, dan model/effort/giliran dikunci. Prompt, model, dan flag tetap di kode ini; daemon
 * hanya menulis prompt yang HARUS persis `PROMPT_PROBE` (wrapper menolak selain itu: `PROMPT_TIDAK_VALID`).
 */
export const JENIS_PROBE = "probe";
export const SLOT_PROBE = Object.freeze(["plan"]);
export const MODEL_PROBE = "haiku";
export const EFFORT_PROBE = "low";
export const PROMPT_PROBE = "Reply with the single word: ok";
/** argv probe: tanpa --effort/--add-dir/--mcp-config/--allowedTools; tanpa alat (`--tools ""`) dan tanpa MCP. */
export const ARGV_PROBE = Object.freeze([
  "-p",
  "--output-format",
  "stream-json",
  "--verbose",
  "--model",
  MODEL_PROBE,
  "--max-turns",
  "1",
  "--tools",
  "",
  "--strict-mcp-config",
  "--setting-sources",
  "user",
  "--no-session-persistence",
]);

export const JALUR = Object.freeze({
  spool: "/var/spool/seneschal",
  logSesi: "/var/log/seneschal/sesi",
  /** Biner claude ter-pin (dipasang root di MS2). */
  claude: "/usr/local/lib/seneschal/claude/bin/claude",
  /** Shim MCP jembatan milik root (`seneschal-mcp-shim`, dipasang bersama daemon). */
  shim: "/usr/local/lib/seneschal/bin/seneschal-mcp-shim",
  jembatan: "/run/seneschal/jembatan",
  egress: "/run/seneschal/egress",
  home: "/home/sesi",
  /** Cache `node_modules` offline per hash manifest (milik root, read-only bagi sesi; tahap 2 deps offline). */
  cacheDeps: "/var/cache/seneschal/deps",
});

/**
 * Isi CLAUDE_CONFIG_DIR: yang di-bind read-only dari root, dan yang boleh ditulis sesi (transkrip/status).
 * `shell-snapshots`/`session-env` sengaja TIDAK diizinkan: kemungkinan di-source ulang pada `--resume`
 * (persistensi ala ~/.bashrc antar giliran). Dimasukkan kembali hanya bila MS2 membuktikan aman.
 */
export const CONFIG_RO = Object.freeze([
  "settings.json",
  "CLAUDE.md",
  "agents",
  "commands",
  "skills",
]);
export const CONFIG_DIIZINKAN = Object.freeze(["projects", "todos", "statsig", "file-history"]);

export const MAKS = Object.freeze({
  parameter: 64 * 1024,
  skema: 32 * 1024,
  prompt: 1024 * 1024,
  kapabilitas: 256,
  /** Bundle basis/review (Z15, §2.3 butir 1): salinan root di siap/, terhitung kuota slot. */
  bundle: 64 * 1024 * 1024,
  /** `masuk/deps.json` (manifest pnpm dari `main`, ditulis daemon). */
  deps: 4 * 1024 * 1024,
});

export class GalatSesi extends Error {
  /** `detail`: stderr program eksternal (dipotong, tanpa karakter kontrol) untuk diagnosis di log. */
  constructor(kode, detail) {
    super(kode);
    this.kode = kode;
    if (detail)
      this.detail = String(detail)
        .replace(/[^\x20-\x7e]+/g, " ")
        .trim()
        .slice(-300);
  }
}
const galat = (kode) => new GalatSesi(kode);

export function validasiSlotId(slot, id) {
  if (typeof slot !== "string" || !Object.hasOwn(SLOT, slot)) throw galat("SLOT_TIDAK_VALID");
  if (typeof id !== "string" || !RE_UUID.test(id)) throw galat("ID_TIDAK_VALID");
}

export function pohonSesi(spool, id) {
  const akar = `${spool}/sesi/${id}`;
  return {
    akar,
    masuk: `${akar}/masuk`,
    siap: `${akar}/siap`,
    kerja: `${akar}/kerja`,
    keluar: `${akar}/keluar`,
    config: `${akar}/config`,
    /** `node_modules` jadi (bind read-only opsional dari cache root; tahap 2 deps offline). */
    deps: `${akar}/deps`,
  };
}

/** Versi resep build deps (perintah, properti unit, format): bagian kunci cache, naikkan bila berubah. */
export const VERSI_RESEP_DEPS = 5; // 2: loopback + LimitFSIZE; 3: isolasi berkas; 4: pengerasan kotak; 5: resolv statis (review #128)
/** `package.json` di akar atau di direktori workspace: segmen tanpa awalan `.`, bukan `node_modules`. */
const RE_MANIFEST =
  /^(?:(?!node_modules\/)[A-Za-z0-9_@][A-Za-z0-9._@-]{0,99}\/){0,8}package\.json$/;
const BERKAS_AKAR_DEPS = Object.freeze(["pnpm-lock.yaml", "pnpm-workspace.yaml"]);

/** `packageManager` yang diterima: pnpm versi pasti (opsional hash corepack), bukan URL/manajer lain. */
const RE_PACKAGE_MANAGER = /^pnpm@\d{1,4}\.\d{1,4}\.\d{1,4}(\+sha(256|512)\.[0-9a-f]{64,128})?$/;
/**
 * `pnpm-workspace.yaml`: DAFTAR IZIN kunci tingkat atas (review #128 r1–r2: daftar-tolak regex dikelabui flow
 * mapping, merge `<<`, tag, kunci kompleks/ber-escape, berkas ber-indentasi, CR saja, tab). Tanpa CR, tab,
 * flow `{}`/`[]`, anchor/alias, tag, merge, kunci `?`, backslash, penanda dokumen/directive; baris isi pertama tanpa
 * indentasi; setiap baris kolom 0 (selain item `- `) = kunci izin. `catalog*` TIDAK diizinkan (`catalog:`
 * ditolak di package.json). Lapis tambahan; batas keamanan = isolasi unit build.
 */
const RE_KUNCI_WORKSPACE_IZIN =
  /^(packages|allowBuilds|onlyBuiltDependencies|ignoredBuiltDependencies|neverBuiltDependencies):(\s|$)/;
const RE_YAML_TERLARANG = /[\r\t{}[\]!\\]|<<|(^|[\s,[:-])[&*][A-Za-z0-9_-]|^\s*\?|^(---|\.\.\.|%)/m;
/**
 * Spesifikasi dependensi registry saja: rentang semver (bukan `.`/`..`/arsip/jalur), `workspace:` tanpa `..`,
 * alias `npm:nama@rentang`.
 */
const RE_SPES_DEPS =
  /^(?:(?!\.{1,2}$)(?!.*\.(?:tgz|tar|gz|bz2|xz|zst|zip)$)[0-9A-Za-z.^~<>=*|+ -]{1,200}|workspace:(?!.*\.\.)[0-9A-Za-z.^~<>=*|+ -]{0,100}|npm:(?:@[a-z0-9._-]{1,100}\/)?[a-z0-9._-]{1,100}@[0-9A-Za-z.^~<>=*|+ -]{1,100})$/i;
const KUNCI_SPES = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
  "overrides",
  "resolutions",
];
/** Kunci objek `pnpm` di package.json yang diizinkan (packageExtensions/patchedDependencies/dll. ditolak). */
const KUNCI_PNPM_IZIN = new Set([
  "overrides",
  "onlyBuiltDependencies",
  "allowBuilds",
  "ignoredBuiltDependencies",
  "neverBuiltDependencies",
]);
/**
 * Lockfile (review #128 r2): `--frozen-lockfile` memakai resolusi lockfile apa adanya, jadi `directory:`/
 * `tarball:`/git/`file:` menyalin/mengunduh dari luar registry walau package.json bersih. Hanya resolusi
 * `{integrity: sha…}` (registry) diterima; `link:` (workspace) boleh.
 */
// Review #128 r3: kunci/nilai terlarang juga dalam bentuk berkutip (`'directory':`, `"file:…"`); backslash
// (escape `\x65`) dan kunci kompleks `? ` ditolak seluruhnya; setiap baris yang memuat `resolution` (termasuk
// kunci berkutip) wajib persis `resolution: {integrity: sha…}`. Jaminan utama = patokan resolusi integrity-only
// (registry; `x@file:` tetap diperlakukan tarball registry) + `data_filter` ekstraksi, bukan daftar tolak ini.
// Batasan: lockfile sah dengan `deprecated: '… https://…'`, backslash, atau nama paket memuat `resolution`
// ditolak (sesi tanpa deps) — perlonggar per bidang bila muncul.
const RE_LOCK_TERLARANG =
  /\\|^\s*\?|(^|[\s{,])['"]?(directory|tarball|repo|commit|path|gitHosted)['"]?\s*:|(^|[\s:'"{,])['"]?(file|git|git\+[a-z]+|https?|ssh|github|gitlab|bitbucket):|link:\s*['"]?\//m;
const RE_LOCK_RESOLUSI =
  /^\s*resolution: \{integrity: sha(?:256|384|512)-[A-Za-z0-9+/=]{20,200}\}\s*$/;

function workspaceAman(teks) {
  if (RE_YAML_TERLARANG.test(teks)) return false;
  let pertama = true;
  for (const baris of teks.split("\n")) {
    if (/^\s*(#.*)?$/.test(baris)) continue;
    if (pertama && /^\s/.test(baris)) return false;
    pertama = false;
    if (/^\s/.test(baris) || baris.startsWith("- ")) continue;
    if (!RE_KUNCI_WORKSPACE_IZIN.test(baris)) return false;
  }
  return true;
}

function lockfileAman(teks) {
  if (/[\r\t]/.test(teks) || RE_LOCK_TERLARANG.test(teks)) return false;
  return teks.split("\n").every((b) => !b.includes("resolution") || RE_LOCK_RESOLUSI.test(b));
}

/** Semua nilai spesifikasi (bersarang untuk overrides) wajib registry-only (tanpa file:/link:/git/URL/jalur). */
function spesAman(o, dalam = 0) {
  if (!objekPolos(o) || dalam > 4) return false;
  return Object.values(o).every((v) =>
    typeof v === "string" ? RE_SPES_DEPS.test(v) : objekPolos(v) && spesAman(v, dalam + 1),
  );
}

/**
 * Review #128 S2: manifest dari `main` bisa memicu eksekusi kode di unit build walau `--ignore-scripts`
 * (corepack `packageManager` ber-URL, pnpmfile dari `configDependencies`, registry alternatif). Root menolaknya
 * sebelum build (gagal-terbuka: sesi jalan tanpa deps, `DEPS_TIDAK_VALID`).
 */
function periksaManifestAman(berkas, jalur) {
  for (const j of jalur) {
    if (j === "pnpm-workspace.yaml") {
      if (!workspaceAman(berkas[j])) throw galat("DEPS_TIDAK_VALID");
      continue;
    }
    if (j === "pnpm-lock.yaml") {
      if (!lockfileAman(berkas[j])) throw galat("DEPS_TIDAK_VALID");
      continue;
    }
    let m;
    try {
      m = JSON.parse(berkas[j]);
    } catch {
      throw galat("DEPS_TIDAK_VALID");
    }
    if (!objekPolos(m)) throw galat("DEPS_TIDAK_VALID");
    if (
      "packageManager" in m &&
      !(typeof m.packageManager === "string" && RE_PACKAGE_MANAGER.test(m.packageManager))
    )
      throw galat("DEPS_TIDAK_VALID");
    for (const k of KUNCI_SPES) if (k in m && !spesAman(m[k])) throw galat("DEPS_TIDAK_VALID");
    const pn = m.pnpm;
    if (
      pn !== undefined &&
      (!objekPolos(pn) ||
        Object.keys(pn).some((k) => !KUNCI_PNPM_IZIN.has(k)) ||
        ("overrides" in pn && !spesAman(pn.overrides)))
    )
      throw galat("DEPS_TIDAK_VALID");
  }
}

/**
 * `deps.json` (daemon, dari ujung `main`): `{versi:1, berkas:{<jalur relatif>: <isi>}}`. Hanya `package.json`
 * (akar wajib), `pnpm-lock.yaml` (wajib), `pnpm-workspace.yaml`; maks 200 berkas. Kembalikan bentuk kanonis
 * (jalur terurut) dan kunci cache = sha256(versi resep, arsitektur, kanonis): nama entri dihitung root dari
 * isi, bukan dipilih daemon. Tak valid → `DEPS_TIDAK_VALID`.
 */
export function validasiDeps(teks, arch = process.arch) {
  let d;
  try {
    d = JSON.parse(teks);
  } catch {
    throw galat("DEPS_TIDAK_VALID");
  }
  if (!objekPolos(d) || d.versi !== 1 || !objekPolos(d.berkas) || Object.keys(d).length !== 2)
    throw galat("DEPS_TIDAK_VALID");
  const jalur = Object.keys(d.berkas).sort();
  if (jalur.length > 200 || !jalur.includes("package.json") || !jalur.includes("pnpm-lock.yaml"))
    throw galat("DEPS_TIDAK_VALID");
  for (const j of jalur) {
    if (!(RE_MANIFEST.test(j) || BERKAS_AKAR_DEPS.includes(j)) || typeof d.berkas[j] !== "string")
      throw galat("DEPS_TIDAK_VALID");
  }
  periksaManifestAman(d.berkas, jalur);
  const kanonis = `${JSON.stringify({ versi: 1, berkas: Object.fromEntries(jalur.map((j) => [j, d.berkas[j]])) })}\n`;
  const kunci = createHash("sha256")
    .update(JSON.stringify([VERSI_RESEP_DEPS, arch, kanonis]))
    .digest("hex");
  return { kanonis, kunci, jalur };
}

const objekPolos = (x) =>
  typeof x === "object" &&
  x !== null &&
  !Array.isArray(x) &&
  Object.getPrototypeOf(x) === Object.prototype;

/**
 * `parameter.json` (ditulis daemon ke masuk/, disalin root ke siap/ oleh pra; wrapper membaca siap/):
 * {versi:1, jenis, model, effort, giliran, sesi, skema?}.
 * Kunci tak dikenal ditolak; jenis harus milik slot; sesi = %i; giliran 1 → baru, >1 → resume.
 */
export function validasiParameter(teks, slot, id) {
  let p;
  try {
    p = JSON.parse(teks);
  } catch {
    throw galat("PARAMETER_TIDAK_VALID");
  }
  const kunci = ["versi", "jenis", "model", "effort", "giliran", "sesi", "skema"];
  if (!objekPolos(p) || Object.keys(p).some((k) => !kunci.includes(k)) || p.versi !== 1) {
    throw galat("PARAMETER_TIDAK_VALID");
  }
  // Probe kuota: jenis khusus, hanya di slot SLOT_PROBE, dengan model/effort/giliran terkunci dan tanpa skema.
  if (p.jenis === JENIS_PROBE) {
    if (!SLOT_PROBE.includes(slot)) throw galat("JENIS_TIDAK_VALID");
    if (p.model !== MODEL_PROBE) throw galat("MODEL_TIDAK_VALID");
    if (p.effort !== EFFORT_PROBE) throw galat("EFFORT_TIDAK_VALID");
    if (p.giliran !== 1) throw galat("GILIRAN_TIDAK_VALID");
    if (p.sesi !== id) throw galat("SESI_TIDAK_COCOK");
    if (p.skema !== undefined) throw galat("SKEMA_TIDAK_VALID");
    return { jenis: JENIS_PROBE, model: p.model, effort: p.effort, giliran: 1, skema: undefined };
  }
  if (p.jenis !== SLOT[slot]) throw galat("JENIS_TIDAK_VALID");
  if (typeof p.model !== "string" || !RE_MODEL.test(p.model)) throw galat("MODEL_TIDAK_VALID");
  if (!EFFORT.includes(p.effort)) throw galat("EFFORT_TIDAK_VALID");
  if (!Number.isInteger(p.giliran) || p.giliran < 1 || p.giliran > 10_000) {
    throw galat("GILIRAN_TIDAK_VALID");
  }
  if (p.sesi !== id) throw galat("SESI_TIDAK_COCOK");
  let skema;
  if (p.skema !== undefined) {
    if (p.jenis === "pekerja" || !objekPolos(p.skema)) throw galat("SKEMA_TIDAK_VALID");
    skema = JSON.stringify(p.skema);
    if (skema.length > MAKS.skema) throw galat("SKEMA_TIDAK_VALID");
  }
  return { jenis: p.jenis, model: p.model, effort: p.effort, giliran: p.giliran, skema };
}

/** argv claude, selaras `bangunArgumen` (M1b): semua flag tetap, nilai tervalidasi, prompt lewat stdin. */
export function bangunArgv(param, pohon, id) {
  if (param.jenis === JENIS_PROBE) return [...ARGV_PROBE];
  return [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--model",
    param.model,
    "--effort",
    param.effort,
    "--allowedTools",
    ALAT[param.jenis].join(","),
    "--setting-sources",
    "user",
    "--strict-mcp-config",
    "--mcp-config",
    `${pohon.siap}/mcp.json`,
    "--add-dir",
    pohon.kerja,
    ...(param.skema === undefined ? [] : ["--json-schema", param.skema]),
    param.giliran === 1 ? "--session-id" : "--resume",
    id,
  ];
}

/**
 * Identitas git TETAP untuk commit sesi (pilot: commit gagal "Author identity unknown"). Lewat env wrapper
 * (milik root), bukan data daemon/agent; env mengalahkan `user.name`/`user.email` di config repo, jadi isi
 * repo (`.git/config`, tak tepercaya) tak bisa mengganti identitas commit.
 */
export const IDENTITAS_GIT = Object.freeze({
  nama: "Seneschal Pekerja",
  email: "seneschal@localhost",
});

/** Nilai placeholder mode tunnel Claude Code (`claude ssh`): bukan token, kredensial disisipkan proxy. */
export const TOKEN_TUNNEL = "ssh-placeholder";

/**
 * Env proses claude = allowlist; tidak mewarisi env wrapper. L6: TANPA token nyata. Mode tunnel Claude
 * Code: semua permintaan API lewat ANTHROPIC_UNIX_SOCKET (socket proxy egress slot), base URL plaintext
 * http://localhost (TLS dilakukan proxy ke api.anthropic.com), token = placeholder.
 */
export function bangunEnv(slot, pohon) {
  return {
    PATH: "/usr/local/bin:/usr/bin:/bin",
    HOME: JALUR.home,
    TMPDIR: "/tmp",
    LANG: "C.UTF-8",
    CLAUDE_CONFIG_DIR: pohon.config,
    ANTHROPIC_UNIX_SOCKET: `${JALUR.egress}/${slot}/api.sock`,
    ANTHROPIC_BASE_URL: "http://localhost",
    CLAUDE_CODE_OAUTH_TOKEN: TOKEN_TUNNEL,
    DISABLE_AUTOUPDATER: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    GIT_AUTHOR_NAME: IDENTITAS_GIT.nama,
    GIT_AUTHOR_EMAIL: IDENTITAS_GIT.email,
    GIT_COMMITTER_NAME: IDENTITAS_GIT.nama,
    GIT_COMMITTER_EMAIL: IDENTITAS_GIT.email,
  };
}

/** Token OAuth `claude setup-token`: satu baris, karakter aman (tanpa spasi/kontrol), 16–2048. */
export function validasiToken(buf) {
  const t = buf.toString("utf8").replace(/\n$/, "");
  if (!/^[A-Za-z0-9._~+/=-]{16,2048}$/.test(t)) throw galat("TOKEN_TIDAK_VALID");
  return t;
}

/** Stat berkas biasa di `path` tanpa mengikuti symlink; null bila tidak ada atau bukan berkas biasa. */
export function berkasBiasa(path) {
  try {
    const st = lstatSync(path);
    return st.isFile() ? st : null;
  } catch {
    return null;
  }
}

/** Baca berkas biasa ≤ maks byte tanpa mengikuti symlink dan tanpa memblok (FIFO). */
export function bacaBerkas(path, maks, kode = "BERKAS_TIDAK_VALID") {
  let fd;
  try {
    fd = openSync(path, K.O_RDONLY | K.O_NOFOLLOW | K.O_NONBLOCK);
  } catch {
    throw galat(kode);
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > maks) throw galat(kode);
    const buf = Buffer.alloc(maks + 1);
    let n = 0;
    for (let r = 1; r > 0 && n <= maks; n += r) r = readSync(fd, buf, n, maks + 1 - n, null);
    if (n > maks) throw galat(kode);
    return buf.subarray(0, n);
  } finally {
    closeSync(fd);
  }
}

const buangEscape = (s) =>
  s.replace(/\\([0-7]{3})/g, (_, o) => String.fromCharCode(Number.parseInt(o, 8)));

/** Mount TERATAS pada `titik` dari isi /proc/self/mountinfo: {opsi[], fstype, superOpsi[]} atau null. */
export function mountDi(mountinfo, titik) {
  let hasil = null;
  for (const baris of mountinfo.split("\n")) {
    const f = baris.split(" ");
    const pisah = f.indexOf("-", 6);
    if (pisah < 0 || f.length < pisah + 4) continue;
    if (buangEscape(f[4]) === titik) {
      hasil = { opsi: f[5].split(","), fstype: f[pisah + 1], superOpsi: f[pisah + 3].split(",") };
    }
  }
  return hasil;
}

/** Entri CLAUDE_CONFIG_DIR yang harus dihapus: selain bind root dan direktori transkrip/status. */
export function rencanaBersih(entri) {
  return entri
    .filter((e) => !CONFIG_RO.includes(e.nama) && !(e.dir && CONFIG_DIIZINKAN.includes(e.nama)))
    .map((e) => e.nama);
}

/** Satu baris JSON status giliran dari env ExecStopPost systemd (nilai tak dikenal → null). */
export function barisStatus(env, waktu, kotak, slot) {
  const ambil = (k, re, o = env) => (typeof o?.[k] === "string" && re.test(o[k]) ? o[k] : null);
  const isi = {
    waktu,
    ...(slot ? { slot: SLOT[slot] ? slot : null } : {}),
    hasil: ambil("SERVICE_RESULT", /^[a-z-]{1,32}$/),
    kode: ambil("EXIT_CODE", /^[a-z]{1,16}$/),
    status: ambil("EXIT_STATUS", /^[A-Z0-9]{1,16}$/),
  };
  // S2: hasil unit kotak (timeout/oom-kill/signal/core-dump) — unit luar hanya melihat kode systemctl.
  if (kotak) {
    isi.kotak = {
      hasil: ambil("hasil", /^[a-z-]{1,32}$/, kotak),
      kode: ambil("kode", /^[0-9]{1,3}$/, kotak),
      status: ambil("status", /^[0-9]{1,3}$/, kotak),
    };
  }
  return `${JSON.stringify(isi)}\n`;
}

/**
 * Config MCP sesi dari templat TETAP (dibuat helper root, bukan daemon): hanya shim jembatan milik root
 * dengan socket slot dan berkas kapabilitas salinan root; tanpa kapabilitas → tanpa server.
 */
export function isiMcpSesi(slot, pohon, adaKapabilitas) {
  const servers = adaKapabilitas
    ? {
        cairn: {
          command: JALUR.shim,
          args: [
            "--socket",
            `${JALUR.jembatan}/${slot}/sock`,
            "--kap-file",
            `${pohon.siap}/jembatan.kap`,
          ],
        },
      }
    : {};
  return `${JSON.stringify({ mcpServers: servers })}\n`;
}
