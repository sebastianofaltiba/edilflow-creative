import type { NextConfig } from "next";
import path from "path";

const nextConfig: NextConfig = {
  // NOTA: non impostare qui anche `outputFileTracingRoot` — un tentativo precedente
  // di farlo (per silenziare un warning innocuo su turbopack.root) ha rotto il
  // packaging degli output su Vercel (ENOENT .next/package.json), probabilmente in
  // conflitto con la Root Directory già impostata a livello di progetto Vercel.
  // Il warning locale "Both outputFileTracingRoot and turbopack.root are set" è
  // innocuo (il build comunque riesce) e va lasciato com'è.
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
