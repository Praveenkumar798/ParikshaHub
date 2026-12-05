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
