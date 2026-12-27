import type { NextConfig } from "next";

const config: NextConfig = {
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  serverExternalPackages: ["pg"],
  agentRules: false,
  experimental: { agentUpgrade: false },
};

export default config;
