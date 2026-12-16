import { getLanguageFromExtension } from "@/components/editor/fileExplorerUtils";

export type TemplateSelection = {
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
};

export type FileTemplate = {
  content: string;
  selection?: TemplateSelection;
  warning?: string;
};

const JAVA_KEYWORDS = new Set([
  "abstract", "assert", "boolean", "break", "byte", "case", "catch", "char",
  "class", "const", "continue", "default", "do", "double", "else", "enum",
  "extends", "final", "finally", "float", "for", "goto", "if", "implements",
  "import", "instanceof", "int", "interface", "long", "native", "new", "package",
  "private", "protected", "public", "return", "short", "static", "strictfp",
  "super", "switch", "synchronized", "this", "throw", "throws", "transient",
  "try", "void", "volatile", "while", "true", "false", "null", "var", "record",
  "sealed", "permits", "yield",
]);

function getExtension(fileName: string): string {
  const parts = fileName.split(".");
  return parts.length < 2 ? "" : parts[parts.length - 1].toLowerCase();
}

function getFileStem(fileName: string): string {
  const lastDot = fileName.lastIndexOf(".");
  return lastDot > 0 ? fileName.slice(0, lastDot) : fileName;
}

export function isValidJavaClassName(name: string): boolean {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) && !JAVA_KEYWORDS.has(name);
}

export function getStarterTemplate(fileName: string, languageOverride?: string): FileTemplate {
  const ext = getExtension(fileName);
  const language = (languageOverride || getLanguageFromExtension(ext)).toLowerCase();

  switch (language) {
    case "java": {
      const stem = getFileStem(fileName.trim());
      if (!isValidJavaClassName(stem)) {
        return {
          content: "",
          warning: `"${stem}" is not a legal Java class name, so the Java starter template was skipped.`,
        };
      }
      return {
        content: [
          `public class ${stem} {`,
          "    public static void main(String[] args) {",
          "        ",
          "    }",
          "}",
          "",
        ].join("\n"),
        selection: {
          startLineNumber: 3,
          startColumn: 9,
          endLineNumber: 3,
          endColumn: 9,
        },
      };
    }

    case "cpp":
      return {
        content: [
          "#include <iostream>",
          "",
          "int main() {",
          "    ",
          "    return 0;",
          "}",
          "",
        ].join("\n"),
        selection: {
          startLineNumber: 4,
          startColumn: 5,
          endLineNumber: 4,
          endColumn: 5,
        },
      };

    case "c":
      return {
        content: [
          "#include <stdio.h>",
          "",
          "int main(void) {",
          "    ",
          "    return 0;",
          "}",
          "",
        ].join("\n"),
        selection: {
          startLineNumber: 4,
          startColumn: 5,
          endLineNumber: 4,
          endColumn: 5,
        },
      };

    case "python":
      return {
        content: [
          "def main():",
          "    pass",
          "",
          "",
          'if __name__ == "__main__":',
          "    main()",
          "",
        ].join("\n"),
        selection: {
          startLineNumber: 2,
          startColumn: 5,
          endLineNumber: 2,
          endColumn: 9,
        },
      };

    case "javascript": {
      const content = 'console.log("Hello from Ignis!");\n';
      return {
        content,
        selection: {
          startLineNumber: 1,
          startColumn: 14,
          endLineNumber: 1,
          endColumn: 31,
        },
      };
    }

    case "typescript": {
      const content = [
        'const message: string = "Hello from Ignis!";',
        "console.log(message);",
        "",
      ].join("\n");
      return {
        content,
        selection: {
          startLineNumber: 1,
          startColumn: 26,
          endLineNumber: 1,
          endColumn: 43,
        },
      };
    }

    case "go":
      return {
        content: [
          "package main",
          "",
          "func main() {",
          "\t",
          "}",
          "",
        ].join("\n"),
        selection: {
          startLineNumber: 4,
          startColumn: 2,
          endLineNumber: 4,
          endColumn: 2,
        },
      };

    case "shell":
      return {
        content: ["#!/bin/sh", 'echo "Hello from Ignis!"', ""].join("\n"),
      };

    case "html":
      return {
        content: [
          "<!doctype html>",
          '<html lang="en">',
          "  <head>",
          '    <meta charset="UTF-8" />',
          `    <title>${getFileStem(fileName)}</title>`,
          "  </head>",
          "  <body>",
          "    ",
          "  </body>",
          "</html>",
          "",
        ].join("\n"),
        selection: {
          startLineNumber: 8,
          startColumn: 5,
          endLineNumber: 8,
          endColumn: 5,
        },
      };

    case "css":
      return {
        content: "/* styles */\n",
      };

    case "json":
      return {
        content: "{\n  \n}\n",
        selection: {
          startLineNumber: 2,
          startColumn: 3,
          endLineNumber: 2,
          endColumn: 3,
        },
      };

    default:
      return {
        content: "// code your vision\n",
      };
  }
}
