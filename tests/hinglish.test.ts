import { describe, expect, it } from "vitest";
import { isYes } from "@/agent/consent";
import { isHinglish, romanize, soundsHindi } from "@/core/hinglish";

describe("Hindi in English letters", () => {
  it.each([
    ["मुझे 1 पनीर टिक्का और 2 butter नान चाहिए, बिना प्याज़ के।", "mujhe 1 paneer tikka aur 2 butter naan chahiye, bina pyaz ke."],
    ["भाई, कुछ spicy मंगवा दो, budget 300 के अंदर, Chaat Hub से।", "bhai, kuch spicy mangwa do, budget 300 ke andar, Chaat Hub se."],
    ["हैदराबादी चिकन बिरयानी और पानी पूरी", "hyderabadi chicken biryani aur pani puri"],
    ["कितना टाइम लगेगा?", "kitna time lagega?"],
    ["नहीं, रहने दो", "nahi, rahne do"],
    ["५०० रुपये तक", "500 rupaye tak"],
  ])("writes %j as %j", (hindi, latin) => expect(romanize(hindi)).toBe(latin));

  it("reads the same whichever way the letters are stored", () => {
    for (const s of ["हाँ, प्याज़ और पकौड़ा", "वड़ा पाव"]) expect(romanize(s.normalize("NFD"))).toBe(romanize(s.normalize("NFC")));
  });

  it("leaves everything else alone", () => {
    for (const s of ["One masala dosa, under ₹300!", "Haan, kar do.", "எனக்கு தோசை வேண்டும்", ""]) expect(romanize(s)).toBe(s);
  });

  it("keeps a yes a yes, and a no a no", () => {
    for (const s of ["हाँ", "हां जी", "हाँ, कर दो।", "जी हाँ, ऑर्डर कर दो", "ओके"]) expect(isYes(romanize(s)), s).toBe(true);
    for (const s of ["नहीं", "हाँ लेकिन दो कर दो", "मत करो", "हाँ, एक और", "रहने दो"]) expect(isYes(romanize(s)), s).toBe(false);
  });

  it("knows when a voice should sound Hindi", () => {
    for (const s of ["Order place kar doon?", "Aapki **Rasmalai** 40 minute mein pahunch jaayegi.", "ऑर्डर हो गया"]) expect(soundsHindi(s), s).toBe(true);
    for (const s of ["Should I place the order?", "2 Masala Dosa, from Chaat Hub 1. Total 544 rupees, about 19 minutes.", "Your Paneer Butter Masala is on its way."]) expect(soundsHindi(s), s).toBe(false);
    expect(isHinglish("paneer butter masala")).toBe(false);
  });
});
