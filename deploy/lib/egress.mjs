// Proxy egress Seneschal (MS1b): penyisip autentikasi API Anthropic untuk sesi. Milik root,
// /usr/local/lib/seneschal/, dijalankan seneschal-egress.service sebagai user `seneschal-egress`.
// Token OAuth langganan hanya ada di proses ini (LoadCredential), tidak pernah di sesi maupun daemon.
// Sesi berjalan dalam mode tunnel Claude Code (ANTHROPIC_UNIX_SOCKET + ANTHROPIC_BASE_URL=http://localhost
// + CLAUDE_CODE_OAUTH_TOKEN=ssh-placeholder): permintaan datang plaintext lewat socket unix per slot,
// proxy mengganti Authorization dengan token nyata dan meneruskan ke https://api.anthropic.com.

import { randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import {
  chmodSync,
  closeSync,
  fchmodSync,
  fsyncSync,
  constants as K,
  lstatSync,
  mkdirSync,
  openSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import http from "node:http";
import https from "node:https";
import { pipeline } from "node:stream";
import { pathToFileURL } from "node:url";
import { bacaBerkas, GalatSesi, SLOT, validasiToken } from "./sesi-lib.mjs";

export const HULU = Object.freeze({ host: "api.anthropic.com", port: 443 });
export const BETA_OAUTH = "oauth-2025-04-20";
const DIR_SOKET = "/run/seneschal/egress";
/** Berkas bacaan kuota 7 hari untuk daemon (tmpfiles: setgid, `seneschal-egress:seneschal` 2750). */
export const DIR_KUOTA = "/run/seneschal/kuota";
export const BERKAS_KUOTA = `${DIR_KUOTA}/7d.json`;

/**
 * Allowlist DIREKAM dari lalu lintas biner ter-pin (2.1.325, argv produksi `bangunArgv` untuk ketiga
 * jenis sesi, giliran baru dan --resume; matriks/uji-claude-tiruan.mjs). Ganti versi biner = tinjau
 * ulang ketiga daftar ini (gagal-tertutup: nilai baru → 403). Penambahan = PR K6.
 */
export const JALUR_IZIN = Object.freeze([
  { method: "POST", url: "/v1/messages?beta=true", body: true },
  { method: "GET", url: "/api/claude_code/policy_limits", body: false },
]);
export const BETA_IZIN = Object.freeze([
  "advanced-tool-use-2025-11-20",
  "claude-code-20250219",
  "context-management-2025-06-27",
  "effort-2025-11-24",
  "extended-cache-ttl-2025-04-11",
  "interleaved-thinking-2025-05-14",
  "mid-conversation-tool-changes-2026-07-01",
  "oauth-2025-04-20",
  "per-turn-control-2026-07-01",
  "thinking-display-updates-2026-08-18",
  "thinking-token-count-2026-05-13",
]);
/** Kunci body /v1/messages: yang direkam + parameter sampling standar tanpa efek jaringan. */
export const KUNCI_BODY_IZIN = Object.freeze([
  "context_management",
  "max_tokens",
  "messages",
  "metadata",
  "model",
  "output_config",
  "stream",
  "system",
  "thinking",
  "tools",
  "tool_choice",
  "temperature",
  "top_p",
  "top_k",
  "stop_sequences",
]);

/**
 * Header klien yang DITERUSKAN (allowlist rekaman biner ter-pin; ganti versi = tinjau ulang). Selain ini
 * dibuang (bukan ditolak: header hanya sampai ke Anthropic, bukan kanal ke pihak ketiga). Host,
 * Authorization, Content-Length diset proxy; Content-Encoding selain identity ditolak di handler.
 */
export const HEADER_IZIN = Object.freeze([
  "accept",
  "accept-encoding",
  "anthropic-beta",
  "anthropic-dangerous-direct-browser-access",
  "anthropic-version",
  "cache-control",
  "content-type",
  "pragma",
  "user-agent",
  "x-app",
  "x-claude-code-session-id",
  "x-stainless-arch",
  "x-stainless-lang",
  "x-stainless-os",
  "x-stainless-package-version",
  "x-stainless-retry-count",
  "x-stainless-runtime",
  "x-stainless-runtime-version",
  "x-stainless-timeout",
]);
const BUANG_JAWAB = new Set([
  "authorization",
  "proxy-authorization",
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "set-cookie",
]);

/**
 * Batas memori (proxy melayani semua slot; satu sesi tak boleh membuatnya OOM, MemoryMax=512M, V8
 * --max-old-space-size=256 di unit):
 * - bodyByte 4 MiB: body terbesar rekaman 2.1.325 ±50 KiB; konteks 200k token ≈ 1 MiB teks ditambah
 *   beberapa gambar hasil Read (di-resize klien). PDF/gambar besar membuat permintaan ditolak 413 (README).
 * - Sebelum JSON.parse, byte dipindai tanpa membangun objek: wadah (objek+larik) ≤ 100 000, nilai/kunci
 *   (`,` dan `:` di luar string) ≤ 300 000, kedalaman ≤ 256. Rekaman: ±2 000 nilai per permintaan.
 * - Izin body besar (≥ 1 MiB) diambil SETELAH body diterima lengkap (`end`, parse sinkron) dan ditahan
 *   sampai body terkirim ke hulu: ≤ 1 per slot dan ≤ 4 (= jumlah slot) untuk seluruh proses, jadi satu
 *   slot tidak bisa memonopoli izin slot lain (byte yang masih diterima sudah dibatasi slotByte/anggaran).
 * - Byte tertahan per slot ≤ 2 × bodyByte dan total semua slot ≤ 32 MiB; dilepas saat body selesai dikirim
 *   ke hulu (`finish`), bukan saat respons selesai. Penerimaan body ≤ 60 dtk (pewaktu + requestTimeout).
 * - Koneksi per slot ≤ 64, header ≤ 16 KiB dan ≤ 10 dtk (banjir koneksi setengah jadi tidak bisa OOM).
 */
export const BATAS_BAWAAN = Object.freeze({
  bodyByte: 4 * 1024 * 1024,
  slotByte: 8 * 1024 * 1024,
  anggaranByte: 32 * 1024 * 1024,
  besarByte: 1024 * 1024,
  besarBersamaan: 4,
  besarPerSlot: 1,
  wadahJson: 100_000,
  nilaiJson: 300_000,
  dalamJson: 256,
  bersamaan: 8,
  // Batas idle socket hulu (bukan batas total): aliran SSE mengirim ping; thinking panjang tetap aman.
  hubungMs: 300_000,
  terimaMs: 60_000,
  diamMs: 600_000,
  koneksiPerSlot: 64,
  headerByte: 16 * 1024,
  headerMs: 10_000,
});

export const jalurIzin = (method, url) =>
  JALUR_IZIN.find((j) => j.method === method && j.url === url) ?? null;
export const diizinkan = (method, url) => jalurIzin(method, url) !== null;

/** `anthropic-beta` klien: kosong atau setiap nilai ada di BETA_IZIN. */
export function betaSah(nilai) {
  if (nilai === undefined) return true;
  if (typeof nilai !== "string") return false;
  return nilai
    .split(",")
    .map((b) => b.trim())
    .every((b) => BETA_IZIN.includes(b));
}

// Blok/alat yang membuat Anthropic menghubungi pihak ketiga atau menjalankan kode di sisi server.
const TIPE_TERLARANG =
  /^(?:server_tool_use|mcp_|container_|web_search|web_fetch|code_execution|bash_code_execution|text_editor_code_execution)/;

/**
 * Validasi body /v1/messages (sudah di-parse): kunci top-level di allowlist (jadi `mcp_servers`,
 * `container`, dll. ditolak), `tools[]` hanya alat klien (tanpa `type` atau `type:"custom"`), dan di mana
 * pun dalam body: tak ada blok bertipe server/MCP/container dan tak ada `source` bertipe `url`/`file`
 * (gambar/dokumen yang diambil Anthropic dari URL = kanal eksfiltrasi).
 * Kunci `__proto__` di tingkat mana pun dan angka tak terhingga ditolak. Kembalikan alasan atau null.
 */
// Hanya __proto__ (satu-satunya kunci dengan semantik prototipe pada konsumen JS). constructor/prototype dan
// bilangan bulat besar sengaja diizinkan: bisa muncul di input tool_use buatan model, dan karena riwayat
// diputar ulang tiap giliran, menolaknya membuat sesi 403 permanen. Memori sudah dibatasi batas nilai dan
// pemeriksaan ukuran pasca-serialisasi.
const KUNCI_RACUN = new Set(["__proto__"]);

export function alasanBodyDitolak(j) {
  if (typeof j !== "object" || j === null || Array.isArray(j)) return "body bukan objek";
  for (const k of Object.keys(j)) if (!KUNCI_BODY_IZIN.includes(k)) return `kunci ${k} ditolak`;
  if (j.tools !== undefined) {
    if (!Array.isArray(j.tools)) return "tools bukan larik";
    for (const t of j.tools) {
      if (typeof t !== "object" || t === null) return "alat tidak valid";
      if (t.type !== undefined && t.type !== "custom") return "alat server ditolak";
    }
  }
  const tumpuk = [j];
  let n = 0;
  while (tumpuk.length > 0) {
    const x = tumpuk.pop();
    if (++n > 2_000_000) return "body terlalu rumit";
    const anak = Array.isArray(x) ? x : Object.values(x);
    for (const v of anak) {
      // Infinity (mis. 1e400) diserialisasi jadi null (mengubah isi); klien tak pernah mengirimnya.
      if (typeof v === "number" && !Number.isFinite(v)) return "angka tak terhingga";
    }
    if (Array.isArray(x)) {
      for (const y of x) if (typeof y === "object" && y !== null) tumpuk.push(y);
      continue;
    }
    for (const k of Object.keys(x)) if (KUNCI_RACUN.has(k)) return `kunci ${k} ditolak`;
    if (typeof x.type === "string" && TIPE_TERLARANG.test(x.type)) return "blok server ditolak";
    const src = x.source;
    if (
      src &&
      typeof src === "object" &&
      (src.type === "url" || src.type === "file" || "url" in src || "file_id" in src)
    ) {
      return "sumber url/file ditolak";
    }
    for (const v of Object.values(x)) if (typeof v === "object" && v !== null) tumpuk.push(v);
  }
  return null;
}

const H_KUOTA_UTILISASI = "anthropic-ratelimit-unified-7d-utilization";
const H_KUOTA_RESET = "anthropic-ratelimit-unified-7d-reset";
const H_KUOTA_STATUS = "anthropic-ratelimit-unified-7d-status";
/** Angka desimal ketat (mis. `0.71`, `1e-05`): eksponen boleh; tanpa tanda, spasi, hex; ≤ 32 karakter, lalu `Number()`. */
const RE_UTILISASI = /^[0-9]{1,3}(?:\.[0-9]{1,20})?(?:[eE][+-]?[0-9]{1,3})?$/;
const UTILISASI_PANJANG_MAKS = 32;
/** Epoch detik bulat 10-11 digit; rentang terhadap jam baca dicek terpisah. */
const RE_RESET = /^[1-9][0-9]{9,10}$/;
const RE_STATUS_KUOTA = /^[a-z][a-z_]{0,31}$/;
/** Pecahan > 1 bisa muncul saat melebihi jatah; di atas ini = bukan bacaan sah. */
export const UTILISASI_MAKS = 1.5;
/** `resetsAt` wajib dalam [dibaca − 1 hari, dibaca + 8 hari] (jendela 7 hari). */
export const RESET_LEWAT_MAKS_S = 86_400;
export const RESET_DEPAN_MAKS_S = 8 * 86_400;

/**
 * Bacaan kuota 7 hari dari header jawaban hulu, atau `null`. WAJIB ada dan sah KEDUANYA: utilisasi (pecahan
 * 0..1.5) dan reset (epoch detik waras); `status` hanya enum pendek (selain itu `null`). `dibacaMs` = jam EGRESS
 * saat header jawaban tiba. Header duplikat (node menggabung dengan `, `) tak lolos regex = ditolak.
 */
export function bacaKuota7d(headers, dibacaMs) {
  const u = headers?.[H_KUOTA_UTILISASI];
  const r = headers?.[H_KUOTA_RESET];
  if (typeof u !== "string" || typeof r !== "string") return null;
  if (u.length > UTILISASI_PANJANG_MAKS || !RE_UTILISASI.test(u) || !RE_RESET.test(r)) return null;
  // Format nyata bisa `1e-05` atau `0.30000000000000004`: `Number()` atas string berbatas panjang + regex numerik.
  const utilisasi = Number(u);
  const resetsAt = Number(r);
  if (!Number.isFinite(utilisasi) || !(utilisasi >= 0 && utilisasi <= UTILISASI_MAKS)) return null;
  if (!Number.isSafeInteger(dibacaMs) || dibacaMs <= 0) return null;
  if (
    !Number.isSafeInteger(resetsAt) ||
    resetsAt < dibacaMs / 1000 - RESET_LEWAT_MAKS_S ||
    resetsAt > dibacaMs / 1000 + RESET_DEPAN_MAKS_S
  )
    return null;
  const s = headers[H_KUOTA_STATUS];
  return {
    versi: 1,
    utilisasi,
    resetsAt,
    status: typeof s === "string" && RE_STATUS_KUOTA.test(s) ? s : null,
    dibaca: dibacaMs,
  };
}

/**
 * Tulis atomik berkas bacaan: sementara di direktori yang sama (`O_EXCL|O_NOFOLLOW`, 0640) → fsync → rename.
 * Grup berkas = grup direktori (setgid, tmpfiles), jadi daemon (grup `seneschal`) bisa membacanya.
 */
export function tulisBacaanKuota(path, bacaan, io = {}) {
  const tutup = io.closeSync ?? closeSync;
  const tulis = io.writeSync ?? writeSync;
  const dir = path.slice(0, path.lastIndexOf("/"));
  const nama = path.slice(path.lastIndexOf("/") + 1);
  const tmp = `${dir}/.${nama}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  let fd = -1;
  try {
    fd = openSync(tmp, K.O_WRONLY | K.O_CREAT | K.O_EXCL | K.O_NOFOLLOW, 0o640);
    fchmodSync(fd, 0o640);
    const b = Buffer.from(`${JSON.stringify(bacaan)}\n`);
    for (let n = 0; n < b.length; ) n += tulis(fd, b, n);
    fsyncSync(fd);
    const f = fd;
    fd = -1; // sudah dilepas ke closeSync: jangan ditutup dua kali di jalur galat
    tutup(f);
    renameSync(tmp, path);
  } catch (e) {
    // Pembersihan best effort di SETIAP jalur gagal (tulis/close/rename): tak pernah melempar, sementara dibuang.
    if (fd >= 0) {
      try {
        tutup(fd);
      } catch {}
    }
    try {
      unlinkSync(tmp);
    } catch {}
    throw e;
  }
}

/**
 * Penulis bacaan kuota. Jawaban TANPA header sah tak menyentuh berkas (bacaan terakhir yang baik hanya menua).
 * Tulis ≤ 1 per `jedaMs` (bawaan 1 dtk); bacaan yang datang di tengah jeda MENGGANTIKAN yang tertunda, jadi yang
 * terbaru selalu menang. Gagal tulis tak pernah mengganggu proxy: satu baris log tanpa nilai/header.
 */
export class PenulisKuota {
  constructor(o) {
    this.path = o.path ?? BERKAS_KUOTA;
    this.catat = o.catat ?? (() => {});
    this.jedaMs = o.jedaMs ?? 1000;
    this.tulis = o.tulis ?? tulisBacaanKuota;
    this.jam = o.jam ?? Date.now;
    this.terakhir = 0;
    this.tertunda = null;
    this.pewaktu = null;
  }

  /** Dipanggil handler untuk tiap jawaban hulu; tak pernah melempar. */
  masuk(headers, dibacaMs) {
    try {
      const b = bacaKuota7d(headers, dibacaMs);
      if (b === null) return;
      this.tertunda = b;
      const sisa = this.terakhir + this.jedaMs - this.jam();
      if (sisa <= 0) return this.kuras();
      if (this.pewaktu === null) {
        this.pewaktu = setTimeout(() => this.kuras(), sisa);
        this.pewaktu.unref?.();
      }
    } catch {
      this.catat({ kuota_tulis: "gagal" });
    }
  }

  kuras() {
    if (this.pewaktu !== null) clearTimeout(this.pewaktu);
    this.pewaktu = null;
    const b = this.tertunda;
    this.tertunda = null;
    if (b === null) return;
    this.terakhir = this.jam();
    try {
      this.tulis(this.path, b);
    } catch (e) {
      this.catat({ kuota_tulis: "gagal", errno: e?.code ?? null });
    }
  }
}

/** Header untuk hulu: salinan aman header klien + Host/Authorization/anthropic-beta milik proxy. */
export function headerHulu(masuk, token, host = HULU.host) {
  const h = {};
  for (const [k, v] of Object.entries(masuk)) {
    if (HEADER_IZIN.includes(k) && v !== undefined) h[k] = v;
  }
  h.host = host;
  h.authorization = `Bearer ${token}`;
  const beta = String(masuk["anthropic-beta"] ?? "")
    .split(",")
    .map((b) => b.trim())
    .filter(Boolean);
  if (!beta.includes(BETA_OAUTH)) beta.push(BETA_OAUTH);
  h["anthropic-beta"] = beta.join(",");
  return h;
}

/**
 * Pindai byte JSON tanpa membangun objek: hitung wadah ({ dan [ di luar string), nilai/kunci (, dan : di
 * luar string; ±jumlah kunci + elemen) dan kedalaman maksimum.
 * Kembalikan alasan bila melewati batas (dipanggil sebelum JSON.parse), atau null.
 */
export function alasanStrukturDitolak(buf, maksWadah, maksDalam, maksNilai = Infinity) {
  let wadah = 0;
  let nilai = 0;
  let dalam = 0;
  let diString = false;
  let lolos = false;
  for (let i = 0; i < buf.length; i++) {
    const c = buf[i];
    if (diString) {
      if (lolos) lolos = false;
      else if (c === 0x5c) lolos = true;
      else if (c === 0x22) diString = false;
    } else if (c === 0x22) diString = true;
    else if (c === 0x7b || c === 0x5b) {
      if (++wadah > maksWadah) return "body terlalu banyak objek";
      if (++dalam > maksDalam) return "body terlalu dalam";
    } else if (c === 0x7d || c === 0x5d) dalam--;
    else if (c === 0x2c || c === 0x3a) {
      if (++nilai > maksNilai) return "body terlalu banyak nilai/kunci";
    }
  }
  return null;
}

const utf8Ketat = new TextDecoder("utf-8", { fatal: true });
// Penanda per socket: ada permintaan yang belum selesai (pipelining ditolak, W3).
const SEDANG = Symbol("seneschal-egress.sedang");

/** Tipe galat sesuai API Anthropic agar klien bereaksi benar (413 → saran /compact, 429 → coba lagi). */
const TIPE_GALAT = {
  403: "permission_error",
  408: "timeout_error",
  413: "request_too_large",
  429: "rate_limit_error",
  502: "api_error",
};
function galatJson(res, status, pesan) {
  if (res.headersSent) return res.destroy();
  const h = { "content-type": "application/json", connection: "close" };
  if (status === 429) h["retry-after"] = "1";
  res.writeHead(status, h);
  const tipe = TIPE_GALAT[status] ?? "api_error";
  res.end(
    JSON.stringify({ type: "error", error: { type: tipe, message: `seneschal-egress: ${pesan}` } }),
  );
}

/**
 * Handler HTTP untuk satu slot. `o` = {token, slot, hulu?: {host, port?, socketPath?, ca?}, batas?, catat?, kuota?: PenulisKuota}.
 * Body di-buffer (≤ batas) dan divalidasi sebelum apa pun dikirim ke hulu. Pesan galat ke sesi tetap dan
 * tanpa detail (tak pernah memuat token atau header). Klien putus → permintaan hulu dibatalkan.
 */
export function buatHandler(o) {
  const batas = { ...BATAS_BAWAAN, ...o.batas };
  const hulu = { ...HULU, ...o.hulu };
  const catat = o.catat ?? (() => {});
  // Dipakai bersama semua slot dalam satu proses: byte tertahan total dan jumlah body besar.
  const bersama = o.bersama ?? { byte: 0, besar: 0 };
  bersama.besar ??= 0;
  const ukuran = (n) =>
    n >= 1024 * 1024 ? `${Math.round(n / 1024 / 1024)} MiB` : `${Math.round(n / 1024)} KiB`;
  // Khusus tes (NODE_ENV=test): matikan lapis 1 W3 agar lapis 2 (close socket) bisa dibuktikan sendiri.
  const izinkanPipelining = o.ujiIzinkanPipelining === true && process.env.NODE_ENV === "test";
  let aktif = 0;
  let slotByte = 0;
  let besarSlot = 0;
  return (req, res) => {
    const awal = { slot: o.slot, method: req.method, jalur: String(req.url).slice(0, 200) };
    const sok = req.socket;
    // W3: pipelining ditolak (claude tak memakainya). Respons pipelined yang masih antre tak memancarkan
    // 'close' saat socket mati, sehingga anggaran/kapasitasnya tak pernah lepas. Permintaan kedua di socket
    // yang masih punya permintaan berjalan → koneksi diputus (permintaan pertama ikut batal).
    if (sok[SEDANG] && !izinkanPipelining) {
      catat({ ...awal, status: 499, aksi: "putus", alasan: "pipelining ditolak" });
      sok.destroy();
      return;
    }
    sok[SEDANG] = true;
    let keluar = null;
    let tertahan = 0;
    let besar = false;
    let anggaranDilepas = false;
    let klienPutus = false;
    let dihitung = false;
    let selesai = false;
    // Idempoten: dipanggil saat body selesai dikirim ke hulu (finish), galat hulu, dan respons ditutup.
    const lepasAnggaran = () => {
      if (anggaranDilepas) return;
      anggaranDilepas = true;
      bersama.byte -= tertahan;
      slotByte -= tertahan;
      tertahan = 0;
      if (besar) {
        bersama.besar--;
        besarSlot--;
      }
    };
    // Sekali per permintaan, dari 'close' respons ATAU 'close' socket (lapis kedua bila respons tak
    // pernah terpasang ke socket).
    const tutup = () => {
      if (selesai) return;
      selesai = true;
      sok.off("close", tutup);
      sok[SEDANG] = false;
      if (!res.writableFinished) {
        klienPutus = true;
        keluar?.destroy();
      }
      lepasAnggaran();
      if (dihitung) aktif--;
    };
    res.on("close", tutup);
    sok.once("close", tutup);
    const tolak = (status, pesan) => {
      catat({ ...awal, status, alasan: pesan });
      req.resume();
      galatJson(res, status, pesan);
    };
    const pesanBesar = `body melebihi batas ${ukuran(batas.bodyByte)} (percakapan atau lampiran terlalu besar; ringkas konteks atau kecilkan gambar/PDF)`;
    const jalur = jalurIzin(req.method, req.url);
    if (!jalur) return tolak(403, "jalur ditolak");
    if (!betaSah(req.headers["anthropic-beta"])) return tolak(403, "anthropic-beta ditolak");
    const ce = req.headers["content-encoding"];
    if (ce !== undefined && String(ce).trim().toLowerCase() !== "identity") {
      return tolak(403, "content-encoding ditolak");
    }
    if (aktif >= batas.bersamaan) return tolak(429, "terlalu banyak permintaan bersamaan");
    const panjang = Number(req.headers["content-length"] ?? 0);
    if (!(panjang <= batas.bodyByte)) return tolak(413, pesanBesar);
    aktif++;
    dihitung = true;
    const potongan = [];
    let byte = 0;
    let gagal = false;
    const gagalkan = (status, pesan) => {
      gagal = true;
      potongan.length = 0;
      catat({ ...awal, status, alasan: pesan });
      galatJson(res, status, pesan);
    };
    req.setTimeout(batas.diamMs, () => req.destroy());
    // Slowloris: seluruh body harus diterima dalam terimaMs; kalau tidak, koneksi diputus (anggaran lepas).
    const pewaktuTerima = setTimeout(() => {
      catat({ ...awal, status: 408, alasan: "body tidak selesai dalam batas waktu" });
      req.destroy();
      res.destroy();
    }, batas.terimaMs);
    req.on("close", () => clearTimeout(pewaktuTerima));
    req.on("data", (c) => {
      if (gagal) return;
      byte += c.length;
      if (byte > batas.bodyByte) return gagalkan(413, pesanBesar);
      if (slotByte + c.length > batas.slotByte) {
        return gagalkan(429, "anggaran memori slot ini habis (permintaan lain masih diterima)");
      }
      if (bersama.byte + c.length > batas.anggaranByte) {
        return gagalkan(429, "anggaran memori proxy habis");
      }
      bersama.byte += c.length;
      slotByte += c.length;
      tertahan += c.length;
      potongan.push(c);
    });
    req.on("end", () => {
      clearTimeout(pewaktuTerima);
      if (gagal || res.writableEnded) return;
      const pesanBesarSibuk = "terlalu banyak body besar diproses bersamaan; coba lagi";
      const ambilBesar = () => {
        if (besarSlot >= batas.besarPerSlot || bersama.besar >= batas.besarBersamaan) return false;
        besar = true;
        besarSlot++;
        bersama.besar++;
        return true;
      };
      if (byte >= batas.besarByte && !ambilBesar()) return tolak(429, pesanBesarSibuk);
      let body = Buffer.concat(potongan, byte);
      potongan.length = 0;
      if (jalur.body) {
        const struktur = alasanStrukturDitolak(
          body,
          batas.wadahJson,
          batas.dalamJson,
          batas.nilaiJson,
        );
        if (struktur) return tolak(413, `${struktur} (percakapan terlalu besar/rumit)`);
        let j;
        try {
          j = JSON.parse(utf8Ketat.decode(body));
        } catch {
          return tolak(403, "body tidak bisa di-parse");
        }
        const alasan = alasanBodyDitolak(j);
        if (alasan) return tolak(403, alasan);
        // Yang diteruskan = objek yang SUDAH divalidasi, diserialisasi ulang; bukan byte mentah. Kunci
        // ganda (JSON.parse mengambil yang terakhir; parser hulu mungkin yang pertama) jadi tak bermakna.
        body = Buffer.from(JSON.stringify(j), "utf8");
        j = null;
        if (body.length > batas.bodyByte) return tolak(413, pesanBesar);
        // Serialisasi ulang bisa mengembang (1e20 → 21 digit): anggaran dan izin besar mengikuti ukuran
        // yang benar-benar ditahan sampai terkirim, bukan byte mentah.
        const tambah = body.length - tertahan;
        if (tambah > 0) {
          if (slotByte + tambah > batas.slotByte) {
            return tolak(429, "anggaran memori slot ini habis (permintaan lain masih diterima)");
          }
          if (bersama.byte + tambah > batas.anggaranByte)
            return tolak(429, "anggaran memori proxy habis");
          bersama.byte += tambah;
          slotByte += tambah;
          tertahan += tambah;
        }
        if (!besar && body.length >= batas.besarByte && !ambilBesar()) {
          return tolak(429, pesanBesarSibuk);
        }
      } else if (byte > 0) {
        return tolak(403, "body tidak diizinkan");
      }
      const h = headerHulu(req.headers, o.token, hulu.host);
      if (jalur.body) h["content-type"] = "application/json";
      else delete h["content-type"];
      h["content-length"] = String(body.length);
      keluar = https.request({
        host: hulu.host,
        port: hulu.port,
        socketPath: hulu.socketPath,
        servername: hulu.host,
        ca: hulu.ca,
        rejectUnauthorized: true,
        method: req.method,
        path: req.url,
        headers: h,
        timeout: batas.hubungMs,
      });
      keluar.on("finish", lepasAnggaran);
      keluar.on("timeout", () => keluar.destroy(new Error("batas waktu hulu")));
      keluar.on("error", () => {
        if (klienPutus) return catat({ ...awal, status: 499, alasan: "klien putus" });
        catat({ ...awal, status: 502 });
        galatJson(res, 502, "hulu tidak terjangkau");
      });
      keluar.on("response", (jawab) => {
        // Jam egress saat header tiba (sumber tepercaya bacaan kuota); gagal tulis tak mengganggu proxy.
        const dibaca = Date.now();
        try {
          o.kuota?.masuk(jawab.headers, dibaca);
        } catch {}
        const hj = {};
        for (const [k, v] of Object.entries(jawab.headers)) {
          // Lapis kedua: tak ada header jawaban yang memuat token nyata, apa pun namanya.
          if (!BUANG_JAWAB.has(k) && !String(v).includes(o.token)) hj[k] = v;
        }
        res.writeHead(jawab.statusCode ?? 502, hj);
        catat({ ...awal, status: jawab.statusCode });
        // Aliran hulu putus di tengah → respons ke sesi dihancurkan (klien tak menggantung, slot lepas).
        pipeline(jawab, res, (e) => {
          if (e) res.destroy();
        });
      });
      keluar.end(body);
      body = null;
    });
  };
}

/**
 * Server satu slot dengan batas koneksi (W1): ≤ koneksiPerSlot koneksi (lebih → langsung ditutup), header
 * ≤ headerByte dan ≤ headerMs, seluruh body ≤ terimaMs (requestTimeout, diperiksa tiap periksaMs).
 * Header terbesar biner 2.1.325 ±1 KiB.
 */
export function buatServer(handler, batasO = {}) {
  const b = { ...BATAS_BAWAAN, ...batasO };
  const srv = http.createServer(
    { maxHeaderSize: b.headerByte, connectionsCheckingInterval: b.periksaMs ?? 5_000 },
    handler,
  );
  srv.maxConnections = b.koneksiPerSlot;
  return aturServer(srv, b.terimaMs, b.headerMs);
}

/** Batas waktu server: header ≤ headerMs, seluruh body permintaan ≤ terimaMs (slowloris). */
export function aturServer(
  srv,
  terimaMs = BATAS_BAWAAN.terimaMs,
  headerMs = BATAS_BAWAAN.headerMs,
) {
  srv.headersTimeout = Math.min(headerMs, terimaMs);
  srv.requestTimeout = terimaMs;
  return srv;
}

/** Siapkan socket di direktori slot: hanya socket basi yang dihapus; berkas lain → galat. */
export function siapkanSoket(path) {
  try {
    const st = lstatSync(path);
    if (!st.isSocket()) throw new GalatSesi("SOKET_TIDAK_VALID");
    unlinkSync(path);
  } catch (e) {
    if (e instanceof GalatSesi) throw e;
    if (e.code !== "ENOENT") throw new GalatSesi("SOKET_TIDAK_VALID");
  }
}

/** Dengarkan satu socket per slot; mode 0660 (grup slot dari direktori setgid, tmpfiles). */
export async function dengarkanSemua(o) {
  const server = [];
  const bersama = { byte: 0, besar: 0 };
  for (const slot of Object.keys(SLOT)) {
    const dir = `${o.dirSoket ?? DIR_SOKET}/${slot}`;
    if (o.buatDir) mkdirSync(dir, { recursive: true });
    const path = `${dir}/api.sock`;
    siapkanSoket(path);
    const srv = buatServer(buatHandler({ ...o, slot, bersama }), o.batas);
    await new Promise((ok, gagal) => {
      srv.once("error", gagal);
      srv.listen(path, ok);
    });
    chmodSync(path, 0o660);
    server.push(srv);
  }
  return server;
}

/**
 * Mulai proxy. Uji DNS hanya diagnostik: resolve terjadi lagi per permintaan, jadi gagal di sini dicatat
 * dan proxy tetap berjalan (unit tak boleh gagal permanen karena DNS sesaat). Matriks host memeriksa
 * "dns_hulu":"ok" dari dalam unit (IPAddressDeny vs stub 127.0.0.53).
 */
export async function mulai(o) {
  try {
    await (o.lookup ?? lookup)(HULU.host);
    o.catat({ dns_hulu: "ok" });
  } catch (e) {
    o.catat({ dns_hulu: "gagal", errno: e?.code ?? null });
  }
  const server = await dengarkanSemua(o);
  o.catat({ siap: true });
  return server;
}

async function utama() {
  try {
    const dirKred = process.env.CREDENTIALS_DIRECTORY;
    if (typeof dirKred !== "string" || !/^\/run\/credentials\/[A-Za-z0-9@._-]+$/.test(dirKred)) {
      throw new GalatSesi("TOKEN_TIDAK_VALID");
    }
    const token = validasiToken(bacaBerkas(`${dirKred}/claude-oauth`, 4096, "TOKEN_TIDAK_VALID"));
    const catat = (x) =>
      process.stdout.write(`${JSON.stringify({ waktu: new Date().toISOString(), ...x })}\n`);
    await mulai({ token, catat, kuota: new PenulisKuota({ catat }) });
  } catch (e) {
    const kode = e instanceof GalatSesi ? e.kode : "GALAT_INTERNAL";
    process.stderr.write(`${JSON.stringify({ egress: kode, errno: e?.code ?? null })}\n`);
    process.exit(1);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) utama();
