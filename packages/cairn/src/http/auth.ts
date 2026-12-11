import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Peran } from "../domain/peran.js";

/** Token owner, system, agent wajib; readonly opsional (peran baca saja). */
export type TokenPeran = Record<"owner" | "system" | "agent", string> & { readonly?: string };

const PANJANG_MIN = 32;
const WAJIB = ["owner", "system", "agent"] as const;

/**
 * Memvalidasi token peran: owner/system/agent wajib, readonly opsional (kosong = tidak aktif).
 * Semua yang ada minimal 32 karakter dan saling berbeda.
 */
export function validasiToken(t: Partial<Record<Peran, string | undefined>>): TokenPeran {
  for (const p of WAJIB) {
    const nilai = t[p];
    if (!nilai) throw new Error(`token peran ${p} wajib diisi`);
    if (nilai.length < PANJANG_MIN)
      throw new Error(`token peran ${p} minimal ${PANJANG_MIN} karakter`);
  }
  const hasil: TokenPeran = {
    owner: t.owner as string,
    system: t.system as string,
    agent: t.agent as string,
  };
  if (new Set(WAJIB.map((p) => t[p])).size !== WAJIB.length) {
    throw new Error("token owner, system, dan agent harus berbeda");
  }
  if (t.readonly) {
    if (t.readonly.length < PANJANG_MIN)
      throw new Error(`token peran readonly minimal ${PANJANG_MIN} karakter`);
    if (WAJIB.some((p) => t[p] === t.readonly))
      throw new Error("token readonly harus berbeda dari token owner, system, dan agent");
    hasil.readonly = t.readonly;
  }
  return hasil;
}

/** Pengganti token readonly yang tidak dikonfigurasi: acak per proses, tidak pernah cocok. */
const TANPA_READONLY = randomBytes(48).toString("hex");

/** Perbandingan waktu-konstan: kedua sisi di-hash dulu sehingga panjang token tidak bocor. */
const sama = (a: string, b: string) =>
  timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());

/** Peran ditentukan hanya dari token. Header pelaku tidak pernah dipakai untuk otorisasi. */
export function peranDariHeader(
  authorization: string | undefined,
  token: TokenPeran,
): Peran | null {
  const m = /^Bearer\s+(\S+)$/i.exec(authorization ?? "");
  if (!m) return null;
  const diberikan = m[1] as string;
  // Semua peran selalu dibandingkan (tanpa keluar lebih awal) agar waktu tidak membocorkan peran.
  let hasil: Peran | null = null;
  for (const p of WAJIB) {
    if (sama(diberikan, token[p]) && hasil === null) hasil = p;
  }
  // readonly selalu dibandingkan (dengan pengganti bila tidak aktif) agar waktu seragam.
  const ro = token.readonly ?? TANPA_READONLY;
  if (sama(diberikan, ro) && hasil === null && token.readonly) hasil = "readonly";
  return hasil;
}
