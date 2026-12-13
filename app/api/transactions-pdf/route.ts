import { NextResponse } from "next/server";
import { jsPDF } from "jspdf";
import { getLoggedInUser } from "@/lib/actions/user.actions";
import { getAccounts, getAccount } from "@/lib/actions/bank.actions";

// Builds the bank statement PDF in Node with jsPDF. (The old version launched
// a headless Chrome, which Vercel functions don't have, so the link failed.)

export const dynamic = "force-dynamic";

// jsPDF's built-in fonts only cover Latin-1: drop accents and odd spaces.
function pdfText(value: unknown): string {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[  ]/g, " ")
    .replace(/[^\x20-\x7e]/g, "");
}

function fcfa(amount: number) {
  return `${Math.round(amount).toLocaleString("fr-FR")} FCFA`;
}

function formatDate(value: string | Date) {
  return new Date(value).toLocaleString("en-GB", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Africa/Douala",
  });
}

function formatCategory(category: string | undefined) {
  if (!category) return "N/A";
  return category
    .replace(/_/g, " ")
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

type StatementTransaction = { name: string; amount: number; date: string; paymentChannel?: string; category?: string; type?: string };

export async function GET() {
  try {
    const user = await getLoggedInUser();
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const accountsRes = await getAccounts({ userId: user.$id });
    if (!accountsRes) {
      return NextResponse.json({ error: "Could not load your accounts." }, { status: 500 });
    }

    const details = await Promise.all(
      accountsRes.data.map((acc: Account) => getAccount({ appwriteItemId: acc.appwriteItemId }))
    );

    const doc = new jsPDF({ unit: "pt", format: "a4" });
    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();
    const margin = 40;
    const columns = [
      { title: "Transaction", x: margin, width: 150 },
      { title: "Amount", x: margin + 155, width: 90 },
      { title: "Date", x: margin + 250, width: 110 },
      { title: "Channel", x: margin + 365, width: 60 },
      { title: "Category", x: margin + 430, width: pageWidth - margin * 2 - 430 },
    ];
    let y = margin;

    const ensureSpace = (needed: number) => {
      if (y + needed > pageHeight - margin) {
        doc.addPage();
        y = margin;
      }
    };

    const tableHeader = () => {
      doc.setFillColor(59, 130, 246);
      doc.rect(margin, y, pageWidth - margin * 2, 18, "F");
      doc.setTextColor(255, 255, 255);
      doc.setFont("helvetica", "bold");
      doc.setFontSize(9);
      for (const c of columns) doc.text(c.title, c.x + 4, y + 12);
      doc.setTextColor(0, 0, 0);
      doc.setFont("helvetica", "normal");
      y += 18;
    };

    doc.setFont("helvetica", "bold");
    doc.setFontSize(16);
    doc.text("Bank statement", margin, y + 10);
    y += 30;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(10);
    const customerName = `${user.firstName || ""} ${user.lastName || ""}`.trim() || "N/A";
    doc.text(pdfText(`Customer: ${customerName}`), margin, y);
    y += 14;
    doc.text(pdfText(`Downloaded on: ${formatDate(new Date())}`), margin, y);
    y += 24;

    if (details.filter(Boolean).length === 0) {
      doc.text("You have no accounts yet.", margin, y);
    }

    for (const acc of details) {
      if (!acc) continue;
      ensureSpace(90);
      doc.setFillColor(30, 64, 175);
      doc.roundedRect(margin, y, pageWidth - margin * 2, 46, 6, 6, "F");
      doc.setTextColor(255, 255, 255);
      doc.setFont("helvetica", "bold");
      doc.setFontSize(12);
      doc.text(pdfText(acc.data.name), margin + 12, y + 18);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(10);
      const mask = acc.data.mask ? `  |  ending ${acc.data.mask}` : "";
      doc.text(pdfText(`Balance: ${fcfa(Number(acc.data.currentBalance))}${mask}`), margin + 12, y + 35);
      doc.setTextColor(0, 0, 0);
      y += 56;

      tableHeader();
      const transactions: StatementTransaction[] = acc.transactions ?? [];
      if (transactions.length === 0) {
        doc.setFontSize(9);
        doc.text("No transactions yet.", margin + 4, y + 13);
        y += 20;
      }
      for (const tx of transactions) {
        if (y + 18 > pageHeight - margin) {
          doc.addPage();
          y = margin;
          tableHeader();
        }
        doc.setFontSize(9);
        const sign = tx.type === "debit" ? "-" : "";
        const cells = [
          pdfText(tx.name),
          pdfText(`${sign}${fcfa(Number(tx.amount))}`),
          pdfText(formatDate(tx.date)),
          pdfText(tx.paymentChannel || "N/A"),
          pdfText(formatCategory(tx.category)),
        ];
        columns.forEach((c, i) => {
          const text = doc.splitTextToSize(cells[i], c.width - 6)[0] ?? "";
          doc.text(text, c.x + 4, y + 12);
        });
        doc.setDrawColor(221, 221, 221);
        doc.line(margin, y + 18, pageWidth - margin, y + 18);
        y += 18;
      }
      y += 24;
    }

    const pdf = doc.output("arraybuffer");
    return new Response(pdf, {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": 'attachment; filename="Bank-Statement.pdf"',
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("Statement PDF failed:", error);
    return NextResponse.json({ error: "Could not build the statement. Please try again." }, { status: 500 });
  }
}
