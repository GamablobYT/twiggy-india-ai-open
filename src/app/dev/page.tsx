import { notFound } from "next/navigation";
import { connection } from "next/server";
import { CITY_NAMES } from "@/core/geo";
import { getDb } from "@/db";
import { restaurants } from "@/db/tables";
import { adminAccess } from "@/core/admin";
import { settingsView } from "@/core/settings";
import { DevConsole } from "./console";
import { DevLogin, Settings } from "./settings";
import "./dev.css";

export const metadata = { title: "Twiggy dev console" };

/** A plain page for the owner: settings, and the commerce API by hand. ADMIN_PASSWORD opens it. */
export default async function DevPage() {
  await connection(); // the password is looked up on each visit, not when the app is built
  const access = await adminAccess();
  if (access === "none") notFound();
  if (access === "locked") return <DevLogin />;
  const rows = await (await getDb()).select().from(restaurants).orderBy(restaurants.id);
  return (
    <DevConsole
      settings={<Settings initial={await settingsView()} />}
      cities={CITY_NAMES}
      restaurants={rows.map((r) => ({
        id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, isOpen: r.isOpen, description: r.description,
      }))}
    />
  );
}
