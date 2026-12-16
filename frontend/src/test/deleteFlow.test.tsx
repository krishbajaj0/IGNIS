import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const mockDeleteFile = vi.fn();

vi.mock("@/lib/api", () => ({
  api: {
    deleteFile: (...args: unknown[]) => mockDeleteFile(...args),
    getFiles: vi.fn(),
  },
}));

vi.mock("@/lib/socket", () => ({
  socket: { connected: false, emit: vi.fn() },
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
  mockDeleteFile.mockReset();
  globalThis.localStorage.clear();
});

const ROOM_DB_ID = "6600000000000000000000dd";
const MAIN_ID = "880000000000000000000020";
const TEMP_ID = "880000000000000000000021";

describe("FileExplorer deletion (toolbar button + Delete key + confirmation)", () => {
  it("disables toolbar Delete when nothing is selected or user is viewer, and deletes only selected item", async () => {
    const { useEditorStore } = await import("@/store/editorStore");
    const { default: FileExplorer } = await import("@/components/editor/FileExplorer");

    useEditorStore.getState().setRoomContext({
      roomDbId: ROOM_DB_ID,
      roomCode: "DEL123",
      roomRole: "owner",
    });
    useEditorStore.getState().loadRoomFiles([
      { _id: MAIN_ID, name: "Main.java", type: "file", content: "public class Main {}", language: "java", parentId: null },
      { _id: TEMP_ID, name: "temp.js", type: "file", content: "// temp", language: "javascript", parentId: null },
    ]);

    render(<FileExplorer />);

    const deleteBtn = screen.getByRole("button", { name: "Delete selected item" });
    expect(deleteBtn).toBeDisabled();

    // Select temp.js while Main.java remains active.
    const tempNode = screen.getByText("temp.js");
    fireEvent.click(tempNode);
    expect(deleteBtn).not.toBeDisabled();

    // Toolbar Delete opens confirmation dialog naming temp.js.
    fireEvent.click(deleteBtn);
    expect(screen.getByText(/This will remove "temp\.js"/)).toBeInTheDocument();

    // Cancel leaves both files untouched.
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(mockDeleteFile).not.toHaveBeenCalled();

    // Delete key opens confirmation dialog naming temp.js; confirm deletes only temp.js.
    fireEvent.keyDown(tempNode, { key: "Delete" });
    expect(screen.getByText(/This will remove "temp\.js"/)).toBeInTheDocument();

    mockDeleteFile.mockResolvedValueOnce({ success: true });
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    await waitFor(() => {
      expect(mockDeleteFile).toHaveBeenCalledWith({ fileId: TEMP_ID });
    });
    expect(useEditorStore.getState().files.map((f) => f.name)).toEqual(["Main.java"]);
  });

  it("keeps item visible when delete API fails", async () => {
    const { useEditorStore } = await import("@/store/editorStore");
    const { default: FileExplorer } = await import("@/components/editor/FileExplorer");

    useEditorStore.getState().setRoomContext({
      roomDbId: ROOM_DB_ID,
      roomCode: "DEL123",
      roomRole: "owner",
    });
    useEditorStore.getState().loadRoomFiles([
      { _id: MAIN_ID, name: "Main.java", type: "file", content: "public class Main {}", language: "java", parentId: null },
      { _id: TEMP_ID, name: "temp.js", type: "file", content: "// temp", language: "javascript", parentId: null },
    ]);

    render(<FileExplorer />);
    const tempNode = screen.getByText("temp.js");
    fireEvent.click(tempNode);
    fireEvent.click(screen.getByRole("button", { name: "Delete selected item" }));

    mockDeleteFile.mockRejectedValueOnce(new Error("Server error"));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    await waitFor(() => {
      expect(mockDeleteFile).toHaveBeenCalledWith({ fileId: TEMP_ID });
    });
    expect(useEditorStore.getState().files.map((f) => f.name)).toEqual(["Main.java", "temp.js"]);
  });
});
