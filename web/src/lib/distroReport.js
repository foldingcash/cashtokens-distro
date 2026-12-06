// Builds the downloadable record of a distribution: what the API returned,
// what was actually put on-chain per recipient, and (once broadcast) the txid.

/** A BigInt count of base units as a whole-token decimal string, e.g. 150000000n @ 8 → "1.5". */
export function formatBaseUnits(baseUnits, decimals) {
  const units = typeof baseUnits === 'bigint' ? baseUnits : BigInt(baseUnits);
  if (decimals === 0) return units.toString();
  const scale = 10n ** BigInt(decimals);
  const whole = units / scale;
  const frac = (units % scale).toString().padStart(decimals, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : whole.toString();
}

/** A Date as local YYYY-MM-DD (the date range the user picked). */
function toDateString(date) {
  if (!date) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** A plain decimal string (never exponent notation like 1e-7) for an API token amount. */
function plainDecimal(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return value;
  const fixed = value.toFixed(8);
  return fixed.includes('.') ? fixed.replace(/0+$/, '').replace(/\.$/, '') : fixed;
}

function percentOfPoints(points, totalPoints) {
  return totalPoints ? Number(((points / totalPoints) * 100).toFixed(6)) : null;
}

/**
 * @param {object} args
 * @param {object} args.apiResponse  the GetDistro response the distribution was built from
 * @param {object} args.prepared     prepareDistributionTransaction's result
 * @param {object} args.range        { startDate, endDate } as picked in the form
 * @param {object} args.wallet       { address, network }
 * @param {string} args.tokenCategory
 * @param {number} args.tokenDecimals
 * @param {object} [args.sent]       { txid, broadcastAt: Date } once broadcast; omitted for a draft
 */
export function buildDistributionReport({ apiResponse, prepared, range, wallet, tokenCategory, tokenDecimals, sent }) {
  const { totalPoints } = apiResponse;

  const sentRows = prepared.recipients.map(({ folder, address, tokenAmount }, index) => ({
    // Output 0 is the change back to the wallet; recipients follow in order.
    outputIndex: index + 1,
    address,
    apiAddress: folder.cashTokensAddress,
    status: 'sent',
    workUnitsGained: folder.workUnitsGained,
    pointsGained: folder.pointsGained,
    percentOfPoints: percentOfPoints(folder.pointsGained, totalPoints),
    apiAmount: plainDecimal(folder.amount),
    tokensSent: formatBaseUnits(tokenAmount, tokenDecimals),
    tokensSentBaseUnits: tokenAmount.toString(),
  }));

  const skippedRows = prepared.skipped.map(({ folder }) => ({
    outputIndex: null,
    address: folder.cashTokensAddress,
    apiAddress: folder.cashTokensAddress,
    status: 'skipped',
    workUnitsGained: folder.workUnitsGained,
    pointsGained: folder.pointsGained,
    percentOfPoints: percentOfPoints(folder.pointsGained, totalPoints),
    apiAmount: plainDecimal(folder.amount),
    tokensSent: '0',
    tokensSentBaseUnits: '0',
  }));

  return {
    status: sent ? 'sent' : 'draft',
    generatedAt: new Date().toISOString(),
    network: wallet.network,
    walletAddress: wallet.address,
    tokenCategory,
    tokenDecimals,
    dateRange: {
      startDate: toDateString(range.startDate),
      endDate: toDateString(range.endDate),
      apiStartDateTime: apiResponse.startDateTime ?? null,
      apiEndDateTime: apiResponse.endDateTime ?? null,
    },
    txid: sent?.txid ?? null,
    broadcastAt: sent?.broadcastAt ? sent.broadcastAt.toISOString() : null,
    totals: {
      apiRecipients: apiResponse.distroCount,
      recipientsSent: prepared.recipientCount,
      recipientsSkipped: prepared.skippedCount,
      totalWorkUnits: apiResponse.totalWorkUnits,
      totalPoints,
      apiTotalDistro: apiResponse.totalDistro,
      tokensDistributed: formatBaseUnits(prepared.distributedTokens, tokenDecimals),
      tokensDistributedBaseUnits: prepared.distributedTokens.toString(),
      feeSatoshis: prepared.fee.toString(),
      changeSatoshis: prepared.changeSatoshis.toString(),
    },
    recipients: [...sentRows, ...skippedRows],
    apiResponse,
  };
}

const CSV_COLUMNS = [
  'outputIndex',
  'address',
  'status',
  'workUnitsGained',
  'pointsGained',
  'percentOfPoints',
  'apiAmount',
  'tokensSent',
  'tokensSentBaseUnits',
];

function csvField(value) {
  if (value === null || value === undefined) return '';
  let text = String(value);
  // Keep spreadsheet apps from evaluating API-supplied text as a formula.
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text) && Number.isNaN(Number(text))) {
    text = `'${text}`;
  }
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** One row per recipient, preceded by `#` summary lines. */
export function distributionReportToCsv(report) {
  const { totals, dateRange } = report;
  const summary = [
    ['status', report.status],
    ['generatedAt', report.generatedAt],
    ['network', report.network],
    ['walletAddress', report.walletAddress],
    ['tokenCategory', report.tokenCategory],
    ['tokenDecimals', report.tokenDecimals],
    ['startDate', dateRange.startDate],
    ['endDate', dateRange.endDate],
    ['txid', report.txid ?? '(not broadcast)'],
    ['broadcastAt', report.broadcastAt ?? ''],
    ['recipientsSent', totals.recipientsSent],
    ['recipientsSkipped', totals.recipientsSkipped],
    ['totalWorkUnits', totals.totalWorkUnits],
    ['totalPoints', totals.totalPoints],
    ['tokensDistributed', totals.tokensDistributed],
    ['feeSatoshis', totals.feeSatoshis],
    ['changeSatoshis', totals.changeSatoshis],
  ].map(([key, value]) => `# ${key}: ${value}`);

  const header = CSV_COLUMNS.join(',');
  const rows = report.recipients.map((row) => CSV_COLUMNS.map((col) => csvField(row[col])).join(','));
  return [...summary, header, ...rows].join('\r\n') + '\r\n';
}

export function distributionReportToJson(report) {
  return JSON.stringify(report, (_key, value) => (typeof value === 'bigint' ? value.toString() : value), 2);
}

/** e.g. distribution-chipnet-2026-10-01_2026-11-01-1a2b3c4d.csv, or …-draft.csv before broadcast. */
export function distributionReportFileName(report, extension) {
  const suffix = report.txid ? report.txid.slice(0, 8) : 'draft';
  const { startDate, endDate } = report.dateRange;
  return `distribution-${report.network}-${startDate}_${endDate}-${suffix}.${extension}`;
}

/** Saves text as a file via a temporary object URL; no server round trip. */
export function downloadTextFile(fileName, text, mimeType) {
  const blob = new Blob([text], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
