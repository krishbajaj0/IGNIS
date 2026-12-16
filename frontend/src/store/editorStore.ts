import { create } from "zustand";
import { nanoid } from "nanoid";
import { getLanguageFromExtension } from "@/components/editor/fileExplorerUtils";
import { getStarterTemplate, type TemplateSelection } from "@/components/editor/fileTemplates";
import { api } from "@/lib/api";

type RoomRole = "owner" | "editor" | "viewer" | "none";

type RemoteFileDoc = {
  _id?: string;
  id?: string;
  name?: string;
  type?: string;
  language?: string;
  content?: string;
  parentId?: string | null;
};

type EditorNode = {
  id: string;
  name: string;
  type: "file" | "folder";
  extension?: string;
  language?: string;
  content?: string;
  savedContent?: string;
  parentId: string | null;
};

type CreateNodeResult = {
  ok: boolean;
  error?: string;
  warning?: string;
  id?: string;
};

export type FileSaveStatus = "idle" | "saving" | "saved" | "error";

export type FileSaveMeta = {
  status: FileSaveStatus;
  error?: string;
  latestRequestId: number;
};

type EditorState = {
  files: EditorNode[];
  openTabs: string[];
  activeFileId: string;
  roomDbId: string | null;
  roomCode: string;
  roomRole: RoomRole;
  saveStates: Record<string, FileSaveMeta>;
  pendingSelection: { fileId: string; selection: TemplateSelection } | null;
  setPendingSelection: (fileId: string, selection: TemplateSelection | null) => void;
  consumePendingSelection: (fileId: string) => TemplateSelection | null;
  setRoomContext: (ctx: { roomDbId: string | null; roomCode: string; roomRole: RoomRole }) => void;
  loadRoomFiles: (remoteFiles: RemoteFileDoc[]) => void;
  syncRoomFiles: (remoteFiles: RemoteFileDoc[]) => void;
  addRemoteNode: (remoteFile: RemoteFileDoc) => string | null;
  createFile: (name: string, parentId?: string | null, explicitContent?: string) => CreateNodeResult;
  createFolder: (name: string, parentId?: string | null) => CreateNodeResult;
  renameNode: (id: string, name: string) => CreateNodeResult;
  deleteNode: (id: string) => void;
  refreshFiles: () => void;
  saveFile: (id: string) => Promise<boolean>;
  setFileLanguage: (id: string, language: string) => void;
  openFile: (id: string) => void;
  setActiveFile: (id: string) => void;
  closeTab: (id: string) => void;
  updateFileContent: (id: string, content: string) => void;
  applyRemoteFileContent: (id: string, content: string) => boolean;
};

type StoredEditorState = Pick<EditorState, "files" | "openTabs" | "activeFileId">;

const getExtension = (name: string) => {
  const parts = name.split(".");
  if (parts.length < 2) return "txt";
  return parts[parts.length - 1].toLowerCase();
};

const normalizeName = (name: string) => name.trim();

const validateNodeName = (name: string): string | null => {
  if (!name) return "Name is required.";
  if (name === "." || name === "..") return 'Name cannot be "." or "..".';
  if (/[\\/]/.test(name)) return "Name cannot contain path separators (/ or \\).";
  return null;
};

const hasDuplicateName = (
  files: EditorNode[],
  name: string,
  parentId: string | null
) => {
  return files.some(
    (file) =>
      file.parentId === parentId &&
      file.name.toLowerCase() === name.toLowerCase()
  );
};

const collectDescendantIds = (files: EditorNode[], rootId: string) => {
  const ids = new Set<string>([rootId]);
  let changed = true;

  while (changed) {
    changed = false;
    files.forEach((node) => {
      if (node.parentId && ids.has(node.parentId) && !ids.has(node.id)) {
        ids.add(node.id);
        changed = true;
      }
    });
  }

  return ids;
};

const migrateStoredState = (stored: any): StoredEditorState | null => {
  if (!stored || !Array.isArray(stored.files)) return null;

  const files: EditorNode[] = stored.files
    .map((item: any) => {
      if (!item?.id || !item?.name) return null;

      if (item.type === "folder") {
        return {
          id: String(item.id),
          name: String(item.name),
          type: "folder" as const,
          parentId: item.parentId ?? null,
        };
      }

      const normalizedName = String(item.name);
      return {
        id: String(item.id),
        name: normalizedName,
        type: "file" as const,
        extension: item.extension || getExtension(normalizedName),
        language: item.language || getLanguageFromExtension(item.extension || getExtension(normalizedName)),
        content: typeof item.content === "string" ? item.content : "",
        savedContent:
          typeof item.savedContent === "string"
            ? item.savedContent
            : typeof item.content === "string"
              ? item.content
              : "",
        parentId: item.parentId ?? null,
      };
    })
    .filter(Boolean) as EditorNode[];

  const fileIds = new Set(files.filter((file) => file.type === "file").map((file) => file.id));
  const openTabs = Array.isArray(stored.openTabs)
    ? stored.openTabs.filter((id: string) => fileIds.has(id))
    : [];
  const activeFileId = fileIds.has(stored.activeFileId)
    ? stored.activeFileId
    : openTabs[0] || files.find((file) => file.type === "file")?.id || "";

  return { files, openTabs, activeFileId };
};

const loadFromStorage = () => {
  if (typeof window === "undefined") return null;
  const data = localStorage.getItem("ignis-editor");
  return data ? migrateStoredState(JSON.parse(data)) : null;
};

const saveToStorage = (state: StoredEditorState): boolean => {
  if (typeof window === "undefined") return false;
  try {
    localStorage.setItem("ignis-editor", JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
};

const persist = (state: EditorState): boolean => {
  return saveToStorage({
    files: state.files,
    openTabs: state.openTabs,
    activeFileId: state.activeFileId,
  });
};

const saveRequestSeqByFile = new Map<string, number>();
const inFlightSaveByFile = new Map<string, Promise<boolean>>();
const queuedSaveByFile = new Map<string, boolean>();

const nextSaveRequestId = (fileId: string): number => {
  const next = (saveRequestSeqByFile.get(fileId) || 0) + 1;
  saveRequestSeqByFile.set(fileId, next);
  return next;
};

const mapRemoteFile = (file: RemoteFileDoc): EditorNode => {
  const name = String(file.name || "untitled");
  const type = file.type === "folder" ? "folder" : "file";
  return {
    id: String(file._id || file.id),
    name,
    type,
    extension: type === "file" ? getExtension(name) : undefined,
    language:
      type === "file"
        ? String(file.language || getLanguageFromExtension(getExtension(name)))
        : undefined,
    content: type === "file" ? String(file.content || "") : undefined,
    savedContent: type === "file" ? String(file.content || "") : undefined,
    parentId: file.parentId ? String(file.parentId) : null,
  };
};

export const useEditorStore = create<EditorState>((set, get) => {
  const stored = loadFromStorage();

  const initialFilesState: StoredEditorState = stored || {
    files: [
      {
        id: "1",
        name: "main.js",
        type: "file",
        extension: "js",
        content: "// Start coding in Ignis\nconsole.log('Hello, IGNIS!');\n",
        savedContent: "// Start coding in Ignis\nconsole.log('Hello, IGNIS!');\n",
        parentId: null,
      },
    ],
    openTabs: ["1"],
    activeFileId: "1",
  };

  return {
    ...initialFilesState,
    roomDbId: null,
    roomCode: "",
    roomRole: "none",
    saveStates: {},
    pendingSelection: null,
    setPendingSelection: (fileId, selection) => {
      set({
        pendingSelection: selection ? { fileId, selection } : null,
      });
    },
    consumePendingSelection: (fileId) => {
      const pending = get().pendingSelection;
      if (!pending || pending.fileId !== fileId) return null;
      set({ pendingSelection: null });
      return pending.selection;
    },
    setRoomContext: ({ roomDbId, roomCode, roomRole }) => {
      set({ roomDbId, roomCode, roomRole });
    },
    loadRoomFiles: (remoteFiles) => {
      const mapped = (remoteFiles || []).map(mapRemoteFile);
      const firstFileId = mapped.find((node) => node.type === "file")?.id || "";
      const newState = {
        files: mapped,
        openTabs: firstFileId ? [firstFileId] : [],
        activeFileId: firstFileId,
      };
      set(newState);
      persist({ ...get(), ...newState });
    },
    syncRoomFiles: (remoteFiles) => {
      const existingById = new Map(get().files.map((node) => [node.id, node]));
      const mapped = (remoteFiles || []).map((remoteFile) => {
        const next = mapRemoteFile(remoteFile);
        const existing = existingById.get(next.id);
        // Preserve unsaved local drafts when syncing remote metadata changes (e.g. renames).
        if (
          existing &&
          existing.type === "file" &&
          next.type === "file" &&
          (existing.content ?? "") !== (existing.savedContent ?? "")
        ) {
          return {
            ...next,
            content: existing.content,
            savedContent: existing.savedContent,
          };
        }
        return next;
      });
      const fileIds = new Set(mapped.filter((node) => node.type === "file").map((node) => node.id));
      const preservedTabs = get().openTabs.filter((id) => fileIds.has(id));
      const currentActive = get().activeFileId;
      const nextActive = fileIds.has(currentActive)
        ? currentActive
        : preservedTabs[0] || mapped.find((node) => node.type === "file")?.id || "";
      const nextTabs = preservedTabs.length > 0 ? preservedTabs : nextActive ? [nextActive] : [];
      const newState = {
        files: mapped,
        openTabs: nextTabs,
        activeFileId: nextActive,
      };
      set(newState);
      persist({ ...get(), ...newState });
    },
    addRemoteNode: (remoteFile) => {
      const mapped = mapRemoteFile(remoteFile);
      if (!mapped.id) return null;
      const existing = get().files.some((node) => node.id === mapped.id);
      const nextFiles = existing
        ? get().files.map((node) => (node.id === mapped.id ? mapped : node))
        : [...get().files, mapped];
      const nextState =
        mapped.type === "file"
          ? {
              files: nextFiles,
              openTabs: get().openTabs.includes(mapped.id) ? get().openTabs : [...get().openTabs, mapped.id],
              activeFileId: mapped.id,
            }
          : { files: nextFiles };
      set(nextState);
      persist({ ...get(), ...nextState });
      return mapped.id;
    },

    createFile: (name, parentId = null, explicitContent) => {
      const normalizedName = normalizeName(name);
      if (!normalizedName) {
        return { ok: false, error: "File name is required." };
      }
      if (hasDuplicateName(get().files, normalizedName, parentId)) {
        return { ok: false, error: "A file or folder with this name already exists." };
      }

      const id = nanoid();
      const extension = getExtension(normalizedName);
      const language = getLanguageFromExtension(extension);
      const hasExplicitContent = explicitContent !== undefined;
      const template = hasExplicitContent
        ? { content: explicitContent, selection: undefined, warning: undefined }
        : getStarterTemplate(normalizedName, language);

      const newFile = {
        id,
        name: normalizedName,
        type: "file" as const,
        extension,
        language,
        content: template.content,
        savedContent: template.content,
        parentId,
      };

      const newState = {
        files: [...get().files, newFile],
        openTabs: get().openTabs.includes(id) ? get().openTabs : [...get().openTabs, id],
        activeFileId: id,
        pendingSelection: template.selection ? { fileId: id, selection: template.selection } : null,
      };

      set(newState);
      persist({ ...get(), ...newState });
      return { ok: true, id, warning: template.warning };
    },

    createFolder: (name, parentId = null) => {
      const normalizedName = normalizeName(name);
      if (!normalizedName) {
        return { ok: false, error: "Folder name is required." };
      }
      if (hasDuplicateName(get().files, normalizedName, parentId)) {
        return { ok: false, error: "A file or folder with this name already exists." };
      }

      const id = nanoid();
      const newFolder: EditorNode = {
        id,
        name: normalizedName,
        type: "folder",
        parentId,
      };

      const newState = {
        files: [...get().files, newFolder],
      };

      set(newState);
      persist({ ...get(), ...newState });
      return { ok: true, id };
    },

    renameNode: (id, name) => {
      const normalizedName = normalizeName(name);
      const nameError = validateNodeName(normalizedName);
      if (nameError) {
        return { ok: false, error: nameError };
      }

      const target = get().files.find((node) => node.id === id);
      if (!target) {
        return { ok: false, error: "Target not found." };
      }
      if (normalizedName === target.name) {
        return { ok: true, id };
      }

      const duplicate = get().files.some(
        (node) =>
          node.id !== id &&
          node.parentId === target.parentId &&
          node.name.toLowerCase() === normalizedName.toLowerCase()
      );
      if (duplicate) {
        return { ok: false, error: "A file or folder with this name already exists." };
      }

      const updatedFiles = get().files.map((node) => {
        if (node.id !== id) return node;
        if (node.type === "file") {
          const nextExt = getExtension(normalizedName);
          const extChanged = nextExt !== (node.extension || getExtension(node.name));
          return {
            ...node,
            name: normalizedName,
            extension: nextExt,
            language: extChanged
              ? getLanguageFromExtension(nextExt)
              : node.language || getLanguageFromExtension(nextExt),
          };
        }
        return { ...node, name: normalizedName };
      });

      set({ files: updatedFiles });
      persist({ ...get(), files: updatedFiles });
      return { ok: true, id };
    },

    deleteNode: (id) => {
      const current = get();
      const target = current.files.find((node) => node.id === id);
      if (!target) return;

      const deleteIds = collectDescendantIds(current.files, id);
      const remainingFiles = current.files.filter((node) => !deleteIds.has(node.id));
      const remainingFileIds = new Set(
        remainingFiles.filter((node) => node.type === "file").map((node) => node.id)
      );
      const nextOpenTabs = current.openTabs.filter((tabId) => remainingFileIds.has(tabId));

      let nextActiveFileId = current.activeFileId;
      if (!remainingFileIds.has(nextActiveFileId)) {
        nextActiveFileId = nextOpenTabs[nextOpenTabs.length - 1] || "";
      }

      const newState = {
        files: remainingFiles,
        openTabs: nextOpenTabs,
        activeFileId: nextActiveFileId,
      };

      set(newState);
      persist({ ...get(), ...newState });
    },

    refreshFiles: () => {
      const stored = loadFromStorage();
      if (!stored) return;
      set({
        files: stored.files,
        openTabs: stored.openTabs,
        activeFileId: stored.activeFileId,
      });
      persist({ ...get() });
    },

    saveFile: async (id) => {
      if (!id) return false;
      const state = get();
      const target = state.files.find((file) => file.id === id && file.type === "file");
      if (!target) return false;

      const { roomDbId, roomRole } = state;
      const isRoomFile = Boolean(roomDbId && /^[a-fA-F0-9]{24}$/.test(id));
      const snapshot = target.content ?? "";

      // Preserve viewer read-only behavior for room files.
      if (isRoomFile && roomRole === "viewer") {
        return false;
      }

      // Standalone local file: only report saved after local persistence succeeds.
      if (!isRoomFile) {
        const requestId = nextSaveRequestId(id);
        const updatedFiles = state.files.map((file) =>
          file.id === id && file.type === "file"
            ? { ...file, savedContent: snapshot }
            : file
        );
        const persisted = persist({ ...state, files: updatedFiles });
        if (!persisted) {
          set({
            saveStates: {
              ...get().saveStates,
              [id]: {
                status: "error",
                error: "Failed to save locally.",
                latestRequestId: requestId,
              },
            },
          });
          return false;
        }
        const currentFile = get().files.find((file) => file.id === id && file.type === "file");
        const isCurrentSnapshot = (currentFile?.content ?? "") === snapshot;
        set({
          files: updatedFiles,
          saveStates: {
            ...get().saveStates,
            [id]: {
              status: isCurrentSnapshot ? "saved" : "idle",
              error: undefined,
              latestRequestId: requestId,
            },
          },
        });
        return true;
      }

      // Single-flight per file: if a write is already in flight, queue the latest snapshot
      // so overlapping writes never finish out of order and revert newer content.
      const existingInFlight = inFlightSaveByFile.get(id);
      if (existingInFlight) {
        queuedSaveByFile.set(id, true);
        return existingInFlight;
      }

      const runSaveLoop = async (): Promise<boolean> => {
        while (true) {
          queuedSaveByFile.delete(id);
          const currentState = get();
          const currentTarget = currentState.files.find(
            (file) => file.id === id && file.type === "file"
          );
          if (!currentTarget) return false;

          const currentSnapshot = currentTarget.content ?? "";
          const requestId = nextSaveRequestId(id);

          // Mark as saving WITHOUT updating savedContent until backend confirms.
          set({
            saveStates: {
              ...currentState.saveStates,
              [id]: {
                status: "saving",
                error: undefined,
                latestRequestId: requestId,
              },
            },
          });

          try {
            const response = await api.updateFile({ fileId: id, content: currentSnapshot });
            const matchedId = String(response?._id || response?.id || "");
            if (!response || (matchedId && matchedId !== id)) {
              throw new Error("Save did not match the requested file.");
            }

            const latestState = get();
            const latestTarget = latestState.files.find(
              (file) => file.id === id && file.type === "file"
            );
            if (!latestTarget) {
              return false;
            }

            const updatedFiles = latestState.files.map((file) =>
              file.id === id && file.type === "file"
                ? { ...file, savedContent: currentSnapshot }
                : file
            );
            const hasNewerDraft = (latestTarget.content ?? "") !== currentSnapshot;
            const shouldFlushQueued = Boolean(queuedSaveByFile.get(id) && hasNewerDraft);

            set({
              files: updatedFiles,
              saveStates: {
                ...latestState.saveStates,
                [id]: {
                  status: shouldFlushQueued ? "saving" : hasNewerDraft ? "idle" : "saved",
                  error: undefined,
                  latestRequestId: requestId,
                },
              },
            });
            persist({ ...get(), files: updatedFiles });

            if (shouldFlushQueued) {
              continue;
            }
            return true;
          } catch (error) {
            queuedSaveByFile.delete(id);
            const message =
              error instanceof Error && error.message ? error.message : "Save failed.";
            set({
              saveStates: {
                ...get().saveStates,
                [id]: {
                  status: "error",
                  error: message,
                  latestRequestId: requestId,
                },
              },
            });
            return false;
          }
        }
      };

      const savePromise = runSaveLoop().finally(() => {
        inFlightSaveByFile.delete(id);
        queuedSaveByFile.delete(id);
      });
      inFlightSaveByFile.set(id, savePromise);
      return savePromise;
    },

    setFileLanguage: (id, language) => {
      const updatedFiles = get().files.map((file) =>
        file.id === id && file.type === "file" ? { ...file, language } : file
      );
      set({ files: updatedFiles });
      persist({ ...get(), files: updatedFiles });
    },

    openFile: (id) => {
      const target = get().files.find((file) => file.id === id);
      if (!target || target.type !== "file") return;

      const newState = {
        openTabs: get().openTabs.includes(id)
          ? get().openTabs
          : [...get().openTabs, id],
        activeFileId: id,
      };

      set(newState);
      persist({ ...get(), ...newState });
    },

    setActiveFile: (id) => {
      const target = get().files.find((file) => file.id === id);
      if (!target || target.type !== "file") return;
      set({ activeFileId: id });
      persist({ ...get(), activeFileId: id });
    },
    closeTab: (id) => {
      const newTabs = get().openTabs.filter((tabId) => tabId !== id);
      const newActiveId =
        get().activeFileId === id
          ? newTabs[newTabs.length - 1] || ""
          : get().activeFileId;

      const newState = {
        openTabs: newTabs,
        activeFileId: newActiveId,
      };

      set(newState);
      persist({ ...get(), ...newState });
    },

    updateFileContent: (id, content) => {
      const current = get();
      const updatedFiles = current.files.map((file) =>
        file.id === id && file.type === "file" ? { ...file, content } : file
      );
      const existingMeta = current.saveStates[id];
      const nextSaveStates =
        existingMeta && (existingMeta.status === "saved" || existingMeta.status === "error")
          ? {
              ...current.saveStates,
              [id]: { ...existingMeta, status: "idle" as const, error: undefined },
            }
          : current.saveStates;

      set({ files: updatedFiles, saveStates: nextSaveStates });
      persist({ ...get(), files: updatedFiles });
    },

    applyRemoteFileContent: (id, content) => {
      const current = get();
      const target = current.files.find((file) => file.id === id && file.type === "file");
      if (!target) return false;

      // Preserve local unsaved edits if the receiving tab is dirty.
      const isDirty = (target.content ?? "") !== (target.savedContent ?? "");
      if (isDirty) return false;

      // Apply confirmed remote content as already saved so autosave does not loop.
      const updatedFiles = current.files.map((file) =>
        file.id === id && file.type === "file"
          ? { ...file, content, savedContent: content }
          : file
      );
      const existingMeta = current.saveStates[id];
      const nextSaveStates = existingMeta
        ? {
            ...current.saveStates,
            [id]: { ...existingMeta, status: "idle" as const, error: undefined },
          }
        : current.saveStates;

      set({ files: updatedFiles, saveStates: nextSaveStates });
      persist({ ...get(), files: updatedFiles });
      return true;
    },
  };
});
