import type { Point } from "@/core/geo";

const DENIED = 1, TOO_SLOW = 3;
const PAUSE_MS = 1000;

/**
 * A precise fix often fails indoors or on a computer, even with permission: the first try gives up or says
 * "unavailable". So a rougher or recent position is asked for next, and then a precise one once more.
 */
const TRIES: PositionOptions[] = [
  { enableHighAccuracy: true, timeout: 7_000, maximumAge: 60_000 },
  { enableHighAccuracy: false, timeout: 5_000, maximumAge: 600_000 },
  { enableHighAccuracy: true, timeout: 6_000, maximumAge: 600_000 },
];

/** How long to wait for the user to answer the browser's question. */
const ANSWER_MS = 60_000;

/** A page can't make a browser ask again, or even see whether it did. So this says where the switch is. */
function notAllowed(blocked: boolean) {
  const agent = navigator.userAgent, apple = /Macintosh|iPhone|iPad/.test(agent) && /Safari\//.test(agent) && !/Chrome|OPR|Edg/.test(agent);
  const phone = /iPhone|iPad/.test(agent) || navigator.maxTouchPoints > 1; // an iPad says it is a Mac
  const where = !apple ? "click the icon beside the web address, allow location"
    : phone ? "open Settings, Privacy & Security, Location Services and allow it for Safari Websites. If it's already on, open this site's settings from Safari's page menu and set Location to Ask"
    : "open Websites, Location in Safari's settings and allow this site. Location Services must also be on for Safari in the Mac's own settings";
  return blocked ? `Your browser is blocking location for this site. To change that, ${where} and reload the page. Or just type your address.`
    : `Your browser hasn't been allowed to share your location. Tap the button again and choose Allow. If it doesn't ask, ${where} and reload the page. Or just type your address.`;
}

type Browser = { geolocation?: Pick<Geolocation, "getCurrentPosition">; permissions?: Pick<Permissions, "query"> };

/**
 * Where the user is, or an error that says what they can do about it. `onAsking` hears when the browser
 * starts and stops asking for permission. "Allow this time" runs out, so that can happen again after it once worked.
 */
export async function findMe({ geolocation: geo, permissions }: Browser, onAsking: (asking: boolean) => void = () => {}, pause = PAUSE_MS): Promise<Point> {
  if (!geo) throw new Error("This browser can't share its location. Type your address instead.");
  const ask = (options: PositionOptions) => new Promise<GeolocationPosition | GeolocationPositionError>((done) => geo.getCurrentPosition(done, done, options));
  const point = ({ coords }: GeolocationPosition): Point => ({ lat: coords.latitude, lng: coords.longitude });
  const allowed = async () => (await permissions?.query({ name: "geolocation" }).catch(() => undefined))?.state; // older browsers can't tell

  const before = await allowed();
  if (before === "prompt") {
    // The browser's clock also runs while its question is open, so this one is long enough to answer.
    onAsking(true);
    const first = ask({ ...TRIES[0], timeout: ANSWER_MS });
    let open = true;
    const answered = (async () => { // looked up again and again, because not every browser reports a change
      while (open) {
        await new Promise((r) => setTimeout(r, pause / 2));
        if ((await allowed()) !== "prompt") return null;
      }
      return null;
    })();
    const got = await Promise.race([first, answered]);
    open = false;
    onAsking(false);
    if (got && "coords" in got) return point(got);
    const now = await allowed();
    if (now === "denied" || got?.code === DENIED || (now !== "granted" && got?.code === TOO_SLOW)) throw new Error(notAllowed(now === "denied"));
  }
  for (const [i, options] of TRIES.entries()) {
    if (i) await new Promise((r) => setTimeout(r, pause));
    const got = await ask(options);
    if ("coords" in got) return point(got);
    if (got.code === DENIED) throw new Error(notAllowed(before !== "prompt"));
  }
  throw new Error("Your device didn't give a location. Check that location is turned on in its settings and try again, or type your address.");
}
