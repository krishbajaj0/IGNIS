import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const DEFAULT_TIMEOUT_MS = Number(process.env.RUNNER_TIMEOUT_MS) || 10_000;
const DEFAULT_MEMORY_MB = Number(process.env.RUNNER_MEMORY_MB) || 256;
const DEFAULT_CPUS = process.env.RUNNER_CPUS || "1";
const DEFAULT_PIDS_LIMIT = Number(process.env.RUNNER_PIDS_LIMIT) || 64;
const DEFAULT_MAX_OUTPUT_BYTES = Number(process.env.RUNNER_MAX_OUTPUT_BYTES) || 65_536;
const DEFAULT_MAX_CONCURRENT = Number(process.env.RUNNER_MAX_CONCURRENT) || 4;

export const SUPPORTED_LANGUAGES = Object.freeze({
  javascript: {
    image: () => process.env.RUNNER_IMAGE_NODE || "node:20-alpine",
    sourceFile: () => "main.js",
    buildCommand: () => ["node", "/work/main.js"],
  },
  typescript: {
    image: () => process.env.RUNNER_IMAGE_TS || "node:22-alpine",
    sourceFile: () => "main.ts",
    buildCommand: () => ["node", "--experimental-strip-types", "/work/main.ts"],
  },
  python: {
    image: () => process.env.RUNNER_IMAGE_PYTHON || "python:3.12-alpine",
    sourceFile: () => "main.py",
    buildCommand: () => ["python3", "-u", "/work/main.py"],
  },
  java: {
    image: () => process.env.RUNNER_IMAGE_JAVA || "eclipse-temurin:21-jdk-alpine",
    sourceFile: (code) => `${extractJavaClassName(code)}.java`,
    buildCommand: (code) => {
      const cls = extractJavaClassName(code);
      return [
        "sh",
        "-c",
        `javac -d /tmp /work/${cls}.java && exec java -cp /tmp ${cls}`,
      ];
    },
    hasCompileStep: true,
  },
  c: {
    image: () => process.env.RUNNER_IMAGE_GCC || "gcc:14",
    sourceFile: () => "main.c",
    buildCommand: () => [
      "sh",
      "-c",
      "gcc -O2 -pipe /work/main.c -o /tmp/a.out && exec /tmp/a.out",
    ],
    hasCompileStep: true,
  },
  cpp: {
    image: () => process.env.RUNNER_IMAGE_GCC || "gcc:14",
    sourceFile: () => "main.cpp",
    buildCommand: () => [
      "sh",
      "-c",
      "g++ -std=c++17 -O2 -pipe /work/main.cpp -o /tmp/a.out && exec /tmp/a.out",
    ],
    hasCompileStep: true,
  },
  go: {
    image: () => process.env.RUNNER_IMAGE_GO || "golang:1.23-alpine",
    sourceFile: () => "main.go",
    buildCommand: () => [
      "sh",
      "-c",
      "GOCACHE=/tmp/gocache go build -o /tmp/a.out /work/main.go && exec /tmp/a.out",
    ],
    hasCompileStep: true,
  },
  shell: {
    image: () => process.env.RUNNER_IMAGE_SHELL || "alpine:3.20",
    sourceFile: () => "main.sh",
    buildCommand: () => ["sh", "/work/main.sh"],
  },
});

export function extractJavaClassName(code) {
  const match = String(code || "").match(/public\s+class\s+([A-Za-z_]\w*)/);
  return match?.[1] || "Main";
}

export function buildDockerArgs({ containerName, workDir, language, code, limits = {} }) {
  const spec = SUPPORTED_LANGUAGES[language];
  if (!spec) throw new Error(`Unsupported language: ${language}`);

  const memoryMb = limits.memoryMb ?? DEFAULT_MEMORY_MB;
  const cpus = String(limits.cpus ?? DEFAULT_CPUS);
  const pidsLimit = limits.pidsLimit ?? DEFAULT_PIDS_LIMIT;
  const image = spec.image();
  const cmd = spec.buildCommand(code);

  return [
    "run",
    "--rm",
    "-i",
    "--name",
    containerName,
    "--network=none",
    "--read-only",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--user=65534:65534",
    `--memory=${memoryMb}m`,
    `--memory-swap=${memoryMb}m`,
    `--cpus=${cpus}`,
    `--pids-limit=${pidsLimit}`,
    "--tmpfs",
    "/tmp:rw,exec,nosuid,size=64m",
    "--env",
    "HOME=/tmp",
    "--mount",
    `type=bind,source=${workDir},target=/work,readonly`,
    image,
    ...cmd,
  ];
}

function isDockerUnavailableError(errorText) {
  const lower = String(errorText || "").toLowerCase();
  return (
    lower.includes("enoent") ||
    lower.includes("cannot connect to the docker daemon") ||
    lower.includes("is the docker daemon running") ||
    lower.includes("dockerdesktop") ||
    lower.includes("unable to find image") ||
    lower.includes("pull access denied") ||
    lower.includes("not found")
  );
}

let activeJobs = 0;

export function createDockerRunner(options = {}) {
  const spawnFn = options.spawnFn || spawn;
  const maxConcurrent = options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;

  const forceKillContainer = (containerName) => {
    try {
      const killer = spawnFn("docker", ["rm", "-f", containerName], {
        stdio: "ignore",
        shell: false,
      });
      killer?.on?.("error", () => {});
    } catch {
      // Ignore cleanup errors.
    }
  };

  async function checkAvailability() {
    return new Promise((resolve) => {
      let settled = false;
      const done = (result) => {
        if (!settled) {
          settled = true;
          resolve(result);
        }
      };

      let child;
      try {
        child = spawnFn("docker", ["info", "--format", "{{.ServerVersion}}"], {
          shell: false,
          stdio: ["ignore", "pipe", "pipe"],
        });
      } catch (err) {
        done({
          available: false,
          reason: err?.message || "Docker Desktop is not installed or not running.",
        });
        return;
      }

      let stderr = "";
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          // ignore
        }
        done({ available: false, reason: "Docker daemon check timed out." });
      }, 3000);

      child.stderr?.on("data", (chunk) => {
        stderr += String(chunk);
      });
      child.on("error", () => {
        clearTimeout(timer);
        done({
          available: false,
          reason: "Docker Desktop is not installed. Install and start Docker Desktop to run code safely.",
        });
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0) {
          done({ available: true });
        } else {
          done({
            available: false,
            reason: stderr.trim() || "Docker daemon is not running.",
          });
        }
      });
    });
  }

  async function run({ code, language, stdin = "" }) {
    const spec = SUPPORTED_LANGUAGES[language];
    if (!spec) {
      return {
        status: "compile_error",
        stdout: "",
        stderr: `Unsupported language: "${language}".`,
        exitCode: 1,
        durationMs: 0,
      };
    }

    if (activeJobs >= maxConcurrent) {
      return {
        status: "busy",
        stdout: "",
        stderr: "Execution queue is full. Please try again shortly.",
        exitCode: 1,
        durationMs: 0,
      };
    }

    activeJobs += 1;
    const jobId = crypto.randomUUID();
    const containerName = `ignis-job-${jobId}`;
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "ignis-job-"));
    const startedAt = Date.now();

    try {
      const sourceFile = spec.sourceFile(code);
      await fs.writeFile(path.join(workDir, sourceFile), code, "utf8");

      const args = buildDockerArgs({
        containerName,
        workDir,
        language,
        code,
      });

      const result = await new Promise((resolve) => {
        let child;
        let stdoutBuf = Buffer.alloc(0);
        let stderrBuf = Buffer.alloc(0);
        let totalBytes = 0;
        let timedOut = false;
        let outputExceeded = false;
        let spawnErrorText = "";
        let settled = false;

        const finish = (payload) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(payload);
        };

        try {
          child = spawnFn("docker", args, {
            shell: false,
            stdio: ["pipe", "pipe", "pipe"],
          });
        } catch (error) {
          finish({
            status: "toolchain_missing",
            stdout: "",
            stderr: error?.message || "Docker is not available on this host.",
            exitCode: 1,
          });
          return;
        }

        const timer = setTimeout(() => {
          timedOut = true;
          forceKillContainer(containerName);
          try {
            child.kill("SIGKILL");
          } catch {
            // ignore
          }
        }, timeoutMs);

        const appendChunk = (target, chunk) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), "utf8");
          if (totalBytes + buf.length > maxOutputBytes) {
            const allowed = Math.max(0, maxOutputBytes - totalBytes);
            totalBytes = maxOutputBytes;
            outputExceeded = true;
            forceKillContainer(containerName);
            try {
              child.kill("SIGKILL");
            } catch {
              // ignore
            }
            return allowed > 0 ? Buffer.concat([target, buf.subarray(0, allowed)]) : target;
          }
          totalBytes += buf.length;
          return Buffer.concat([target, buf]);
        };

        child.stdout?.on("data", (chunk) => {
          if (!outputExceeded) {
            stdoutBuf = appendChunk(stdoutBuf, chunk);
          }
        });

        child.stderr?.on("data", (chunk) => {
          if (!outputExceeded) {
            stderrBuf = appendChunk(stderrBuf, chunk);
          }
        });

        // Write pre-supplied stdin and close so Scanner / input() / scanf terminate cleanly.
        if (child.stdin) {
          child.stdin.on("error", () => {});
          if (stdin) {
            child.stdin.write(String(stdin), "utf8");
          }
          child.stdin.end();
        }

        child.on("error", (error) => {
          spawnErrorText = error?.message || "Failed to start Docker runner.";
          finish({
            status: "toolchain_missing",
            stdout: stdoutBuf.toString("utf8"),
            stderr: isDockerUnavailableError(spawnErrorText)
              ? "Docker Desktop is not installed or not running. Host execution is disabled."
              : spawnErrorText,
            exitCode: 1,
          });
        });

        child.on("close", (exitCode) => {
          const stdout = stdoutBuf.toString("utf8");
          const stderr = stderrBuf.toString("utf8");

          if (timedOut) {
            finish({
              status: "timeout",
              stdout,
              stderr: stderr || `Process timed out after ${Math.round(timeoutMs / 1000)} seconds.`,
              exitCode: -1,
            });
            return;
          }

          if (outputExceeded) {
            finish({
              status: "output_limit",
              stdout,
              stderr: stderr || `Output exceeded the ${maxOutputBytes}-byte limit.`,
              exitCode: -1,
            });
            return;
          }

          if (exitCode === 0) {
            finish({
              status: "ok",
              stdout,
              stderr,
              exitCode: 0,
            });
            return;
          }

          if (isDockerUnavailableError(stderr) && !stdout) {
            finish({
              status: "toolchain_missing",
              stdout,
              stderr: stderr || "Docker toolchain image is unavailable.",
              exitCode: exitCode ?? 1,
            });
            return;
          }

          const looksLikeCompileError =
            spec.hasCompileStep &&
            !stdout &&
            /error:|cannot find symbol|syntax error|undefined:|expected|undeclared/i.test(stderr);

          finish({
            status: looksLikeCompileError ? "compile_error" : "runtime_error",
            stdout,
            stderr,
            exitCode: exitCode ?? 1,
          });
        });
      });

      return {
        ...result,
        durationMs: Date.now() - startedAt,
      };
    } finally {
      activeJobs = Math.max(0, activeJobs - 1);
      forceKillContainer(containerName);
      await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  return {
    checkAvailability,
    run,
    languages: Object.keys(SUPPORTED_LANGUAGES),
  };
}

export const defaultDockerRunner = createDockerRunner();
