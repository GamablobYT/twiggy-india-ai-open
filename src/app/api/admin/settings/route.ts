import { requireAdmin } from "@/core/admin";
import { readBody, route } from "@/core/http";
import { saveSettings, settingsInput, settingsView } from "@/core/settings";

export const GET = route(async () => {
  await requireAdmin();
  return settingsView();
});

export const PATCH = route(async (req) => {
  await requireAdmin();
  return saveSettings(await readBody(req, settingsInput));
});
