import type { Metadata, Viewport } from "next";
import { Mukta, Yatra_One } from "next/font/google";
import type { ReactNode } from "react";

// Both fonts draw Latin and Devanagari, so Hindi replies match English ones.
const display = Yatra_One({ weight: "400", subsets: ["latin", "devanagari"], variable: "--font-display" });
const body = Mukta({ weight: ["400", "500", "700"], subsets: ["latin", "devanagari"], variable: "--font-body" });

export const metadata: Metadata = {
  title: "Twiggy Genie",
  description: "Say what you're craving. Genie finds a dish that fits your diet, allergies and budget, and orders it when you say yes.",
};
export const viewport: Viewport = { themeColor: "#dce8d2", interactiveWidget: "resizes-content" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${display.variable} ${body.variable}`}>
      <body style={{ margin: 0 }}>{children}</body>
    </html>
  );
}
