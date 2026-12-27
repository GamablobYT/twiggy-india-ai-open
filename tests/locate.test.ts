import { afterEach, describe, expect, it, vi } from "vitest";
import { findMe } from "@/app/_genie/locate";

type Answer = { lat: number; lng: number } | { code: number };
/** A browser that gives these answers in turn. */
function browser(...answers: Answer[]) {
  const asked = vi.fn((found: PositionCallback, failed?: PositionErrorCallback | null, _options?: PositionOptions) => {
    const a = answers.shift()!;
    if ("code" in a) failed!(a as GeolocationPositionError);
    else found({ coords: { latitude: a.lat, longitude: a.lng } } as GeolocationPosition);
  });
  return { getCurrentPosition: asked, geolocation: { getCurrentPosition: asked } };
}
/** The same, in a browser that still has to ask. `answer` changes what it remembers. */
function unasked(...answers: Answer[]) {
  let state = "prompt";
  return { ...browser(...answers), permissions: { query: async () => ({ state }) as PermissionStatus }, answer: (now: string) => { state = now; } };
}
const nothing = () => {};
const here = { lat: 12.97, lng: 77.64 }, UNAVAILABLE = { code: 2 }, TOO_SLOW = { code: 3 }, DENIED = { code: 1 };

afterEach(() => { vi.unstubAllGlobals(); });

describe("finding the user", () => {
  it("asks once when the browser answers", async () => {
    const geo = browser(here);
    expect(await findMe(geo, nothing, 0)).toEqual(here);
    expect(geo.getCurrentPosition).toHaveBeenCalledTimes(1);
  });

  it.each([[[TOO_SLOW, here]], [[UNAVAILABLE, here]], [[UNAVAILABLE, TOO_SLOW, here]]])("keeps trying after %j", async (answers) => {
    const geo = browser(...answers);
    expect(await findMe(geo, nothing, 0)).toEqual(here);
    expect(geo.getCurrentPosition.mock.calls[1]![2]).toMatchObject({ enableHighAccuracy: false });
  });

  it.each([
    ["Opera on Windows", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36 OPR/142.0.0.0", 0, "icon beside the web address"],
    ["Safari on iPhone", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1", 5, "Safari Websites"],
    ["Safari on iPad", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15", 5, "Safari Websites"],
    ["Safari on a Mac", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15", 0, "Location in Safari's settings"],
  ])("stops at once when blocked, and says where the switch is: %s", async (_name, userAgent, maxTouchPoints, words) => {
    vi.stubGlobal("navigator", { userAgent, maxTouchPoints });
    const geo = browser(DENIED, here);
    await expect(findMe(geo, nothing, 0)).rejects.toThrow(words);
    expect(geo.getCurrentPosition).toHaveBeenCalledTimes(1);
  });

  it("says what to do when nothing works", async () => {
    await expect(findMe(browser(UNAVAILABLE, UNAVAILABLE, TOO_SLOW), nothing, 0)).rejects.toThrow("Check that location is turned on");
    await expect(findMe({}, nothing, 0)).rejects.toThrow("can't share its location");
  });

  it("gives the user a minute to answer the browser's question", async () => {
    const geo = unasked(here), asking = vi.fn();
    expect(await findMe(geo, asking, 0)).toEqual(here);
    expect(asking.mock.calls).toEqual([[true], [false]]);
    expect(geo.getCurrentPosition.mock.calls[0]![2]!.timeout).toBe(60_000);
  });

  it("starts looking properly as soon as the user says yes", async () => {
    const geo = unasked(), looking = findMe(geo, (asking) => { if (asking) setTimeout(() => geo.answer("granted"), 5); }, 0);
    geo.getCurrentPosition.mockImplementationOnce(() => {}).mockImplementationOnce((found) => found({ coords: { latitude: here.lat, longitude: here.lng } } as GeolocationPosition));
    expect(await looking).toEqual(here);
    expect(geo.getCurrentPosition.mock.calls[1]![2]!.timeout).toBeLessThan(10_000);
  });

  it.each([["didn't answer", TOO_SLOW], ["closed the question", DENIED]])("doesn't blame the device when the user %s", async (_what, answer) => {
    vi.stubGlobal("navigator", { userAgent: "Chrome/158 Safari/537.36 OPR/142", maxTouchPoints: 0 });
    const geo = unasked(answer);
    await expect(findMe(geo, nothing, 0)).rejects.toThrow("Tap the button again and choose Allow");
    expect(geo.getCurrentPosition).toHaveBeenCalledTimes(1);
  });

  it("says it is blocked when the user chose to block it", async () => {
    vi.stubGlobal("navigator", { userAgent: "Chrome/158 Safari/537.36 OPR/142", maxTouchPoints: 0 });
    const geo = unasked(DENIED);
    await expect(findMe(geo, (asking) => { if (asking) geo.answer("denied"); }, 0)).rejects.toThrow("is blocking location");
  });
});
