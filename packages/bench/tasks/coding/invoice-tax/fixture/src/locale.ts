const separators: Record<string, { group: string; decimal: string }> = {
  "en-US": { group: ",", decimal: "." },
  "en-GB": { group: ",", decimal: "." },
  "de-DE": { group: ".", decimal: "," },
  "fr-FR": { group: " ", decimal: "," },
  "nl-NL": { group: ".", decimal: "," },
};

export function formatForLocale(
  cents: number,
  locale: string,
  symbol: string,
): string {
  const { group, decimal } = separators[locale] ?? separators["en-US"]!;
  const sign = cents < 0 ? "-" : "";
  const absolute = Math.abs(cents);
  const whole = String(Math.floor(absolute / 100)).replace(
    /\B(?=(\d{3})+(?!\d))/g,
    group,
  );
  const fraction = String(absolute % 100).padStart(2, "0");
  return locale.startsWith("en")
    ? `${sign}${symbol}${whole}${decimal}${fraction}`
    : `${sign}${whole}${decimal}${fraction} ${symbol}`;
}

export function supportedLocales(): string[] {
  return Object.keys(separators);
}
