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
  // ffmpeg-static ships a native binary (node_modules/ffmpeg-static/ffmpeg) that
  // Next.js's output file tracer misses because it's referenced via a runtime
  // string path, not a require()/import — without this it's absent on Vercel
  // and spawn() fails with ENOENT.
  outputFileTracingIncludes: {
    "/api/**/*": ["./node_modules/ffmpeg-static/**"],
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
