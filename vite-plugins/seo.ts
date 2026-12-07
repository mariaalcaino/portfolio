import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createServer, type Plugin, type ResolvedConfig } from "vite";

/** The shape of src/seo/build.ts. It is loaded through Vite itself (so it can import the app's TypeScript data). */
type SeoBuild = {
  routes(): string[];
  headHtmlFor(path: string): string;
  bodyHtmlFor(path: string): string;
  notFoundPage(): { head: string; body: string };
  sitemapXml(): string;
  robotsTxt(): string;
};

/** What the plugin needs from src/data/projects.ts and media.ts: which picture the Home page's first card shows (see CoverImage / CoverVideo in src/pages/Home.tsx). */
type ProjectsModule = {
  projects: object[];
  getPreviewMedia(project: object): { type: "image" | "video"; src: string } | null;
  posterOf(src: string): string;
};
type MediaModule = { thumbOf(src: string): string };

const HEAD = /<!--seo:start-->[\s\S]*?<!--seo:end-->/;
const BODY = /<!--seo-body:start-->[\s\S]*?<!--seo-body:end-->/;

const attr = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/**
 * After the build: one HTML file per route (with its own title, description, canonical, Open Graph, JSON-LD and the page's
 * text), a 404.html, robots.txt and sitemap.xml. Everything comes from src/seo and src/data/projects.ts.
 */
export default function seo(): Plugin {
  let config: ResolvedConfig;
  return {
    name: "portfolio-seo",
    apply: "build",
    configResolved(resolved) {
      config = resolved;
    },
    async closeBundle() {
      const out = join(config.root, config.build.outDir);
      // closeBundle also runs after a failed build: stay quiet then, so the real error is the one that is shown
      if (!existsSync(join(out, "index.html"))) return;
      const shell = readFileSync(join(out, "index.html"), "utf8");
      if (!HEAD.test(shell) || !BODY.test(shell)) throw new Error("seo: the <!--seo:start--> / <!--seo-body:start--> markers are missing from index.html");

      const server = await createServer({
        configFile: false,
        root: config.root,
        logLevel: "silent",
        appType: "custom",
        server: { middlewareMode: true, hmr: false, watch: null },
        optimizeDeps: { noDiscovery: true },
      });
      try {
        const build = (await server.ssrLoadModule("/src/seo/build.ts")) as SeoBuild;
        const write = (file: string, text: string) => {
          mkdirSync(dirname(join(out, file)), { recursive: true });
          writeFileSync(join(out, file), text);
        };
        // The Home page's first cover is the biggest thing on screen, but the app only asks for it after its scripts have run: this tells
        // the browser about it from the HTML, at high priority, so it downloads next to the scripts instead of after them.
        const data = (await server.ssrLoadModule("/src/data/projects.ts")) as ProjectsModule;
        const media = (await server.ssrLoadModule("/src/data/media.ts")) as MediaModule;
        const first = data.projects[0] ? data.getPreviewMedia(data.projects[0]) : null;
        const firstCover = first && (first.type === "video" ? data.posterOf(first.src) : media.thumbOf(first.src));
        const homePreload = firstCover ? `\n    <link rel="preload" as="image" href="${attr(firstCover)}" fetchpriority="high" />` : "";
        const page = (head: string, body: string) => shell.replace(HEAD, () => `<!--seo:start-->\n    ${head}\n    <!--seo:end-->`).replace(BODY, () => `<!--seo-body:start-->${body}<!--seo-body:end-->`);

        for (const path of build.routes()) {
          write(
            path === "/" ? "index.html" : `${path.slice(1)}/index.html`,
            page(build.headHtmlFor(path) + (path === "/" ? homePreload : ""), build.bodyHtmlFor(path)),
          );
        }
        const missing = build.notFoundPage();
        write("404.html", page(missing.head, missing.body));
        const sitemap = build.sitemapXml();
        if (sitemap) write("sitemap.xml", sitemap);
        write("robots.txt", build.robotsTxt());
      } finally {
        await server.close();
      }
    },
  };
}
