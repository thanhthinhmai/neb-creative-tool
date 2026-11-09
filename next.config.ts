import type { NextConfig } from "next";
import path from "node:path";

const nextConfig: NextConfig = {
  // The dev badge sat on the signed-in user card at the bottom of the sidebar.
  devIndicators: { position: "bottom-right" },

  // Pin the workspace root. Without this, Turbopack walks up and finds a
  // package-lock.json in the home directory and infers the wrong root.
  turbopack: { root: path.resolve(".") },

  // ffmpeg-static exports the PATH OF A BINARY, resolved from its own location.
  // Bundled into the server build that location is rewritten, and the export
  // becomes `\ROOT\node_modules\ffmpeg-static\ffmpeg.exe` — a path that does not
  // exist, so every route that shells out to ffmpeg dies with ENOENT. Scripts
  // run through tsx were unaffected, so this only ever broke in the app.
  // The Agent SDK spawns the Claude Code binary from its own package folder.
  // onnxruntime-node (the erase model, lib/render/inpaint.ts) loads a native
  // .node binding and its DLLs from its own folder too.
  serverExternalPackages: ["ffmpeg-static", "@anthropic-ai/claude-agent-sdk", "onnxruntime-node"],

  // proxy.ts (sign-in) makes Next buffer every request body, and only up to
  // 10 MB by default: a larger upload reached the route cut short and its form
  // could not be read ("Send a multipart form with the video" for a 27 MB file).
  // Videos are allowed up to 300 MB (Edit video) and 200 MB (Social reference).
  experimental: { proxyClientMaxBodySize: "320mb" },

  // `next start` serves only the public/ files that existed at build time; the
  // images and videos the app makes later (public/generated) would be 404s.
  // When no built file matches, this route reads them from disk (with Range).
  async rewrites() {
    return {
      beforeFiles: [],
      afterFiles: [],
      fallback: [{ source: "/generated/:name", destination: "/api/media/generated/:name" }],
    };
  },
};

export default nextConfig;
