const sortFields = new Set(['webSessions', 'size', 'monthlySpend']);
const variables = /\{\{\s*company\.(name|plan|industry|website|webSessions|size|monthlySpend)(?:\s*\|\s*([^{}\r\n]{0,160}?))?\s*\}\}/g;

export function companyPriority(input) {
  if (input === undefined || input === null) return null;
  const { segmentId = null, rules } = input;
  if ((segmentId !== null && (!Number.isSafeInteger(segmentId) || segmentId < 1)) || !Array.isArray(rules) ||
      !rules.length || rules.length > sortFields.size || new Set(rules.map(rule => rule?.field)).size !== rules.length ||
      rules.some(rule => !sortFields.has(rule?.field) || !['asc', 'desc'].includes(rule.direction)))
    throw Object.assign(new Error('Choose distinct company priority fields and a valid company segment.'), { status: 400 });
  return { segmentId, rules: rules.map(({ field, direction }) => ({ field, direction })) };
}

/**
 * @param {ReturnType<typeof import('./sequence-company.mjs').companyPriority>['rules']} rules
 */
export function highestCompany(companies, rules) {
  return companies.toSorted((a, b) => {
    for (const { field, direction } of rules) {
      const left = a[field];
      const right = b[field];
      if (left === right) continue;
      if (left == null) return 1;
      if (right == null) return -1;
      return direction === 'desc' ? right - left : left - right;
    }
    const left = a.createdAt ?? '9999';
    const right = b.createdAt ?? '9999';
    if (left !== right) return left < right ? -1 : 1;
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  })[0];
}

export function companyCopy(text, company) {
  return company ? text.replace(variables, (_whole, field, fallback) => company[field] ?? fallback ?? '') : text;
}
