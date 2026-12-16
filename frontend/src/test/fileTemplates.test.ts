import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import { getStarterTemplate, isValidJavaClassName } from "@/components/editor/fileTemplates";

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
  globalThis.localStorage.clear();
});

describe("getStarterTemplate", () => {
  it("generates Java class templates matching exact filename stem and validates class names", () => {
    const main = getStarterTemplate("Main.java");
    expect(main.content).toContain("public class Main {");
    expect(main.content).toContain("public static void main(String[] args)");
    expect(main.selection).toEqual({
      startLineNumber: 3,
      startColumn: 9,
      endLineNumber: 3,
      endColumn: 9,
    });

    const solution = getStarterTemplate("Solution.java");
    expect(solution.content).toContain("public class Solution {");
    expect(solution.warning).toBeUndefined();

    expect(isValidJavaClassName("my-app")).toBe(false);
    expect(isValidJavaClassName("123App")).toBe(false);
    expect(isValidJavaClassName("class")).toBe(false);

    const invalid = getStarterTemplate("my-app.java");
    expect(invalid.content).toBe("");
    expect(invalid.warning).toContain("my-app");
  });

  it("generates templates and selections for all other runnable languages", () => {
    for (const ext of ["cpp", "cc", "cxx"]) {
      const tpl = getStarterTemplate(`prog.${ext}`);
      expect(tpl.content).toContain("#include <iostream>");
      expect(tpl.content).toContain("int main()");
      expect(tpl.content).toContain("return 0;");
      expect(tpl.selection?.startLineNumber).toBe(4);
    }

    const c = getStarterTemplate("prog.c");
    expect(c.content).toContain("#include <stdio.h>");
    expect(c.content).toContain("int main(void)");
    expect(c.content).toContain("return 0;");

    const py = getStarterTemplate("app.py");
    expect(py.content).toContain("def main():");
    expect(py.content).toContain("pass");
    expect(py.content).toContain('if __name__ == "__main__":');
    expect(py.selection).toEqual({
      startLineNumber: 2,
      startColumn: 5,
      endLineNumber: 2,
      endColumn: 9,
    });

    for (const ext of ["js", "mjs", "cjs", "jsx"]) {
      const js = getStarterTemplate(`app.${ext}`);
      expect(js.content).toContain('console.log("Hello from Ignis!");');
      expect(js.selection).toBeDefined();
    }

    const ts = getStarterTemplate("app.ts");
    expect(ts.content).toContain("const message: string = ");
    expect(ts.content).toContain("console.log(message);");

    const go = getStarterTemplate("main.go");
    expect(go.content).toContain("package main");
    expect(go.content).toContain("func main()");
    expect(go.content).not.toContain("import");

    const sh = getStarterTemplate("run.sh");
    expect(sh.content).toContain("#!/bin/sh");
    expect(sh.content).toContain("echo ");
  });

  it("preserves explicit empty content and leaves existing file contents untouched on reopen/rename", async () => {
    const { useEditorStore } = await import("@/store/editorStore");
    const store = useEditorStore;
    store.getState().setRoomContext({ roomDbId: null, roomCode: "", roomRole: "none" });

    // Explicit empty string skips starter template.
    const emptyRes = store.getState().createFile("Empty.java", null, "");
    expect(emptyRes.ok).toBe(true);
    expect(store.getState().files.find((f) => f.id === emptyRes.id)?.content).toBe("");

    // Unknown extension keeps existing fallback.
    const unknownRes = store.getState().createFile("notes.unknown");
    expect(store.getState().files.find((f) => f.id === unknownRes.id)?.content).toBe("// code your vision\n");

    // Reopening, renaming, and changing language preserve existing contents.
    const custom = store.getState().createFile("custom.js", null, "// my custom code\n");
    store.getState().openFile(custom.id!);
    store.getState().renameNode(custom.id!, "custom.py");
    store.getState().setFileLanguage(custom.id!, "plaintext");
    expect(store.getState().files.find((f) => f.id === custom.id)?.content).toBe("// my custom code\n");
  });
});
