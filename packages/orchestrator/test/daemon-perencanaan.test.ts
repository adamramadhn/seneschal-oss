import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GalatCairn } from "../src/antrean/cairn.js";
import { MAKS_SESI_PERENCANA_GAGAL } from "../src/daemon/perencanaan.js";
import {
  hapusCloneReview,
  KlienCairnHttp,
  klienApproval,
  konfigGit,
  langkahPerencanaan,
  type OpsiLangkahPerencanaan,
  PeluncurLokal,
  StatusDaemon,
} from "../src/index.js";
import { commit, dirBaru, g } from "./git/helpers.js";
import { BINER_PALSU } from "./helpers.js";

// biome-ignore lint/suspicious/noExplicitAny: palsu
type Apa = any;

const cairn = (p: string) =>
  import(/* @vite-ignore */ new URL(`../../cairn/src/${p}`, import.meta.url).href);
const { buatApp } = await cairn("http/app.ts");
const { Ledger } = await cairn("service/ledger.ts");
const TOKEN = {
  owner: "owner-token-0123456789abcdef0123456789",
  system: "system-token-0123456789abcdef012345678",
  agent: "agent-token-0123456789abcdef0123456789",
};
const REPO = "adamramadhn/seneschal-oss";
const SESI = ["1", "2", "3", "4", "5", "6", "7", "8", "9"].map(
  (n) => `${n.repeat(8)}-bbbb-4bbb-8bbb-${n.repeat(12)}`,
);
const k = konfigGit({ batasWaktuMs: 30_000 });
const RENCANA = {
  judul: "Fitur login",
  ringkasan: "ringkas",
  kriteria: ["pengguna bisa login"],
  cakupan: { berkas: ["src/**"], maks_baris: 300 },
  sensitif: true,
  anak: [
    {
      judul: "Dok",
      kriteria: ["dok ada"],
      cakupan: { berkas: ["docs/login.md"], maks_baris: 40 },
      sensitif: false,
    },
  ],
};
const clone: string[] = [];
afterEach(() => {
  for (const c of clone.splice(0)) hapusCloneReview(c);
});

function dunia(rencana: unknown = RENCANA) {
  const akar = dirBaru();
  const kerja = join(akar, "asal");
  mkdirSync(kerja);
  g(kerja, "init", "-q", "-b", "main");
  commit(kerja, "README.md", "halo\n");
  const mirror = join(akar, "mirror.git");
  g(akar, "init", "-q", "--bare", "-b", "main", mirror);
  g(kerja, "push", "-q", mirror, "main");
  const netral = join(akar, "netral");
  const log = join(akar, "log");
  mkdirSync(netral);
  mkdirSync(log, { mode: 0o700 });
  writeFileSync(join(netral, "skenario"), "rencana");
  const l = Ledger.buka(":memory:");
  const app = buatApp({ ledger: l, token: TOKEN });
  const AGENT = { peran: "agent", pelaku: "uji" };
  const p = l.projects.create(AGENT, { nama: "x", tujuan: "y", repo: REPO });
  const http = (peran: keyof typeof TOKEN) =>
    new KlienCairnHttp({
      url: "http://cairn.lokal",
      token: TOKEN[peran],
      fetch: ((u: URL, init: RequestInit) => app.request(u.toString(), init)) as Apa,
    });
  let gagalCairn = false;
  const sys = klienApproval((m, j, b, i) => {
    if (gagalCairn) throw new Error("jaringan");
    return http("system").kirimApi(m, j, b, i);
  });
  const status = StatusDaemon.memori();
  // Rencana palsu ditanam di teks permintaan (data berpagar di brief; perencana palsu membacanya).
  const id = status.buatPermintaan({
    repo: REPO,
    project: p.id,
    teks: `tambah login\nrencana-uji: ${JSON.stringify(rencana)}`,
  });
  let n = 0;
  const opsi = (o: Partial<OpsiLangkahPerencanaan> = {}): OpsiLangkahPerencanaan => {
    const masuk = join(akar, `masuk-${n}`);
    const c = join(akar, `clone-${n}`);
    clone.push(c);
    mkdirSync(masuk, { mode: 0o700 });
    return {
      permintaan: id,
      sesiId: SESI[n++] as string,
      status,
      git: k,
      mirror,
      masuk,
      cairn: sys,
      giliran: {
        peluncur: new PeluncurLokal(),
        lokalDisengaja: true,
        cwdNetral: netral,
        clone: c,
        dirLog: log,
        model: "opus",
        effort: "high",
        batasWaktuDetik: 20,
        biner: BINER_PALSU,
      },
      siapkanClone: async (bundle, basis) => {
        g(akar, "clone", "-q", bundle, c);
        g(c, "checkout", "-q", "--detach", basis);
      },
      ...o,
    };
  };
  return {
    l,
    p,
    id,
    status,
    opsi,
    netral,
    gagal: (x: boolean) => {
      gagalCairn = x;
    },
  };
}

describe("langkahPerencanaan (M5a2, H4): permintaan → perencana → rencana tersimpan → Cairn", () => {
  it("rencana sah → task induk/anak + kartu spec/kontrak; ID per epoch dicatat; permintaan diterapkan", async () => {
    const d = dunia();
    const h = await langkahPerencanaan(d.opsi());
    expect(h, JSON.stringify(h)).toMatchObject({ aksi: "diterapkan", permintaan: d.id });
    if (h.aksi !== "diterapkan") throw new Error("x");
    expect(d.status.permintaan(d.id)?.status).toBe("diterapkan");
    expect(d.status.idEpoch(d.id, 0)).toEqual({
      induk: h.hasil.induk,
      "anak:0": h.hasil.anak[0],
      spec: h.hasil.spec,
      kontrak: h.hasil.kontrak,
    });
    expect((d.l.tasks.get(h.hasil.anak[0]) as Apa).induk).toBe(h.hasil.induk);
    expect(d.status.sesiTask(d.id).map((s) => [s.jenis, s.slot, s.hasil])).toEqual([
      ["perencana", "plan", "SELESAI"],
    ]);
    // Sudah diterapkan: langkah berikutnya tak menjalankan apa pun.
    expect(await langkahPerencanaan(d.opsi())).toMatchObject({
      aksi: "gagal",
      kode: "PERMINTAAN_BUKAN_BARU",
    });
  });

  it("C2: Cairn putus di tengah → rencana TERSIMPAN dipakai lagi (tanpa sesi baru), ID dilanjutkan", async () => {
    const d = dunia();
    d.gagal(true);
    expect(await langkahPerencanaan(d.opsi())).toMatchObject({ aksi: "gagal" });
    expect(d.status.rencana(d.id, 0)).not.toBeNull();
    expect(d.status.permintaan(d.id)?.status).toBe("baru");
    d.gagal(false);
    const h = await langkahPerencanaan(d.opsi());
    expect(h).toMatchObject({ aksi: "diterapkan" });
    expect(d.status.sesiTask(d.id)).toHaveLength(1); // perencana tak dijalankan lagi
    expect(d.l.tasks.list({}).length).toBe(2); // induk + 1 anak, tanpa duplikat
  });

  it("C2: ID induk tercatat dipakai ulang tanpa memanggil Cairn untuk bagian itu", async () => {
    const d = dunia();
    d.gagal(true);
    await langkahPerencanaan(d.opsi());
    d.gagal(false);
    const asli = d.l.tasks.create(
      { peran: "system", pelaku: "uji" },
      { project: d.p.id, judul: "Fitur login", repo: REPO },
    );
    d.status.catatIdEpoch(d.id, 0, "induk", asli.id);
    const h = await langkahPerencanaan(d.opsi());
    if (h.aksi !== "diterapkan") throw new Error(JSON.stringify(h));
    expect(h.hasil.induk).toBe(asli.id);
  });

  it("H4: rencana tak sah → permintaan gagal (dilaporkan), TIDAK diulang", async () => {
    const d = dunia({ ...RENCANA, kriteria: [] });
    const h = await langkahPerencanaan(d.opsi());
    expect(h).toMatchObject({ aksi: "ditolak", permintaan: d.id });
    expect(d.status.permintaan(d.id)).toMatchObject({ status: "gagal", kode: (h as Apa).kode });
    expect(await langkahPerencanaan(d.opsi())).toMatchObject({ kode: "PERMINTAAN_BUKAN_BARU" });
    expect(d.l.tasks.list({}).length).toBe(0);
  });

  it("C1: task anak disisipkan pemegang token agent di sela → 409 anak_beda → KONTRAK_ANAK_BEDA permanen", async () => {
    const d = dunia();
    const asli = d.opsi();
    // Sisipkan anak tepat sesudah ID anak terakhir dicatat (sebelum kartu kontrak).
    const st = asli.status;
    asli.status = {
      ...st,
      permintaan: (x: string) => st.permintaan(x),
      mulaiSesi: (x) => st.mulaiSesi(x),
      selesaiSesi: (a, b) => st.selesaiSesi(a, b),
      tandaiPermintaan: (a, b, c, e) => st.tandaiPermintaan(a, b, c, e),
      sesiTask: (x) => st.sesiTask(x),
      simpanRencana: (a, b, c, e) => st.simpanRencana(a, b, c, e),
      rencana: (a, b) => st.rencana(a, b),
      idEpoch: (a, b) => st.idEpoch(a, b),
      catatIdEpoch: (a, b, bagian, idCairn) => {
        st.catatIdEpoch(a, b, bagian, idCairn);
        if (bagian === "anak:0") {
          const induk = st.idEpoch(a, b).induk as string;
          d.l.tasks.create(
            { peran: "agent", pelaku: "sesi-t3" },
            { project: d.p.id, judul: "sisipan", repo: REPO, induk },
          );
        }
      },
    };
    expect(await langkahPerencanaan(asli)).toEqual({
      aksi: "ditolak",
      permintaan: d.id,
      kode: "KONTRAK_ANAK_BEDA",
    });
    expect(d.status.permintaan(d.id)).toMatchObject({ status: "gagal", kode: "KONTRAK_ANAK_BEDA" });
  });

  it("induk epoch ini dibatalkan pemilik di sela penerapan → 409 task_dibatalkan → RENCANA_TASK_DIBATALKAN permanen", async () => {
    const d = dunia();
    const asli = d.opsi();
    const st = asli.status;
    asli.status = {
      ...st,
      permintaan: (x: string) => st.permintaan(x),
      mulaiSesi: (x) => st.mulaiSesi(x),
      selesaiSesi: (a, b) => st.selesaiSesi(a, b),
      tandaiPermintaan: (a, b, c, e) => st.tandaiPermintaan(a, b, c, e),
      sesiTask: (x) => st.sesiTask(x),
      simpanRencana: (a, b, c, e) => st.simpanRencana(a, b, c, e),
      rencana: (a, b) => st.rencana(a, b),
      idEpoch: (a, b) => st.idEpoch(a, b),
      catatIdEpoch: (a, b, bagian, idCairn) => {
        st.catatIdEpoch(a, b, bagian, idCairn);
        if (bagian === "induk")
          d.l.tasks.batalkan({ peran: "owner", pelaku: "pemilik" }, idCairn, { alasan: "salah" });
      },
    };
    expect(await langkahPerencanaan(asli)).toEqual({
      aksi: "ditolak",
      permintaan: d.id,
      kode: "RENCANA_TASK_DIBATALKAN",
    });
    expect(d.status.permintaan(d.id)).toMatchObject({
      status: "gagal",
      kode: "RENCANA_TASK_DIBATALKAN",
    });
    // Tak ada anak/kartu yang lahir untuk induk dibatalkan.
    expect(d.l.tasks.list({}).map((t: { status: string }) => t.status)).toEqual(["dibatalkan"]);
    expect(d.l.approvals.list({})).toEqual([]);
  });

  it("#86 W1: sesi gagal infrastruktur (keluar non-nol) SEMENTARA; pulih sebelum batas → diterapkan", async () => {
    expect(MAKS_SESI_PERENCANA_GAGAL).toBe(3);
    const d = dunia();
    writeFileSync(join(d.netral, "skenario"), "non-nol");
    expect(await langkahPerencanaan(d.opsi())).toEqual({
      aksi: "gagal",
      permintaan: d.id,
      kode: "KELUAR_NON_NOL",
    });
    expect(d.status.permintaan(d.id)?.status).toBe("baru");
    writeFileSync(join(d.netral, "skenario"), "rencana");
    expect(await langkahPerencanaan(d.opsi())).toMatchObject({ aksi: "diterapkan" });
  });

  it("#86 W1: status ≠ selesai berulang → permanen sesudah MAKS sesi gagal per epoch, kode jelas", async () => {
    const d = dunia();
    writeFileSync(join(d.netral, "skenario"), "non-nol");
    for (let i = 1; i < MAKS_SESI_PERENCANA_GAGAL; i++)
      expect(await langkahPerencanaan(d.opsi())).toMatchObject({ aksi: "gagal" });
    expect(await langkahPerencanaan(d.opsi())).toEqual({
      aksi: "ditolak",
      permintaan: d.id,
      kode: "PERENCANA_GAGAL_BERULANG:KELUAR_NON_NOL",
    });
    expect(d.status.permintaan(d.id)).toMatchObject({
      status: "gagal",
      kode: "PERENCANA_GAGAL_BERULANG:KELUAR_NON_NOL",
    });
    expect(d.status.sesiTask(d.id)).toHaveLength(MAKS_SESI_PERENCANA_GAGAL);
  });

  it("#86 W1: peluncur MELEMPAR → sementara (bukan permanen), dihitung ke batas yang sama", async () => {
    const d = dunia();
    const lempar = {
      jalankan: () => {
        throw Object.assign(new Error("unit"), { kode: "SLOT_AKTIF" });
      },
    };
    const o = () => {
      const x = d.opsi();
      return { ...x, giliran: { ...x.giliran, peluncur: lempar as never } };
    };
    const a = await langkahPerencanaan(o());
    expect(a.aksi).toBe("gagal");
    expect(d.status.permintaan(d.id)?.status).toBe("baru");
    await langkahPerencanaan(o());
    const c = await langkahPerencanaan(o());
    expect(c).toMatchObject({ aksi: "ditolak" });
    expect((c as Apa).kode).toMatch(/^PERENCANA_GAGAL_BERULANG:/);
  });

  it("#86 W1: sesi yang tak pernah ditandai selesai (daemon crash) ikut dihitung → permanen tanpa sesi baru", async () => {
    const d = dunia();
    for (const sesi of SESI.slice(5, 5 + MAKS_SESI_PERENCANA_GAGAL))
      d.status.mulaiSesi({ sesi, task: d.id, jenis: "perencana", slot: "plan", putaran: 0 });
    expect(await langkahPerencanaan(d.opsi())).toEqual({
      aksi: "ditolak",
      permintaan: d.id,
      kode: "PERENCANA_GAGAL_BERULANG:SESI_TAK_SELESAI",
    });
    expect(d.status.sesiTask(d.id)).toHaveLength(MAKS_SESI_PERENCANA_GAGAL);
  });

  it("catatan #86: spawn ditolak karena slot sibuk (SLOT_AKTIF/UNIT_TAK_TERBACA) TAK dihitung ke batas", async () => {
    const d = dunia();
    for (const alasan of ["SLOT_AKTIF", "UNIT_TAK_TERBACA"]) {
      const sibuk = { jalankan: async () => ({ jenis: "spawn_gagal", alasan }) };
      for (let i = 0; i < MAKS_SESI_PERENCANA_GAGAL; i++) {
        const x = d.opsi();
        expect(
          await langkahPerencanaan({ ...x, giliran: { ...x.giliran, peluncur: sibuk as never } }),
        ).toEqual({ aksi: "gagal", permintaan: d.id, kode: `SPAWN_GAGAL:${alasan}` });
      }
    }
    expect(d.status.permintaan(d.id)?.status).toBe("baru");
    // Slot kembali kosong → sesi berikutnya jalan normal.
    expect(await langkahPerencanaan(d.opsi())).toMatchObject({ aksi: "diterapkan" });
  });

  it("catatan #86: tolak() terikat epoch — epoch baru di sela → tak menandai permintaan gagal", async () => {
    const d = dunia({ ...RENCANA, kriteria: [] }); // rencana tak sah → tolak
    const x = d.opsi();
    const st = x.status;
    const status = Object.assign(Object.create(st), {
      mulaiSesi: (s: Parameters<typeof st.mulaiSesi>[0]) => {
        st.mulaiSesi(s);
        d.status.epochBaru(d.id); // pemilik memulai penerapan baru di sela
      },
    }) as typeof st;
    expect(await langkahPerencanaan({ ...x, status })).toEqual({
      aksi: "gagal",
      permintaan: d.id,
      kode: "STATUS_GAGAL",
    });
    expect(d.status.permintaan(d.id)).toMatchObject({ status: "baru", epoch: 1 });
  });

  it("#108 W1: perencana limit + success berteks tanpa rencana terstruktur → sementara BATAS_LAJU, tak dihitung batas", async () => {
    const d = dunia();
    writeFileSync(join(d.netral, "skenario"), "rencana-batas-laju-teks");
    for (let i = 0; i < MAKS_SESI_PERENCANA_GAGAL + 1; i++)
      expect(await langkahPerencanaan(d.opsi())).toEqual({
        aksi: "gagal",
        permintaan: d.id,
        kode: "BATAS_LAJU",
      });
    expect(d.status.permintaan(d.id)?.status).toBe("baru");
  });

  it("#86 S1: Cairn 4xx selain 401/403/408/429 → permanen CAIRN_<status>; 429/5xx → sementara", async () => {
    for (const [status, aksi, kode] of [
      [422, "ditolak", "CAIRN_422"],
      [400, "ditolak", "CAIRN_400"],
      [409, "ditolak", "CAIRN_409"],
      [429, "gagal", "X"],
      [403, "gagal", "X"],
      [503, "gagal", "X"],
    ] as const) {
      const d = dunia();
      const x = d.opsi();
      const cairnGagal = new Proxy(x.cairn, {
        get(t, k, r) {
          const v = Reflect.get(t, k, r);
          return typeof v === "function" ? () => Promise.reject(new GalatCairn(status, "X")) : v;
        },
      });
      expect(await langkahPerencanaan({ ...x, cairn: cairnGagal })).toEqual({
        aksi,
        permintaan: d.id,
        kode,
      });
      expect(d.status.permintaan(d.id)?.status).toBe(aksi === "ditolak" ? "gagal" : "baru");
    }
  });

  it("#86 S3: ID tercatat rusak → ID_TERCATAT_RUSAK permanen (bukan galat jaringan yang diulang)", async () => {
    const d = dunia();
    const x = d.opsi();
    const st = x.status;
    const status = Object.assign(Object.create(st), {
      idEpoch: () => ({ induk: "X-1" }),
    }) as typeof st;
    expect(await langkahPerencanaan({ ...x, status })).toEqual({
      aksi: "ditolak",
      permintaan: d.id,
      kode: "ID_TERCATAT_RUSAK",
    });
  });

  it("argumen tak sah → gagal tanpa sesi", async () => {
    const d = dunia();
    expect(await langkahPerencanaan(d.opsi({ permintaan: "T-1" }))).toMatchObject({
      kode: "ARGUMEN_TIDAK_VALID",
    });
    expect(await langkahPerencanaan(d.opsi({ sesiId: "x" }))).toMatchObject({
      kode: "ARGUMEN_TIDAK_VALID",
    });
    expect(d.status.sesiTask(d.id)).toEqual([]);
  });
});
