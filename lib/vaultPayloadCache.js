/**
 * Cache the expensive merged/normalised payload, not the database lookup.
 * The latest overrides are read every time, so a hide/edit on another worker
 * invalidates immediately and a database failure never returns stale records.
 */
export function createVaultPayloadCache({ loadBase, readOverrides, fingerprint, build }) {
  let cached = null;
  return async ({ force = false } = {}) => {
    const [base, overrides] = await Promise.all([loadBase({ force }), readOverrides()]);
    const version = fingerprint(overrides);
    if (!force && cached?.base === base && cached.version === version) return cached.payload;
    const payload = build(base, overrides, version);
    cached = { base, version, payload };
    return payload;
  };
}
