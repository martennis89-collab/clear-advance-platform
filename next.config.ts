import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Next spawns one build worker per core -- nineteen here, to render three
  // static pages. Each carries a full module graph, so the build died of memory
  // exhaustion on a developer machine with browsers open, and would do the same
  // on a typical two-core CI runner. Four is ample for thirteen routes and makes
  // the build's memory use predictable rather than a function of the host.
  experimental: { cpus: 4 },
  /* config options here */
  reactCompiler: true,
};

export default nextConfig;
