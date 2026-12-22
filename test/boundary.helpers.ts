import { toml } from "./repository.helpers.ts";

export const boundary = (id: string, level: string, from: string, ...cannotImport: string[]) =>
  toml(
    `[${id}]`,
    'promise = "p"',
    `level = "${level}"`,
    `boundary = { from = "${from}", cannot-import = ${JSON.stringify(cannotImport)} }`,
  );
const linked = (key: string) => (id: string, level: string, link: string) =>
  toml(`[${id}]`, 'promise = "p"', `level = "${level}"`, `boundary = { ${key} = "${link}" }`);
export const owned = linked("owner");
export const derived = linked("derived");
export const worksOut = (at: string, name: string, owner: string, more = "") =>
  `warn ${at} works out its own "${name}" (fix: use "${name}" from "${owner}")${more}\n`;
export const changes = (at: string, name: string, owner: string, more = "") =>
  `${at} changes "${name}" owned by "${owner}" (fix: change it through "${owner}")${more}\n`;
export const imports = (at: string, target: string, more = "") =>
  `${at} imports ${target} (fix: remove this import)${more}\n`;
export const matchesNothing = (at: string, entry: string) =>
  `${at} boundary "${entry}" matches no files (fix: create the file or correct the link)\n`;

export const aliasedProject = (source: string) => ({
  "tsconfig.json": JSON.stringify({
    compilerOptions: {
      strict: true,
      jsx: "preserve",
      module: "ESNext",
      moduleResolution: "bundler",
      paths: { "@/*": ["./src/*"] },
    },
    include: ["src"],
  }),
  "src/paths.ts": source,
});
