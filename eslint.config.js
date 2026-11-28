import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["**/dist/**", "**/node_modules/**", "**/.turbo/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // The shared root entry is imported by the web app: it must never pull in the queue stack.
    files: ["packages/shared/src/**/*.ts"],
    ignores: ["packages/shared/src/queue.ts", "packages/shared/src/**/*.test.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["bullmq", "bullmq/*", "ioredis", "ioredis/*"], message: "Only packages/shared/src/queue.ts (the ./queue subpath) may import the queue stack." },
            { group: ["**/queue", "**/queue.js"], message: "Do not import the queue module from the shared root entry." },
          ],
        },
      ],
    },
  },
  {
    // Plain Node scripts (test tooling): declare the Node globals they use.
    files: ["scripts/**/*.mjs"],
    languageOptions: {
      globals: { process: "readonly", setTimeout: "readonly", fetch: "readonly", URL: "readonly" },
    },
  },
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "no-console": "error",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
    },
  },
);
