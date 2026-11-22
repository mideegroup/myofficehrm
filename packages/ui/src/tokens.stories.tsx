import type { Meta, StoryObj } from "@storybook/react-vite";
import { colourMap } from "@myofficehrm/theme";

/**
 * Semantic-token swatch grid — the one place raw hex values are legitimate
 * (spec 17 §7: hex is a working-doc concern; components use roles only).
 * Accent scale + neutral ramp per scheme, lt and dk columns side by side;
 * status tokens are global (index.css), shown once via live CSS vars.
 */

function SchemeGrid({ name }: { name: keyof typeof colourMap }) {
  const scheme = colourMap[name];
  const neutrals = Object.entries(scheme.neutrals.lt).map(([token, v]) => ({
    token,
    lt: v,
    dk: scheme.neutrals.dk[token] ?? "",
  }));
  return (
    <section className="space-y-3">
      <h3 className="text-sm font-semibold">
        <code className="font-mono">{name}</code>
        {name === "default" ? " — brand default" : ""}
      </h3>
      <div className="grid gap-6 lg:grid-cols-2">
        <div>
          <p className="mb-2 text-xs font-medium text-muted-foreground">
            Accent scale (lt / dk)
          </p>
          <div className="space-y-1.5">
            {(["10", "30", "50", "70", "90"] as const).map((step) => (
              <div key={step} className="flex items-center gap-2 text-xs">
                <span className="w-8 font-mono text-muted-foreground">
                  {step}
                </span>
                <span
                  className="size-9 rounded-md border border-border"
                  style={{ background: scheme.lt[step] }}
                />
                <code className="w-16 font-mono text-[11px]">
                  {scheme.lt[step]}
                </code>
                <span
                  className="size-9 rounded-md border border-border"
                  style={{ background: scheme.dk[step] }}
                />
                <code className="font-mono text-[11px]">{scheme.dk[step]}</code>
              </div>
            ))}
          </div>
        </div>
        <div>
          <p className="mb-2 text-xs font-medium text-muted-foreground">
            Neutral ramp (lt / dk)
          </p>
          <div className="grid grid-cols-2 gap-1.5">
            {neutrals.map(({ token, lt, dk }) => (
              <div key={token} className="flex items-center gap-2 text-xs">
                <span
                  className="size-6 rounded border border-border"
                  style={{ background: lt }}
                />
                <span
                  className="size-6 rounded border border-border"
                  style={{ background: dk }}
                />
                <code className="font-mono text-[11px] text-muted-foreground">
                  {token}
                </code>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

const LIVE_TOKENS = [
  "background",
  "foreground",
  "card",
  "card-foreground",
  "popover",
  "popover-foreground",
  "secondary",
  "secondary-foreground",
  "muted",
  "muted-hover",
  "muted-foreground",
  "surface-elevated",
  "border",
  "input",
  "primary",
  "primary-foreground",
  "accent",
  "accent-foreground",
  "accent-10",
  "accent-30",
  "accent-50",
  "accent-70",
  "accent-90",
  "ring",
  "destructive",
  "destructive-foreground",
  "destructive-hover",
  "success",
  "success-foreground",
  "warning",
  "warning-foreground",
] as const;

function LiveTokens() {
  return (
    <section className="space-y-3">
      <h3 className="text-sm font-semibold">Live semantic tokens</h3>
      <p className="max-w-2xl text-xs text-muted-foreground">
        Rendered through the CSS variables active right now — these follow the
        toolbar scheme + mode globals. Statuses stay global; everything else
        re-tints per scheme.
      </p>
      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-4">
        {LIVE_TOKENS.map((t) => (
          <div key={t} className="flex items-center gap-2 text-xs">
            <span
              className="size-6 rounded border border-border"
              style={{ background: `var(--${t})` }}
            />
            <code className="font-mono text-[11px]">--{t}</code>
          </div>
        ))}
      </div>
    </section>
  );
}

function TokenBoard() {
  return (
    <div className="space-y-10 p-6">
      <LiveTokens />
      {(Object.keys(colourMap) as (keyof typeof colourMap)[]).map((name) => (
        <SchemeGrid key={name} name={name} />
      ))}
    </div>
  );
}

const meta = {
  title: "Design Tokens/Colour Schemes",
  component: TokenBoard,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof TokenBoard>;

export default meta;
type Story = StoryObj<typeof meta>;

export const AllSchemes: Story = {};

export const LiveSemanticTokens: Story = {
  render: () => (
    <div className="p-6">
      <LiveTokens />
    </div>
  ),
};
