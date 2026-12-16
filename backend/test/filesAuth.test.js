import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import jwt from "jsonwebtoken";
import filesRouter from "../routes/files.js";
import Room from "../models/Room.js";
import File from "../models/File.js";

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret-for-unit-tests";

const ROOM_A_ID = "66000000000000000000000a";
const ROOM_B_ID = "66000000000000000000000b";
const NONEXISTENT_ROOM_ID = "6600000000000000000000ff";

const OWNER_ID = "770000000000000000000001";
const EDITOR_ID = "770000000000000000000002";
const VIEWER_ID = "770000000000000000000003";

const SYNTHETIC_ROOMS = new Map([
  [
    ROOM_A_ID,
    {
      _id: ROOM_A_ID,
      createdBy: OWNER_ID,
      members: [
        { user: OWNER_ID, role: "owner" },
        { user: EDITOR_ID, role: "editor" },
        { user: VIEWER_ID, role: "viewer" },
      ],
    },
  ],
  [
    ROOM_B_ID,
    {
      _id: ROOM_B_ID,
      createdBy: OWNER_ID,
      members: [{ user: OWNER_ID, role: "owner" }],
    },
  ],
]);

function signUser(id) {
  return jwt.sign({ id, name: "Test", email: `${id}@example.com` }, process.env.JWT_SECRET);
}

async function withMockedServer({ files = [] }, fn) {
  const originalRoomFindById = Room.findById;
  const originalFileFind = File.find;
  const fileQueries = [];

  Room.findById = (id) => ({
    select() {
      return {
        async lean() {
          return SYNTHETIC_ROOMS.get(String(id)) || null;
        },
      };
    },
  });

  File.find = (query) => {
    fileQueries.push(query);
    return {
      async lean() {
        return files
          .filter((f) => f.roomId === query.roomId)
          .map((f) => ({ ...f }));
      },
    };
  };

  const app = express();
  app.use(express.json());
  app.use("/api/files", filesRouter);
  const server = http.createServer(app);

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}/api/files`;

  try {
    await fn({ baseUrl, fileQueries });
  } finally {
    Room.findById = originalRoomFindById;
    File.find = originalFileFind;
    await new Promise((resolve) => server.close(resolve));
  }
}

test("GET /api/files rejects unauthenticated requests with 401 and never queries File", async () => {
  await withMockedServer({}, async ({ baseUrl, fileQueries }) => {
    const res = await fetch(`${baseUrl}?roomId=${ROOM_A_ID}`);
    assert.equal(res.status, 401);
    assert.equal(fileQueries.length, 0);
  });
});

test("GET /api/files rejects missing and malformed roomId with 400 and never queries File", async () => {
  const token = signUser(OWNER_ID);
  await withMockedServer({}, async ({ baseUrl, fileQueries }) => {
    const missingRes = await fetch(baseUrl, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(missingRes.status, 400);

    const malformedRes = await fetch(`${baseUrl}?roomId=not-an-objectid`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(malformedRes.status, 400);

    const twelveCharRes = await fetch(`${baseUrl}?roomId=abcdefghijkl`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(twelveCharRes.status, 400);

    assert.equal(fileQueries.length, 0);
  });
});

test("GET /api/files returns identical 403 for non-member and nonexistent room without querying File", async () => {
  const editorToken = signUser(EDITOR_ID);
  await withMockedServer({}, async ({ baseUrl, fileQueries }) => {
    // Editor in Room A has no membership in Room B.
    const nonMemberRes = await fetch(`${baseUrl}?roomId=${ROOM_B_ID}`, {
      headers: { Authorization: `Bearer ${editorToken}` },
    });
    const nonMemberBody = await nonMemberRes.json();

    const missingRoomRes = await fetch(`${baseUrl}?roomId=${NONEXISTENT_ROOM_ID}`, {
      headers: { Authorization: `Bearer ${editorToken}` },
    });
    const missingRoomBody = await missingRoomRes.json();

    assert.equal(nonMemberRes.status, 403);
    assert.equal(missingRoomRes.status, 403);
    assert.deepEqual(nonMemberBody, { error: "Forbidden" });
    assert.deepEqual(missingRoomBody, nonMemberBody);
    assert.equal(fileQueries.length, 0);
  });
});

test("GET /api/files allows owner, editor, and viewer with room-scoped sorted results", async () => {
  const sampleFiles = [
    { _id: "f1", name: "zeta.js", type: "file", roomId: ROOM_A_ID, content: "z" },
    { _id: "d1", name: "src", type: "folder", roomId: ROOM_A_ID, content: "" },
    { _id: "f2", name: "alpha.js", type: "file", roomId: ROOM_A_ID, content: "a" },
    { _id: "b1", name: "secret.js", type: "file", roomId: ROOM_B_ID, content: "secret" },
  ];

  await withMockedServer({ files: sampleFiles }, async ({ baseUrl, fileQueries }) => {
    // Viewer in Room A
    const viewerRes = await fetch(`${baseUrl}?roomId=${ROOM_A_ID}`, {
      headers: { Authorization: `Bearer ${signUser(VIEWER_ID)}` },
    });
    const viewerBody = await viewerRes.json();
    assert.equal(viewerRes.status, 200);
    assert.deepEqual(
      viewerBody.map((f) => f.name),
      ["src", "alpha.js", "zeta.js"]
    );
    assert.deepEqual(fileQueries[0], { roomId: ROOM_A_ID });

    // Editor in Room A
    const editorRes = await fetch(`${baseUrl}?roomId=${ROOM_A_ID}`, {
      headers: { Authorization: `Bearer ${signUser(EDITOR_ID)}` },
    });
    assert.equal(editorRes.status, 200);
    assert.equal((await editorRes.json()).length, 3);

    // Owner in Room A
    const ownerRes = await fetch(`${baseUrl}?roomId=${ROOM_A_ID}`, {
      headers: { Authorization: `Bearer ${signUser(OWNER_ID)}` },
    });
    assert.equal(ownerRes.status, 200);
    assert.equal((await ownerRes.json()).length, 3);

    assert.equal(fileQueries.length, 3);
    for (const query of fileQueries) {
      assert.deepEqual(query, { roomId: ROOM_A_ID });
    }
  });
});
