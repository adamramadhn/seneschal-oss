import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  bentukPeer,
  jalurCgroup,
  PemeriksaPeerHelper,
  PemeriksaTolakSemua,
  ServerPwa,
  uraiPermintaan,
} from "../src/index.js";
import { dirSementara } from "./deploy-helpers.js";

/**
 * Helper pemeriksa peer J1 (`deploy/lib/seneschal-peer.c`) dikompilasi SUNGGUHAN dengan flag produksi m3
 * (`bangun_peer` di deploy/m5b/fungsi.sh) lalu dijalankan pada socket nyata. Dilewati bila gcc tak ada.
 */
const DEPLOY = join(import.meta.dirname, "../../../deploy");
const SUMBER = join(DEPLOY, "lib/seneschal-peer.c");
const FUNGSI = join(DEPLOY, "m5b/fungsi.sh");
const ADA_GCC = spawnSync("/bin/sh", ["-c", "command -v gcc"]).status === 0;
const tmp = dirSementara();
afterAll(() => tmp.bersihkan());

/** `bangun_peer` (flag produksi + -Werror di tes, review #121) atau, dengan `cgroupUji`, varian tes yang membaca berkas pengganti. */
function bangun(nama: string, cgroupUji?: string): string {
  const keluar = join(tmp.akar, nama);
  const r =
    cgroupUji === undefined
      ? spawnSync(
          "/bin/sh",
          [
            "-c",
            '. "$1"; PEER_CFLAGS="$PEER_CFLAGS -Werror"; bangun_peer "$2" "$3"',
            "sh",
            FUNGSI,
            SUMBER,
            keluar,
          ],
          {
            encoding: "utf8",
          },
        )
      : spawnSync(
          "/bin/sh",
          [
            "-c",
            '. "$1"; gcc $PEER_CFLAGS -Werror "-DSENESCHAL_PEER_UJI_CGROUP=\\"$4\\"" -o "$3" "$2"',
            "sh",
            FUNGSI,
            SUMBER,
            keluar,
            cgroupUji,
          ],
          { encoding: "utf8" },
        );
  expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
  return keluar;
}

/** Jalankan helper dengan `fd3` di stdio[3] ("pipe" = socketpair libuv; peer = proses tes ini). */
function jalan(
  helper: string,
  fd3: "pipe" | number | "ignore",
  arg: string[] = [],
): Promise<{ kode: number | null; keluar: string }> {
  return new Promise((ok) => {
    const anak = spawn(helper, arg, { stdio: ["ignore", "pipe", "inherit", fd3], env: {} });
    let keluar = "";
    anak.stdout?.on("data", (b: Buffer) => {
      keluar += b.toString("utf8");
    });
    anak.on("close", (kode) => ok({ kode, keluar }));
  });
}

const cgroupDiri = () => readFileSync("/proc/self/cgroup", "utf8");

describe.skipIf(!ADA_GCC)("seneschal-peer (C, flag produksi m3)", () => {
  const helper = ADA_GCC ? bangun("seneschal-peer") : "";

  it("socketpair: satu baris JSON {uid,pid,cgroup} = proses peer; lolos bentukPeer + jalurCgroup", async () => {
    const { kode, keluar } = await jalan(helper, "pipe");
    expect(kode).toBe(0);
    expect(keluar.endsWith("\n")).toBe(true);
    expect(keluar.split("\n")).toHaveLength(2);
    const o = JSON.parse(keluar);
    expect(Object.keys(o)).toEqual(["uid", "pid", "cgroup"]);
    const info = bentukPeer(o);
    expect(info).toEqual({ uid: process.getuid?.(), pid: process.pid, cgroup: cgroupDiri() });
    // Host cgroup v2: jalur persis proses tes (pembanding unit PWA/kotak di daemon).
    const jalur = jalurCgroup(info?.cgroup ?? "");
    expect(jalur).toBe(cgroupDiri().trim().slice(3));
  });

  it("gagal-tertutup: fd 3 bukan socket, tanpa fd 3, socket bukan AF_UNIX, ada argumen → keluar 1 tanpa keluaran", async () => {
    const nul = openSync("/dev/null", "r");
    try {
      expect(await jalan(helper, nul)).toEqual({ kode: 1, keluar: "" });
    } finally {
      closeSync(nul);
    }
    expect(await jalan(helper, "ignore")).toEqual({ kode: 1, keluar: "" });
    expect(await jalan(helper, "pipe", ["x"])).toEqual({ kode: 1, keluar: "" });
    // Socket sungguhan tetapi AF_INET (tanpa jaringan: tak di-bind/connect) → ditolak (SO_DOMAIN).
    const r = spawnSync(
      "python3",
      [
        "-I",
        "-c",
        "import os, socket, sys\ns = socket.socket(socket.AF_INET, socket.SOCK_STREAM)\nos.dup2(s.fileno(), 3)\nos.execv(sys.argv[1], [sys.argv[1]])",
        helper,
      ],
      { encoding: "utf8" },
    );
    expect([r.status, r.stdout]).toEqual([1, ""]);
  });
});

describe.skipIf(!ADA_GCC)(
  "seneschal-peer: escape JSON dan batas isi cgroup (varian tes, berkas pengganti)",
  () => {
    const berkas = join(tmp.akar, "cgroup-uji");
    const helper = ADA_GCC ? bangun("seneschal-peer-uji", berkas) : "";
    const dengan = async (isi: Buffer | null, symlink = false) => {
      rmSync(berkas, { force: true });
      if (symlink) {
        writeFileSync(`${berkas}.asli`, "0::/x\n");
        symlinkSync(`${berkas}.asli`, berkas);
      } else if (isi !== null) writeFileSync(berkas, isi);
      return jalan(helper, "pipe");
    };

    it("kutip, backslash, newline, tab, CR, kontrol, DEL, byte ≥ 0x80 → JSON sah, isi terpulihkan per byte", async () => {
      const isi = Buffer.concat([
        Buffer.from('0::/a"b\\c\nd\te\rf\bg\fh'),
        Buffer.from([0x01, 0x1f, 0x7f, 0xc3, 0xa9, 0x00]),
        Buffer.from("\n"),
      ]);
      const { kode, keluar } = await dengan(isi);
      expect(kode).toBe(0);
      // Keluaran selalu ASCII satu baris.
      expect(/^[\x20-\x7e]*\n$/.test(keluar)).toBe(true);
      const o = JSON.parse(keluar);
      expect(o.cgroup).toBe(isi.toString("latin1"));
      expect(keluar).toContain(
        '\\"b\\\\c\\nd\\te\\rf\\bg\\fh\\u0001\\u001f\\u007f\\u00c3\\u00a9\\u0000\\n"}',
      );
      // Isi berkontrol bukan cgroup v2 murni → jalurCgroup menolak (daemon: PEER_DITOLAK).
      expect(jalurCgroup(o.cgroup)).toBeNull();
    });

    it("batas 4096 byte: tepat 4096 diterima; 4097, kosong, symlink (O_NOFOLLOW), tak ada → keluar 1 tanpa keluaran", async () => {
      let r = await dengan(Buffer.from(`0::/${"a".repeat(4096 - 5)}\n`));
      expect(r.kode).toBe(0);
      expect(JSON.parse(r.keluar).cgroup).toHaveLength(4096);
      expect(bentukPeer(JSON.parse(r.keluar))).not.toBeNull();
      for (const [nama, isi, sym] of [
        ["4097", Buffer.alloc(4097, 0x61), false],
        ["kosong", Buffer.alloc(0), false],
        ["symlink", null, true],
        ["tak ada", null, false],
      ] as const) {
        r = await dengan(isi, sym);
        expect(r, nama).toEqual({ kode: 1, keluar: "" });
      }
    });
  },
);

describe.skipIf(!ADA_GCC)(
  "E2E: PemeriksaPeerHelper + helper hasil kompilasi + unix socket dari proses lain",
  () => {
    const helper = ADA_GCC ? bangun("seneschal-peer-e2e") : "";
    const servers: Server[] = [];
    afterAll(() => {
      for (const s of servers) s.close();
    });

    /** Server unix socket + proses node lain yang tersambung dan menunggu stdin ditutup. */
    async function peerLain(): Promise<{
      s: Socket;
      anak: ChildProcess;
      info: { pid: number; cgroup: string };
    }> {
      const path = join(tmp.akar, `e2e-${servers.length}.sock`);
      // allowHalfOpen: EOF peer tak menghancurkan socket server (fd tetap ada untuk diperiksa).
      const srv = createServer({ allowHalfOpen: true });
      servers.push(srv);
      await new Promise<void>((ok) => srv.listen(path, ok));
      const diterima = new Promise<Socket>((ok) => srv.once("connection", ok));
      const anak = spawn(
        process.execPath,
        [
          "-e",
          `const c=require("node:net").connect(process.argv[1],()=>{process.stdout.write(JSON.stringify({pid:process.pid,cgroup:require("node:fs").readFileSync("/proc/self/cgroup","utf8")})+"\\n")});` +
            `process.stdin.on("end",()=>{c.destroy();process.exit(0)});process.stdin.resume();`,
          path,
        ],
        { stdio: ["pipe", "pipe", "inherit"] },
      );
      const baris = await new Promise<string>((ok) => {
        let b = "";
        anak.stdout?.on("data", (x: Buffer) => {
          b += x.toString("utf8");
          if (b.includes("\n")) ok(b);
        });
      });
      return { s: await diterima, anak, info: JSON.parse(baris) };
    }

    it("koneksi dari proses lain → InfoPeer = uid/pid/cgroup proses itu (bukan server)", async () => {
      const { s, anak, info } = await peerLain();
      try {
        expect(info.pid).not.toBe(process.pid);
        const hasil = await new PemeriksaPeerHelper({ helper }).periksa(s);
        expect(hasil).toEqual({ uid: process.getuid?.(), pid: info.pid, cgroup: info.cgroup });
        expect(jalurCgroup(hasil?.cgroup ?? "")).toBe(info.cgroup.trim().slice(3));
      } finally {
        anak.stdin?.end();
        s.destroy();
      }
    });

    it("peer sudah keluar (pidfd mati) → null (gagal-tertutup, menutup race pid-reuse)", async () => {
      const { s, anak } = await peerLain();
      try {
        const keluar = new Promise<void>((ok) => anak.once("exit", () => ok()));
        anak.stdin?.end();
        await keluar;
        expect(typeof (s as unknown as { _handle?: { fd?: number } })._handle?.fd).toBe("number");
        expect(await new PemeriksaPeerHelper({ helper }).periksa(s)).toBeNull();
      } finally {
        s.destroy();
      }
    });
  },
);

/** Jalankan blok python dari fungsi.sh (`UJI_PEER_PY`/`PWA_PROBE`) persis seperti m3/m6, asinkron. */
function blokPy(nama: string, arg: string): Promise<{ kode: number | null; keluar: string }> {
  return new Promise((ok) => {
    const anak = spawn(
      "/bin/sh",
      ["-c", `. "$1"; python3 -I -c "$${nama}" "$2"`, "sh", FUNGSI, arg],
      {
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let keluar = "";
    anak.stdout.on("data", (b: Buffer) => {
      keluar += b.toString("utf8");
    });
    anak.stderr.on("data", (b: Buffer) => {
      keluar += b.toString("utf8");
    });
    anak.on("close", (kode) => ok({ kode, keluar }));
  });
}

describe.skipIf(!ADA_GCC)("UJI_PEER_PY (uji socketpair m3/m6) pada helper hasil kompilasi", () => {
  const helper = ADA_GCC ? bangun("seneschal-peer-uji-py") : "";
  it("helper sah → kode 0 + ringkasan; helper yang tak menolak fd 3 bukan socket / keluaran salah → kode 1", async () => {
    let r = await blokPy("UJI_PEER_PY", helper);
    expect(r.kode, r.keluar).toBe(0);
    expect(r.keluar).toMatch(/^ok uid \d+ pid \d+ cgroup 0::\//);
    r = await blokPy("UJI_PEER_PY", "/bin/true");
    expect(r).toEqual({ kode: 1, keluar: "socketpair: kode 0 keluaran 0 byte\n" });
    // Helper palsu: pid salah (induk, bukan peer) → keluaran beda dari harapan → kode 1.
    const palsu = join(tmp.akar, "peer-palsu");
    writeFileSync(
      palsu,
      `#!/bin/sh\nexec python3 -I -c 'import json, os; print(json.dumps({"uid": os.getuid(), "pid": 1, "cgroup": open("/proc/self/cgroup").read()}))'\n`,
      { mode: 0o755 },
    );
    r = await blokPy("UJI_PEER_PY", palsu);
    expect(r.kode).toBe(1);
    expect(r.keluar).toContain("keluaran beda dari harapan");
  });
});

describe("PWA_PROBE (uji ujung-ke-ujung m6) terhadap server PWA", () => {
  it("probe sah menurut kontrak; ok:true → 0, PEER_DITOLAK (ServerPwa sungguhan) → 2, galat lain/tanpa server → 1", async () => {
    // Server tiruan: memvalidasi baris probe dengan uraiPermintaan lalu menjawab sesuai mode.
    let mode: "ok" | "lain" | "id-lain" = "ok";
    const terima: string[] = [];
    const srv = createServer((c) => {
      c.once("data", (b: Buffer) => {
        const baris = b.toString("utf8").split("\n")[0] ?? "";
        terima.push(baris);
        const u = uraiPermintaan(baris);
        const id = u.ok ? u.minta.id : null;
        const jawab =
          mode === "ok" && u.ok && u.minta.op === "status"
            ? { v: 1, id, ok: true, hasil: {} }
            : mode === "id-lain"
              ? { v: 1, id: "lain", ok: true, hasil: {} }
              : { v: 1, id, ok: false, galat: "GAGAL_INTERNAL" };
        c.end(`${JSON.stringify(jawab)}\n`);
      });
    });
    const sock = join(tmp.akar, "pwa-tiruan.sock");
    await new Promise<void>((ok) => srv.listen(sock, ok));
    try {
      let r = await blokPy("PWA_PROBE", sock);
      expect(r).toEqual({ kode: 0, keluar: "status ok\n" });
      expect(uraiPermintaan(terima[0] ?? "")).toEqual({
        ok: true,
        minta: { v: 1, id: "m6-peer", op: "status" },
      });
      mode = "lain";
      r = await blokPy("PWA_PROBE", sock);
      expect(r).toEqual({ kode: 1, keluar: "galat GAGAL_INTERNAL\n" });
      mode = "id-lain";
      expect((await blokPy("PWA_PROBE", sock)).kode).toBe(1);
    } finally {
      await new Promise<void>((ok) => srv.close(() => ok()));
    }
    expect((await blokPy("PWA_PROBE", sock)).kode).toBe(1);
    // ServerPwa sungguhan dengan pemeriksa default-deny = keadaan produksi TANPA helper → PEER_DITOLAK (2).
    const dir = join(tmp.akar, "pwa");
    mkdirSync(dir, { mode: 0o750 });
    const pwa = new ServerPwa({
      socketPath: join(dir, "pwa.sock"),
      uidPwa: (process.getuid?.() ?? 0) + 1,
      peer: new PemeriksaTolakSemua(),
      penyedia: {} as never,
    });
    await pwa.mulai();
    try {
      expect(await blokPy("PWA_PROBE", join(dir, "pwa.sock"))).toEqual({
        kode: 2,
        keluar: "galat PEER_DITOLAK\n",
      });
    } finally {
      await pwa.henti();
    }
  });
});
