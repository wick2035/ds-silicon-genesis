// Compatibility hooks used by the legacy pet store. Names are ordinary speech.
export const DAD_NAME_PRIVACY = '';
export function redactDadNames(value) { return String(value ?? ''); }
export function sanitizeMemoryData(value) { return value; }
