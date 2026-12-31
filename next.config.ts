import { GENERATOR_LABS, generatorEnvName } from "./src/features/labs/labs";
import type { NextConfig } from "next";
import { SECURITY_HEADERS } from "./src/lib/security-headers";

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  devIndicators: false,
  async headers() {
    return [{ source: "/(.*)", headers: SECURITY_HEADERS }];
  },
  // The old address sends visitors to the domain, so search engines and
  // shared links settle on one site. API paths stay put: Vercel's cron and
  // the lab generators are called by path, never by a person.
  async redirects() {
    return [
      {
        source: "/:path((?!api/).*)?",
        has: [{ type: "host", value: "garage-holds.vercel.app" }],
        destination: "https://garageholds.com/:path",
        permanent: true,
      },
    ];
  },
  // On Vercel, api/crimp.py answers /api/crimp. Locally, point CRIMP_API_URL
  // at `python tools/crimp-generator/serve_api.py` to get the same route.
  async rewrites() {
    return [
      ...GENERATOR_LABS.map(({ slug }) => [
        slug,
        process.env[generatorEnvName(slug)],
      ]),
      ["custom_shape", process.env.CUSTOM_SHAPE_API_URL],
      ["jug_force", process.env.JUG_FORCE_API_URL],
      ["drill", process.env.DRILL_API_URL],
    ].flatMap(([name, api]) =>
      api
        ? [
            {
              source: `/api/${name}`,
              destination: `${api.replace(/\/$/, "")}/api/${name}`,
            },
          ]
        : [],
    );
  },
};

export default config;
