import { createHash } from "node:crypto";
import PDFDocument from "pdfkit";

export interface SimulatedScanAnswer {
    questionNumber: number;
    questionCode?: string | undefined;
    rawAnswer: string | null;
}

export interface GeneratedScanPdf {
    buffer: Buffer;
    sha256: string;
    sizeBytes: number;
}

/**
 * Generates a simulated answer-sheet scan PDF for local development and testing.
 * Structured answer data is embedded in the PDF Subject/Keywords metadata so
 * mock extractors can deterministically read answers without claiming real OCR.
 */
export async function generateSimulatedScanPdf(input: {
    scanId: string;
    answerSheetId: string;
    examId: string;
    rollNumber: string;
    answers: SimulatedScanAnswer[];
}): Promise<GeneratedScanPdf> {
    const structuredPayload = JSON.stringify({
        scanId: input.scanId,
        answerSheetId: input.answerSheetId,
        examId: input.examId,
        rollNumber: input.rollNumber,
        answers: input.answers
    });

    const doc = new PDFDocument({
        size: "A4",
        margin: 50,
        compress: false,
        info: {
            Title: `AnswerSheetScan-${input.rollNumber}`,
            Author: "ParikshaHub Scanning Hub Simulator",
            Subject: `PARIKSHAHUB_SCAN_JSON:${structuredPayload}`
        }
    });

    const chunks: Buffer[] = [];
    const bufferPromise = new Promise<Buffer>((resolve, reject) => {
        doc.on("data", (chunk: Buffer) => chunks.push(chunk));
        doc.on("end", () => resolve(Buffer.concat(chunks)));
        doc.on("error", reject);
    });

    doc.font("Helvetica-Bold").fontSize(16).text("PARIKSHAHUB SIMULATED ANSWER SHEET SCAN");
    doc.moveDown(0.5);
    doc.font("Helvetica")
        .fontSize(11)
        .text(`Scan ID: ${input.scanId}`)
        .text(`Answer Sheet ID: ${input.answerSheetId}`)
        .text(`Exam ID: ${input.examId}`)
        .text(`Roll Number: ${input.rollNumber}`);
    doc.moveDown(1);
    doc.font("Helvetica-Bold").fontSize(12).text("Recorded Bubble Responses:");
    doc.font("Helvetica").fontSize(10);
    for (const item of input.answers) {
        doc.text(`Q${item.questionNumber}: ${item.rawAnswer ?? "[UNATTEMPTED]"}`);
    }

    doc.end();

    const buffer = await bufferPromise;
    const sha256 = createHash("sha256").update(buffer).digest("hex");
    return {
        buffer,
        sha256,
        sizeBytes: buffer.length
    };
}
