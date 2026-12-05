export interface NormalizationRules {
    version: string;
    trim: boolean;
    caseMode: "UPPER" | "LOWER" | "EXACT";
    collapseWhitespace: boolean;
    emptyTokens: string[];
    aliases?: Record<string, string>;
}

export const DEFAULT_NORMALIZATION_RULES_V1: NormalizationRules = {
    version: "v1",
    trim: true,
    caseMode: "UPPER",
    collapseWhitespace: true,
    emptyTokens: ["", "-", "NA", "N/A", "BLANK", "NONE", "UNATTEMPTED"]
};

export function normalizeAnswer(
    raw: string | null | undefined,
    rules: NormalizationRules = DEFAULT_NORMALIZATION_RULES_V1
): string | null {
    if (raw === null || raw === undefined) {
        return null;
    }

    let value = String(raw);
    if (rules.trim) {
        value = value.trim();
    }
    if (rules.collapseWhitespace) {
        value = value.replace(/\s+/g, " ");
    }

    if (rules.caseMode === "UPPER") {
        value = value.toUpperCase();
    } else if (rules.caseMode === "LOWER") {
        value = value.toLowerCase();
    }

    const emptySet = new Set(rules.emptyTokens.map((token) => token.trim().toUpperCase()));
    if (emptySet.has(value.trim().toUpperCase())) {
        return null;
    }

    if (rules.aliases) {
        const aliasTarget = rules.aliases[value] ?? rules.aliases[value.toUpperCase()];
        if (aliasTarget !== undefined) {
            return normalizeAnswer(aliasTarget, { ...rules, aliases: {} });
        }
    }

    return value;
}

export interface NormalisationInputScore {
    id: string;
    shiftNumber: number;
    netScore: number;
}

export interface NormalisedScoreEntry {
    id: string;
    shiftNumber: number;
    rawNetScore: number;
    normalisedScore: number;
    shiftMean: number;
    shiftStdDev: number;
    overallMean: number;
    overallStdDev: number;
}

function roundTo2(value: number): number {
    return Math.round((value + Number.EPSILON) * 100) / 100;
}

function computeMeanAndStdDev(values: number[]): { mean: number; stdDev: number } {
    if (values.length === 0) {
        return { mean: 0, stdDev: 0 };
    }
    const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
    const variance = values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length;
    return { mean, stdDev: Math.sqrt(variance) };
}

/**
 * Exact assessment normalisation formula:
 * normalised = round2(((raw - shiftMean) / shiftStdDev) * overallStdDev + overallMean)
 */
export function computeShiftNormalisation(scores: NormalisationInputScore[]): NormalisedScoreEntry[] {
    if (scores.length === 0) {
        return [];
    }

    const overall = computeMeanAndStdDev(scores.map((s) => s.netScore));
    const byShift = new Map<number, number[]>();
    for (const entry of scores) {
        const list = byShift.get(entry.shiftNumber) ?? [];
        list.push(entry.netScore);
        byShift.set(entry.shiftNumber, list);
    }

    const shiftStats = new Map<number, { mean: number; stdDev: number }>();
    for (const [shift, vals] of byShift.entries()) {
        shiftStats.set(shift, computeMeanAndStdDev(vals));
    }

    return scores.map((entry) => {
        const stats = shiftStats.get(entry.shiftNumber)!;
        const rawNormalised =
            stats.stdDev === 0
                ? overall.mean
                : ((entry.netScore - stats.mean) / stats.stdDev) * overall.stdDev + overall.mean;

        return {
            id: entry.id,
            shiftNumber: entry.shiftNumber,
            rawNetScore: entry.netScore,
            normalisedScore: roundTo2(rawNormalised),
            shiftMean: roundTo2(stats.mean),
            shiftStdDev: roundTo2(stats.stdDev),
            overallMean: roundTo2(overall.mean),
            overallStdDev: roundTo2(overall.stdDev)
        };
    });
}
