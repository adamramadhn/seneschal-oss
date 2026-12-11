import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  bacaAman,
  bacaJeda,
  bacaMaksHarian,
  batasWaktuSesi,
  bersihkanConfigMcpGiliran,
  type GalatPenjadwal,
  hariWib,
  jalankanCli,
  jalankanKendali,
  KendaliJeda,
  MAKS_SESI_HARIAN,
  PenghitungHarian,
  siapkanDirStatus,
  simpanMaksHarian,
  tulisAtomik,
} from "../src/index.js";
import { giliran, siapkanDir, UUID_A } from "./helpers.js";
import { bukanRoot, dirSementara, pasangBersih } from "./penjadwal-bantu.js";

pasangBersih();
const kode = (f: () => unknown) => {
  try {
    f();
  } catch (e) {
    return (e as GalatPenjadwal).kode;
  }
};

describe("tulis atomik & baca aman", () => {
  it("menulis 0600, tanpa sisa .tmp, dan terbaca kembali", () => {
    const d = dirSementara();
    tulisAtomik(d, "x.json", "{}\n");
    expect(bacaAman(d, "x.json")).toEqual({ jenis: "ada", isi: "{}\n" });
    expect(statSync(join(d, "x.json")).mode & 0o777).toBe(0o600);
    expect(readdirSync(d)).toEqual(["x.json"]);
    expect(bacaAman(d, "tidak-ada.json")).toEqual({ jenis: "tidak_ada" });
  });

  it("siapkanDirStatus membuat 0700; direktori longgar atau symlink ditolak", () => {
    const akar = dirSementara();
    const baru = join(akar, "status");
    siapkanDirStatus(baru);
    expect(statSync(baru).mode & 0o777).toBe(0o700);
    const longgar = join(akar, "longgar");
    mkdirSync(longgar, { mode: 0o755 });
    chmodSync(longgar, 0o755);
    expect(kode(() => tulisAtomik(longgar, "x.json", "{}"))).toBe("DIR_STATUS_TIDAK_VALID");
    expect(bacaAman(longgar, "x.json")).toEqual({ jenis: "tak_terbaca" });
    const tautan = join(akar, "tautan");
    symlinkSync(baru, tautan);
    expect(kode(() => tulisAtomik(tautan, "x.json", "{}"))).toBe("DIR_STATUS_TIDAK_VALID");
    expect(kode(() => tulisAtomik("relatif", "x.json", "{}"))).toBe("DIR_STATUS_TIDAK_VALID");
    expect(readdirSync(baru)).toEqual([]);
  });

  it("symlink pada salah satu induk direktori status ditolak", () => {
    const akar = dirSementara();
    const nyata = join(akar, "nyata");
    mkdirSync(join(nyata, "status"), { recursive: true, mode: 0o700 });
    chmodSync(nyata, 0o700);
    symlinkSync(nyata, join(akar, "tautan"));
    const lewatTautan = join(akar, "tautan", "status");
    expect(kode(() => tulisAtomik(lewatTautan, "x.json", "{}"))).toBe("DIR_STATUS_TIDAK_VALID");
    expect(kode(() => siapkanDirStatus(lewatTautan))).toBe("DIR_STATUS_TIDAK_VALID");
    expect(bacaAman(lewatTautan, "x.json")).toEqual({ jenis: "tak_terbaca" });
    expect(bacaJeda(lewatTautan)).toEqual({ terjeda: true, sebab: "TAK_TERBACA" });
    expect(readdirSync(join(nyata, "status"))).toEqual([]);
    tulisAtomik(join(nyata, "status"), "x.json", "{}"); // jalur kanonik tetap berfungsi
  });

  it("symlink atau FIFO pada berkas status tidak dibaca", () => {
    const d = dirSementara();
    const lain = join(dirSementara(), "lain.json");
    writeFileSync(lain, '{"versi":1,"terjeda":false}');
    symlinkSync(lain, join(d, "jeda.json"));
    expect(bacaAman(d, "jeda.json")).toEqual({ jenis: "tak_terbaca" });
    expect(bacaJeda(d)).toEqual({ terjeda: true, sebab: "TAK_TERBACA" });
    execFileSync("mkfifo", [join(d, "fifo.json")]);
    expect(bacaAman(d, "fifo.json")).toEqual({ jenis: "tak_terbaca" });
  });

  it("berkas lebih dari 4 KiB tidak dibaca", () => {
    const d = dirSementara();
    writeFileSync(join(d, "besar.json"), "x".repeat(5000));
    expect(bacaAman(d, "besar.json")).toEqual({ jenis: "tak_terbaca" });
  });

  it("nama berkas tidak valid ditolak", () => {
    const d = dirSementara();
    for (const n of ["../x.json", "a/b.json", "X.json", "x.txt", ".x.json"]) {
      expect(kode(() => tulisAtomik(d, n, "{}"))).toBe("KONFIG_TIDAK_VALID");
    }
  });

  it("gagal rename (target direktori) → galat, tanpa sisa .tmp", () => {
    const d = dirSementara();
    mkdirSync(join(d, "x.json"));
    expect(kode(() => tulisAtomik(d, "x.json", "{}"))).toBe("TULIS_STATUS_GAGAL");
    expect(readdirSync(d)).toEqual(["x.json"]);
  });

  it.skipIf(!bukanRoot)("gagal menulis tidak merusak isi lama", () => {
    const d = dirSementara();
    tulisAtomik(d, "x.json", "lama");
    chmodSync(d, 0o500);
    try {
      expect(kode(() => tulisAtomik(d, "x.json", "baru"))).toBe("TULIS_STATUS_GAGAL");
    } finally {
      chmodSync(d, 0o700);
    }
    expect(readFileSync(join(d, "x.json"), "utf8")).toBe("lama");
    expect(readdirSync(d)).toEqual(["x.json"]);
  });
});

describe("jeda fail-closed", () => {
  const tulis = (d: string, isi: string) => writeFileSync(join(d, "jeda.json"), isi);

  it("berkas tak ada (instalasi baru) → terjeda; lanjut/jeda eksplisit mengubahnya", () => {
    const d = dirSementara();
    const k = new KendaliJeda(d, () => new Date("2026-12-06T00:00:00Z"));
    expect(k.baca()).toEqual({ terjeda: true, sebab: "BELUM_ADA" });
    expect([k.bolehMulaiSesi(), k.bolehMerge()]).toEqual([false, false]);
    k.lanjut();
    expect(k.baca()).toEqual({ terjeda: false });
    expect([k.bolehMulaiSesi(), k.bolehMerge()]).toEqual([true, true]);
    expect(JSON.parse(readFileSync(join(d, "jeda.json"), "utf8"))).toEqual({
      versi: 1,
      terjeda: false,
      diubah: "2026-12-06T00:00:00.000Z",
    });
    k.jeda();
    expect(k.baca()).toEqual({ terjeda: true, sebab: "DIJEDA" });
    expect([k.bolehMulaiSesi(), k.bolehMerge()]).toEqual([false, false]);
    k.jeda(); // idempoten
    expect(k.baca().terjeda).toBe(true);
  });

  it.each([
    ["sampah", "bukan json {{"],
    ["kosong", ""],
    ["versi tak dikenal", '{"versi":2,"terjeda":false}'],
    ["tanpa versi", '{"terjeda":false}'],
    ["terjeda bukan boolean", '{"versi":1,"terjeda":"false"}'],
    ["kunci tak dikenal", '{"versi":1,"terjeda":false,"x":1}'],
    ["diubah bukan string", '{"versi":1,"terjeda":false,"diubah":5}'],
    ["array", "[1]"],
    ["null", "null"],
  ])("isi %s → terjeda", (_n, isi) => {
    const d = dirSementara();
    tulis(d, isi);
    expect(bacaJeda(d)).toEqual({ terjeda: true, sebab: "TAK_DIKENAL" });
  });

  it("direktori tak ada → terjeda", () => {
    expect(bacaJeda(join(dirSementara(), "tidak-ada"))).toEqual({
      terjeda: true,
      sebab: "TAK_TERBACA",
    });
  });

  it("sisa .tmp dari crash di tengah tulis tidak pernah dibaca sebagai status", () => {
    const d = dirSementara();
    // tanpa jeda.json: sisa tmp "lanjut" tak membuka gerbang
    writeFileSync(join(d, ".jeda.json.1.abc.tmp"), '{"versi":1,"terjeda":false}');
    expect(bacaJeda(d)).toEqual({ terjeda: true, sebab: "BELUM_ADA" });
    // dengan jeda.json terjeda: sisa tmp tak menimpa
    new KendaliJeda(d).jeda();
    writeFileSync(join(d, ".jeda.json.2.def.tmp"), '{"versi":1,"terjeda":false}');
    expect(bacaJeda(d)).toEqual({ terjeda: true, sebab: "DIJEDA" });
    // tulis berikutnya berhasil di samping sisa itu
    new KendaliJeda(d).lanjut();
    expect(bacaJeda(d)).toEqual({ terjeda: false });
  });
});

describe("batas harian", () => {
  let kini = new Date("2026-12-06T03:00:00Z"); // 10:00 WIB
  const jam = () => kini;
  const buat = (d: string, maks = 3) => new PenghitungHarian(d, maks, jam);

  it("hari = tanggal WIB", () => {
    expect(hariWib(new Date("2026-12-06T16:59:59Z"))).toBe("2026-12-06");
    expect(hariWib(new Date("2026-12-06T17:00:00Z"))).toBe("2026-12-07");
  });

  it("berkas hilang → habis (disegel) sampai reset pemilik atau hari berikutnya", () => {
    kini = new Date("2026-12-06T03:00:00Z");
    const d = dirSementara();
    expect(buat(d).periksa()).toEqual({ boleh: false, alasan: "BATAS_HARIAN_RUSAK" });
    expect(buat(d).catatMulai()).toEqual({ boleh: false, alasan: "BATAS_HARIAN_RUSAK" });
    expect(JSON.parse(readFileSync(join(d, "harian.json"), "utf8")).disegel).toBe(true);
    kini = new Date("2026-12-06T16:00:00Z"); // masih hari yang sama (23:00 WIB)
    expect(buat(d).periksa().boleh).toBe(false);
    kini = new Date("2026-12-06T17:00:00Z"); // 00:00 WIB berikutnya
    expect(buat(d).periksa()).toEqual({ boleh: true, sisa: 3 });
    // reset pemilik pada hari yang sama
    const d2 = dirSementara();
    kini = new Date("2026-12-06T03:00:00Z");
    buat(d2).reset();
    expect(buat(d2).periksa()).toEqual({ boleh: true, sisa: 3 });
  });

  it("menghitung sesi, habis di batas, tahan restart, reset di pergantian hari", () => {
    kini = new Date("2026-12-06T03:00:00Z");
    const d = dirSementara();
    buat(d).reset();
    expect(buat(d).catatMulai()).toEqual({ boleh: true, sisa: 2 });
    expect(buat(d).catatMulai()).toEqual({ boleh: true, sisa: 1 });
    expect(buat(d).catatMulai()).toEqual({ boleh: true, sisa: 0 });
    expect(buat(d).catatMulai()).toEqual({ boleh: false, alasan: "BATAS_HARIAN_HABIS" });
    expect(buat(d).periksa()).toEqual({ boleh: false, alasan: "BATAS_HARIAN_HABIS" });
    kini = new Date("2026-12-06T17:00:01Z");
    expect(buat(d).periksa()).toEqual({ boleh: true, sisa: 3 });
    expect(buat(d).catatMulai()).toEqual({ boleh: true, sisa: 2 });
    expect(buat(d).periksa()).toEqual({ boleh: true, sisa: 2 });
  });

  it("maks 0 selalu habis, juga di hari baru; catatMulai tak menulis", () => {
    kini = new Date("2026-12-06T03:00:00Z");
    const d = dirSementara();
    buat(d, 0).reset();
    expect(buat(d, 0).periksa()).toEqual({ boleh: false, alasan: "BATAS_HARIAN_HABIS" });
    kini = new Date("2026-12-07T03:00:00Z"); // hari baru (berkas berisi hari kemarin)
    const sebelum = readFileSync(join(d, "harian.json"), "utf8");
    expect(buat(d, 0).periksa()).toEqual({ boleh: false, alasan: "BATAS_HARIAN_HABIS" });
    expect(buat(d, 0).catatMulai()).toEqual({ boleh: false, alasan: "BATAS_HARIAN_HABIS" });
    expect(readFileSync(join(d, "harian.json"), "utf8")).toBe(sebelum);
  });

  it("sisa tepat 0 di hari yang sama tak menulis apa pun", () => {
    kini = new Date("2026-12-06T03:00:00Z");
    const d = dirSementara();
    buat(d, 1).reset();
    expect(buat(d, 1).catatMulai()).toEqual({ boleh: true, sisa: 0 });
    const sebelum = readFileSync(join(d, "harian.json"), "utf8");
    expect(buat(d, 1).catatMulai()).toEqual({ boleh: false, alasan: "BATAS_HARIAN_HABIS" });
    expect(readFileSync(join(d, "harian.json"), "utf8")).toBe(sebelum);
    // maks diturunkan di bawah hitungan yang tercatat
    expect(buat(d, 0).catatMulai()).toEqual({ boleh: false, alasan: "BATAS_HARIAN_HABIS" });
  });

  it.each([
    ["sampah", "xx"],
    ["versi tak dikenal", '{"versi":2,"hari":"2026-12-06","sesi":0,"disegel":false}'],
    ["sesi negatif", '{"versi":1,"hari":"2026-12-06","sesi":-1,"disegel":false}'],
    ["sesi pecahan", '{"versi":1,"hari":"2026-12-06","sesi":0.5,"disegel":false}'],
    ["hari salah format", '{"versi":1,"hari":"6/12","sesi":0,"disegel":false}'],
    ["kunci asing", '{"versi":1,"hari":"2026-12-06","sesi":0,"disegel":false,"x":1}'],
    ["disegel hilang", '{"versi":1,"hari":"2026-12-06","sesi":0}'],
  ])("isi %s → habis, pulih besok", (_n, isi) => {
    kini = new Date("2026-12-06T03:00:00Z");
    const d = dirSementara();
    writeFileSync(join(d, "harian.json"), isi);
    expect(buat(d).periksa()).toEqual({ boleh: false, alasan: "BATAS_HARIAN_RUSAK" });
    expect(buat(d).catatMulai().boleh).toBe(false);
    kini = new Date("2026-12-07T03:00:00Z");
    expect(buat(d).periksa()).toEqual({ boleh: true, sisa: 3 });
  });

  it("jam mundur (hari di berkas > hari ini) → habis, berkas tak diubah", () => {
    kini = new Date("2026-12-06T03:00:00Z");
    const d = dirSementara();
    const isi = '{"versi":1,"hari":"2026-12-08","sesi":0,"disegel":false}\n';
    writeFileSync(join(d, "harian.json"), isi);
    expect(buat(d).catatMulai()).toEqual({ boleh: false, alasan: "BATAS_HARIAN_RUSAK" });
    expect(readFileSync(join(d, "harian.json"), "utf8")).toBe(isi);
  });

  it("symlink pada berkas penghitung → habis", () => {
    kini = new Date("2026-12-06T03:00:00Z");
    const d = dirSementara();
    const lain = join(dirSementara(), "h.json");
    writeFileSync(lain, '{"versi":1,"hari":"2026-12-06","sesi":0,"disegel":false}');
    symlinkSync(lain, join(d, "harian.json"));
    expect(buat(d).periksa().boleh).toBe(false);
  });

  it.skipIf(!bukanRoot)("galat tulis saat mencatat → lempar (sesi tak boleh dimulai)", () => {
    kini = new Date("2026-12-06T03:00:00Z");
    const d = dirSementara();
    buat(d).reset();
    chmodSync(d, 0o500);
    try {
      expect(kode(() => buat(d).catatMulai())).toBe("TULIS_STATUS_GAGAL");
    } finally {
      chmodSync(d, 0o700);
    }
    expect(buat(d).periksa()).toEqual({ boleh: true, sisa: 3 });
  });

  it("konfigurasi dan durasi sesi", () => {
    expect(kode(() => new PenghitungHarian("/x", -1))).toBe("KONFIG_TIDAK_VALID");
    expect(batasWaktuSesi()).toBe(3600);
    expect(batasWaktuSesi(600)).toBe(600);
    expect(batasWaktuSesi(7200)).toBe(3600);
    expect(batasWaktuSesi(7200, 7200)).toBe(7200);
    for (const x of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(kode(() => batasWaktuSesi(x))).toBe("KONFIG_TIDAK_VALID");
    }
  });
});

describe("pembersih config MCP buatan runner (Q4)", () => {
  it("runner meninggalkan config; pembersih hanya menghapus pola persis task+sesi", async () => {
    const d = siapkanDir();
    try {
      await giliran("sukses", d);
      const sisa = readdirSync(d.dirLog).filter((n) => n.endsWith(".mcp.json"));
      expect(sisa).toHaveLength(1);
      const lain = join(d.dirLog, `T-8.${UUID_A}.g1.mcp.json`);
      const lainSesi = join(d.dirLog, "T-7.aaaa.g1.mcp.json");
      const luar = join(d.akar, "luar.json");
      writeFileSync(lain, "{}");
      writeFileSync(lainSesi, "{}");
      writeFileSync(luar, "{}");
      symlinkSync(luar, join(d.dirLog, `T-7.${UUID_A}.tautan.mcp.json`));
      mkdirSync(join(d.dirLog, `T-7.${UUID_A}.dir.mcp.json`));
      expect(bersihkanConfigMcpGiliran(d.dirLog, "T-7", UUID_A)).toBe(1);
      expect(existsSync(join(d.dirLog, sisa[0] as string))).toBe(false);
      expect(existsSync(lain) && existsSync(lainSesi) && existsSync(luar)).toBe(true);
      expect(readdirSync(d.dirLog).filter((n) => n.includes(".stream.jsonl"))).toHaveLength(1);
      expect(bersihkanConfigMcpGiliran(d.dirLog, "T-7", UUID_A)).toBe(0); // idempoten
      expect(kode(() => bersihkanConfigMcpGiliran(d.dirLog, "../x", UUID_A))).toBe(
        "KONFIG_TIDAK_VALID",
      );
      expect(kode(() => bersihkanConfigMcpGiliran(d.dirLog, "T-7", "a.b"))).toBe(
        "KONFIG_TIDAK_VALID",
      );
    } finally {
      rmSync(d.akar, { recursive: true, force: true });
    }
  });
});

describe("CLI kendali (jeda | lanjut | status-jeda | reset-harian)", () => {
  const jalan = (argv: string[]) => {
    const keluar: string[] = [];
    const galat: string[] = [];
    const kodeKeluar = jalankanKendali(argv[0] as string, argv.slice(1), {
      keluar: (t) => keluar.push(t),
      galat: (t) => galat.push(t),
    });
    return { kodeKeluar, keluar: keluar.join(""), galat: galat.join("") };
  };

  it("instalasi baru terjeda; lanjut → jeda → status; reset-harian membuka hari ini", () => {
    const d = dirSementara();
    expect(JSON.parse(jalan(["status-jeda", "--status-dir", d]).keluar).jeda).toEqual({
      terjeda: true,
      sebab: "BELUM_ADA",
    });
    expect(JSON.parse(jalan(["lanjut", "--status-dir", d]).keluar).jeda).toEqual({
      terjeda: false,
    });
    expect(JSON.parse(jalan(["jeda", "--status-dir", d]).keluar).jeda.terjeda).toBe(true);
    expect(new PenghitungHarian(d).periksa().boleh).toBe(false);
    expect(jalan(["reset-harian", "--status-dir", d]).kodeKeluar).toBe(0);
    expect(new PenghitungHarian(d).periksa().boleh).toBe(true);
  });

  it("status-jeda menampilkan harian tanpa menyegel berkas", () => {
    const d = dirSementara();
    const r = JSON.parse(jalan(["status-jeda", "--status-dir", d]).keluar);
    expect(r.harian).toEqual({ boleh: false, alasan: "BATAS_HARIAN_RUSAK" });
    expect(existsSync(join(d, "harian.json"))).toBe(false); // intip: tak menulis
    jalan(["reset-harian", "--status-dir", d]);
    const r2 = JSON.parse(jalan(["status-jeda", "--status-dir", d]).keluar);
    expect(r2.harian).toEqual({ boleh: true, sisa: 20 });
  });

  it("#73 C4: CLI memakai maks harian daemon (harian-maks.json), bukan bawaan 20; rusak → salah pakai", () => {
    const d = dirSementara();
    expect(bacaMaksHarian(d)).toBe(20);
    simpanMaksHarian(d, 3);
    jalan(["reset-harian", "--status-dir", d]);
    expect(JSON.parse(jalan(["status-jeda", "--status-dir", d]).keluar).harian).toEqual({
      boleh: true,
      sisa: 3,
    });
    expect(() => simpanMaksHarian(d, -1)).toThrow();
    writeFileSync(join(d, "harian-maks.json"), '{"versi":1,"maks":3,"lain":1}', { mode: 0o600 });
    expect(() => bacaMaksHarian(d)).toThrow(
      expect.objectContaining({ kode: "KONFIG_TIDAK_VALID" }),
    );
    // #91 S3: maks rusak tak lagi "salah pakai": status tampil, harian = BATAS_HARIAN_RUSAK.
    const st = jalan(["status-jeda", "--status-dir", d]);
    expect(st.kodeKeluar).toBe(0);
    expect(JSON.parse(st.keluar).harian).toEqual({ boleh: false, alasan: "BATAS_HARIAN_RUSAK" });
  });

  it("#91 S3: harian-maks.json rusak → jeda/lanjut tetap berlaku dan keluar 0; reset-harian 1 tanpa menulis", () => {
    const d = dirSementara();
    jalan(["reset-harian", "--status-dir", d]);
    writeFileSync(join(d, "harian-maks.json"), "{rusak", { mode: 0o600 });
    const harianSebelum = readFileSync(join(d, "harian.json"), "utf8");
    const l = jalan(["lanjut", "--status-dir", d]);
    expect(l.kodeKeluar).toBe(0);
    expect(JSON.parse(l.keluar)).toEqual({
      perintah: "lanjut",
      jeda: { terjeda: false },
      harian: { boleh: false, alasan: "BATAS_HARIAN_RUSAK" },
    });
    const j = jalan(["jeda", "--status-dir", d]);
    expect(j.kodeKeluar).toBe(0);
    expect(JSON.parse(j.keluar).jeda.terjeda).toBe(true);
    expect(new KendaliJeda(d).baca().terjeda).toBe(true);
    const r = jalan(["reset-harian", "--status-dir", d]);
    expect(r.kodeKeluar).toBe(1);
    expect(JSON.parse(r.galat).kode_galat).toBe("MAKS_HARIAN_RUSAK");
    expect(readFileSync(join(d, "harian.json"), "utf8")).toBe(harianSebelum);
  });

  it("maks harian di atas batas kontrak PWA → KONFIG_TIDAK_VALID", () => {
    const d = dirSementara();
    expect(new PenghitungHarian(d, MAKS_SESI_HARIAN).maks).toBe(MAKS_SESI_HARIAN);
    for (const maks of [MAKS_SESI_HARIAN + 1, Number.MAX_SAFE_INTEGER, 1e300]) {
      expect(() => new PenghitungHarian(d, maks)).toThrow(
        expect.objectContaining({ kode: "KONFIG_TIDAK_VALID" }),
      );
    }
  });

  it("susulan #94: direktori status tak sah diperiksa PALING AWAL → DIR_STATUS_TIDAK_VALID, tanpa menulis", () => {
    const d = dirSementara();
    jalan(["jeda", "--status-dir", d]);
    writeFileSync(join(d, "harian-maks.json"), "{rusak", { mode: 0o600 });
    const jedaSebelum = readFileSync(join(d, "jeda.json"), "utf8");
    chmodSync(d, 0o755); // longgar
    try {
      for (const p of ["lanjut", "status-jeda", "reset-harian"]) {
        const r = jalan([p, "--status-dir", d]);
        expect(r.kodeKeluar).toBe(1);
        expect(JSON.parse(r.galat).kode_galat).toBe("DIR_STATUS_TIDAK_VALID");
        expect(r.keluar).toBe("");
      }
    } finally {
      chmodSync(d, 0o700);
    }
    expect(readFileSync(join(d, "jeda.json"), "utf8")).toBe(jedaSebelum);
  });

  it("salah pakai → 2; galat tulis/direktori tak valid → kode tetap", () => {
    expect(jalan(["lanjut"]).kodeKeluar).toBe(2);
    expect(jalan(["lanjut", "--status-dir", "/x", "--lain", "1"]).kodeKeluar).toBe(2);
    const r = jalan(["lanjut", "--status-dir", join(dirSementara(), "tidak-ada")]);
    expect(r.kodeKeluar).toBe(1);
    expect(JSON.parse(r.galat).kode_galat).toBe("DIR_STATUS_TIDAK_VALID");
  });

  it("terpasang di CLI utama", async () => {
    const d = dirSementara();
    const keluar: string[] = [];
    const k = await jalankanCli(["lanjut", "--status-dir", d], {
      env: {},
      keluar: (t) => keluar.push(t),
      galat: () => {},
    });
    expect(k).toBe(0);
    expect(new KendaliJeda(d).bolehMulaiSesi()).toBe(true);
  });
});
