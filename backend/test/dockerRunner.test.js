import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
  buildDockerArgs,
  createDockerRunner,
  extractJavaClassName,
  SUPPORTED_LANGUAGES,
} from "../services/dockerRunner.js";

function createMockChild({ stdout = [], stderr = [], exitCode = 0, emitError = null, delayMs = 0, hang = false } = {}) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  const stdinChunks = [];
  let stdinEnded = false;
  child.stdin = {
    on() {},
    write(chunk) {
      stdinChunks.push(String(chunk));
    },
    end() {
      stdinEnded = true;
    },
  };
  child.kill = () => {
    if (hang) {
      queueMicrotask(() => child.emit("close", null));
    }
  };
  child._getStdin = () => ({ text: stdinChunks.join(""), ended: stdinEnded });

  if (emitError) {
    queueMicrotask(() => child.emit("error", emitError));
  } else if (!hang) {
    setTimeout(() => {
      for (const chunk of stdout) child.stdout.emit("data", Buffer.from(chunk, "utf8"));
      for (const chunk of stderr) child.stderr.emit("data", Buffer.from(chunk, "utf8"));
      child.emit("close", exitCode);
    }, delayMs);
  }
  return child;
}

test("buildDockerArgs applies strict sandbox isolation for all 8 languages", () => {
  for (const language of Object.keys(SUPPORTED_LANGUAGES)) {
    const args = buildDockerArgs({
      containerName: "ignis-job-test",
      workDir: "/tmp/ignis-job-1",
      language,
      code: language === "java" ? "public class Main {}" : "x",
    });

    assert.ok(args.includes("--rm"));
    assert.ok(args.includes("--network=none"));
    assert.ok(args.includes("--read-only"));
    assert.ok(args.includes("--cap-drop=ALL"));
    assert.ok(args.includes("--security-opt=no-new-privileges"));
    assert.ok(args.includes("--user=65534:65534"));
    assert.ok(args.some((a) => a.startsWith("--memory=")));
    assert.ok(args.some((a) => a.startsWith("--cpus=")));
    assert.ok(args.some((a) => a.startsWith("--pids-limit=")));
    assert.ok(args.some((a) => a.includes("target=/work,readonly")));
    assert.ok(!args.join(" ").includes("docker.sock"));
    assert.ok(!args.join(" ").includes("MONGODB_URI"));
    assert.ok(!args.join(" ").includes("JWT_SECRET"));
  }
});

test("extractJavaClassName finds public class or defaults to Main", () => {
  assert.equal(extractJavaClassName("public class Main {}"), "Main");
  assert.equal(extractJavaClassName("public class SumTwo {}"), "SumTwo");
  assert.equal(extractJavaClassName("class Helper {}"), "Main");
});

test("dockerRunner passes stdin and closes it for Java Scanner sum example", async () => {
  let mockChild = null;
  const runner = createDockerRunner({
    spawnFn: (_cmd, args) => {
      const child = createMockChild({ stdout: ["12"], exitCode: 0 });
      if (args[0] === "run") mockChild = child;
      return child;
    },
  });

  const result = await runner.run({
    language: "java",
    code: 'import java.util.*; public class Main { public static void main(String[] a){ Scanner s=new Scanner(System.in); System.out.print(s.nextInt()+s.nextInt()); } }',
    stdin: "7 5",
  });

  assert.equal(result.status, "ok");
  assert.equal(result.stdout, "12");
  assert.equal(result.exitCode, 0);
  assert.deepEqual(mockChild._getStdin(), { text: "7 5", ended: true });
});

test("dockerRunner returns toolchain_missing when Docker is unavailable", async () => {
  const err = new Error("spawn docker ENOENT");
  err.code = "ENOENT";
  const runner = createDockerRunner({
    spawnFn: () => createMockChild({ emitError: err }),
  });

  const result = await runner.run({
    language: "python",
    code: "print('hi')",
    stdin: "",
  });

  assert.equal(result.status, "toolchain_missing");
  assert.equal(result.exitCode, 1);
});

test("dockerRunner distinguishes compile error, timeout cleanup, output limit, and recovers for next run", async () => {
  const killedContainers = [];
  let mode = "compile_error";

  const runner = createDockerRunner({
    timeoutMs: 80,
    maxOutputBytes: 64,
    spawnFn: (_cmd, args) => {
      if (args[0] === "rm" && args[1] === "-f") {
        killedContainers.push(args[2]);
        return createMockChild({ exitCode: 0 });
      }
      if (mode === "compile_error") {
        return createMockChild({ stderr: ["Main.java:1: error: ';' expected\n"], exitCode: 1 });
      }
      if (mode === "timeout") {
        return createMockChild({ hang: true });
      }
      if (mode === "output_limit") {
        return createMockChild({ stdout: ["X".repeat(120)], exitCode: 0 });
      }
      return createMockChild({ stdout: ["ok"], exitCode: 0 });
    },
  });

  const compileRes = await runner.run({ language: "java", code: "public class Main {" });
  assert.equal(compileRes.status, "compile_error");

  mode = "timeout";
  const timeoutRes = await runner.run({ language: "python", code: "while True: pass" });
  assert.equal(timeoutRes.status, "timeout");
  assert.ok(killedContainers.length >= 1);

  mode = "output_limit";
  const limitRes = await runner.run({ language: "javascript", code: "console.log('x'.repeat(120))" });
  assert.equal(limitRes.status, "output_limit");
  assert.equal(limitRes.stdout.length, 64);

  mode = "ok";
  const recoveryRes = await runner.run({ language: "javascript", code: "console.log('ok')" });
  assert.equal(recoveryRes.status, "ok");
  assert.equal(recoveryRes.stdout, "ok");
});
