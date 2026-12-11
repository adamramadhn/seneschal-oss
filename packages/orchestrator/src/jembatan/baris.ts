/**
 * Pemotong baris berbatas untuk aliran JSON-per-baris. Sisa baris yang belum lengkap disalin ke
 * SATU buffer akumulasi yang kapasitasnya digandakan (maks `maks + 1`), jadi memori ≤ ±2×maks per
 * pemotong berapa pun jumlah potongan (byte-per-byte pun), kerja linear, dan tak ada potongan
 * socket yang ditahan. Baris yang utuh dalam satu potongan dikembalikan sebagai tampilan potongan
 * itu (tanpa salinan); baris lintas-potongan dikembalikan sebagai salinan mandiri.
 */
export class PemotongBaris {
  private acc: Buffer = Buffer.alloc(0);
  private panjang = 0;
  private rusak = false;

  constructor(private readonly maks: number) {}

  /** Kapasitas buffer akumulasi saat ini (byte), untuk tes/pemantauan. */
  get kapasitas(): number {
    return this.acc.length;
  }

  private tambah(c: Buffer, mulai: number, akhir: number): boolean {
    const perlu = this.panjang + (akhir - mulai);
    if (perlu > this.maks) return false;
    if (perlu > this.acc.length) {
      const baru = Buffer.allocUnsafe(
        Math.min(Math.max(perlu, this.acc.length * 2, 64), this.maks + 1),
      );
      this.acc.copy(baru, 0, 0, this.panjang);
      this.acc = baru;
    }
    c.copy(this.acc, this.panjang, mulai, akhir);
    this.panjang = perlu;
    return true;
  }

  /**
   * Baris lengkap (tanpa newline) dari potongan ini. `raksasa`: satu baris (atau sisa tanpa newline)
   * melewati batas; pemanggil harus menolak/menutup, data sesudahnya diabaikan.
   */
  masuk(c: Buffer): { baris: Buffer[]; raksasa: boolean } {
    const baris: Buffer[] = [];
    if (this.rusak) return { baris, raksasa: true };
    const lewatBatas = () => {
      this.rusak = true;
      return { baris, raksasa: true };
    };
    for (let mulai = 0; mulai < c.length; ) {
      const i = c.indexOf(10, mulai);
      const akhir = i < 0 ? c.length : i;
      if (this.panjang === 0 && i >= 0) {
        if (akhir - mulai > this.maks) return lewatBatas();
        baris.push(c.subarray(mulai, akhir)); // utuh dalam satu potongan
      } else {
        if (!this.tambah(c, mulai, akhir)) return lewatBatas();
        if (i < 0) break;
        baris.push(Buffer.from(this.acc.subarray(0, this.panjang))); // salinan mandiri
        this.panjang = 0;
      }
      mulai = i + 1;
    }
    return { baris, raksasa: false };
  }
}
