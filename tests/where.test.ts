import { afterEach, describe, expect, it, vi } from "vitest";
import { cityAt } from "@/core/geo";
import { addressAt, addressOf } from "@/core/where";

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("the address at a point", () => {
  it.each([
    [{ type: "street", name: "100 Feet Road", locality: "Indiranagar 1st Stage", district: "Hoysala Nagara", postcode: "560038" }, "100 Feet Road, Indiranagar 1st Stage, Bengaluru 560038"],
    [{ type: "house", name: "Platform 1", housenumber: "12", street: "Mahatma Gandhi Road", locality: "Shanthala Nagar", postcode: "560001" }, "12 Mahatma Gandhi Road, Shanthala Nagar, Bengaluru 560001"],
    [{ type: "street", name: "Panagal Park", locality: "Ward 136", district: "H/W Ward" }, "Panagal Park, Bengaluru"],
    [{ type: "other", name: "Some Park", district: "Jayanagar" }, "Jayanagar, Bengaluru"],
    [{ type: "house", name: "A shop" }, null],
  ])("turns %j into %j", (place, address) => expect(addressOf(place, "Bengaluru")).toBe(address));

  it("sends only a rounded point, and nothing about the user", async () => {
    const fetched = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ features: [{ properties: { type: "street", name: "MG Road", postcode: "560001" } }] }));
    vi.stubGlobal("fetch", fetched);
    expect(await addressAt({ lat: 12.975561234, lng: 77.606801234 }, "Bengaluru")).toBe("MG Road, Bengaluru 560001");
    expect(Object.fromEntries(new URL(fetched.mock.calls[0]![0]).searchParams)).toEqual({ lat: "12.9756", lon: "77.6068", limit: "1", lang: "en" });
    expect(fetched.mock.calls[0]![1].headers).toBeUndefined();
  });

  it("gives up quietly when the map has no answer", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const answer of [async () => { throw new Error("offline"); }, async () => new Response("busy", { status: 429 }), async () => Response.json({ features: [] })]) {
      vi.stubGlobal("fetch", answer);
      expect(await addressAt({ lat: 12.97, lng: 77.6 }, "Bengaluru")).toBeNull();
    }
  });

  it("knows which city a point is in", () => {
    expect(cityAt({ lat: 12.9756, lng: 77.6068 })).toBe("Bengaluru");
    expect(cityAt({ lat: 26.9, lng: 75.8 })).toBeUndefined(); // Jaipur
  });
});
