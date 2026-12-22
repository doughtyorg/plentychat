const parameters = Object.entries({
  utm_source: 'utmSource', utm_medium: 'utmMedium', utm_campaign: 'utmCampaign',
  utm_content: 'utmContent', utm_term: 'utmTerm',
});

export function contactAttribution(input, now = Date.now()) {
  if (!input || !Number.isSafeInteger(input.capturedAt) || input.capturedAt < 1) return null;
  const metadata = {};
  for (const [parameter, field] of parameters) {
    const value = input[parameter];
    metadata[field] = typeof value === 'string' && value.trim() && value.length <= 300 ? value.trim() : null;
  }
  if (!Object.values(metadata).some(Boolean)) return null;
  metadata.utmCapturedAt = Math.min(now, input.capturedAt);
  return metadata;
}
