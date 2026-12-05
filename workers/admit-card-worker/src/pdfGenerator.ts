import { createHash } from "node:crypto";
import PDFDocument from "pdfkit";

export interface AdmitCardPdfInput {
    admitCardNumber: string;
    candidateName: string;
    applicationId: string;
    examCode: string;
    examTitle: string;
    scheduledDate: Date;
    shiftLabel: string;
    rollNumber: string;
    seatNumber: number;
    centreCode: string;
    centreName: string;
    centreCity: string;
    centreAddress?: string | null;
    issuedAt: Date;
}

export interface GeneratedPdfResult {
    buffer: Buffer;
    sha256: string;
    sizeBytes: number;
}

export async function generateAdmitCardPdf(input: AdmitCardPdfInput): Promise<GeneratedPdfResult> {
    const doc = new PDFDocument({
        size: "A4",
        margin: 50,
        compress: false,
        info: {
            Title: `ParikshaHub Admit Card - ${input.rollNumber}`,
            Author: "ParikshaHub Examination Authority",
            Subject: `${input.examCode} - ${input.examTitle}`
        }
    });

    const chunks: Buffer[] = [];
    const bufferPromise = new Promise<Buffer>((resolve, reject) => {
        doc.on("data", (chunk: Buffer) => chunks.push(chunk));
        doc.on("end", () => resolve(Buffer.concat(chunks)));
        doc.on("error", reject);
    });

    // Header Banner
    doc.rect(50, 45, 495, 58).fill("#1e3a5f");
    doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(18).text("PARIKSHAHUB EXAMINATION BOARD", 65, 58);
    doc.font("Helvetica").fontSize(11).text("OFFICIAL E-ADMIT CARD", 65, 80);

    // Admit Card Number & Roll Number Highlight Box
    doc.fillColor("#111827");
    doc.rect(50, 118, 495, 54).stroke("#cbd5e1");
    doc.font("Helvetica-Bold").fontSize(10).text("ADMIT CARD NUMBER", 65, 128);
    doc.font("Helvetica-Bold").fontSize(13).text(input.admitCardNumber, 65, 144);
    doc.font("Helvetica-Bold").fontSize(10).text("ROLL NUMBER", 330, 128);
    doc.font("Helvetica-Bold").fontSize(13).text(input.rollNumber, 330, 144);

    // Examination Details
    let y = 192;
    doc.font("Helvetica-Bold").fontSize(12).fillColor("#1e3a5f").text("EXAMINATION DETAILS", 50, y);
    y += 18;
    doc.moveTo(50, y).lineTo(545, y).stroke("#cbd5e1");
    y += 12;

    const writeField = (label: string, value: string): void => {
        doc.font("Helvetica-Bold").fontSize(10).fillColor("#374151").text(`${label}:`, 55, y, { width: 150 });
        doc.font("Helvetica").fontSize(10).fillColor("#111827").text(value, 210, y, { width: 330 });
        y += 22;
    };

    writeField("Exam Title", input.examTitle);
    writeField("Exam Code", input.examCode);
    writeField("Exam Date & Time", input.scheduledDate.toISOString());
    writeField("Shift", input.shiftLabel);

    y += 10;
    doc.font("Helvetica-Bold").fontSize(12).fillColor("#1e3a5f").text("CANDIDATE & APPLICATION DETAILS", 50, y);
    y += 18;
    doc.moveTo(50, y).lineTo(545, y).stroke("#cbd5e1");
    y += 12;

    writeField("Candidate Name", input.candidateName);
    writeField("Application Reference", input.applicationId);
    writeField("Seat Number", String(input.seatNumber));

    y += 10;
    doc.font("Helvetica-Bold").fontSize(12).fillColor("#1e3a5f").text("EXAMINATION CENTRE", 50, y);
    y += 18;
    doc.moveTo(50, y).lineTo(545, y).stroke("#cbd5e1");
    y += 12;

    const fullAddress = [input.centreAddress, input.centreCity].filter(Boolean).join(", ");
    writeField("Centre Name", `${input.centreName} (${input.centreCode})`);
    writeField("Centre Address", fullAddress || input.centreCity);

    y += 18;
    doc.rect(50, y, 495, 72).fillAndStroke("#f8fafc", "#cbd5e1");
    doc.fillColor("#1e3a5f").font("Helvetica-Bold").fontSize(10).text("INSTRUCTIONS TO CANDIDATE", 62, y + 10);
    doc.fillColor("#334155")
        .font("Helvetica")
        .fontSize(9)
        .text(
            "1. Carry a printed copy of this Admit Card along with a valid government-issued photo ID.\n" +
                "2. Report to the examination centre at least 45 minutes before the scheduled shift.\n" +
                "3. Electronic devices are strictly prohibited inside the examination hall.",
            62,
            y + 26,
            { width: 470 }
        );

    doc.fillColor("#64748b")
        .font("Helvetica")
        .fontSize(8)
        .text(`Generated at: ${input.issuedAt.toISOString()}`, 50, 760);

    doc.end();

    const buffer = await bufferPromise;
    const sha256 = createHash("sha256").update(buffer).digest("hex");
    return {
        buffer,
        sha256,
        sizeBytes: buffer.length
    };
}
