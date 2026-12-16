import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import jwt from "jsonwebtoken";
import roomsRouter from "../routes/rooms.js";
import Room from "../models/Room.js";
import User from "../models/User.js";

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret-for-unit-tests";

const USER_A = "77000000000000000000000a";
const USER_B = "77000000000000000000000b";
const USER_C = "77000000000000000000000c";
const NON_MEMBER = "7700000000000000000000ff";
const ROOM_CODE = "OWN123";

const USERS = new Map([
  [USER_A, { _id: USER_A, name: "Alice", email: "alice@example.com" }],
  [USER_B, { _id: USER_B, name: "Bob", email: "bob@example.com" }],
  [USER_C, { _id: USER_C, name: "Carol", email: "carol@example.com" }],
]);

function signUser(id) {
  return jwt.sign({ id, name: USERS.get(id)?.name || "User", email: `${id}@example.com` }, process.env.JWT_SECRET);
}

function makeRoomState() {
  return {
    roomId: ROOM_CODE,
    name: "Ownership Room",
    createdBy: USER_A,
    members: [
      { user: USER_A, role: "owner" },
      { user: USER_B, role: "editor" },
      { user: USER_C, role: "viewer" },
    ],
    saveCalls: 0,
    async save() {
      this.saveCalls += 1;
    },
  };
}

function populateRoom(room) {
  return {
    roomId: room.roomId,
    name: room.name,
    createdBy: room.createdBy,
    members: room.members.map((m) => ({
      user: { ...USERS.get(String(m.user)) },
      role: m.role,
    })),
  };
}

function asPopulateLean(doc) {
  return {
    populate() {
      return {
        async lean() {
          return doc ? populateRoom(doc) : null;
        },
      };
    },
  };
}

async function withMockedRoomsServer(fn) {
  const roomState = makeRoomState();
  const originalFindOne = Room.findOne;
  const originalFindOneAndUpdate = Room.findOneAndUpdate;
  const originalUserExists = User.exists;

  let lastUpdateFilter = null;

  Room.findOne = (query) => {
    const found = query?.roomId === roomState.roomId ? roomState : null;
    const result = found;
    if (result) {
      result.populate = () => ({
        async lean() {
          return populateRoom(result);
        },
      });
    }
    return result;
  };

  Room.findOneAndUpdate = (filter, update, options) => {
    lastUpdateFilter = filter;
    const matchesRoom = filter?.roomId === roomState.roomId;
    const requiredChecks = filter?.members?.$all || [];
    const checksPass = requiredChecks.every((cond) => {
      const elem = cond?.$elemMatch || {};
      return roomState.members.some(
        (m) =>
          String(m.user) === String(elem.user) &&
          (elem.role === undefined || m.role === elem.role)
      );
    });

    if (!matchesRoom || !checksPass) {
      return asPopulateLean(null);
    }

    if (update?.$set?.createdBy !== undefined) {
      roomState.createdBy = update.$set.createdBy;
    }

    const filters = options?.arrayFilters || [];
    for (const [key, value] of Object.entries(update?.$set || {})) {
      const match = key.match(/^members\.\$\[([^\]]+)\]\.role$/);
      if (!match) continue;
      const alias = match[1];
      const af = filters.find((item) => Object.keys(item)[0].startsWith(`${alias}.`));
      if (!af) continue;
      const targetId = String(af[`${alias}.user`]);
      const targetMember = roomState.members.find((m) => String(m.user) === targetId);
      if (targetMember) targetMember.role = value;
    }

    return asPopulateLean(roomState);
  };

  User.exists = async ({ _id }) => (USERS.has(String(_id)) ? { _id } : null);

  const app = express();
  app.use(express.json());
  app.use("/api/rooms", roomsRouter);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}/api/rooms/member-role`;

  try {
    await fn({ baseUrl, roomState, getLastUpdateFilter: () => lastUpdateFilter });
  } finally {
    Room.findOne = originalFindOne;
    Room.findOneAndUpdate = originalFindOneAndUpdate;
    User.exists = originalUserExists;
    await new Promise((resolve) => server.close(resolve));
  }
}

test("POST /api/rooms/member-role transfers ownership atomically and preserves viewer role", async () => {
  await withMockedRoomsServer(async ({ baseUrl, roomState, getLastUpdateFilter }) => {
    const res = await fetch(baseUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${signUser(USER_A)}`,
      },
      body: JSON.stringify({ roomId: ROOM_CODE, memberUserId: USER_B, role: "owner" }),
    });
    const body = await res.json();

    assert.equal(res.status, 200);
    assert.equal(body.success, true);
    assert.equal(body.currentUserRole, "editor");
    assert.equal(roomState.createdBy, USER_B);

    const roleByUser = new Map(roomState.members.map((m) => [String(m.user), m.role]));
    assert.equal(roleByUser.get(USER_A), "editor");
    assert.equal(roleByUser.get(USER_B), "owner");
    assert.equal(roleByUser.get(USER_C), "viewer");

    const filter = getLastUpdateFilter();
    assert.deepEqual(filter?.members?.$all?.[0]?.$elemMatch, {
      user: USER_A,
      role: "owner",
    });
  });
});

test("POST /api/rooms/member-role denies viewer and editor transfer attempts with 403", async () => {
  for (const requester of [USER_B, USER_C]) {
    await withMockedRoomsServer(async ({ baseUrl, roomState }) => {
      const res = await fetch(baseUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${signUser(requester)}`,
        },
        body: JSON.stringify({ roomId: ROOM_CODE, memberUserId: USER_B, role: "owner" }),
      });

      assert.equal(res.status, 403);
      assert.equal(roomState.createdBy, USER_A);
      assert.deepEqual(
        roomState.members.map((m) => [String(m.user), m.role]),
        [
          [USER_A, "owner"],
          [USER_B, "editor"],
          [USER_C, "viewer"],
        ]
      );
    });
  }
});

test("POST /api/rooms/member-role rejects transfer to non-member without changing roles", async () => {
  await withMockedRoomsServer(async ({ baseUrl, roomState }) => {
    const res = await fetch(baseUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${signUser(USER_A)}`,
      },
      body: JSON.stringify({ roomId: ROOM_CODE, memberUserId: NON_MEMBER, role: "owner" }),
    });

    assert.equal(res.status, 404);
    assert.equal(roomState.createdBy, USER_A);
    assert.deepEqual(
      roomState.members.map((m) => [String(m.user), m.role]),
      [
        [USER_A, "owner"],
        [USER_B, "editor"],
        [USER_C, "viewer"],
      ]
    );
  });
});

test("POST /api/rooms/member-role selecting current owner preserves all member roles", async () => {
  await withMockedRoomsServer(async ({ baseUrl, roomState }) => {
    const res = await fetch(baseUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${signUser(USER_A)}`,
      },
      body: JSON.stringify({ roomId: ROOM_CODE, memberUserId: USER_A, role: "owner" }),
    });
    const body = await res.json();

    assert.equal(res.status, 200);
    assert.equal(body.currentUserRole, "owner");
    assert.equal(roomState.createdBy, USER_A);
    assert.deepEqual(
      roomState.members.map((m) => [String(m.user), m.role]),
      [
        [USER_A, "owner"],
        [USER_B, "editor"],
        [USER_C, "viewer"],
      ]
    );
  });
});
