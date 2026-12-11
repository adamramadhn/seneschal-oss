import { describe, expect, it } from "vitest";
import {
  adaTodoDiTeks,
  type FaktaMain,
  kumpulkanFakta,
  PemindaiTodoPalsu,
  type PendingUntukResolve,
  perluResolve,
} from "../src/index.js";

const open: PendingUntukResolve = { id: "PND-12", status: "open" };

describe("perluResolve (tabel kasus)", () => {
  const kasus: [string, PendingUntukResolve, FaktaMain, boolean][] = [
    ["PR merged dan TODO hilang → resolve", open, { prMerged: true, todoTersisa: false }, true],
    ["PR merged tapi TODO masih ada", open, { prMerged: true, todoTersisa: true }, false],
    ["TODO hilang tapi PR belum merged", open, { prMerged: false, todoTersisa: false }, false],
    ["PR belum merged dan TODO ada", open, { prMerged: false, todoTersisa: true }, false],
    [
      "PR merged, TODO tak diketahui (fail-closed)",
      open,
      { prMerged: true, todoTersisa: null },
      false,
    ],
    [
      "PR tak diketahui, TODO hilang (fail-closed)",
      open,
      { prMerged: null, todoTersisa: false },
      false,
    ],
    ["semua tak diketahui", open, { prMerged: null, todoTersisa: null }, false],
    [
      "sudah resolved → tak diulang",
      { id: "PND-12", status: "resolved" },
      { prMerged: true, todoTersisa: false },
      false,
    ],
    [
      "id bukan PND-n",
      { id: "PND-0", status: "open" },
      { prMerged: true, todoTersisa: false },
      false,
    ],
    [
      "id berformat aneh",
      { id: "PND-1; x", status: "open" },
      { prMerged: true, todoTersisa: false },
      false,
    ],
    ["fakta bukan boolean sejati", open, { prMerged: "true", todoTersisa: 0 } as never, false],
    ["fakta kosong", open, {} as never, false],
  ];
  it.each(kasus)("%s", (_n, p, f, hasil) => {
    expect(perluResolve(p, f)).toBe(hasil);
  });

  it("masukan rusak (null/undefined/tipe salah) → false tanpa melempar", () => {
    const sah: FaktaMain = { prMerged: true, todoTersisa: false };
    expect(perluResolve(open, null as never)).toBe(false);
    expect(perluResolve(open, undefined as never)).toBe(false);
    expect(perluResolve(null as never, sah)).toBe(false);
    expect(perluResolve(undefined as never, sah)).toBe(false);
    expect(perluResolve({ id: 5, status: "open" } as never, sah)).toBe(false);
    expect(perluResolve({} as never, sah)).toBe(false);
  });
});

describe("pemindai TODO palsu + kumpulkanFakta", () => {
  it("TODO(PND-1) tidak cocok dengan TODO(PND-12) dan sebaliknya", () => {
    expect(adaTodoDiTeks("// TODO(PND-12) isi", "PND-12")).toBe(true);
    expect(adaTodoDiTeks("// TODO(PND-12) isi", "PND-1")).toBe(false);
    expect(adaTodoDiTeks("// TODO(PND-1) isi", "PND-12")).toBe(false);
    expect(adaTodoDiTeks("TODO PND-12", "PND-12")).toBe(false);
    expect(adaTodoDiTeks("TODO(PND-12)", "bukan-id")).toBe(false);
  });

  it("alur lengkap: TODO ada → tidak; TODO dihapus dari main → resolve", async () => {
    const pemindai = new PemindaiTodoPalsu({ "a.ts": "x // TODO(PND-12) nanti", "b.ts": "ok" });
    const sebelum = await kumpulkanFakta(open, true, pemindai);
    expect(sebelum).toEqual({ prMerged: true, todoTersisa: true });
    expect(perluResolve(open, sebelum)).toBe(false);
    pemindai.berkas["a.ts"] = "x // sudah selesai";
    const sesudah = await kumpulkanFakta(open, true, pemindai);
    expect(perluResolve(open, sesudah)).toBe(true);
    expect(perluResolve(open, await kumpulkanFakta(open, false, pemindai))).toBe(false);
  });

  it("pemindai gagal atau mengembalikan bukan boolean → tak diketahui, tidak resolve", async () => {
    const gagal = await kumpulkanFakta(open, true, new PemindaiTodoPalsu({}, true));
    expect(gagal).toEqual({ prMerged: true, todoTersisa: null });
    expect(perluResolve(open, gagal)).toBe(false);
    const aneh = await kumpulkanFakta(open, true, { masihAda: async () => "tidak" as never });
    expect(aneh.todoTersisa).toBeNull();
  });
});
