// The public tracking ID: 10 hex digits stored, shown as SAS-XXXXX-XXXXX. Read back
// forgivingly: any case, with or without "SAS", spaces or dashes, and O, I or L typed
// for 0 and 1 (hex has no letters past F, so they can only be those digits).
export const formatTrack = (code: string) => `SAS-${code.slice(0, 5)}-${code.slice(5)}`;

export function parseTrack(input: string): string | null {
  const s = String(input ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^SAS/, '')
    .replace(/O/g, '0').replace(/[IL]/g, '1');
  return /^[0-9A-F]{10}$/.test(s) ? s : null;
}

// What a visitor typed to find a shipment: its tracking ID (as stored), or else what they
// typed, trimmed: a consignment, B/L or container number the server looks up. Null when
// there is nothing, or more than any of those can be.
export const MAX_TRACK_REF = 80;
export function trackRef(input: string): string | null {
  const id = parseTrack(input);
  if (id) return id;
  const s = String(input ?? '').trim().replace(/\s+/g, ' ');
  return s && s.length <= MAX_TRACK_REF ? s : null;
}
// The page for a reference: a tracking ID as SAS-XXXXX-XXXXX, anything else as typed.
export const trackPath = (ref: string) => {
  const id = parseTrack(ref);
  return `/t/${id ? formatTrack(id) : encodeURIComponent(ref)}`;
};
// A reference as the tracking box shows it.
export const showRef = (ref: string) => (/^[0-9A-F]{10}$/.test(ref) ? formatTrack(ref) : ref);
// Consignment, B/L and container numbers are compared in capitals, without spaces or dashes.
export const refKey = (s: string) => s.toUpperCase().replace(/[\s-]/g, '');
