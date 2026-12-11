import { CairnError } from "../domain/errors.js";

/** Bawaan batas body POST (KiB) bila CAIRN_BODY_MAKS_KB tidak diisi. */
export const BODY_MAKS_KB_BAWAAN = 64;

const terlaluBesar = (maksByte: number) =>
  new CairnError("TERLALU_BESAR", `body permintaan melebihi batas ${maksByte} byte`, {
    maks_byte: maksByte,
  });

/**
 * Membaca body sebagai teks UTF-8 dengan batas `maksByte`, sebelum body diparse atau di-hash
 * idempotensi. `Content-Length` yang melebihi batas ditolak tanpa membaca body; selain itu byte
 * tetap dihitung saat dibaca (chunked, tanpa `Content-Length`, atau header yang tidak jujur),
 * sehingga memori yang dipakai tidak pernah jauh melampaui batas.
 *
 * hono/body-limit tidak dipakai: bila `Content-Length` ada, ia mempercayai header tanpa menghitung.
 */
export async function bacaBodyTerbatas(req: Request, maksByte: number): Promise<string> {
  const panjang = req.headers.get("content-length");
  if (panjang !== null && /^\d+$/.test(panjang.trim()) && Number(panjang.trim()) > maksByte) {
    throw terlaluBesar(maksByte);
  }
  if (!req.body) return "";
  const pembaca = req.body.getReader();
  const potongan: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await pembaca.read();
    if (done) break;
    total += value.byteLength;
    if (total > maksByte) {
      // Sisa body tidak dibaca; respons 413 membawa `Connection: close` (lihat app.ts) dan
      // @hono/node-server menguras atau menutup koneksi setelahnya.
      pembaca.releaseLock();
      throw terlaluBesar(maksByte);
    }
    potongan.push(value);
  }
  const gabung = new Uint8Array(total);
  let posisi = 0;
  for (const p of potongan) {
    gabung.set(p, posisi);
    posisi += p.byteLength;
  }
  // Sama dengan Request.text(): UTF-8 tidak ketat, BOM dibuang.
  return new TextDecoder().decode(gabung);
}
