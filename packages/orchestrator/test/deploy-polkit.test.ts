import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

/** Aturan polkit R1 (`deploy/polkit/10-seneschal.rules`) dievaluasi di VM dengan objek polkit palsu. */
const BERKAS = join(import.meta.dirname, "../../../deploy/polkit/10-seneschal.rules");
const SUMBER = readFileSync(BERKAS, "utf8");

type Aturan = (action: unknown, subject: unknown) => unknown;
const HASIL = { YES: "yes", NO: "no", AUTH_ADMIN: "auth_admin", NOT_HANDLED: null };

function muatAturan(): Aturan[] {
  const aturan: Aturan[] = [];
  runInNewContext(SUMBER, { polkit: { Result: HASIL, addRule: (f: Aturan) => aturan.push(f) } });
  return aturan;
}

function putuskan(user: string, id: string, detail: Record<string, unknown>): unknown {
  const action = { id, lookup: (k: string) => detail[k] };
  const subject = { user, local: false, active: false, isInGroup: () => false };
  const hasil = muatAturan().map((f) => f(action, subject));
  return hasil[0];
}

const MANAGE = "org.freedesktop.systemd1.manage-units";
const UNIT = "seneschal-sesi-p1@0b5c1d2e-3f40-4a51-8b62-7c83d94ea5f6.service";

describe("polkit R1", () => {
  it("satu aturan, ES5 (duktape): tanpa arrow/let/const/template", () => {
    expect(muatAturan()).toHaveLength(1);
    const kode = SUMBER.replace(/^\s*\/\/.*$/gm, "");
    expect(kode).not.toMatch(/=>|\blet\b|\bconst\b|`/);
  });

  it.each(["p1", "p2", "rev", "plan"])("seneschal boleh start/stop slot %s", (slot) => {
    const unit = `seneschal-sesi-${slot}@abc-123.service`;
    expect(putuskan("seneschal", MANAGE, { unit, verb: "start" })).toBe("yes");
    expect(putuskan("seneschal", MANAGE, { unit, verb: "stop" })).toBe("yes");
  });

  it.each([
    "restart",
    "try-restart",
    "reload",
    "reload-or-restart",
    "kill",
    "set-property",
    "reset-failed",
    "clean",
    "freeze",
    "thaw",
    "enable",
    "START",
    "start ",
    "",
    undefined,
  ])("verb %s ditolak", (verb) => {
    expect(putuskan("seneschal", MANAGE, { unit: UNIT, verb })).toBe("no");
  });

  it.each([
    "seneschal.service",
    "seneschal-sesi-p3@abc.service",
    "seneschal-sesi-p1.service",
    "seneschal-sesi-p1@.service",
    "seneschal-sesi-p1@abc.service.d",
    "seneschal-sesi-p1@abc.socket",
    "seneschal-sesi-p1@abc.timer",
    "seneschal-sesi-p1@../x.service",
    "seneschal-sesi-p1@a..b.service",
    "seneschal-sesi-p1@a/b.service",
    "seneschal-sesi-p1@a_b.service",
    "seneschal-sesi-p1@a\\x2fb.service",
    "seneschal-sesi-p1@abc.service\n",
    "seneschal-sesi-p1@abc.service\nfoo.service",
    "x\nseneschal-sesi-p1@abc.service",
    "seneschal-sesi-p1@abc.service\0",
    "seneschal-sesi-p1@abc\0.service",
    " seneschal-sesi-p1@abc.service",
    "Seneschal-sesi-p1@abc.service",
    "ssh.service",
    "",
    undefined,
  ])("unit %j ditolak", (unit) => {
    expect(putuskan("seneschal", MANAGE, { unit, verb: "start" })).toBe("no");
  });

  it("unit bukan string (objek/array) ditolak", () => {
    const palsu = { toString: () => UNIT };
    expect(putuskan("seneschal", MANAGE, { unit: palsu, verb: "start" })).toBe("no");
    expect(putuskan("seneschal", MANAGE, { unit: [UNIT], verb: "start" })).toBe("no");
  });

  it.each([
    "org.freedesktop.systemd1.manage-unit-files",
    "org.freedesktop.systemd1.reload-daemon",
    "org.freedesktop.systemd1.set-environment",
    "org.freedesktop.login1.reboot",
    "org.freedesktop.policykit.exec",
  ])("aksi lain dari seneschal ditolak: %s", (id) => {
    expect(putuskan("seneschal", id, { unit: UNIT, verb: "start" })).toBe("no");
  });

  it.each(["root", "agent", "seneschal-agent-p1", "seneschal-egress", "seneschalx", "Seneschal"])(
    "user lain tidak ditangani aturan ini: %s",
    (user) => {
      expect(putuskan(user, MANAGE, { unit: UNIT, verb: "start" })).toBeNull();
    },
  );
});
