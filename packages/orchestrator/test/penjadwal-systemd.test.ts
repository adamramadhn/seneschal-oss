import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  GalatPenjadwal,
  type HasilSystemctl,
  mulaiUnitSesi,
  namaUnitSesi,
  PenghentiSesiSystemd,
  pelaksanaSystemctl,
  rekonstruksiSlot,
  type Slot,
  SumberUnitSystemd,
} from "../src/index.js";
import { dirSementara, ID } from "./deploy-helpers.js";

const tmp = dirSementara();
afterAll(tmp.bersihkan);

function palsu(hasil: HasilSystemctl) {
  const panggilan: (readonly string[])[] = [];
  const f = async (argv: readonly string[]) => {
    panggilan.push(argv);
    return hasil;
  };
  return { f, panggilan };
}

const kode = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e instanceof GalatPenjadwal ? e.kode : String(e);
  }
  return undefined;
};

describe("SumberUnitSystemd", () => {
  it("argv tetap; kolom pertama tiap baris (termasuk penanda ●) → rekonstruksi slot", async () => {
    const stdout = [
      `seneschal-sesi-p1@${ID}.service loaded active running Sesi Seneschal slot p1`,
      `● seneschal-sesi-rev@3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b.service loaded deactivating stop-post x`,
      "",
    ].join("\n");
    const p = palsu({ kode: 0, stdout });
    const sumber = new SumberUnitSystemd(p.f);
    expect(await sumber.daftarUnitAktif()).toEqual([
      `seneschal-sesi-p1@${ID}.service`,
      "seneschal-sesi-rev@3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b.service",
    ]);
    expect(p.panggilan[0]).toEqual([
      "list-units",
      "--type=service",
      "--state=active,activating,deactivating,reloading",
      "--plain",
      "--no-legend",
      "--no-pager",
      "--full",
      "seneschal-sesi-*@*",
    ]);
    const r = await rekonstruksiSlot(sumber);
    expect(r.anomali).toBe(false);
    expect(r.tabel.pemegang("p1")).toBe(ID);
  });

  it("keluaran kosong = tidak ada sesi; systemctl gagal → UNIT_TAK_TERBACA", async () => {
    expect(await new SumberUnitSystemd(palsu({ kode: 0, stdout: "" }).f).daftarUnitAktif()).toEqual(
      [],
    );
    for (const k of [1, null]) {
      const s = new SumberUnitSystemd(palsu({ kode: k, stdout: "x" }).f);
      expect(await kode(s.daftarUnitAktif())).toBe("UNIT_TAK_TERBACA");
    }
  });
});

describe("henti/mulai unit sesi", () => {
  it("stop/start dengan --no-ask-password dan -- sebelum nama unit", async () => {
    const p = palsu({ kode: 0, stdout: "" });
    await new PenghentiSesiSystemd(p.f).hentikan("p2", ID, true);
    await mulaiUnitSesi("plan", ID, p.f);
    expect(p.panggilan).toEqual([
      ["--no-ask-password", "stop", "--", `seneschal-sesi-p2@${ID}.service`],
      ["--no-ask-password", "start", "--", `seneschal-sesi-plan@${ID}.service`],
    ]);
  });

  it.each([
    ["p3", ID],
    ["p1", "../x"],
    ["p1", "--help"],
    ["p1", ID.toUpperCase()],
    ["p1", `${ID}\n`],
    ["p1", "abc"],
  ])("slot %j id %j ditolak tanpa memanggil systemctl", async (slot, id) => {
    const p = palsu({ kode: 0, stdout: "" });
    expect(await kode(new PenghentiSesiSystemd(p.f).hentikan(slot as Slot, id, false))).toBe(
      "KONFIG_TIDAK_VALID",
    );
    expect(await kode(mulaiUnitSesi(slot as Slot, id, p.f))).toBe("KONFIG_TIDAK_VALID");
    expect(p.panggilan).toEqual([]);
  });

  it("systemctl gagal (mis. ditolak polkit) → SYSTEMCTL_GAGAL", async () => {
    const p = palsu({ kode: 1, stdout: "" });
    expect(await kode(new PenghentiSesiSystemd(p.f).hentikan("p1", ID, false))).toBe(
      "SYSTEMCTL_GAGAL",
    );
    expect(await kode(mulaiUnitSesi("p1", ID, p.f))).toBe("SYSTEMCTL_GAGAL");
  });

  it("namaUnitSesi cocok regex polkit R1", () => {
    expect(namaUnitSesi("rev", ID)).toMatch(
      /^seneschal-sesi-(p1|p2|rev|plan)@[A-Za-z0-9-]+\.service$/,
    );
  });
});

describe("pelaksanaSystemctl", () => {
  it("argv diteruskan apa adanya tanpa shell, env tetap; kode keluar dan spawn gagal", async () => {
    const biner = join(tmp.akar, "systemctl-palsu");
    writeFileSync(
      biner,
      '#!/bin/sh\nprintf "%s\\n" "$@" "env=$(env | sort | tr "\\n" " ")"\n[ "$1" = gagal ] && exit 3\nexit 0\n',
    );
    chmodSync(biner, 0o755);
    const r = await pelaksanaSystemctl(biner)(["$(id)", "a b", "--x;y"]);
    expect(r.kode).toBe(0);
    const baris = r.stdout.split("\n");
    expect(baris.slice(0, 3)).toEqual(["$(id)", "a b", "--x;y"]);
    expect(baris[3]).not.toMatch(/HOME=|PATH=\/home/);
    expect(baris[3]).toMatch(/LANG=C /);
    expect((await pelaksanaSystemctl(biner)(["gagal"])).kode).toBe(3);
    expect((await pelaksanaSystemctl(join(tmp.akar, "tidak-ada"))([])).kode).toBeNull();
  });
});
