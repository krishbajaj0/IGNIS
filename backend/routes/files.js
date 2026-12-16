import express from "express";
import mongoose from "mongoose";

import auth from "../middleware/auth.js";
import File from "../models/File.js";
import Room from "../models/Room.js";

const router = express.Router();
router.use(auth);

function isValidObjectId(value) {
  return typeof value === "string" && /^[a-fA-F0-9]{24}$/.test(value);
}

function validateFileName(rawName) {
  if (typeof rawName !== "string") return "Name is required.";
  const trimmed = rawName.trim();
  if (!trimmed) return "Name is required.";
  if (trimmed === "." || trimmed === "..") return 'Name cannot be "." or "..".';
  if (/[\\/]/.test(trimmed)) return "Name cannot contain path separators (/ or \\).";
  return null;
}

async function getRoomRole(roomId, userId) {
  const room = await Room.findById(roomId).select("createdBy members").lean();
  if (!room) return null;
  const member = (room.members || []).find((item) => {
    if (item?.user) return item.user.toString() === userId;
    return item?.toString?.() === userId;
  });
  if (!member) return null;
  if (member?.role) return member.role;
  return room.createdBy?.toString?.() === userId ? "owner" : "editor";
}

router.get("/", async (req, res) => {
  try {
    const { roomId } = req.query || {};
    if (!roomId) {
      return res.status(400).json({ error: "roomId is required" });
    }
    if (!isValidObjectId(roomId)) {
      return res.status(400).json({ error: "Invalid roomId" });
    }

    const role = await getRoomRole(roomId, req.user.id);
    if (!role) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const files = await File.find({ roomId }).lean();
    files.sort((a, b) => {
      if (a.type !== b.type) {
        return a.type === "folder" ? -1 : 1; // folders first
      }
      return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
    });

    return res.json(files);
  } catch {
    return res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/create", async (req, res) => {
  try {
    const { name, type, content, language, parentId, roomId } = req.body || {};

    if (!name || !type || !roomId) {
      return res.status(400).json({ error: "Missing required fields" });
    }
    if (type !== "file" && type !== "folder") {
      return res.status(400).json({ error: "Invalid type" });
    }
    if (!isValidObjectId(roomId)) {
      return res.status(400).json({ error: "Invalid roomId" });
    }

    const role = await getRoomRole(roomId, req.user.id);
    if (!role) {
      return res.status(403).json({ error: "Forbidden" });
    }
    if (role === "viewer") {
      return res.status(403).json({ error: "Viewer role cannot modify files" });
    }

    const normalizedParentId =
      parentId === undefined || parentId === null ? null : parentId;
    if (normalizedParentId !== null && !isValidObjectId(normalizedParentId)) {
      return res.status(400).json({ error: "Invalid parentId" });
    }

    const normalizedContent =
      type === "file" ? (content === undefined ? "" : String(content)) : "";
    const normalizedLanguage =
      language === undefined || language === null ? "javascript" : String(language);

    const file = await File.create({
      name,
      type,
      content: normalizedContent,
      language: normalizedLanguage,
      parentId: normalizedParentId,
      roomId,
      createdBy: req.user.id,
    });

    return res.json(file);
  } catch {
    return res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/update", async (req, res) => {
  try {
    const { fileId, name, content, language } = req.body || {};
    if (!fileId) {
      return res.status(400).json({ error: "fileId is required" });
    }
    if (!isValidObjectId(fileId)) {
      return res.status(400).json({ error: "Invalid fileId" });
    }

    if (name === undefined && content === undefined && language === undefined) {
      return res.status(400).json({ error: "No fields provided for update" });
    }

    const file = await File.findById(fileId);
    if (!file) {
      return res.status(404).json({ error: "File not found" });
    }

    const role = await getRoomRole(file.roomId, req.user.id);
    if (!role) {
      return res.status(403).json({ error: "Forbidden" });
    }
    if (role === "viewer") {
      return res.status(403).json({ error: "Viewer role cannot edit files" });
    }

    let nameChanged = false;
    if (name !== undefined) {
      const nameError = validateFileName(name);
      if (nameError) {
        return res.status(400).json({ error: nameError });
      }
      const trimmedName = name.trim();
      if (trimmedName !== file.name) {
        const siblings = await File.find({
          roomId: file.roomId,
          parentId: file.parentId,
          _id: { $ne: file._id },
        })
          .select("name")
          .lean();
        const hasDuplicate = siblings.some(
          (sibling) => String(sibling.name || "").toLowerCase() === trimmedName.toLowerCase()
        );
        if (hasDuplicate) {
          return res.status(409).json({ error: "A file or folder with this name already exists." });
        }
        file.name = trimmedName;
        nameChanged = true;
      }
    }
    if (content !== undefined) file.content = String(content);
    if (language !== undefined) file.language = String(language);

    file.updatedAt = Date.now();
    await file.save();

    if (content !== undefined || nameChanged) {
      const io = req.app.get("io");
      if (io) {
        try {
          const roomDoc = await Room.findById(file.roomId).select("roomId").lean();
          if (roomDoc?.roomId) {
            if (content !== undefined) {
              const clientIdHeader = req.get("x-ignis-client-id");
              io.to(roomDoc.roomId).emit("code-change", {
                fileId: file._id.toString(),
                content: file.content,
                userId: req.user.id,
                ...(typeof clientIdHeader === "string" && clientIdHeader.trim()
                  ? { clientId: clientIdHeader.trim() }
                  : {}),
              });
            }
            if (nameChanged) {
              io.to(roomDoc.roomId).emit("files-updated", {
                userId: req.user.id,
                fileId: file._id.toString(),
                name: file.name,
              });
            }
          }
        } catch {
          // Do not fail a confirmed save if live broadcast lookup fails.
        }
      }
    }

    return res.json(file);
  } catch {
    return res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/delete", async (req, res) => {
  try {
    const { fileId } = req.body || {};
    if (!fileId) {
      return res.status(400).json({ error: "fileId is required" });
    }
    if (!isValidObjectId(fileId)) {
      return res.status(400).json({ error: "Invalid fileId" });
    }

    const file = await File.findById(fileId);
    if (!file) {
      return res.status(404).json({ error: "File not found" });
    }

    const role = await getRoomRole(file.roomId, req.user.id);
    if (!role) {
      return res.status(403).json({ error: "Forbidden" });
    }
    if (role === "viewer") {
      return res.status(403).json({ error: "Viewer role cannot delete files" });
    }

    if (file.type === "folder") {
      const toDeleteIds = new Set([file._id.toString()]);
      const queue = [file._id];

      while (queue.length > 0) {
        const current = queue.pop();
        const children = await File.find({
          roomId: file.roomId,
          parentId: current,
        }).select("_id");

        for (const child of children) {
          const childId = child._id.toString();
          if (!toDeleteIds.has(childId)) {
            toDeleteIds.add(childId);
            queue.push(child._id);
          }
        }
      }

      await File.deleteMany({ _id: { $in: [...toDeleteIds] } });
    } else {
      await File.deleteOne({ _id: file._id });
    }

    const io = req.app.get("io");
    if (io) {
      try {
        const roomDoc = await Room.findById(file.roomId).select("roomId").lean();
        if (roomDoc?.roomId) {
          io.to(roomDoc.roomId).emit("files-updated", {
            userId: req.user.id,
            deletedFileId: file._id.toString(),
          });
        }
      } catch {
        // Do not fail a confirmed deletion if broadcast lookup fails.
      }
    }

    return res.json({ success: true });
  } catch {
    return res.status(500).json({ error: "Internal server error" });
  }
});

export default router;

