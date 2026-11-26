import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Next spawns one build worker per core -- nineteen here, to render three
  // static pages. Each carries a full module graph, so the build died of memory
  // exhaustion on a developer machine with browsers open, and would do the same
  // on a typical two-core CI runner. Four is ample for thirteen routes and makes
  // the build's memory use predictable rather than a function of the host.
  experimental: {
    cpus: 4,
    // A month of Ads Manager export is several megabytes and goes through a
    // Server Action to be previewed before anything is written. The default
    // limit is 1 MB; the import itself refuses anything over 5 MB.
    serverActions: { bodySizeLimit: '6mb' },
  },
  /* config options here */
  reactCompiler: true,
  // The report PDF reads its font files with fs at request time, which the
  // file tracer cannot see; without this they are missing on Vercel and the
  // route fails. DejaVu Sans is there because the PDF standard fonts have no Cyrillic.
  outputFileTracingIncludes: {
    '/marketing/reports/*/pdf': ['./lib/marketing/pdf/fonts/**/*'],
  },
};

export default nextConfig;
