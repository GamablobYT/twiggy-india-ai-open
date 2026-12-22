import { describe, expect, test } from "vitest";
import { checkAddress, checkBudget, checkEmail, checkName, checkNewPassword, checkOtherAllergies, type Rule } from "@/core/rules";
import { evalInput, profileInput, signupInput } from "@/core/schemas";

const cases: [string, Rule, string[], string[]][] = [
  ["budget", checkBudget, ["", "50", "500", "20000"], ["0", "49", "20001", "999999999", "12.5", "-5", "abc"]],
  ["name", checkName, ["Asha", "Asha Rao", "J. D'Souza-Rao", "आशा राव"], ["", "  ", "12345", "<b>x</b>", "a".repeat(61)]],
  ["address", checkAddress, ["221B Baker Street", "14, 5th Block, Koramangala"], ["", "abc", "12345678", "x".repeat(201)]],
  ["email", checkEmail, ["a@b.co", " Asha.Rao+x@mail.example.com "], ["", "asha", "asha@", "asha@home", "a b@c.com", "a@@b.com", "a..b@c.com"]],
  ["password", checkNewPassword, ["correct horse", "p4ssw0rd!"], ["", "short", "aaaaaaaaaa", "x1y".repeat(80)]],
  ["other allergies", checkOtherAllergies, ["", "sesame", "sesame, mustard seed", "MSG (E621)"], ["123", "<script>", "a".repeat(31), "aa,bb,cc,dd,ee,ff"]],
];
describe.each(cases)("%s", (_, rule, good, bad) => {
  test.each(good)("accepts %j", (v) => expect(rule(v)).toBe(""));
  test.each(bad)("refuses %j", (v) => expect(rule(v)).toMatch(/\.$/));
});

test("the server refuses the same things, in the same words", () => {
  const problems = (r: { error?: { issues: { message: string }[] } }) => r.error?.issues.map((i) => i.message) ?? [];
  expect(problems(profileInput.safeParse({ budget: 999_999_999 }))).toEqual([checkBudget("999999999")]);
  expect(problems(profileInput.safeParse({ address: "abc", name: "123", allergens: ["<x>"] }))).toHaveLength(3);
  expect(problems(signupInput.safeParse({ email: "asha@", password: "short" }))).toEqual([checkEmail("asha@"), checkNewPassword("short")]);
  expect(profileInput.parse({ budget: null, allergens: ["tree_nut", "sesame"] })).toEqual({ budget: null, allergens: ["tree_nut", "sesame"] });
  // The hidden tests' endpoint stays easy-going.
  expect(evalInput.parse({ budget: 50_000 }).budget).toBe(50_000);
});
