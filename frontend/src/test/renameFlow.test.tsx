import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

const mockUpdateFile = vi.fn();

vi.mock("@/lib/api", () => ({
  api: {
    updateFile: (...args: unknown[]) => mockUpdateFile(...args),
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
  mockUpdateFile.mockReset();
  globalThis.localStorage.clear();
});

describe("File and folder rename behavior", () => {
  it("supports case-only rename, extension language update, validation, and subtree preservation", async () => {
    const { useEditorStore } = await import("@/store/editorStore");
    const store = useEditorStore;

    store.getState().setRoomContext({ roomDbId: null, roomCode: "", roomRole: "none" });
    store.getState().loadRoomFiles([
      { _id: "f1", name: "main.java", type: "file", content: "public class Main {}", language: "java", parentId: null },
      { _id: "d1", name: "src", type: "folder", parentId: null },
      { _id: "f2", name: "app.js", type: "file", content: "console.log(1)", language: "javascript", parentId: "d1" },
      { _id: "f3", name: "main.java", type: "file", content: "// nested", language: "java", parentId: "d1" },
    ]);

    // Case-only rename preserves unsaved draft, id, parent, and active tab.
    store.getState().updateFileContent("f1", "public class Main { /* draft */ }");
    expect(store.getState().renameNode("f1", "  Main.java  ").ok).toBe(true);
    const renamed = store.getState().files.find((f) => f.id === "f1");
    expect(renamed?.name).toBe("Main.java");
    expect(renamed?.content).toBe("public class Main { /* draft */ }");
    expect(renamed?.savedContent).toBe("public class Main {}");
    expect(store.getState().activeFileId).toBe("f1");

    // Same name in different folder allowed; sibling duplicate rejected case-insensitively.
    expect(store.getState().renameNode("f2", "MAIN.JAVA").ok).toBe(false);
    expect(store.getState().renameNode("f1", ".").ok).toBe(false);
    expect(store.getState().renameNode("f1", "..").ok).toBe(false);
    expect(store.getState().renameNode("f1", "a/b.java").ok).toBe(false);

    // Changing extension updates editor language.
    expect(store.getState().renameNode("f2", "app.py").ok).toBe(true);
    expect(store.getState().files.find((f) => f.id === "f2")?.language).toBe("python");

    // Renaming a folder preserves its children's parentId.
    expect(store.getState().renameNode("d1", "source").ok).toBe(true);
    expect(store.getState().files.find((f) => f.id === "f2")?.parentId).toBe("d1");
  });

  it("preserves unsaved local text when syncRoomFiles applies a remote rename", async () => {
    const { useEditorStore } = await import("@/store/editorStore");
    const store = useEditorStore;

    store.getState().loadRoomFiles([
      { _id: "f1", name: "main.java", type: "file", content: "old", language: "java", parentId: null },
    ]);
    store.getState().updateFileContent("f1", "unsaved local draft");

    store.getState().syncRoomFiles([
      { _id: "f1", name: "Main.java", type: "file", content: "old", language: "java", parentId: null },
    ]);

    const file = store.getState().files.find((f) => f.id === "f1");
    expect(file?.name).toBe("Main.java");
    expect(file?.content).toBe("unsaved local draft");
    expect(file?.savedContent).toBe("old");
  });

  it("opens rename on F2 with basename selected and cancels on Escape without updating", async () => {
    const { useEditorStore } = await import("@/store/editorStore");
    const { default: FileExplorer } = await import("@/components/editor/FileExplorer");

    useEditorStore.getState().setRoomContext({
      roomDbId: "6600000000000000000000aa",
      roomCode: "ROOM1",
      roomRole: "owner",
    });
    useEditorStore.getState().loadRoomFiles([
      { _id: "880000000000000000000001", name: "main.java", type: "file", content: "code", language: "java", parentId: null },
    ]);

    render(<FileExplorer />);
    const fileItem = screen.getByText("main.java");
    fireEvent.click(fileItem);
    fireEvent.keyDown(fileItem, { key: "F2" });

    const input = screen.getByRole("textbox", { name: /rename main\.java/i }) as HTMLInputElement;
    expect(input.value).toBe("main.java");
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(4); // "main" basename selected

    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: /rename main\.java/i })).toBeNull();
    expect(mockUpdateFile).not.toHaveBeenCalled();
  });
});
