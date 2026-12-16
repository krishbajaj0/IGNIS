import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import jwt from "jsonwebtoken";
import filesRouter from "../routes/files.js";
import Room from "../models/Room.js";
import File from "../models/File.js";

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret-for-unit-tests";

const ROOM_CODE = "REN123";
const ROOM_DB_ID = "6600000000000000000000bb";
const FILE_JAVA_ID = "880000000000000000000010";
const FILE_OTHER_ID = "880000000000000000000011";
const FOLDER_ID = "880000000000000000000012";
const OWNER_ID = "770000000000000000000001";
const VIEWER_ID = "770000000000000000000002";

function signUser(id) {
  return jwt.sign({ id, name: "User" }, process.env.JWT_SECRET);
}

async function withRenameServer(fn) {
  const originalRoomFindById = Room.findById;
  const originalFileFindById = File.findById;
  const originalFileFind = File.find;

  const docs = [
    {
      _id: { toString: () => FILE_JAVA_ID },
      roomId: ROOM_DB_ID,
      parentId: null,
      type: "file",
      name: "main.java",
      content: "public class Main {}",
      language: "java",
      updatedAt: 0,
      async save() {
        return this;
      },
    },
    {
      _id: { toString: () => FILE_OTHER_ID },
      roomId: ROOM_DB_ID,
      parentId: null,
      type: "file",
      name: "helper.java",
      content: "class Helper {}",
      language: "java",
      updatedAt: 0,
      async save() {
        return this;
      },
    },
    {
      _id: { toString: () => FOLDER_ID },
      roomId: ROOM_DB_ID,
      parentId: null,
      type: "folder",
      name: "src",
      updatedAt: 0,
      async save() {
        return this;
      },
    },
  ];

  const events = [];
  const mockIo = {
    to(room) {
      return {
        emit(event, payload) {
          events.push({ room, event, payload });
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

  File.findById = async (id) => docs.find((d) => d._id.toString() === String(id)) || null;
  File.find = (query) => ({
    select() {
      return {
        async lean() {
          const excludeId = query?._id?.$ne?.toString?.();
          return docs
            .filter(
              (d) =>
                d.roomId === query.roomId &&
                d.parentId === query.parentId &&
                d._id.toString() !== excludeId
            )
            .map((d) => ({ name: d.name }));
        },
      };
    },
  });

  const app = express();
  app.use(express.json());
  app.set("io", mockIo);
  app.use("/api/files", filesRouter);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}/api/files/update`;

  try {
    await fn({ url, docs, events });
  } finally {
    Room.findById = originalRoomFindById;
    File.findById = originalFileFindById;
    File.find = originalFileFind;
    await new Promise((resolve) => server.close(resolve));
  }
}

test("case-only rename main.java -> Main.java preserves content and broadcasts files-updated only", async () => {
  await withRenameServer(async ({ url, docs, events }) => {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${signUser(OWNER_ID)}`,
      },
      body: JSON.stringify({ fileId: FILE_JAVA_ID, name: "  Main.java  " }),
    });
    assert.equal(res.status, 200);
    assert.equal(docs[0].name, "Main.java");
    assert.equal(docs[0].content, "public class Main {}");
    assert.equal(events.some((e) => e.event === "files-updated" && e.payload.name === "Main.java"), true);
    assert.equal(events.some((e) => e.event === "code-change"), false);
  });
});

test("rejects invalid names, sibling duplicates, and viewer renames", async () => {
  await withRenameServer(async ({ url, docs }) => {
    const ownerHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${signUser(OWNER_ID)}`,
    };

    for (const badName of ["", "   ", ".", "..", "a/b.java", "a\\b.java"]) {
      const res = await fetch(url, {
        method: "POST",
        headers: ownerHeaders,
        body: JSON.stringify({ fileId: FILE_JAVA_ID, name: badName }),
      });
      assert.equal(res.status, 400, `Expected 400 for name ${JSON.stringify(badName)}`);
    }

    const dupRes = await fetch(url, {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({ fileId: FILE_JAVA_ID, name: "HELPER.JAVA" }),
    });
    assert.equal(dupRes.status, 409);

    const viewerRes = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${signUser(VIEWER_ID)}`,
      },
      body: JSON.stringify({ fileId: FILE_JAVA_ID, name: "Other.java" }),
    });
    assert.equal(viewerRes.status, 403);
    assert.equal(docs[0].name, "main.java");
  });
});
