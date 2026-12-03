import type { NextConfig } from "next";
import path from "path";

const nextConfig: NextConfig = {
  webpack: (config) => {
    // Client bundles cannot use Handlebars' Node entry (require.extensions).
    // Force the browser build for all `handlebars` imports.
    config.resolve.alias = {
      ...config.resolve.alias,
      handlebars: path.resolve(
        process.cwd(),
        "node_modules/handlebars/dist/handlebars.min.js"
      ),
    };
    return config;
  },
};

export default nextConfig;
