/**
 * JSON that carries bigint. Used for everything that crosses the sandbox
 * boundary and for audit messages, so amounts never lose precision.
 */
export function encode(value: unknown): string {
  return JSON.stringify(value === undefined ? null : value, (_k, v) =>
    typeof v === "bigint" ? { $bigint: v.toString() } : v,
  );
}

export function decode(text: string): unknown {
  return JSON.parse(text, (_k, v) =>
    v !== null && typeof v === "object" && !Array.isArray(v) && typeof v.$bigint === "string" && Object.keys(v).length === 1
      ? BigInt(v.$bigint)
      : v,
  );
}

/** Stable JSON: object keys sorted, bigint as decimal strings. For hashing. */
export function canonical(value: unknown): string {
  const norm = (v: unknown): unknown => {
    if (typeof v === "bigint") return v.toString();
    if (Array.isArray(v)) return v.map(norm);
    if (v !== null && typeof v === "object") {
      return Object.fromEntries(
        Object.keys(v as object)
          .sort()
          .map((k) => [k, norm((v as Record<string, unknown>)[k])]),
      );
    }
    return v;
  };
  return JSON.stringify(norm(value));
}
