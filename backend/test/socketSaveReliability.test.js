import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import jwt from "jsonwebtoken";
import initSockets from "../sockets/index.js";
import filesRouter from "../routes/files.js";
import Room from "../models/Room.js";
import File from "../models/File.js";

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret-for-unit-tests";

const ROOM_CODE = "SAVE12";
const ROOM_DB_ID = "6600000000000000000000aa";
const FILE_ID = "880000000000000000000001";
const USER_ID = "770000000000000000000001";

test("socket code-change cannot independently persist or broadcast stale writes", async () => {
  const originalFileUpdateOne = File.updateOne;
  let dbWrites = 0;
  const emitted = [];
  const handlers = new Map();

  File.updateOne = async () => {
    dbWrites += 1;
    return { matchedCount: 1, modifiedCount: 1 };
  };

  const mockSocket = {
    id: "socket-save-1",
    on(event, handler) {
      handlers.set(event, handler);
    },
    join() {},
    to() {
      return {
        emit(event, payload) {
          emitted.push({ event, payload });
        },
      };
    },
  };

  let onConnection;
  initSockets({
    on(event, handler) {
      if (event === "connection") onConnection = handler;
    },
    to() {
      return { emit() {} };
    },
  });
  onConnection(mockSocket);

  try {
    await handlers.get("code-change")({
      roomId: ROOM_CODE,
      fileId: FILE_ID,
      content: "A",
    });
    assert.equal(dbWrites, 0);
    assert.equal(emitted.length, 0);
  } finally {
    File.updateOne = originalFileUpdateOne;
  }
});

test("HTTP POST /api/files/update persists content, broadcasts to room, and requires an update field", async () => {
  const originalRoomFindById = Room.findById;
  const originalFileFindById = File.findById;

  const doc = {
    _id: { toString: () => FILE_ID },
    roomId: ROOM_DB_ID,
    name: "main.js",
    content: "",
    language: "javascript",
    updatedAt: 0,
    async save() {
      return this;
    },
  };

  const broadcasted = [];
  const mockIo = {
    to(room) {
      return {
        emit(event, payload) {
          broadcasted.push({ room, event, payload });
        },
      };
    },
  };

  Room.findById = () => ({
    select() {
      return {
        async lean() {
          return {
            _id: ROOM_DB_ID,
            roomId: ROOM_CODE,
            createdBy: USER_ID,
            members: [{ user: USER_ID, role: "editor" }],
          };
        },
      };
    },
  });

  File.findById = async () => doc;

  const app = express();
  app.use(express.json());
  app.set("io", mockIo);
  app.use("/api/files", filesRouter);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/files/update`;
  const token = jwt.sign({ id: USER_ID, name: "Editor" }, process.env.JWT_SECRET);

  try {
    // Rejects update with no fields.
    const emptyRes = await fetch(baseUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ fileId: FILE_ID }),
    });
    assert.equal(emptyRes.status, 400);

    // Persists and broadcasts content with originating clientId.
    const res = await fetch(baseUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        "X-Ignis-Client-Id": "tab-a-client-id",
      },
      body: JSON.stringify({ fileId: FILE_ID, content: "AB" }),
    });
    assert.equal(res.status, 200);
    assert.equal(doc.content, "AB");
    assert.equal(broadcasted.length, 1);
    assert.equal(broadcasted[0].room, ROOM_CODE);
    assert.equal(broadcasted[0].event, "code-change");
    assert.equal(broadcasted[0].payload.content, "AB");
    assert.equal(broadcasted[0].payload.userId, USER_ID);
    assert.equal(broadcasted[0].payload.clientId, "tab-a-client-id");
  } finally {
    Room.findById = originalRoomFindById;
    File.findById = originalFileFindById;
    await new Promise((resolve) => server.close(resolve));
  }
});
