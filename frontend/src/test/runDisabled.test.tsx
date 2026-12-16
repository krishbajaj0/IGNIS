import { describe, it, expect, vi, beforeAll } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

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

describe("EditorNavbar Run control", () => {
  it("disables Run button, exposes accessible reason, and blocks clicks", async () => {
    const { default: EditorNavbar } = await import("@/components/editor/EditorNavbar");
    const onRunCode = vi.fn();
    const reason = "Code execution is temporarily unavailable.";

    render(
      <MemoryRouter>
        <EditorNavbar
          roomCode="ROOM1"
          onlineMembers={[]}
          onOpenRooms={vi.fn()}
          onShareRoom={vi.fn()}
          onToggleTerminal={vi.fn()}
          onRunCode={onRunCode}
          onCopyRoomCode={vi.fn()}
          isRunDisabled
          runDisabledReason={reason}
        />
      </MemoryRouter>
    );

    const runButton = screen.getByRole("button", { name: /run/i });
    expect(runButton).toBeDisabled();
    expect(runButton).toHaveAttribute("aria-describedby", "run-disabled-reason");
    expect(screen.getByText(reason)).toBeInTheDocument();

    fireEvent.click(runButton);
    expect(onRunCode).not.toHaveBeenCalled();
  });
});
