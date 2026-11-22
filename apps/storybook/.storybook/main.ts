import type { StorybookConfig } from "@storybook/react-vite";
import { schemeCss } from "@myofficehrm/theme/vite-plugin";
import tailwindcss from "@tailwindcss/vite";

const config: StorybookConfig = {
  stories: ["../../../packages/ui/src/**/*.stories.@(ts|tsx)"],
  addons: ["@storybook/addon-a11y", "@storybook/addon-docs"],
  framework: "@storybook/react-vite",
  viteFinal: async (config) => {
    config.plugins = [...(config.plugins ?? []), schemeCss(), tailwindcss()];
    return config;
  },
};

export default config;
