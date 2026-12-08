import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  test: {
    environment: "node",
    fileParallelism: false,
    testTimeout: 30000,
    hookTimeout: 30000,
    env: {
      DATABASE_URL: "postgresql://pipeline_app:pipeline_app_dev@127.0.0.1:5433/pipeline_test",
      DATABASE_ADMIN_URL: "postgresql://postgres@127.0.0.1:5433/pipeline_test",
      CLOCK_FIXED_ISO: "2026-11-24T10:18:00+05:30",
      APP_URL: "http://localhost:3000",
      EMAIL_PROVIDER: "local-capture",
      WHATSAPP_PROVIDER: "local-fake",
      LOCAL_STORAGE_DIR: ".local/test-storage",
    },
  },
});
