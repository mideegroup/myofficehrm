/**
 * `AddressLookupProvider` — the address-completion vendor seam
 * (D-P3-5/P4-T11). Manual entry is always available: the shipped
 * `none` implementation is the honest manual-entry provider, not a
 * throwing stub. A future Google Places or self-hosted Nominatim
 * adapter registers against this exact shape without changing address
 * write validation — catalog validation stays authoritative either way.
 */
export interface AddressLookupQuery {
  /** Free-text fragment the user has typed. */
  readonly text: string;
  /** Optional ISO-3166-1 alpha-2 bias/filter. */
  readonly country?: string;
  /** Optional ISO-3166-2 subdivision bias/filter. */
  readonly state?: string;
  /** Caller-requested result cap; implementations may use a smaller one. */
  readonly limit?: number;
}

export interface AddressLookupSuggestion {
  readonly label: string;
  readonly line1: string;
  readonly line2?: string | null;
  readonly city: string;
  /** ISO-3166-2 subdivision code (e.g. `US-CA`). */
  readonly state: string;
  readonly postalCode: string;
  /** ISO-3166-1 alpha-2 country code. */
  readonly country: string;
}

export interface AddressLookupResult {
  /** `manual` means entry proceeds without suggestions; `assisted` means
   *  the provider returned machine-generated completions. */
  readonly mode: "manual" | "assisted";
  readonly suggestions: readonly AddressLookupSuggestion[];
}

export interface AddressLookupProvider {
  /** Stable settings value (`none`, later `nominatim`, `google-places`). */
  readonly key: string;
  lookup(query: AddressLookupQuery): Promise<AddressLookupResult>;
}
