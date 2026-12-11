// Host tests of the portable firmware code against the TypeScript reference implementations.
//   cd server && npx tsx ../firmware/test/host/run.mts
// Needs gcc. Builds host_cli from protocol.c, stock.c and p256.c, then compares outputs.
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  AckResult,
  encodeAck,
  encodeSaleRequest,
  encodeAccept,
  encodeConfirm,
  encodeOrder,
  encodeOrderNotice,
  encodePaymentNotice,
  normalizeLowS,
} from "../../../server/src/protocol/index.ts";
import { deliver, initialState, pendingOrders, sell } from "../../../tools/simulate/src/stock.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const comp = path.resolve(here, "../../components");
const bin = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "stebritra-host-")), "host_cli");
execFileSync("gcc", [
  "-std=c11", "-Wall", "-Wextra", "-Werror", "-O1",
  `-I${comp}/protocol/include`, `-I${comp}/stock/include`, `-I${comp}/secure-element/include`,
  path.join(here, "host_cli.c"), `${comp}/protocol/protocol.c`, `${comp}/stock/stock.c`, `${comp}/secure-element/p256.c`,
  "-o", bin,
]);

const cmds: string[] = [];
const expected: string[] = [];
const check = (cmd: string, want: string) => {
  cmds.push(cmd);
  expected.push(want);
};

// Uplink encodings
check("order 160 7 1 1:1", encodeOrder({ deviceId: 160, counter: 7, supplierId: 1, items: [{ itemId: 1, quantity: 1 }] }).toString("hex"));
check(
  "order 0xa0 4294967295 2 2:1 3:1",
  encodeOrder({ deviceId: 0xa0, counter: 0xffffffff, supplierId: 2, items: [{ itemId: 2, quantity: 1 }, { itemId: 3, quantity: 1 }] }).toString("hex"),
);
check("confirm 160 9 7 8 12 13", encodeConfirm({ deviceId: 160, counter: 9, orderRefs: [7, 8, 12, 13] }).toString("hex"));
check("accept 176 3 1 18 19", encodeAccept({ deviceId: 176, counter: 3, supplierId: 1, orderRefs: [18, 19] }).toString("hex"));

// Downlinks
const notice = encodeOrderNotice(12, 8137958n, [{ itemId: 2, quantity: 1 }, { itemId: 3, quantity: 1 }]);
check(`down ${notice.toString("hex")}`, "129 12 8137958 0 2:1 3:1 0.8137");
check(`down ${encodePaymentNotice(12, 7887000n).toString("hex")}`, "130 12 7887000 0 0.7887");
check(`down ${encodeAck(12, AckResult.Released).toString("hex")}`, "131 12 0 2 0.0000");
check(`down ${encodeAck(5, AckResult.Expired).toString("hex")}`, "131 5 0 3 0.0000");
check(`down ${encodeSaleRequest(0x1a2b3c4d).toString("hex")}`, "132 1A2B3C4D");
check(`down ${encodeSaleRequest(0xffffffff).toString("hex")}`, "132 FFFFFFFF");
check("down 01841a2b3c", "invalid");
check("down 0283000000050", "invalid");
check(`down ${notice.subarray(0, notice.length - 1).toString("hex")}`, "invalid");

// P-256: DER to r||s and low-S, both s halves
let high = 0;
for (let i = 0; i < 64; i++) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const msg = crypto.randomBytes(20 + i);
  const der = crypto.sign("sha256", msg, { key: privateKey, dsaEncoding: "der" });
  // Raw form of this exact DER signature:
  const p1363 = derToP1363(der);
  if (!p1363.equals(normalizeLowS(p1363))) high++;
  const low = normalizeLowS(p1363);
  if (!crypto.verify("sha256", msg, { key: publicKey, dsaEncoding: "ieee-p1363" }, low)) throw new Error("low-S signature does not verify");
  check(`der ${der.toString("hex")}`, `${low.toString("hex")} 1`);
  if (i < 4) {
    const spki = publicKey.export({ format: "der", type: "spki" });
    check(`pub ${spki.toString("hex")}`, spki.subarray(spki.length - 65).toString("hex"));
    check(`pub ${spki.subarray(spki.length - 65).toString("hex")}`, spki.subarray(spki.length - 65).toString("hex"));
  }
}
check("der 3006020101020101", "0000000000000000000000000000000000000000000000000000000000000001" + "0000000000000000000000000000000000000000000000000000000000000001 1");
check("der 3007020101020101", "invalid");

function derToP1363(der: Buffer): Buffer {
  let p = 2;
  const ints: Buffer[] = [];
  for (let k = 0; k < 2; k++) {
    const len = der[p + 1]!;
    let v = der.subarray(p + 2, p + 2 + len);
    while (v.length > 32 && v[0] === 0) v = v.subarray(1);
    ints.push(Buffer.concat([Buffer.alloc(32 - v.length), v]));
    p += 2 + len;
  }
  return Buffer.concat(ints);
}

// Stock: the demo sequence must match tools/simulate
const st = initialState();
const trace: string[] = [];
let counter = 0;
for (let i = 0; i < 20; i++) {
  if (!sell(st)) {
    trace.push("refused");
    break;
  }
  for (const o of pendingOrders(st)) {
    const ref = ++counter;
    st.open.push({ orderRef: ref, ...o });
    trace.push(`sale ${st.sales} order ${ref} supplier ${o.supplierId} ${o.items.map((x) => `${x.itemId}:${x.quantity}`).join(" ")}`);
  }
}
deliver(st, st.open.map((o) => o.orderRef));
trace.push(`stock ${[1, 2, 3, 4, 5].map((k) => st.stock[k]).join(" ")} open ${st.open.length}`);
cmds.push("stock-demo 20");
expected.push(trace.join("\n"));

const out = execFileSync(bin, { input: cmds.join("\n") + "\n" }).toString().trimEnd().split("\n");
let i = 0;
let failed = 0;
for (let c = 0; c < cmds.length; c++) {
  const wantLines = expected[c]!.split("\n");
  const got = out.slice(i, i + wantLines.length).join("\n");
  i += wantLines.length;
  if (got !== expected[c]) {
    failed++;
    console.error(`FAIL ${cmds[c]!.slice(0, 60)}\n  want ${expected[c]}\n  got  ${got}`);
  }
}
console.log(`host tests: ${cmds.length - failed}/${cmds.length} passed (${high} of 64 signatures were high-S)`);
console.log(trace.join("\n"));
process.exit(failed ? 1 : 0);
