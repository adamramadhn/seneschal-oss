/** Token bucket: `burst` token, terisi `perMenit` per menit. Jam bisa disuntik untuk tes. */
export class TokenBucket {
  private isi: number;
  private terakhir: number;

  constructor(
    private readonly burst: number,
    private readonly perMenit: number,
    private readonly sekarang: () => number,
  ) {
    this.isi = burst;
    this.terakhir = sekarang();
  }

  ambil(): boolean {
    const t = this.sekarang();
    this.isi = Math.min(
      this.burst,
      this.isi + (Math.max(0, t - this.terakhir) * this.perMenit) / 6e4,
    );
    this.terakhir = t;
    if (this.isi < 1) return false;
    this.isi -= 1;
    return true;
  }
}
