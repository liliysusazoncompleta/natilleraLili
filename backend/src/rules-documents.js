import { Document, HeadingLevel, Packer, Paragraph, TextRun } from "docx";
import PDFDocument from "pdfkit";

function documentLines(text) {
  return String(text || "").replace(/\r\n/g, "\n").split("\n");
}

function formattedDate(value) {
  if (!value) return "Sin fecha de publicación";
  return new Intl.DateTimeFormat("es-CO", {
    dateStyle: "long",
    timeZone: "America/Bogota"
  }).format(new Date(value));
}

export async function createRulesPdf({ title, description, content, year, publishedAt }) {
  const body = content?.trim() || description?.trim() || "";
  const document = new PDFDocument({ size: "LETTER", margins: { top: 56, bottom: 56, left: 60, right: 60 }, info: {
    Title: `${title} ${year}`,
    Subject: "Reglamento anual",
    Author: "La Natillera de Lili"
  } });
  const chunks = [];
  const result = new Promise((resolve, reject) => {
    document.on("data", (chunk) => chunks.push(chunk));
    document.on("end", () => resolve(Buffer.concat(chunks)));
    document.on("error", reject);
  });

  document.font("Helvetica-Bold").fontSize(18).text(`${title} · ${year}`, { align: "center" });
  document.moveDown(0.5);
  document.font("Helvetica").fontSize(10).fillColor("#444444")
    .text(`Publicado: ${formattedDate(publishedAt)}`, { align: "center" });
  document.moveDown(1.5);
  if (description?.trim() && description.trim() !== body) {
    document.fillColor("#111111").font("Helvetica-Bold").fontSize(12).text("Descripción general");
    document.moveDown(0.35);
    document.font("Helvetica").fontSize(11).text(description.trim(), { align: "justify", lineGap: 3 });
    document.moveDown(1);
  }
  document.fillColor("#111111").font("Helvetica-Bold").fontSize(14).text("Reglas");
  document.moveDown(0.6);
  document.font("Helvetica").fontSize(11);
  for (const line of documentLines(body)) {
    if (line.trim()) document.text(line, { align: "left", lineGap: 3 });
    else document.moveDown(0.65);
  }
  document.end();
  return result;
}

export async function createRulesWord({ title, description, content, year, publishedAt }) {
  const body = content?.trim() || description?.trim() || "";
  const paragraphs = [
    new Paragraph({
      text: `${title} · ${year}`,
      heading: HeadingLevel.TITLE,
      alignment: "center",
      spacing: { after: 240 }
    }),
    new Paragraph({
      children: [new TextRun({ text: `Publicado: ${formattedDate(publishedAt)}`, italics: true })],
      alignment: "center",
      spacing: { after: 360 }
    })
  ];
  if (description?.trim() && description.trim() !== body) {
    paragraphs.push(
      new Paragraph({ text: "Descripción general", heading: HeadingLevel.HEADING_1 }),
      ...documentLines(description.trim()).map((line) => new Paragraph({ text: line }))
    );
  }
  paragraphs.push(new Paragraph({ text: "Reglas", heading: HeadingLevel.HEADING_1 }));
  paragraphs.push(...documentLines(body).map((line) => new Paragraph({ text: line })));

  return Packer.toBuffer(new Document({
    creator: "La Natillera de Lili",
    title: `${title} ${year}`,
    subject: "Reglamento anual",
    sections: [{ properties: {}, children: paragraphs }]
  }));
}
