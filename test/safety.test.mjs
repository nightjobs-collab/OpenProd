import test from "node:test";
import assert from "node:assert/strict";
import { fingerprintOf, safetyCode } from "../src/core/safety.ts";

const sdp = (fp) => `v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\na=fingerprint:sha-256 ${fp}\r\n`;
const A = "AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99";
const B = "11:22:33:44:55:66:77:88:99:00:AA:BB:CC:DD:EE:FF:11:22:33:44:55:66:77:88:99:00:AA:BB:CC:DD:EE:FF";

test("fingerprintOf reads the fingerprint from an SDP line", () => {
  assert.equal(fingerprintOf(sdp(A.toLowerCase())), `SHA-256 ${A}`);
  assert.equal(fingerprintOf("v=0\r\ns=-\r\n"), "");
});

test("both sides get the same short safety code from the two fingerprints", async () => {
  const one = await safetyCode(A, B);
  const two = await safetyCode(B, A);
  assert.match(one, /^\d{3} \d{3} \d{3}$/);
  assert.equal(one, two);
  assert.equal(await safetyCode(A, A), await safetyCode(A, A));
  assert.notEqual(one, await safetyCode(A, A));
  assert.notEqual(one, await safetyCode(A, B.replace("11", "12")));
  assert.equal(await safetyCode("", B), "");
  assert.equal(await safetyCode(A, ""), "");
});
