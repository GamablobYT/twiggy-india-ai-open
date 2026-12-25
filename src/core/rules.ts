// What people may type into their profile. The forms and the server both use these,
// so a form never accepts something the server refuses. Each rule returns what is
// wrong, in words for the user, or "" when the value is fine.

export type Rule = (value: string) => string;

export const BUDGET = { min: 50, max: 20_000 };
export const MAX_QUANTITY = 50;
export const MAX_MESSAGE = 1000;
/** What the chat's buttons send for the user. */
export const SAYS = { yes: "Yes, place the order", no: "No, don't order this", preview: "Show me the order preview" };
const MAX_OTHER_ALLERGIES = 5;

const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;

export const checkBudget: Rule = (value) => {
  if (!value.trim()) return "";
  const n = Number(value);
  if (!Number.isInteger(n)) return "Enter the budget in whole rupees.";
  if (n < BUDGET.min) return `Enter at least ${rupees(BUDGET.min)}, or leave this empty for no budget.`;
  return n > BUDGET.max ? `Enter ${rupees(BUDGET.max)} or less, or leave this empty for no budget.` : "";
};

export const checkName: Rule = (value) => {
  const name = value.trim();
  if (!name) return "Enter your name.";
  if (name.length > 60) return "Use 60 characters or fewer.";
  return /^\p{L}[\p{L}\p{M} .'’-]*$/u.test(name) ? "" : "Use letters only. Spaces, dots, hyphens and apostrophes are fine.";
};

/** Friends' names are shown to everyone in a group order and to the assistant, so they stay short. */
export const checkFriendName: Rule = (value) => checkName(value) || (value.trim().length > 20 ? "Use 20 characters or fewer." : "");

export const checkAddress: Rule = (value) => {
  const address = value.trim();
  if (!address) return "Enter an address for the rider.";
  if (address.length > 200) return "Use 200 characters or fewer.";
  return address.length < 8 || !/\p{L}{3}/u.test(address) ? "Add more detail, such as the flat, street and area." : "";
};

export const checkEmail: Rule = (value) => {
  const email = value.trim();
  if (!email) return "Enter your email.";
  return email.length <= 200 && /^[^\s@.]+(\.[^\s@.]+)*@([a-z0-9-]+\.)+[a-z]{2,}$/i.test(email) ? "" : "Enter an email like name@example.com.";
};

export const checkNewPassword: Rule = (value) => {
  if (!value) return "Enter a password.";
  if (value.length < 8) return "Use at least 8 characters.";
  if (value.length > 200) return "Use 200 characters or fewer.";
  return new Set(value).size < 3 ? "That's too easy to guess. Mix in more characters." : "";
};

export const checkCurrentPassword: Rule = (value) => (value ? "" : "Enter your password.");

export const checkAllergy: Rule = (value) => {
  const word = value.trim();
  if (word.length > 30) return "Keep each allergy to 30 characters, with commas between them.";
  return /^[\p{L}\p{M}\p{N} ()'’_-]*$/u.test(word) && /\p{L}{2}/u.test(word) ? "" : "Name each allergy in words, with commas between them.";
};

export const splitList = (value: string) => value.split(/[,;]/).map((s) => s.trim()).filter(Boolean);

export const checkOtherAllergies: Rule = (value) => {
  const words = splitList(value);
  return words.map(checkAllergy).find(Boolean) ?? (words.length > MAX_OTHER_ALLERGIES ? `List up to ${MAX_OTHER_ALLERGIES}.` : "");
};
