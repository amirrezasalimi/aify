import { defineConfig } from "wxt";
import tailwindcss from "@tailwindcss/vite";

// See https://wxt.dev/api/config.html
export default defineConfig({
  modules: ["@wxt-dev/module-react"],
  webExt: {
    disabled: true,
  },
  vite(env) {
    return {
      plugins: [tailwindcss()],
    };
  },
  manifest: ({ manifestVersion }) => ({
    permissions: ["storage", "activeTab", "scripting"],
    host_permissions: ["http://127.0.0.1/*", "http://localhost/*"],
    ...(manifestVersion === 3
      ? { optional_host_permissions: ["http://*/*", "https://*/*"] }
      : { optional_permissions: ["http://*/*", "https://*/*"] }),
    web_accessible_resources: [
      {
        resources: ["/icon/128.png"],
        matches: ["<all_urls>"],
      },
    ],
    action: {},
  }),
  srcDir: "src",
});
