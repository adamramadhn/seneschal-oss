import { appendFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type Peluncur,
  PROMPT_PROBE,
  pelaksanaProbe,
  type SpesifikasiProses,
} from "../src/index.js";
import { dirSementara, pasangBersih } from "./penjadwal-bantu.js";

pasangBersih();
const UUID = "3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b";

describe("pelaksanaProbe: spesifikasi tetap, keluaran sesi dibuang, tak dipakai", () => {
  const siap = () => {
    const d = dirSementara();
    const log = join(d, "log");
    mkdirSync(log, { mode: 0o700 });
    return { d, log };
  };

  it("memanggil peluncur probe sekali: hanya --session-id, prompt tetap, batas waktu; berkas sementara dibersihkan; log hanya jenis hasil", async () => {
    const { d, log } = siap();
    const spek: SpesifikasiProses[] = [];
    const catat: Record<string, unknown>[] = [];
    let adaSelamaJalan = false;
    const peluncur: Peluncur = {
      jalankan: async (s) => {
        spek.push(s);
        adaSelamaJalan = existsSync(s.stdout.path);
        return { jenis: "keluar", kode: 0, sinyal: null };
      },
    };
    await pelaksanaProbe({
      peluncur,
      dirLog: log,
      cwd: d,
      idSesi: () => UUID,
      catat: (k) => catat.push(k),
    })();
    expect(spek).toHaveLength(1);
    expect(spek[0]).toMatchObject({
      argumen: ["--session-id", UUID],
      stdin: PROMPT_PROBE,
      batasWaktuMs: 120_000,
      cwd: d,
      env: {},
    });
    expect(adaSelamaJalan).toBe(true);
    expect(readdirSync(log)).toEqual([]);
    expect(catat).toEqual([{ kejadian: "kuota_probe_selesai", jenis: "keluar" }]);
  });

  it("spawn_gagal: alasan tetap dicatat; keluaran sesi (isi stream) tak pernah masuk log", async () => {
    const { d, log } = siap();
    const catat: Record<string, unknown>[] = [];
    const peluncur: Peluncur = {
      jalankan: async (s) => {
        appendFileSync(s.stdout.path, "RAHASIA-KELUARAN-SESI");
        return { jenis: "spawn_gagal", alasan: "SLOT_AKTIF" };
      },
    };
    await pelaksanaProbe({
      peluncur,
      dirLog: log,
      cwd: d,
      idSesi: () => UUID,
      catat: (k) => catat.push(k),
    })();
    expect(catat).toEqual([
      { kejadian: "kuota_probe_selesai", jenis: "spawn_gagal", alasan: "SLOT_AKTIF" },
    ]);
    expect(JSON.stringify(catat)).not.toContain("RAHASIA");
    expect(readdirSync(log)).toEqual([]);
  });

  it("peluncur melempar: berkas sementara tetap dibersihkan dan galat diteruskan (gerbang menghitung percobaan gagal)", async () => {
    const { d, log } = siap();
    const peluncur: Peluncur = {
      jalankan: async () => {
        throw new Error("boom");
      },
    };
    await expect(
      pelaksanaProbe({ peluncur, dirLog: log, cwd: d, idSesi: () => UUID })(),
    ).rejects.toThrow("boom");
    expect(readdirSync(log)).toEqual([]);
  });
});
