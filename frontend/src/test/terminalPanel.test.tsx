import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import TerminalPanel from "@/components/editor/TerminalPanel";

describe("TerminalPanel faithful inert output and stdin", () => {
  it("concatenates stdout chunks without adding newlines and renders HTML literally", () => {
    render(
      <TerminalPanel
        height={240}
        isRunning={false}
        onClear={vi.fn()}
        stdinValue="7 5"
        onStdinChange={vi.fn()}
        lines={[
          { type: "stdout", text: "1" },
          { type: "stdout", text: "2" },
          { type: "stdout", text: "  <b>hi</b><script>alert(1)</script>\n\nline\nline · 🚀" },
        ]}
        lastExecution={{ status: "ok", exitCode: 0, durationMs: 42 }}
      />
    );

    const stdout = screen.getByTestId("terminal-stdout");
    expect(stdout.textContent).toBe("12  <b>hi</b><script>alert(1)</script>\n\nline\nline · 🚀");
    expect(stdout.querySelector("b")).toBeNull();
    expect(stdout.querySelector("script")).toBeNull();
    expect(screen.getByTestId("execution-status").textContent).toContain("Success (exit 0)");
  });

  it("renders pre-supplied stdin input box and notifies on change", () => {
    const onStdinChange = vi.fn();
    render(
      <TerminalPanel
        height={240}
        isRunning={false}
        onClear={vi.fn()}
        stdinValue=""
        onStdinChange={onStdinChange}
        lines={[]}
        lastExecution={{ status: "ok", exitCode: 0 }}
      />
    );

    const textarea = screen.getByLabelText(/program input \(stdin\)/i);
    fireEvent.change(textarea, { target: { value: "7 5" } });
    expect(onStdinChange).toHaveBeenCalledWith("7 5");
    expect(screen.getByTestId("execution-status").textContent).toContain("Success — no output (exit 0)");
  });
});
