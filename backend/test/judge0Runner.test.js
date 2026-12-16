import test from "node:test";
import assert from "node:assert/strict";
import {
  createJudge0Runner,
  JUDGE0_LANGUAGE_IDS,
  mapJudge0Result,
} from "../services/judge0Runner.js";

const b64 = (s) => Buffer.from(s, "utf8").toString("base64");

test("JUDGE0_LANGUAGE_IDS defines all 8 supported languages", () => {
  for (const lang of ["javascript", "typescript", "python", "java", "c", "cpp", "go", "shell"]) {
    assert.equal(typeof JUDGE0_LANGUAGE_IDS[lang], "function");
    assert.ok(JUDGE0_LANGUAGE_IDS[lang]() > 0);
  }
});

test("judge0Runner encodes source and stdin in base64 and sets RapidAPI headers", async () => {
  let capturedUrl = "";
  let capturedOptions = null;

  const runner = createJudge0Runner({
    apiUrl: "https://judge0-ce.p.rapidapi.com",
    apiKey: "test-key",
    fetchFn: async (url, options) => {
      capturedUrl = url;
      capturedOptions = options;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: { id: 3, description: "Accepted" },
          stdout: b64("12"),
          stderr: null,
          compile_output: null,
        }),
      };
    },
  });

  const res = await runner.run({
    language: "java",
    code: 'public class Main { public static void main(String[] a) {} }',
    stdin: "7 5",
  });

  assert.equal(res.status, "ok");
  assert.equal(res.stdout, "12");
  assert.equal(res.exitCode, 0);
  assert.equal(capturedUrl, "https://judge0-ce.p.rapidapi.com/submissions?base64_encoded=true&wait=true");
  assert.equal(capturedOptions.headers["X-RapidAPI-Key"], "test-key");
  assert.equal(capturedOptions.headers["X-RapidAPI-Host"], "judge0-ce.p.rapidapi.com");

  const body = JSON.parse(capturedOptions.body);
  assert.equal(body.language_id, 62);
  assert.equal(Buffer.from(body.stdin, "base64").toString("utf8"), "7 5");
});

test("mapJudge0Result maps compile error, timeout, runtime error, and output limit", () => {
  assert.equal(
    mapJudge0Result({ status: { id: 6 }, compile_output: b64("error: ; expected") }, 5).status,
    "compile_error"
  );
  assert.equal(
    mapJudge0Result({ status: { id: 5 } }, 5).status,
    "timeout"
  );
  assert.equal(
    mapJudge0Result({ status: { id: 11 }, stderr: b64("NullPointerException") }, 5).status,
    "runtime_error"
  );
  assert.equal(
    mapJudge0Result({ status: { id: 3 }, stdout: b64("X".repeat(100)) }, 5, 16).status,
    "output_limit"
  );
});

test("judge0Runner handles missing URL and 429 rate limit without host fallback", async () => {
  const missingRunner = createJudge0Runner({ apiUrl: "" });
  const missingRes = await missingRunner.run({ language: "python", code: "print(1)" });
  assert.equal(missingRes.status, "toolchain_missing");

  const limitedRunner = createJudge0Runner({
    apiUrl: "https://judge0-ce.p.rapidapi.com",
    fetchFn: async () => ({ ok: false, status: 429, text: async () => "Too many requests" }),
  });
  const limitedRes = await limitedRunner.run({ language: "python", code: "print(1)" });
  assert.equal(limitedRes.status, "busy");
});
