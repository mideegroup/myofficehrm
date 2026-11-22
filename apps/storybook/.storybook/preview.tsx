import "@myofficehrm/theme/index.css";
import "virtual:schemes.css";

import type { Preview } from "@storybook/react-vite";
import { colourMap } from "@myofficehrm/theme";
import { useEffect } from "react";

const preview: Preview = {
  globalTypes: {
    scheme: {
      name: "Scheme",
      description:
        "Colour scheme — every story renders across all schemes (spec 17 §3)",
      toolbar: {
        icon: "paintbrush",
        dynamicTitle: true,
        items: Object.keys(colourMap).map((value) => ({ value, title: value })),
      },
    },
    mode: {
      name: "Mode",
      description: "Light / dark mode",
      toolbar: {
        icon: "mirror",
        dynamicTitle: true,
        items: [
          { value: "light", title: "Light", icon: "sun" },
          { value: "dark", title: "Dark", icon: "moon" },
        ],
      },
    },
  },
  initialGlobals: { scheme: "default", mode: "light" },
  decorators: [
    (Story, context) => {
      const { scheme, mode } = context.globals as {
        scheme: string;
        mode: string;
      };
      useEffect(() => {
        const el = document.documentElement;
        if (scheme === "default") el.removeAttribute("data-scheme");
        else el.dataset.scheme = scheme;
        el.classList.toggle("dark", mode === "dark");
      }, [scheme, mode]);
      return <Story />;
    },
  ],
};

export default preview;
