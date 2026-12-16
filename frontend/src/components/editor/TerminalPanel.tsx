import { Trash2 } from "lucide-react";

export type ExecutionStatus =
  | "ok"
  | "compile_error"
  | "runtime_error"
  | "timeout"
  | "output_limit"
  | "toolchain_missing"
  | "busy";

export type TerminalLine = {
  type: "stdout" | "stderr" | "status";
  text: string;
};

export type ExecutionMeta = {
  status: ExecutionStatus;
  exitCode: number;
  durationMs?: number;
  fileName?: string;
  language?: string;
};

type TerminalPanelProps = {
  height: number;
  lines: TerminalLine[];
  isRunning: boolean;
  onClear: () => void;
  stdinValue?: string;
  onStdinChange?: (value: string) => void;
  lastExecution?: ExecutionMeta | null;
};

function formatStatusLabel(meta: ExecutionMeta, hasOutput: boolean): { label: string; className: string } {
  switch (meta.status) {
    case "ok":
      return {
        label: hasOutput
          ? `Success (exit ${meta.exitCode})`
          : `Success — no output (exit ${meta.exitCode})`,
        className: "text-emerald-400 border-emerald-500/40 bg-emerald-500/10",
      };
    case "compile_error":
      return {
        label: `Compile error (exit ${meta.exitCode})`,
        className: "text-amber-400 border-amber-500/40 bg-amber-500/10",
      };
    case "runtime_error":
      return {
        label: `Runtime error (exit ${meta.exitCode})`,
        className: "text-red-400 border-red-500/40 bg-red-500/10",
      };
    case "timeout":
      return {
        label: "Timed out",
        className: "text-orange-400 border-orange-500/40 bg-orange-500/10",
      };
    case "output_limit":
      return {
        label: "Output limit exceeded",
        className: "text-orange-400 border-orange-500/40 bg-orange-500/10",
      };
    case "toolchain_missing":
      return {
        label: "Toolchain unavailable",
        className: "text-red-400 border-red-500/40 bg-red-500/10",
      };
    case "busy":
      return {
        label: "Runner busy",
        className: "text-amber-400 border-amber-500/40 bg-amber-500/10",
      };
  }
}

export default function TerminalPanel({
  height,
  lines,
  isRunning,
  onClear,
  stdinValue = "",
  onStdinChange,
  lastExecution = null,
}: TerminalPanelProps) {
  // Concatenate consecutive stdout/stderr chunks directly so prints without
  // trailing newlines stay on the same line, preserving exact whitespace & Unicode.
  const stdoutText = lines
    .filter((line) => line.type === "stdout")
    .map((line) => line.text)
    .join("");
  const stderrText = lines
    .filter((line) => line.type === "stderr")
    .map((line) => line.text)
    .join("");
  const statusLines = lines.filter((line) => line.type === "status");
  const hasOutput = stdoutText.length > 0 || stderrText.length > 0;
  const statusInfo = lastExecution ? formatStatusLabel(lastExecution, hasOutput) : null;

  return (
    <div
      className="border-t border-border bg-[#111] text-sm font-mono flex flex-col"
      style={{ height }}
    >
      <div className="px-3 py-1.5 border-b border-border text-xs text-muted-foreground flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <span>{isRunning ? "Terminal — Running..." : "Terminal"}</span>
          {!isRunning && statusInfo && (
            <span
              data-testid="execution-status"
              className={`px-2 py-0.5 rounded border text-[11px] leading-tight whitespace-nowrap ${statusInfo.className}`}
            >
              {statusInfo.label}
              {typeof lastExecution?.durationMs === "number" && lastExecution.durationMs > 0
                ? ` · ${lastExecution.durationMs}ms`
                : ""}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={onClear}
          className="p-1 rounded hover:bg-ignis-surface-hover transition-colors"
          title="Clear terminal"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="flex flex-1 min-h-0 overflow-hidden">
        {/* Output pane — rendered as inert plain text inside <pre> */}
        <div className="flex-1 min-w-0 overflow-auto px-3 py-2 text-xs leading-relaxed">
          {lines.length === 0 && !lastExecution && (
            <p className="text-muted-foreground">Ignis terminal ready.</p>
          )}
          {statusLines.map((line, index) => (
            <div key={index} className="text-emerald-400/90 mb-1">
              {line.text}
            </div>
          ))}
          {stdoutText.length > 0 && (
            <pre
              data-testid="terminal-stdout"
              className="whitespace-pre-wrap break-words text-neutral-100 m-0 font-mono"
            >
              {stdoutText}
            </pre>
          )}
          {stderrText.length > 0 && (
            <pre
              data-testid="terminal-stderr"
              className="whitespace-pre-wrap break-words text-red-400 m-0 mt-1 font-mono"
            >
              {stderrText}
            </pre>
          )}
          {!isRunning && lastExecution?.status === "ok" && !hasOutput && (
            <p className="text-muted-foreground italic mt-1">(no output)</p>
          )}
        </div>

        {/* Pre-supplied stdin pane */}
        {onStdinChange && (
          <div className="w-64 border-l border-border flex flex-col bg-[#0d0d0d] shrink-0">
            <label
              htmlFor="ignis-program-stdin"
              className="px-2.5 py-1.5 border-b border-border text-[11px] text-muted-foreground"
            >
              Program input (stdin)
              <span className="block text-[10px] opacity-75">Pre-supplied; closed after send</span>
            </label>
            <textarea
              id="ignis-program-stdin"
              value={stdinValue}
              onChange={(event) => onStdinChange(event.target.value)}
              placeholder={"7 5"}
              spellCheck={false}
              className="flex-1 w-full resize-none bg-transparent px-2.5 py-2 text-xs font-mono text-neutral-100 outline-none placeholder:text-neutral-600"
            />
          </div>
        )}
      </div>
    </div>
  );
}
