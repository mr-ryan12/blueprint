import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

export default defineConfig([
  globalIgnores([
    ".react-router/",
    ".yarn/",
    "app/generated/",
    "build/",
    "coverage/",
    "playwright-report/",
    "test-results/",
    "workspace/",
  ]),
  {
    files: ["**/*.{js,ts,tsx}"],
    extends: [js.configs.recommended],
  },
  {
    files: ["**/*.{ts,tsx}"],
    extends: [tseslint.configs.recommended],
  },
  {
    files: ["app/**/*.{ts,tsx}"],
    extends: [reactHooks.configs.flat.recommended],
    languageOptions: { globals: globals.browser },
  },
  {
    files: [
      "*.{js,ts}",
      "prisma/**/*.ts",
      "server/**/*.ts",
      "scripts/**/*.ts",
      "tests/**/*.{ts,tsx}",
    ],
    languageOptions: { globals: globals.node },
  },
  {
    files: ["tests/component/**/*.tsx"],
    languageOptions: { globals: globals.browser },
  },
]);
