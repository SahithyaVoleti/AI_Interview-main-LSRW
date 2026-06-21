export type CodingTestCase = {
  input?: string | number | unknown[] | Record<string, unknown>;
  output?: string;
  expected?: string;
  visibility?: string;
};

export type CodingProblem = {
  id: number;
  title: string;
  description: string;
  type?: "stdin" | "function";
  function_name?: string;
  difficulty?: number | string;
  test_cases?: CodingTestCase[];
  testCases?: CodingTestCase[];
};

export function normalizeCodingProblem(raw: Record<string, unknown>): CodingProblem {
  const test_cases = ((raw.test_cases || raw.testCases || []) as CodingTestCase[]).map((tc) => ({
    ...tc,
    output: tc.output ?? tc.expected,
    expected: tc.expected ?? tc.output,
  }));

  return {
    ...(raw as CodingProblem),
    type: (raw.type as CodingProblem["type"]) || "stdin",
    test_cases,
  };
}

export function getCodingStarterTemplate(
  language: string,
  problem?: Pick<CodingProblem, "type" | "function_name" | "title"> | null
): string {
  const lang = language.toLowerCase();
  const problemType = problem?.type || "stdin";
  const fn = problem?.function_name || "solution";

  if (problemType === "function") {
    if (lang === "python" || lang === "python3") {
      return `def ${fn}(*args):\n    # TODO: implement\n    pass\n`;
    }
    if (lang === "javascript" || lang === "nodejs") {
      return `function ${fn}(...args) {\n  // TODO: implement\n}\n`;
    }
    if (lang === "java") {
      return `public class Main {\n    public static Object ${fn}() {\n        // TODO: implement\n        return null;\n    }\n}\n`;
    }
  }

  if (lang === "python" || lang === "python3") {
    return `import sys\n\ndef solve(data: str) -> None:\n    """Read stdin, print the answer. Problem: ${problem?.title || "coding challenge"}"""\n    # Example: nums = data.split()  or  n = int(data)\n    pass\n\nif __name__ == "__main__":\n    solve(sys.stdin.read().strip())\n`;
  }
  if (lang === "javascript" || lang === "nodejs") {
    return `const fs = require('fs');\nconst input = fs.readFileSync(0, 'utf8').trim();\n// Read input, print the answer\n`;
  }
  if (lang === "java") {
    return `import java.util.*;\n\npublic class Main {\n    public static void main(String[] args) {\n        Scanner sc = new Scanner(System.in);\n        // Read input, print the answer\n    }\n}\n`;
  }
  if (lang === "c" || lang === "cpp" || lang === "c++") {
    return `#include <iostream>\nusing namespace std;\n\nint main() {\n    // Read input, print the answer\n    return 0;\n}\n`;
  }

  return "";
}

export function formatTestCaseInput(input: CodingTestCase["input"]): string {
  if (Array.isArray(input)) return input.join(" ");
  if (input === null || input === undefined) return "";
  return String(input);
}

export function formatTestCaseOutput(tc: CodingTestCase): string {
  return String(tc.expected ?? tc.output ?? "");
}
