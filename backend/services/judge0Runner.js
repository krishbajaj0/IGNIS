const DEFAULT_TIMEOUT_MS = Number(process.env.RUNNER_TIMEOUT_MS) || 10_000;
const DEFAULT_MAX_OUTPUT_BYTES = Number(process.env.RUNNER_MAX_OUTPUT_BYTES) || 65_536;

// Universal Judge0 CE language IDs (override via JUDGE0_LANG_<LANG> env vars if desired).
export const JUDGE0_LANGUAGE_IDS = Object.freeze({
  shell: () => Number(process.env.JUDGE0_LANG_SHELL) || 46,
  c: () => Number(process.env.JUDGE0_LANG_C) || 50,
  cpp: () => Number(process.env.JUDGE0_LANG_CPP) || 54,
  go: () => Number(process.env.JUDGE0_LANG_GO) || 60,
  java: () => Number(process.env.JUDGE0_LANG_JAVA) || 62,
  javascript: () => Number(process.env.JUDGE0_LANG_JAVASCRIPT) || 63,
  python: () => Number(process.env.JUDGE0_LANG_PYTHON) || 71,
  typescript: () => Number(process.env.JUDGE0_LANG_TYPESCRIPT) || 74,
});

function toBase64(text) {
  return Buffer.from(String(text ?? ""), "utf8").toString("base64");
}

function normalizeJavaForJudge0(code) {
  const source = String(code ?? "");
  const match = source.match(/\bpublic\s+class\s+([A-Za-z_]\w*)/);
  if (!match || match[1] === "Main") return source;
  const className = match[1];
  const withoutPublic = source.replace(/\bpublic\s+(class\s+[A-Za-z_]\w*)/, "$1");
  return `${withoutPublic}\npublic class Main { public static void main(String[] args) throws Exception { ${className}.main(args); } }\n`;
}

function fromBase64(b64) {
  if (!b64 || typeof b64 !== "string") return "";
  return Buffer.from(b64, "base64").toString("utf8");
}

function truncateUtf8(text, maxBytes) {
  const buf = Buffer.from(String(text ?? ""), "utf8");
  if (buf.length <= maxBytes) return { text: buf.toString("utf8"), truncated: false };
  return { text: buf.subarray(0, maxBytes).toString("utf8"), truncated: true };
}

function buildHeaders(apiUrl, apiKey, apiHost) {
  const headers = {
    "Content-Type": "application/json",
  };
  if (apiKey) {
    headers["X-RapidAPI-Key"] = apiKey;
    if (apiHost) {
      headers["X-RapidAPI-Host"] = apiHost;
    } else {
      try {
        const host = new URL(apiUrl).host;
        if (host.includes("rapidapi.com")) {
          headers["X-RapidAPI-Host"] = host;
        }
      } catch {
        // Ignore invalid URL here; request will report error.
      }
    }
  }
  return headers;
}

export function mapJudge0Result(data, durationMs, maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES) {
  const statusId = Number(data?.status?.id ?? 0);
  const rawStdout = fromBase64(data?.stdout);
  const rawStderr = fromBase64(data?.stderr);
  const rawCompile = fromBase64(data?.compile_output);
  const rawMessage = fromBase64(data?.message);

  const combinedStderr = [rawCompile, rawStderr, rawMessage].filter(Boolean).join("");
  const outTrunc = truncateUtf8(rawStdout, maxOutputBytes);
  const errTrunc = truncateUtf8(combinedStderr, maxOutputBytes);

  if (outTrunc.truncated || errTrunc.truncated) {
    return {
      status: "output_limit",
      stdout: outTrunc.text,
      stderr: errTrunc.text || `Output exceeded the ${maxOutputBytes}-byte limit.`,
      exitCode: -1,
      durationMs,
    };
  }

  // Judge0 status IDs: 3=Accepted, 5=Time Limit Exceeded, 6=Compilation Error.
  if (statusId === 3) {
    return {
      status: "ok",
      stdout: rawStdout,
      stderr: rawStderr,
      exitCode: 0,
      durationMs,
    };
  }

  if (statusId === 5) {
    return {
      status: "timeout",
      stdout: rawStdout,
      stderr: combinedStderr || "Process timed out.",
      exitCode: -1,
      durationMs,
    };
  }

  if (statusId === 6) {
    return {
      status: "compile_error",
      stdout: rawStdout,
      stderr: combinedStderr || "Compilation failed.",
      exitCode: 1,
      durationMs,
    };
  }

  return {
    status: "runtime_error",
    stdout: rawStdout,
    stderr: combinedStderr || data?.status?.description || "Execution failed.",
    exitCode: 1,
    durationMs,
  };
}

export function createJudge0Runner(options = {}) {
  const fetchFn = options.fetchFn || globalThis.fetch;
  const getConfig = () => ({
    apiUrl: String(options.apiUrl ?? process.env.JUDGE0_API_URL ?? "").trim().replace(/\/+$/, ""),
    apiKey: String(options.apiKey ?? process.env.JUDGE0_API_KEY ?? "").trim(),
    apiHost: String(options.apiHost ?? process.env.JUDGE0_API_HOST ?? "").trim(),
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxOutputBytes: options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES,
  });

  async function checkAvailability() {
    const { apiUrl } = getConfig();
    if (!apiUrl) {
      return {
        available: false,
        reason: "JUDGE0_API_URL is not configured.",
      };
    }
    return { available: true };
  }

  async function run({ code, language, stdin = "" }) {
    const langIdFn = JUDGE0_LANGUAGE_IDS[language];
    if (!langIdFn) {
      return {
        status: "compile_error",
        stdout: "",
        stderr: `Unsupported language: "${language}".`,
        exitCode: 1,
        durationMs: 0,
      };
    }

    const { apiUrl, apiKey, apiHost, timeoutMs, maxOutputBytes } = getConfig();
    if (!apiUrl) {
      return {
        status: "toolchain_missing",
        stdout: "",
        stderr: "JUDGE0_API_URL is not configured on the backend.",
        exitCode: 1,
        durationMs: 0,
      };
    }

    const startedAt = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs + 5000);

    try {
      const url = `${apiUrl}/submissions?base64_encoded=true&wait=true`;
      const preparedCode = language === "java" ? normalizeJavaForJudge0(code) : code;
      const response = await fetchFn(url, {
        method: "POST",
        headers: buildHeaders(apiUrl, apiKey, apiHost),
        body: JSON.stringify({
          language_id: langIdFn(),
          source_code: toBase64(preparedCode),
          stdin: toBase64(stdin),
          cpu_time_limit: Math.max(1, Math.min(15, Math.ceil(timeoutMs / 1000))),
          wall_time_limit: Math.max(2, Math.min(20, Math.ceil(timeoutMs / 1000) + 5)),
        }),
        signal: controller.signal,
      });

      const durationMs = Date.now() - startedAt;
      if (response.status === 429) {
        return {
          status: "busy",
          stdout: "",
          stderr: "Execution rate limit reached. Please try again in a few seconds.",
          exitCode: 1,
          durationMs,
        };
      }
      if (!response.ok) {
        const text = await response.text().catch(() => "");
        return {
          status: "toolchain_missing",
          stdout: "",
          stderr: `Remote judge error (HTTP ${response.status})${text ? `: ${text.slice(0, 300)}` : ""}`,
          exitCode: 1,
          durationMs,
        };
      }

      const data = await response.json();
      return mapJudge0Result(data, durationMs, maxOutputBytes);
    } catch (error) {
      const durationMs = Date.now() - startedAt;
      if (error?.name === "AbortError") {
        return {
          status: "timeout",
          stdout: "",
          stderr: `Remote execution timed out after ${Math.round(timeoutMs / 1000)} seconds.`,
          exitCode: -1,
          durationMs,
        };
      }
      return {
        status: "toolchain_missing",
        stdout: "",
        stderr: error?.message || "Unable to reach the configured Judge0 runner.",
        exitCode: 1,
        durationMs,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    checkAvailability,
    run,
    languages: Object.keys(JUDGE0_LANGUAGE_IDS),
  };
}

export const defaultJudge0Runner = createJudge0Runner();
