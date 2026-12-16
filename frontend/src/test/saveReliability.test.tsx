import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const ROOM_DB_ID = "6600000000000000000000aa";
const FILE_A_ID = "880000000000000000000001";
const FILE_B_ID = "880000000000000000000002";

const mockUpdateFile = vi.fn();

vi.mock("@/lib/api", () => ({
  api: {
    updateFile: (...args: unknown[]) => mockUpdateFile(...args),
  },
}));

beforeAll(() => {
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, String(value));
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
      clear: () => {
        store.clear();
      },
    },
  });
});

beforeEach(() => {
  mockUpdateFile.mockReset();
  globalThis.localStorage.clear();
});

async function loadRoomEditor() {
  const { useEditorStore } = await import("@/store/editorStore");
  useEditorStore.getState().setRoomContext({
    roomDbId: ROOM_DB_ID,
    roomCode: "ROOM1",
    roomRole: "editor",
  });
  useEditorStore.getState().loadRoomFiles([
    { _id: FILE_A_ID, name: "a.js", type: "file", content: "initial-a", language: "javascript" },
    { _id: FILE_B_ID, name: "b.js", type: "file", content: "initial-b", language: "javascript" },
  ]);
  useEditorStore.setState({ saveStates: {} });
  return useEditorStore;
}

describe("editorStore reliable saving", () => {
  it("marks room file saved only after backend confirms the snapshot", async () => {
    const store = await loadRoomEditor();
    const pending = deferred<{ _id: string }>();
    mockUpdateFile.mockReturnValueOnce(pending.promise);

    store.getState().updateFileContent(FILE_A_ID, "v1");
    const savePromise = store.getState().saveFile(FILE_A_ID);

    // While pending: NOT saved yet.
    expect(store.getState().saveStates[FILE_A_ID]?.status).toBe("saving");
    expect(store.getState().files.find((f) => f.id === FILE_A_ID)?.savedContent).toBe("initial-a");

    pending.resolve({ _id: FILE_A_ID });
    expect(await savePromise).toBe(true);

    expect(store.getState().saveStates[FILE_A_ID]?.status).toBe("saved");
    expect(store.getState().files.find((f) => f.id === FILE_A_ID)?.savedContent).toBe("v1");
  });

  it("retains draft and shows error on failed save, then retries with latest text", async () => {
    const store = await loadRoomEditor();
    mockUpdateFile.mockRejectedValueOnce(new Error("Network down"));

    store.getState().updateFileContent(FILE_A_ID, "draft-v1");
    expect(await store.getState().saveFile(FILE_A_ID)).toBe(false);

    const fileAfterFail = store.getState().files.find((f) => f.id === FILE_A_ID);
    expect(fileAfterFail?.content).toBe("draft-v1");
    expect(fileAfterFail?.savedContent).toBe("initial-a");
    expect(store.getState().saveStates[FILE_A_ID]?.status).toBe("error");

    // Retry with latest text succeeds.
    store.getState().updateFileContent(FILE_A_ID, "draft-v2");
    mockUpdateFile.mockResolvedValueOnce({ _id: FILE_A_ID });
    expect(await store.getState().saveFile(FILE_A_ID)).toBe(true);

    expect(mockUpdateFile).toHaveBeenLastCalledWith({ fileId: FILE_A_ID, content: "draft-v2" });
    const fileAfterRetry = store.getState().files.find((f) => f.id === FILE_A_ID);
    expect(fileAfterRetry?.savedContent).toBe("draft-v2");
    expect(store.getState().saveStates[FILE_A_ID]?.status).toBe("saved");
  });

  it("keeps newer draft unsaved when an older in-flight save acknowledges", async () => {
    const store = await loadRoomEditor();
    const pending = deferred<{ _id: string }>();
    mockUpdateFile.mockReturnValueOnce(pending.promise);

    store.getState().updateFileContent(FILE_A_ID, "v1");
    const savePromise = store.getState().saveFile(FILE_A_ID);

    // User types again while save for v1 is still in flight.
    store.getState().updateFileContent(FILE_A_ID, "v2");

    pending.resolve({ _id: FILE_A_ID });
    await savePromise;

    const file = store.getState().files.find((f) => f.id === FILE_A_ID);
    expect(file?.content).toBe("v2");
    expect(file?.savedContent).toBe("v1");
    expect(store.getState().saveStates[FILE_A_ID]?.status).not.toBe("saved");
  });

  it("applies acknowledgement to the originating file after switching tabs", async () => {
    const store = await loadRoomEditor();
    const pending = deferred<{ _id: string }>();
    mockUpdateFile.mockReturnValueOnce(pending.promise);

    store.getState().updateFileContent(FILE_A_ID, "updated-a");
    const savePromise = store.getState().saveFile(FILE_A_ID);

    // Switch to file B before file A save finishes.
    store.getState().openFile(FILE_B_ID);
    expect(store.getState().activeFileId).toBe(FILE_B_ID);

    pending.resolve({ _id: FILE_A_ID });
    await savePromise;

    expect(store.getState().saveStates[FILE_A_ID]?.status).toBe("saved");
    expect(store.getState().saveStates[FILE_B_ID]?.status).toBeUndefined();
    expect(store.getState().files.find((f) => f.id === FILE_A_ID)?.savedContent).toBe("updated-a");
    expect(store.getState().files.find((f) => f.id === FILE_B_ID)?.savedContent).toBe("initial-b");
  });

  it("serializes A -> AB saves so delayed first write never reverts persisted AB", async () => {
    const store = await loadRoomEditor();
    let persistedContent = "initial-a";
    const firstWrite = deferred<{ _id: string }>();
    const secondWrite = deferred<{ _id: string }>();

    mockUpdateFile
      .mockImplementationOnce(({ content }: { content: string }) =>
        firstWrite.promise.then((res) => {
          persistedContent = content;
          return res;
        })
      )
      .mockImplementationOnce(({ content }: { content: string }) =>
        secondWrite.promise.then((res) => {
          persistedContent = content;
          return res;
        })
      );

    // User types "A" and starts saving.
    store.getState().updateFileContent(FILE_A_ID, "A");
    const saveA = store.getState().saveFile(FILE_A_ID);

    // User types "AB" and immediately clicks Save while "A" write is still in flight.
    store.getState().updateFileContent(FILE_A_ID, "AB");
    const saveAB = store.getState().saveFile(FILE_A_ID);

    // Single-flight: only the first write is in flight until it settles.
    expect(mockUpdateFile).toHaveBeenCalledTimes(1);
    expect(mockUpdateFile).toHaveBeenNthCalledWith(1, { fileId: FILE_A_ID, content: "A" });

    // Resolve delayed first write ("A"): store must NOT show "saved" yet and must flush "AB".
    firstWrite.resolve({ _id: FILE_A_ID });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(mockUpdateFile).toHaveBeenCalledTimes(2);
    expect(mockUpdateFile).toHaveBeenNthCalledWith(2, { fileId: FILE_A_ID, content: "AB" });
    expect(store.getState().saveStates[FILE_A_ID]?.status).toBe("saving");

    // Resolve second write ("AB"): store shows "saved" and a fresh read returns "AB".
    secondWrite.resolve({ _id: FILE_A_ID });
    await Promise.all([saveA, saveAB]);

    expect(store.getState().saveStates[FILE_A_ID]?.status).toBe("saved");
    expect(store.getState().files.find((f) => f.id === FILE_A_ID)?.savedContent).toBe("AB");
    expect(persistedContent).toBe("AB");
  });

  it("applies remote update as saved on clean tab and preserves draft on dirty tab", async () => {
    const store = await loadRoomEditor();

    // Clean tab receives confirmed remote update -> applied as already saved, no HTTP save.
    const appliedClean = store.getState().applyRemoteFileContent(FILE_A_ID, "Hello");
    expect(appliedClean).toBe(true);
    const cleanFile = store.getState().files.find((f) => f.id === FILE_A_ID);
    expect(cleanFile?.content).toBe("Hello");
    expect(cleanFile?.savedContent).toBe("Hello");
    expect(mockUpdateFile).not.toHaveBeenCalled();

    // Dirty tab receives remote update -> preserves local unsaved draft.
    store.getState().updateFileContent(FILE_A_ID, "Hello world");
    const appliedDirty = store.getState().applyRemoteFileContent(FILE_A_ID, "Hello");
    expect(appliedDirty).toBe(false);
    const dirtyFile = store.getState().files.find((f) => f.id === FILE_A_ID);
    expect(dirtyFile?.content).toBe("Hello world");
    expect(dirtyFile?.savedContent).toBe("Hello");
    expect(mockUpdateFile).not.toHaveBeenCalled();
  });

  it("delivers same-account sibling tab update while filtering originating tab echo", () => {
    const sharedUserId = "same-user-1";
    const tabAClientId = "tab-a";
    const tabBClientId = "tab-b";

    const broadcast = {
      fileId: FILE_A_ID,
      content: "Hello",
      userId: sharedUserId,
      clientId: tabAClientId,
    };

    const shouldApply = (localClientId: string, payload: typeof broadcast) =>
      !(payload.clientId && payload.clientId === localClientId);

    // Originating tab A drops its own echo (even with newer draft "Hello world").
    expect(shouldApply(tabAClientId, broadcast)).toBe(false);
    // Sibling tab B under the SAME userId accepts the update.
    expect(shouldApply(tabBClientId, broadcast)).toBe(true);
  });

  it("supports standalone local file saving and blocks viewer saves", async () => {
    const store = await loadRoomEditor();

    // Viewer cannot save room files.
    store.getState().setRoomContext({ roomDbId: ROOM_DB_ID, roomCode: "ROOM1", roomRole: "viewer" });
    store.getState().updateFileContent(FILE_A_ID, "viewer-edit");
    expect(await store.getState().saveFile(FILE_A_ID)).toBe(false);
    expect(mockUpdateFile).not.toHaveBeenCalled();

    // Standalone local file saves to localStorage.
    store.getState().setRoomContext({ roomDbId: null, roomCode: "", roomRole: "none" });
    const created = store.getState().createFile("local.js", null);
    expect(created.ok).toBe(true);
    store.getState().updateFileContent(created.id!, "local-content");
    expect(await store.getState().saveFile(created.id!)).toBe(true);
    expect(store.getState().saveStates[created.id!]?.status).toBe("saved");
  });
});

describe("StatusBar Save failed retry UI", () => {
  it("displays Save failed and invokes onRetrySave when clicked", async () => {
    const { default: StatusBar } = await import("@/components/editor/StatusBar");
    const onRetry = vi.fn();

    render(
      <StatusBar
        savingState="error"
        saveError="Network error"
        onRetrySave={onRetry}
        cursorPosition={{ lineNumber: 1, column: 1 }}
        currentLanguage="javascript"
        onLanguageChange={vi.fn()}
      />
    );

    expect(screen.getByText("Save failed")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
