import type { NextConfig } from "next";
import path from "path";

const nextConfig: NextConfig = {
  // outputFileTracingRoot deve coincidere con turbopack.root, altrimenti Next.js
  // stampa un warning in build (visto su Vercel: viene rilevato un valore diverso
  // in automatico se non lo fissiamo esplicitamente qui).
  outputFileTracingRoot: path.join(__dirname),
  turbopack: {
    root: path.join(__dirname),
  },
  async redirects() {
    return [
      {
        source: "/",
        destination: "/index.html",
        permanent: false,
      },
    ];
  },
};

export default nextConfig;
