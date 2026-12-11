import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as indeks from "../src/index.js";
import { buktiSah, type PelaksanaSystemctl } from "../src/index.js";
import { periksaUnitBerhentiDengan as periksa } from "../src/pemulihan/unit.js";
import { UUID_A } from "./helpers.js";

// biome-ignore lint/suspicious/noExplicitAny: masukan rusak
type Apa = any;

const LUAR = `seneschal-sesi-p1@${UUID_A}.service`;
const KOTAK = `seneschal-kotak-p1@${UUID_A}.service`;
const KOSONG = "populated 0\nfrozen 0\n";

/** systemd palsu per unit: `[ActiveState, ControlGroup]`; argv dicatat. */
function systemd(unit: Record<string, [string, string] | "gagal" | "lempar" | string>) {
  const argv: string[][] = [];
  const jalankan: PelaksanaSystemctl = async (a) => {
    argv.push([...a]);
    const u = unit[a.at(-1) as string];
    if (u === "lempar") throw new Error("spawn");
    // Keluar non-nol dengan keluaran yang tampak sah: kode keluar tetap menentukan (tak dipercaya).
    if (u === "gagal") return { kode: 1, stdout: "ActiveState=inactive\nControlGroup=\n" };
    if (typeof u === "string") return { kode: 0, stdout: u };
    const [state, cg] = u ?? ["inactive", ""];
    return { kode: 0, stdout: `ActiveState=${state}\nControlGroup=${cg}\n` };
  };
  return { jalankan, argv };
}

describe("periksaUnitBerhenti (M5a3-4): bukti ber-merek dari systemd, cgroup bukan pid (P5)", () => {
  it("review #105 S1: varian berpelaksana pengganti tak diekspor index; API publik tanpa opsi", () => {
    expect("periksaUnitBerhentiDengan" in indeks).toBe(false);
    expect(indeks.periksaUnitBerhenti.length).toBe(2);
  });

  it("kedua unit inactive/failed tanpa cgroup → bukti sah, terikat sesi, beku", async () => {
    const { jalankan, argv } = systemd({ [LUAR]: ["inactive", ""], [KOTAK]: ["failed", ""] });
    const h = await periksa("p1", UUID_A, { jalankan });
    expect(h).toMatchObject({
      berhenti: true,
      bukti: { unitBerhenti: true, slot: "p1", sesiId: UUID_A },
    });
    if (!h.berhenti) throw new Error();
    expect(buktiSah(h.bukti)).toBe(true);
    expect(buktiSah(h.bukti, UUID_A)).toBe(true);
    expect(buktiSah(h.bukti, "11111111-1111-4111-8111-111111111111")).toBe(false);
    expect(Object.isFrozen(h.bukti)).toBe(true);
    expect(argv).toEqual([
      ["show", "-p", "ActiveState", "-p", "ControlGroup", "--", LUAR],
      ["show", "-p", "ActiveState", "-p", "ControlGroup", "--", KOTAK],
    ]);
  });

  it("literal/salinan tak pernah sah", () => {
    expect(buktiSah({ unitBerhenti: true, slot: "p1", sesiId: UUID_A })).toBe(false);
    expect(buktiSah(null)).toBe(false);
    expect(buktiSah("x")).toBe(false);
  });

  it.each([
    ["luar active", { [LUAR]: ["active", "/s/luar"] }, "UNIT_HIDUP", LUAR],
    ["luar activating", { [LUAR]: ["activating", ""] }, "UNIT_HIDUP", LUAR],
    ["kotak deactivating", { [KOTAK]: ["deactivating", ""] }, "UNIT_HIDUP", KOTAK],
    ["state asing", { [LUAR]: ["reloading", ""] }, "UNIT_HIDUP", LUAR],
    ["systemctl keluar non-nol", { [LUAR]: "gagal" }, "UNIT_TAK_TERBACA", LUAR],
    ["systemctl melempar", { [KOTAK]: "lempar" }, "UNIT_TAK_TERBACA", KOTAK],
    ["tanpa ActiveState", { [LUAR]: "ControlGroup=\n" }, "UNIT_TAK_TERBACA", LUAR],
    ["tanpa ControlGroup", { [LUAR]: "ActiveState=inactive\n" }, "UNIT_TAK_TERBACA", LUAR],
    ["cgroup relatif", { [LUAR]: ["inactive", "rel/x"] }, "UNIT_TAK_TERBACA", LUAR],
    ["cgroup ..", { [LUAR]: ["inactive", "/a/../b"] }, "UNIT_TAK_TERBACA", LUAR],
    ["cgroup berspasi", { [LUAR]: ["inactive", "/a b"] }, "UNIT_TAK_TERBACA", LUAR],
  ] as [string, Apa, string, string][])("%s → %s, tanpa bukti", async (nama, u, alasan, unit) => {
    const dibaca: string[] = [];
    const h = await periksa("p1", UUID_A, {
      jalankan: systemd(u).jalankan,
      bacaEventsCgroup: async (cg) => {
        dibaca.push(cg);
        return KOSONG;
      },
    });
    expect(h).toEqual({ berhenti: false, alasan, unit });
    if (nama.startsWith("cgroup")) expect(dibaca).toEqual([]);
  });

  it.each([
    ["populated 0", KOSONG, true, ""],
    ["populated 1 (subpohon berpenghuni)", "populated 1\nfrozen 0\n", false, "CGROUP_TERISI"],
    ["events kosong", "", false, "UNIT_TAK_TERBACA"],
    ["events tak dikenal", "populated 2\n", false, "UNIT_TAK_TERBACA"],
  ] as [string, string, boolean, string][])(
    "cgroup.events %s → berhenti %s",
    async (_, isi, ok, alasan) => {
      const cg = "/seneschal.slice/seneschal-sesi-p1@x.service";
      const dibaca: string[] = [];
      const h = await periksa("p1", UUID_A, {
        jalankan: systemd({ [LUAR]: ["inactive", cg] }).jalankan,
        bacaEventsCgroup: async (c) => {
          dibaca.push(c);
          return isi;
        },
      });
      expect(dibaca[0]).toBe(cg);
      expect(h).toMatchObject(ok ? { berhenti: true } : { berhenti: false, alasan, unit: LUAR });
    },
  );

  it.each([
    ["induk ada → dihapus = berhenti", true, true],
    ["induk tak ada (cgroup2 tak ter-mount) → tak terbaca", false, false],
    ["cek induk melempar → tak terbaca", "lempar", false],
  ] as [string, boolean | "lempar", boolean][])(
    "review #105 S2: cgroup ENOENT, %s",
    async (_, ada, ok) => {
      const diminta: string[] = [];
      const h = await periksa("p1", UUID_A, {
        jalankan: systemd({ [LUAR]: ["failed", "/seneschal.slice/seneschal-sesi-p1@x.service"] })
          .jalankan,
        bacaEventsCgroup: async () => null,
        adaCgroup: async (j) => {
          diminta.push(j);
          if (ada === "lempar") throw new Error("x");
          return ada;
        },
      });
      expect(diminta).toEqual(["/seneschal.slice"]);
      expect(h).toMatchObject(
        ok ? { berhenti: true } : { berhenti: false, alasan: "UNIT_TAK_TERBACA", unit: LUAR },
      );
    },
  );

  it("baca cgroup gagal (bukan ENOENT) → UNIT_TAK_TERBACA", async () => {
    const h = await periksa("p1", UUID_A, {
      jalankan: systemd({ [KOTAK]: ["inactive", "/k"] }).jalankan,
      bacaEventsCgroup: async () => {
        throw Object.assign(new Error("x"), { code: "EACCES" });
      },
    });
    expect(h).toEqual({ berhenti: false, alasan: "UNIT_TAK_TERBACA", unit: KOTAK });
  });

  it.each([
    ["slot asing", "p9", UUID_A],
    ["id bukan UUID", "p1", "abc"],
    ["id huruf besar", "p1", UUID_A.toUpperCase()],
  ] as [string, Apa, string][])("%s → ARGUMEN_TIDAK_VALID", async (_, slot, id) => {
    await expect(periksa(slot, id, { jalankan: systemd({}).jalankan })).rejects.toMatchObject({
      kode: "ARGUMEN_TIDAK_VALID",
    });
  });

  // Pembaca cgroup bawaan terhadap cgroup v2 nyata (bila tersedia).
  const cgDiri = (() => {
    try {
      const b = readFileSync("/proc/self/cgroup", "utf8")
        .split("\n")
        .find((x) => x.startsWith("0::"));
      const cg = b?.slice(3);
      if (!cg || cg.split("/").length < 3) return null;
      readFileSync(`/sys/fs/cgroup${cg}/cgroup.events`, "utf8");
      return cg;
    } catch {
      return null;
    }
  })();
  it.skipIf(cgDiri === null)(
    "pembaca bawaan: cgroup diri → CGROUP_TERISI; saudara hilang → berhenti; induk hilang/ENOTDIR → tak terbaca",
    async () => {
      const cg = cgDiri as string;
      const jalan = (c: string) => systemd({ [LUAR]: ["inactive", c] }).jalankan;
      expect(await periksa("p1", UUID_A, { jalankan: jalan(cg) })).toMatchObject({
        berhenti: false,
        alasan: "CGROUP_TERISI",
      });
      const induk = cg.slice(0, cg.lastIndexOf("/"));
      expect(
        await periksa("p1", UUID_A, {
          jalankan: jalan(`${induk}/seneschal-uji-tidak-ada.service`),
        }),
      ).toMatchObject({ berhenti: true });
      expect(
        await periksa("p1", UUID_A, {
          jalankan: jalan("/seneschal-uji-tidak-ada.slice/x.service"),
        }),
      ).toMatchObject({ berhenti: false, alasan: "UNIT_TAK_TERBACA" });
      expect(await periksa("p1", UUID_A, { jalankan: jalan("/cgroup.procs") })).toMatchObject({
        berhenti: false,
        alasan: "UNIT_TAK_TERBACA",
      });
    },
  );
});
