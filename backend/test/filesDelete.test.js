import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import jwt from "jsonwebtoken";
import filesRouter from "../routes/files.js";
import Room from "../models/Room.js";
import File from "../models/File.js";

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret-for-unit-tests";

const ROOM_CODE = "DEL123";
const ROOM_DB_ID = "6600000000000000000000dd";
const MAIN_ID = "880000000000000000000020";
const FOLDER_ID = "880000000000000000000021";
const CHILD_ID = "880000000000000000000022";
const OWNER_ID = "770000000000000000000001";
const VIEWER_ID = "770000000000000000000002";

function signUser(id) {
  return jwt.sign({ id, name: "User" }, process.env.JWT_SECRET);
}

async function withDeleteServer(fn) {
  const originalRoomFindById = Room.findById;
  const originalFileFindById = File.findById;
  const originalFileFind = File.find;
  const originalDeleteOne = File.deleteOne;
  const originalDeleteMany = File.deleteMany;

  let docs = [
    { _id: { toString: () => MAIN_ID }, roomId: ROOM_DB_ID, parentId: null, type: "file", name: "Main.java" },
    { _id: { toString: () => FOLDER_ID }, roomId: ROOM_DB_ID, parentId: null, type: "folder", name: "temp-dir" },
    { _id: { toString: () => CHILD_ID }, roomId: ROOM_DB_ID, parentId: FOLDER_ID, type: "file", name: "nested.js" },
  ];
  const events = [];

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
    select: async () =>
      docs
        .filter((d) => d.roomId === query.roomId && d.parentId?.toString?.() === query.parentId?.toString?.())
        .map((d) => ({ _id: d._id })),
  });
  File.deleteOne = async ({ _id }) => {
    docs = docs.filter((d) => d._id.toString() !== _id.toString());
  };
  File.deleteMany = async ({ _id }) => {
    const ids = new Set((_id?.$in || []).map((v) => v.toString()));
    docs = docs.filter((d) => !ids.has(d._id.toString()));
  };

  const app = express();
  app.use(express.json());
  app.set("io", {
    to(room) {
      return {
        emit(event, payload) {
          events.push({ room, event, payload });
        },
      };
    },
  });
  app.use("/api/files", filesRouter);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}/api/files/delete`;

  try {
    await fn({ url, getDocs: () => docs, events });
  } finally {
    Room.findById = originalRoomFindById;
    File.findById = originalFileFindById;
    File.find = originalFileFind;
    File.deleteOne = originalDeleteOne;
    File.deleteMany = originalDeleteMany;
    await new Promise((resolve) => server.close(resolve));
  }
}

test("owner deletes folder recursively, preserves Main.java, and broadcasts files-updated", async () => {
  await withDeleteServer(async ({ url, getDocs, events }) => {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${signUser(OWNER_ID)}`,
      },
      body: JSON.stringify({ fileId: FOLDER_ID }),
    });
    assert.equal(res.status, 200);
    assert.deepEqual(
      getDocs().map((d) => d.name),
      ["Main.java"]
    );
    assert.equal(
      events.some((e) => e.event === "files-updated" && e.payload.deletedFileId === FOLDER_ID),
      true
    );
  });
});

test("viewer cannot delete files (403) and nothing is removed", async () => {
  await withDeleteServer(async ({ url, getDocs }) => {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${signUser(VIEWER_ID)}`,
      },
      body: JSON.stringify({ fileId: MAIN_ID }),
    });
    assert.equal(res.status, 403);
    assert.equal(getDocs().length, 3);
  });
});
