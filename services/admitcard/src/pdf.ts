import PDFDocument from "pdfkit";
import QRCode from "qrcode";

export interface CardContent {
  name: string;
  candidateId: string;
  centreName: string;
  centreAddress: string;
  shiftId: string;
  shiftDate: string;
  reportingTime: string;
  seatNo: number;
  seatType: string;
  cardVersion: number;
  verifyUrl: string;
  photo: Buffer;
}

function field(doc: PDFKit.PDFDocument, label: string, value: string, y: number): void {
  doc.font("Helvetica").fontSize(9).fillColor("#555555").text(label, 50, y);
  doc.font("Helvetica-Bold").fontSize(13).fillColor("#000000").text(value, 50, y + 12, { width: 330 });
}

/** One page A4 admit card. Throws if the photo is not a PNG or JPEG pdfkit can read. */
export async function buildCardPdf(content: CardContent): Promise<Buffer> {
  const qr = await QRCode.toBuffer(content.verifyUrl, { type: "png", margin: 1, width: 220, errorCorrectionLevel: "M" });
  const doc = new PDFDocument({ size: "A4", margin: 50, info: { Title: "Admit card", Author: "ParikshaHub" } });
  const chunks: Buffer[] = [];
  doc.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  doc.font("Helvetica-Bold").fontSize(20).text("ADMIT CARD", 50, 50);
  doc.font("Helvetica").fontSize(10).fillColor("#555555").text(`Version ${content.cardVersion}`, 50, 76);
  doc.image(content.photo, 420, 50, { fit: [120, 150] });
  field(doc, "Candidate", content.name, 110);
  field(doc, "Candidate ID", content.candidateId, 160);
  field(doc, "Exam centre", content.centreName, 210);
  field(doc, "Centre address", content.centreAddress, 260);
  field(doc, "Date and shift", `${content.shiftDate}, shift ${content.shiftId}`, 310);
  field(doc, "Reporting time", content.reportingTime, 360);
  field(doc, "Seat number", `${content.seatNo} (${content.seatType})`, 410);
  doc.image(qr, 50, 480, { fit: [150, 150] });
  doc.font("Helvetica").fontSize(9).fillColor("#555555").text("Scan to check that this card is current.", 210, 540, { width: 300 });
  doc.end();
  return done;
}
