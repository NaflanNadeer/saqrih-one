import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["**/dist/**", "**/node_modules/**", "**/coverage/**", "**/.next/**", "**/next-env.d.ts", "**/.expo/**", "apps/api-vercel/bundle.js"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.ts"],
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "no-console": "error",
    },
  },
  {
    files: ["scripts/**/*.mjs", "apps/api/scripts/**/*.mjs", "apps/web/test/**/*.mjs", "apps/mobile/**/*.mjs"],
    languageOptions: {
      globals: { process: "readonly", console: "readonly", URL: "readonly", URLSearchParams: "readonly", Buffer: "readonly", fetch: "readonly", setTimeout: "readonly", FormData: "readonly", Blob: "readonly" },
    },
    rules: { "no-console": "off" },
  },
);
