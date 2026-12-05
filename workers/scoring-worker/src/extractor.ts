import { z } from "zod";
import { PermanentScoringError } from "./storage.js";

export interface ExtractedAnswerItem {
    questionNumber: number;
    questionCode?: string | undefined;
    rawAnswer: string | null;
}

export interface AnswerExtractionResult {
    extractorName: string;
    extractedAt: string;
    answers: ExtractedAnswerItem[];
}

export interface AnswerExtractorPort {
    extractAnswers(input: {
        answerSheetId: string;
        examId: string;
        rollNumber: string;
        storageKey: string;
        fileBuffer: Buffer;
    }): Promise<AnswerExtractionResult>;
}

export class MalformedScanError extends PermanentScoringError {
    constructor(message: string) {
        super(message);
        this.name = "MalformedScanError";
    }
}

const EmbeddedScanPayloadSchema = z.object({
    answers: z.array(
        z.object({
            questionNumber: z.number().int().positive(),
            questionCode: z.string().optional(),
            rawAnswer: z.string().nullable()
        })
    )
});

function unescapePdfLiteral(value: string): string {
    return value
        .replace(/\\n/g, "\n")
        .replace(/\\r/g, "\r")
        .replace(/\\t/g, "\t")
        .replace(/\\\(/g, "(")
        .replace(/\\\)/g, ")")
        .replace(/\\\\/g, "\\");
}

function extractBalancedPdfLiteralAfterMarker(rawPdf: string, marker: string): string | null {
    const markerIndex = rawPdf.indexOf(marker);
    if (markerIndex === -1) {
        return null;
    }

    const start = markerIndex + marker.length;
    let depth = 0;
    let result = "";
    let i = start;

    while (i < rawPdf.length) {
        const ch = rawPdf[i]!;
        if (ch === "\\") {
            const next = rawPdf[i + 1];
            if (next !== undefined) {
                result += ch + next;
                i += 2;
                continue;
            }
        }
        if (ch === "(") {
            depth += 1;
        } else if (ch === ")") {
            if (depth === 0) {
                break;
            }
            depth -= 1;
        }
        result += ch;
        i += 1;
    }

    return unescapePdfLiteral(result);
}

/**
 * Deterministic mock answer extractor for local development and tests.
 * Reads structured JSON embedded by Scanning Hub Simulator (or raw JSON scan files)
 * and throws MalformedScanError on unreadable/invalid scans.
 * Replace this implementation with a real OCR adapter for production scanned images.
 */
export class MockStructuredAnswerExtractor implements AnswerExtractorPort {
    async extractAnswers(input: {
        answerSheetId: string;
        examId: string;
        rollNumber: string;
        storageKey: string;
        fileBuffer: Buffer;
    }): Promise<AnswerExtractionResult> {
        if (!input.fileBuffer || input.fileBuffer.length === 0) {
            throw new MalformedScanError(`Scan buffer is empty for "${input.storageKey}"`);
        }

        const text = input.fileBuffer.toString("utf8");
        let candidateJson: string | null = null;

        if (text.trimStart().startsWith("{")) {
            candidateJson = text;
        } else {
            const latin = input.fileBuffer.toString("latin1");
            candidateJson = extractBalancedPdfLiteralAfterMarker(latin, "PARIKSHAHUB_SCAN_JSON:");
        }

        if (!candidateJson) {
            throw new MalformedScanError(
                `No structured mock answer payload found in scan "${input.storageKey}"`
            );
        }

        let parsedJson: unknown;
        try {
            parsedJson = JSON.parse(candidateJson);
        } catch (err) {
            throw new MalformedScanError(
                `Invalid JSON in scan "${input.storageKey}": ${err instanceof Error ? err.message : String(err)}`
            );
        }

        const validated = EmbeddedScanPayloadSchema.safeParse(parsedJson);
        if (!validated.success) {
            throw new MalformedScanError(
                `Scan payload schema mismatch in "${input.storageKey}": ${validated.error.message}`
            );
        }

        return {
            extractorName: "mock-structured-extractor",
            extractedAt: new Date().toISOString(),
            answers: validated.data.answers
        };
    }
}
