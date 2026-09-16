import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { collections } from "@/lib/db";
import { ObjectId } from "mongodb";
import { compileResumeTemplate, buildResumeTemplateData } from "@/lib/handlebars";
import type { ResumeTemplateData, ResumeData } from "@/types";

function wrapInDocument(html: string): string {
  const noMarginStyle =
    "<style>html,body{margin:0!important;padding:0!important;background:#fff!important;-webkit-print-color-adjust:exact;print-color-adjust:exact;font-variant-ligatures:none!important;font-feature-settings:\"liga\" 0,\"clig\" 0,\"dlig\" 0,\"hlig\" 0!important;-webkit-hyphens:none!important;hyphens:none!important;}</style>";
  if (html.includes("</head>")) {
    return html.replace("</head>", `${noMarginStyle}</head>`);
  }
  if (html.trimStart().startsWith("<!DOCTYPE") || html.trimStart().startsWith("<html")) {
    if (html.includes("</head>")) {
      return html.replace("</head>", `${noMarginStyle}</head>`);
    }
  }
  return `<!DOCTYPE html><html><head><meta charset="utf-8">${noMarginStyle}</head><body>${html}</body></html>`;
}

export async function POST(request: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const body = await request.json();
    const { resume, templateId: templateIdParam, filename } = body as {
      resume?: ResumeData;
      templateId?: string;
      filename?: string;
    };
    if (!resume || typeof resume !== "object") {
      return NextResponse.json({ error: "Resume object is required" }, { status: 400 });
    }
    if (!templateIdParam || !ObjectId.isValid(templateIdParam)) {
      return NextResponse.json({ error: "Valid templateId is required" }, { status: 400 });
    }

    const db = await getDb();
    const user = await db.collection(collections.users).findOne({
      email: session.user.email,
    });
    if (!user) return NextResponse.json({ error: "User not found" }, { status: 404 });

    const userAdmin = (user as { isAdmin?: boolean }).isAdmin;
    const userTemplateIds = ((user as { accessibleTemplates?: ObjectId[] }).accessibleTemplates ?? []) as ObjectId[];
    const requestedId = new ObjectId(templateIdParam);
    // Allow any authenticated user to export with any template when they have no
    // assigned list (needed for caller interview resume PDF). Otherwise enforce ACL.
    if (
      !userAdmin &&
      userTemplateIds.length > 0 &&
      !userTemplateIds.some((tid) => tid.toString() === requestedId.toString())
    ) {
      return NextResponse.json({ error: "Forbidden: template not accessible" }, { status: 403 });
    }

    const templateDoc = await db.collection(collections.templates).findOne({ _id: requestedId });
    if (!templateDoc || !(templateDoc as { template?: string }).template) {
      return NextResponse.json({ error: "Template not found" }, { status: 404 });
    }

    const templateString = (templateDoc as unknown as { template: string }).template;
    const templateData: ResumeTemplateData = resume;
    const data = buildResumeTemplateData(templateData);
    const htmlContent = compileResumeTemplate(templateString, data);
    const fullHtml = wrapInDocument(htmlContent);

    const puppeteer = await import("puppeteer");
    const browser = await puppeteer.default.launch({
      headless: true,
      args: ["--no-sandbox", "--disable-setuid-sandbox"],
    });
    try {
      const page = await browser.newPage();
      await page.setContent(fullHtml, { waitUntil: "load" });
      const pdfBuffer = await page.pdf({
        format: "Letter",
        printBackground: true,
        preferCSSPageSize: true,
        margin: { top: "0.45in", right: "0.5in", bottom: "0.45in", left: "0.5in" },
      });
      const baseName = typeof filename === "string" && filename.trim()
        ? filename.trim().replace(/\.pdf$/i, "")
        : "resume";
      const safeName = `${baseName.replace(/[^a-zA-Z0-9-_]/g, "-")}.pdf`;

      return new NextResponse(new Blob([new Uint8Array(pdfBuffer)], { type: "application/pdf" }), {
        status: 200,
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": `attachment; filename="${safeName}"`,
        },
      });
    } finally {
      await browser.close();
    }
  } catch (e) {
    console.error("Export resume PDF failed:", e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "PDF generation failed" },
      { status: 500 }
    );
  }
}
