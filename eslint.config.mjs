import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

/**
 * Design guardrails (components/ui/README.md): warnings, so old screens still
 * pass while they are restyled, but new drift shows up in the editor.
 * Each pattern is checked in plain strings and template literals.
 */
const DESIGN_RULES = [
  [/text-\[(?:8|8\.5|9|9\.5|10|10\.5|11)px\]/.source, "Text under 12px is not readable: use text-caption (12.5px) or larger."],
  // The selector parser cannot take a "/" inside a regex: the slash is written \x2F.
  ["text-black\\x2F", "Use the ink greys (text-ink, text-ink-2, text-ink-3, text-ink-4), not text-black/NN."],
  [/bg-\[#1c1c1a\]/.source, "Use <Button variant=\"primary\"> or bg-ink, not a hard-coded colour."],
  [/from-rose-500 to-violet-600/.source, "No gradient buttons: the rose→violet gradient belongs to LogoMark/Avatar only. Use variant=\"accent\" for AI actions."],
].flatMap(([re, message]) => [
  { selector: `Literal[value=/${re}/]`, message },
  { selector: `TemplateElement[value.raw=/${re}/]`, message },
]);

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    files: ["app/**/*.{ts,tsx}", "components/**/*.{ts,tsx}"],
    // The kit defines these on purpose; the editor timeline and thumbnails use tiny labels inside fixed-size lanes and dots.
    ignores: [
      "components/ui/**",
      "components/editor/Timeline.tsx",
      "components/editor/Editor.tsx",
      "components/editor/GenerateModal.tsx",
      "components/editor/shared.tsx",
    ],
    rules: {
      "no-restricted-syntax": ["warn", ...DESIGN_RULES],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // The desktop app's bundles and downloaded tools.
    "desktop/dist/**",
    "desktop/vendor/**",
  ]),
]);

export default eslintConfig;
