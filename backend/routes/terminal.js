import express from "express";
import auth from "../middleware/auth.js";
import Room from "../models/Room.js";
import { defaultDockerRunner, SUPPORTED_LANGUAGES } from "../services/dockerRunner.js";
import { defaultJudge0Runner } from "../services/judge0Runner.js";

function selectDefaultRunner() {
  const mode = String(process.env.RUNNER_MODE || "").trim().toLowerCase();
  if (mode === "judge0" || (!mode && process.env.JUDGE0_API_URL)) {
    return defaultJudge0Runner;
  }
  return defaultDockerRunner;
}

const MAX_CODE_BYTES = 200_000;
const MAX_STDIN_BYTES = 64_000;

function getMemberUserId(member) {
  if (member?.user?._id) return member.user._id.toString();
  if (member?.user) return member.user.toString();
  return member?.toString?.() || "";
}

async function getRoomRole(roomIdOrCode, userId) {
  const isObjectId = typeof roomIdOrCode === "string" && /^[a-fA-F0-9]{24}$/.test(roomIdOrCode);
  const room = isObjectId
    ? await Room.findById(roomIdOrCode).select("createdBy members").lean()
    : await Room.findOne({ roomId: String(roomIdOrCode) }).select("createdBy members").lean();
  if (!room) return null;
  const member = (room.members || []).find((item) => getMemberUserId(item) === userId);
  if (!member) return null;
  if (member?.role) return member.role;
  return room.createdBy?.toString?.() === userId ? "owner" : "editor";
}

export function createTerminalRouter(options = {}) {
  const localRouter = express.Router();
  localRouter.use(auth);
  const getRunner = () => options.runner || selectDefaultRunner();

  localRouter.get("/status", async (_req, res) => {
    try {
      const availability = await getRunner().checkAvailability();
      return res.json({
        available: Boolean(availability?.available),
        reason: availability?.reason || null,
        languages: Object.keys(SUPPORTED_LANGUAGES),
      });
    } catch {
      return res.json({
        available: false,
        reason: "Unable to check execution runner availability.",
        languages: Object.keys(SUPPORTED_LANGUAGES),
      });
    }
  });

  localRouter.post("/execute", async (req, res) => {
    try {
      const { code, language, stdin, roomId } = req.body || {};

      if (typeof code !== "string" || !code.trim()) {
        return res.status(400).json({ error: "Code is required." });
      }
      if (Buffer.byteLength(code, "utf8") > MAX_CODE_BYTES) {
        return res.status(400).json({ error: "Code exceeds the maximum allowed size (200 KB)." });
      }
      if (typeof language !== "string" || !SUPPORTED_LANGUAGES[language]) {
        return res.status(400).json({ error: "Unsupported language." });
      }
      const normalizedStdin = stdin === undefined || stdin === null ? "" : String(stdin);
      if (Buffer.byteLength(normalizedStdin, "utf8") > MAX_STDIN_BYTES) {
        return res.status(400).json({ error: "Program input (stdin) exceeds the maximum allowed size (64 KB)." });
      }

      if (roomId) {
        const role = await getRoomRole(roomId, req.user.id);
        if (!role) {
          return res.status(403).json({ error: "Forbidden" });
        }
        if (role === "viewer") {
          return res.status(403).json({ error: "Viewer role cannot execute code." });
        }
      }

      const result = await getRunner().run({
        code,
        language,
        stdin: normalizedStdin,
      });

      const payload = {
        status: result.status,
        stdout: typeof result.stdout === "string" ? result.stdout : "",
        stderr: typeof result.stderr === "string" ? result.stderr : "",
        // Keep legacy fields populated for callers that read output/error.
        output: typeof result.stdout === "string" ? result.stdout : "",
        error: typeof result.stderr === "string" ? result.stderr : "",
        exitCode: Number(result.exitCode ?? 1),
        durationMs: Number(result.durationMs ?? 0),
      };

      if (result.status === "toolchain_missing") {
        return res.status(503).json({
          ...payload,
          code: "RUNNER_UNAVAILABLE",
        });
      }
      if (result.status === "busy") {
        return res.status(429).json(payload);
      }

      return res.status(200).json(payload);
    } catch {
      return res.status(500).json({
        status: "runtime_error",
        stdout: "",
        stderr: "Internal server error",
        output: "",
        error: "Internal server error",
        exitCode: 1,
        durationMs: 0,
      });
    }
  });

  return localRouter;
}

const router = createTerminalRouter();
export default router;
