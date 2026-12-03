import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FlatCompat } from "@eslint/eslintrc";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const compat = new FlatCompat({ baseDirectory: __dirname });
// Sentinel F5: `new PrismaClient(` only in the allowlisted files (also enforced by arch:guard).
const prismaClientAllowlist = Object.keys(
  JSON.parse(fs.readFileSync(path.join(__dirname, "scripts/prisma-client-allowlist.json"), "utf8")).files
);
// Multi-company phase 2: the unscoped client only in the allowlisted files (also enforced by arch:guard).
const unscopedPrismaAllowlist = Object.keys(
  JSON.parse(fs.readFileSync(path.join(__dirname, "scripts/unscoped-prisma-allowlist.json"), "utf8")).files
);
const config = [
  {
    ignores: [
      ".next/**",
      ".next-build/**",
      ".next-dev/**",
      ".next-dev-*/**",
      ".next-smoke/**",
      ".next-preflight/**",
      "coverage/**",
      "dist/**",
      "out/**",
      "next-env.d.ts"
    ]
  },
  ...compat.extends("next/core-web-vitals", "next/typescript"),
  {
    // Node QA helper scripts are CommonJS by design.
    files: ["scripts/**/*.cjs"],
    rules: {
      "@typescript-eslint/no-require-imports": "off"
    }
  },
  {
    files: ["**/*.{js,cjs,mjs,ts,tsx}"],
    ignores: prismaClientAllowlist,
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "NewExpression[callee.name='PrismaClient'], NewExpression[callee.property.name='PrismaClient']",
          message: "Do not create a PrismaClient here. Use the shared client from src/lib/prisma.ts (allowlist: scripts/prisma-client-allowlist.json)."
        }
      ]
    }
  },
  {
    files: ["**/*.{js,cjs,mjs,ts,tsx}"],
    ignores: [...unscopedPrismaAllowlist, "src/lib/db/unscoped.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["**/db/unscoped", "**/db/unscoped.ts", "@/lib/db/unscoped", "**/unscoped", "**/unscoped.ts", "./unscoped", "./unscoped.ts"],
              message: "The unscoped Prisma client skips the company scope. Use `prisma` from src/lib/prisma.ts (allowlist: scripts/unscoped-prisma-allowlist.json)."
            }
          ]
        }
      ]
    }
  },
  {
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "warn",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_"
        }
      ]
    }
  }
];

export default config;
