import type { Config } from "tailwindcss";
import { pipelineTheme } from "./design/tailwind.theme";

const config: Config = {
  content: [
    "./src/pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/components/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      ...pipelineTheme,
      fontFamily: {
        display: ["var(--font-outfit)", "Outfit", "sans-serif"],
        heading: ["var(--font-poppins)", "Poppins", "sans-serif"],
        body: ["var(--font-dm-sans)", "DM Sans", "sans-serif"],
      },
    },
  },
  plugins: [],
};

export default config;
