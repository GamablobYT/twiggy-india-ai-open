import type { profileView } from "@/core/accounts";
import { CITY_NAMES } from "@/core/geo";
import { BUDGET, checkAllergy, checkBudget, checkOtherAllergies, splitList } from "@/core/rules";
import { isKnownAllergen, normalizeAllergens } from "@/core/safety";
import { Field } from "./field";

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
  city: t.city, diet: t.diet, allergens: [...t.allergens, ...splitList(t.other)],
  budget: t.budget ? Number(t.budget) : null,
});

export const CityField = ({ value, onChange }: { value: string; onChange: (city: string) => void }) => (
  <label className="field">City
    <select value={value} onChange={(e) => onChange(e.target.value)}>{CITY_NAMES.map((c) => <option key={c}>{c}</option>)}</select>
  </label>
);

/** Budget, diet and allergens, with the city on the welcome page. */
export function ProfileFields({ value, onChange, withCity }: { value: Taste; onChange: (t: Taste) => void; withCity?: boolean }) {
  const set = (part: Partial<Taste>) => onChange({ ...value, ...part });
  return (
    <>
      <div className="pair">
        {withCity && <CityField value={value.city} onChange={(city) => set({ city })} />}
        <Field
          label="Usual budget" money inputMode="numeric" placeholder="Optional" autoComplete="off"
          value={value.budget} onValue={(v) => set({ budget: v.split(".")[0]!.replace(/\D/g, "").slice(0, 9) })}
          rule={checkBudget} early={(v) => Number(v) > BUDGET.max}
        />
      </div>
      <DietFields value={value} onChange={onChange} />
    </>
  );
}

/** What someone eats, and what they must not. */
export function DietFields({ value, onChange }: { value: Taste; onChange: (t: Taste) => void }) {
  const set = (part: Partial<Taste>) => onChange({ ...value, ...part });
  const toggle = (a: string) => set({ allergens: value.allergens.includes(a) ? value.allergens.filter((x) => x !== a) : [...value.allergens, a] });
  // "Milk" is dairy, which we can check. Sesame we can't.
  const unchecked = checkOtherAllergies(value.other) ? [] : normalizeAllergens(splitList(value.other)).filter((a) => !isKnownAllergen(a));
  return (
    <>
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
      <Field
        label="Any other allergy" placeholder="For example, sesame" autoComplete="off" value={value.other} onValue={(other) => set({ other })}
        rule={checkOtherAllergies} early={(v) => splitList(v).some((w) => w.length > 1 && checkAllergy(w) !== "")}
      />
      {unchecked.length > 0 && <p className="hint">Restaurants don't tell us about {unchecked.join(" or ")}, so Genie won't be able to order for you. We never guess about allergies.</p>}
    </>
  );
}
