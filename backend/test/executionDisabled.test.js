import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import jwt from "jsonwebtoken";
import { createTerminalRouter } from "../routes/terminal.js";
import initSockets from "../sockets/index.js";
import Room from "../models/Room.js";

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret-for-unit-tests";

const ROOM_ID = "6600000000000000000000aa";
const OWNER_ID = "770000000000000000000001";
const VIEWER_ID = "770000000000000000000002";

function signUser(id) {
  return jwt.sign({ id, name: "Tester", email: `${id}@example.com` }, process.env.JWT_SECRET);
}

function createTestServer(runner) {
  const app = express();
  app.use(express.json());
  app.use("/api/terminal", createTerminalRouter({ runner }));
  const server = http.createServer(app);
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        server,
        url: `http://127.0.0.1:${addr.port}/api/terminal/execute`,
      });
    });
  });
}

test("POST /api/terminal/execute rejects unauthenticated requests with 401", async () => {
  let runnerCalls = 0;
  const { server, url } = await createTestServer({
    run: async () => {
      runnerCalls += 1;
      return { status: "ok", stdout: "", stderr: "", exitCode: 0, durationMs: 1 };
    },
    checkAvailability: async () => ({ available: true }),
  });

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: "console.log(1)", language: "javascript" }),
    });
    assert.equal(res.status, 401);
    assert.equal(runnerCalls, 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("POST /api/terminal/execute blocks viewer role in room with 403", async () => {
  const originalFindById = Room.findById;
  Room.findById = () => ({
    select() {
      return {
        async lean() {
          return {
            _id: ROOM_ID,
            createdBy: OWNER_ID,
            members: [
              { user: OWNER_ID, role: "owner" },
              { user: VIEWER_ID, role: "viewer" },
            ],
          };
        },
      };
    },
  });

  let runnerCalls = 0;
  const { server, url } = await createTestServer({
    run: async () => {
      runnerCalls += 1;
      return { status: "ok", stdout: "", stderr: "", exitCode: 0, durationMs: 1 };
    },
    checkAvailability: async () => ({ available: true }),
  });

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${signUser(VIEWER_ID)}`,
      },
      body: JSON.stringify({ code: "console.log(1)", language: "javascript", roomId: ROOM_ID }),
    });
    assert.equal(res.status, 403);
    assert.equal(runnerCalls, 0);
  } finally {
    Room.findById = originalFindById;
    await new Promise((resolve) => server.close(resolve));
  }
});

test("POST /api/terminal/execute returns 503 RUNNER_UNAVAILABLE when Docker is missing", async () => {
  const { server, url } = await createTestServer({
    run: async () => ({
      status: "toolchain_missing",
      stdout: "",
      stderr: "Docker Desktop is not installed or not running.",
      exitCode: 1,
      durationMs: 2,
    }),
    checkAvailability: async () => ({ available: false, reason: "Docker missing" }),
  });

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${signUser(OWNER_ID)}`,
      },
      body: JSON.stringify({ code: "console.log(1)", language: "javascript" }),
    });
    const body = await res.json();
    assert.equal(res.status, 503);
    assert.equal(body.code, "RUNNER_UNAVAILABLE");
    assert.equal(body.status, "toolchain_missing");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("socket terminal-run stays disabled so HTTP is the single execution path", async () => {
  const handlers = new Map();
  const emittedEvents = [];

  const mockSocket = {
    id: "socket-1",
    on(event, fn) {
      handlers.set(event, fn);
    },
    join() {},
    to() {
      return {
        emit(event, payload) {
          emittedEvents.push({ event, payload });
        },
      };
    },
  };

  let connectionHandler;
  initSockets({
    on(event, fn) {
      if (event === "connection") connectionHandler = fn;
    },
    to() {
      return {
        emit(event, payload) {
          emittedEvents.push({ event, payload });
        },
      };
    },
  });

  connectionHandler(mockSocket);
  const terminalRunHandler = handlers.get("terminal-run");
  let ackPayload = null;
  await terminalRunHandler(
    { roomId: "ROOM1", code: "console.log(1)", language: "javascript" },
    (payload) => {
      ackPayload = payload;
    }
  );

  assert.deepEqual(ackPayload, { ok: false, reason: "execution-disabled" });
  assert.equal(emittedEvents.some((e) => e.event === "terminal-start"), false);
});
