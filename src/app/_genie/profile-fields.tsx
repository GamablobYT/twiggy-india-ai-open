import type { profileView } from "@/core/accounts";
import { CITY_NAMES } from "@/core/geo";

export type Profile = ReturnType<typeof profileView>;
export type Taste = { city: string; diet: string; allergens: string[]; other: string; budget: string };

export const DIET_NAMES: Record<string, string> = { veg: "Vegetarian", jain: "Jain", eggetarian: "Eggetarian", nonveg: "Everything" };
export const ALLERGEN_NAMES: Record<string, string> = {
  peanut: "Peanuts", tree_nut: "Tree nuts", dairy: "Dairy", gluten: "Gluten", soy: "Soy", egg: "Egg", shellfish: "Shellfish", fish: "Fish",
};
export const allergenName = (a: string) => ALLERGEN_NAMES[a] ?? a;

export function tasteFrom(p?: Profile): Taste {
  return {
    city: p?.city ?? "Bengaluru", diet: p?.diet ?? "nonveg", budget: p?.budget ? String(p.budget) : "",
    allergens: p?.allergens.filter((a) => a in ALLERGEN_NAMES) ?? [],
    other: p?.allergens.filter((a) => !(a in ALLERGEN_NAMES)).join(", ") ?? "",
  };
}
export const tasteToProfile = (t: Taste) => ({
  city: t.city, diet: t.diet, allergens: [...t.allergens, ...t.other.split(",").map((s) => s.trim()).filter(Boolean)],
  budget: t.budget ? Number(t.budget) : null,
});

/** City, diet, allergens and budget. Shared by the welcome page and the profile panel. */
export function ProfileFields({ value, onChange }: { value: Taste; onChange: (t: Taste) => void }) {
  const set = (part: Partial<Taste>) => onChange({ ...value, ...part });
  const toggle = (a: string) => set({ allergens: value.allergens.includes(a) ? value.allergens.filter((x) => x !== a) : [...value.allergens, a] });
  return (
    <>
      <div className="pair">
        <label className="field">City
          <select value={value.city} onChange={(e) => set({ city: e.target.value })}>{CITY_NAMES.map((c) => <option key={c}>{c}</option>)}</select>
        </label>
        <label className="field">Usual budget
          <span className="money"><input type="number" inputMode="numeric" min="1" max="100000" placeholder="Optional" value={value.budget} onChange={(e) => set({ budget: e.target.value })} /></span>
        </label>
      </div>
      <fieldset className="field">
        <legend>You eat</legend>
        <div className="choices">
          {Object.entries(DIET_NAMES).map(([id, name]) => (
            <label key={id}><input type="radio" name="diet" checked={value.diet === id} onChange={() => set({ diet: id })} /><span>{name}</span></label>
          ))}
        </div>
      </fieldset>
      <fieldset className="field">
        <legend>Never give me</legend>
        <div className="choices">
          {Object.entries(ALLERGEN_NAMES).map(([id, name]) => (
            <label key={id}><input type="checkbox" checked={value.allergens.includes(id)} onChange={() => toggle(id)} /><span>{name}</span></label>
          ))}
        </div>
      </fieldset>
      <label className="field">Any other allergy
        <input value={value.other} maxLength={80} placeholder="For example, sesame" onChange={(e) => set({ other: e.target.value })} />
      </label>
      {value.other.trim() && <p className="hint">Restaurants don't tell us about {value.other.trim()}, so Genie won't be able to order for you. We never guess about allergies.</p>}
    </>
  );
}
