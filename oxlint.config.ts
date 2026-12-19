import effect from "@mpsuesser/oxlint-plugin-effect";
import { defineConfig } from "oxlint";

export default defineConfig({
  plugins: ["typescript"],
  jsPlugins: [...effect.configs.recommended.jsPlugins],
  rules: {
    "effect/avoid-non-null-assertion": "error",
    "effect/no-chained-type-assertions": "error",
    "effect/no-module-mocking": "error",
    "typescript/no-explicit-any": "error",
    "typescript/consistent-type-assertions": ["error", { assertionStyle: "never" }],
    "no-unused-vars": [
      "error",
      {
        argsIgnorePattern: "^_",
        varsIgnorePattern: "^_",
        caughtErrorsIgnorePattern: "^_",
        destructuredArrayIgnorePattern: "^_",
      },
    ],
  },
  overrides: [
    {
      // Vendored shadcn-effect registry components (`shadcn add`): their generic element
      // parameters need casts the app code may not use. Restyle them freely; keep them typed.
      files: ["src/ui/components/ui/**"],
      rules: {
        "typescript/no-explicit-any": "off",
        "typescript/consistent-type-assertions": "off",
        "effect/no-chained-type-assertions": "off",
      },
    },
  ],
  ignorePatterns: ["node_modules", "dist", ".alchemy", ".auto-state", "repos", "packages"],
});
