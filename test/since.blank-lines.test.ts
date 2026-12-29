import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { branchFromMain, writeRules } from "./git.helpers.ts";
import { evidence } from "./linked-tests.helpers.ts";
import { blocked, incomplete, noRunner, rule } from "./repository.helpers.ts";
import { approval, checkSinceMain, edit, review, terminal } from "./since.helpers.ts";

const source = `import { price } from "./price.ts";
const cart = [price];
vi.mock("./price.ts");
const tick = /\`/u;
const label = \`first
second\`;
beforeEach(() => {
  cart.push(1);
});
const total = () => {
  return cart.length;
};
test("undo", () => {
  const before = total();
  expect(before).toBe(1);
});
test("redo", () => {
  expect(total()).toBe(2);
});
`;
const spaced = source.replaceAll(";\n", ";\n\n  \n").replaceAll("{\n", "{\n\n");
const docblock = `/**
 * @jest-environment
 * jsdom
 */
${source}`;
const markup = `const view = <p>
  one
</p>;
${source}`;
const inTemplate = edit(source, "first\n", "first\n\n");

test("blank lines in a linked test file need approval only where they can change it or in a protected file", () => {
  const cases = [
    { id: "added", link: "#undo", before: source, after: spaced, isFlagged: false },
    { id: "added-whole", link: "", before: source, after: spaced, isFlagged: false },
    { id: "removed", link: "#undo", before: spaced, after: source, isFlagged: false },
    { id: "template", link: "#undo", before: source, after: inTemplate },
    { id: "template-whole", link: "", before: source, after: inTemplate },
    { id: "docblock", link: "", before: docblock, after: edit(docblock, "environment\n", "environment\n\n") },
    { id: "no-break-space", link: "#undo", before: markup, after: edit(markup, "one\n", "one\n\u00A0\n") },
    { id: "with-edit", link: "#undo", before: source, after: edit(spaced, "toBe(1)", "toBe(3)") },
    { id: "indented", link: "#undo", before: source, after: edit(source, "  expect(before)", "expect(before)") },
  ].map((item, index) => ({ isFlagged: true, ...item, at: `${item.id} rules.toml:${4 * (index + 1)}` }));
  const file = (id: string) => `${id}.test.tsx`;
  const root = branchFromMain({
    "rules.toml":
      cases.map(({ id, link }) => evidence(id, "block", file(id) + link)).join("") +
      rule("protected", "block", `unchanged = ["${file("added")}"]`),
    ...Object.fromEntries(cases.map(({ id, before }) => [file(id), before])),
  });
  for (const { id, after } of cases) writeFileSync(join(root, file(id)), after);
  const flagged = cases.filter(({ isFlagged }) => isFlagged);
  assert.deepEqual(
    checkSinceMain(root),
    blocked(
      flagged.map(({ id, at }) => approval(at, `test "${file(id)}" changed`)).join("") +
        approval(`protected rules.toml:${4 * (cases.length + 1)}`, `file "${file("added")}" changed`) +
        cases.map(({ id, at }) => `${at} test "${file(id)}" ${noRunner}`).join(""),
    ),
  );
});

test("blank lines added after an approval do not reopen it", terminal, () => {
  const file = "cart.test.ts";
  const linked = evidence("undo", "block", `${file}#undo`) + evidence("whole", "block", file);
  const root = branchFromMain({ "rules.toml": linked, [file]: source });
  const write = (text: string) => {
    writeFileSync(join(root, file), edit(text, "toBe(1)", "toBe(3)"));
  };
  writeRules(root, linked, evidence("added", "block", `${file}#undo`));
  write(source);
  assert.equal(review(root, "approve", "approve", "approve").code, 0);
  const unchecked = ["undo rules.toml:4", "whole rules.toml:8", "added rules.toml:12"]
    .map((at) => `${at} test "${file}" ${noRunner}`)
    .join("");
  assert.deepEqual(checkSinceMain(root), incomplete(unchecked));
  write(spaced);
  assert.deepEqual(checkSinceMain(root), incomplete(unchecked));
  write(inTemplate);
  assert.deepEqual(
    checkSinceMain(root),
    blocked(
      approval("undo rules.toml:4", `test "${file}" changed`) +
        approval("whole rules.toml:8", `test "${file}" changed`) +
        approval("added rules.toml:9", "block rule added") +
        unchecked,
    ),
  );
});
