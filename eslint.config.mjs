// ESLint flat config — T001 skeleton.
// T002+ may extend the rule set; the lint script entry point stays `eslint .`.
import eslint from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: ["dist/", "node_modules/", "coverage/", "test-results/", "playwright-report/"],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["scripts/**/*.mjs", "tests/oracle/**/*.mjs", "eslint.config.mjs"],
    languageOptions: { globals: globals.node },
  },
);
