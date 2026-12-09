"use server";

import { safeAbsoluteHttpUrl, safeRelativePath } from "@/lib/safeRedirect";

import { revalidatePath } from "next/cache";
import { requireModule } from "@/lib/auth";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { sanitizeBlocks, type DocBlock } from "@/lib/documentBlocks";
import { renderBlocks, generateDocumentRow } from "@/lib/documentRender";
import { previewDocumentSend, sendDocumentForSignature, type DocumentSendRecipientInput } from "@/lib/sendForSignature";
import { loadEventContacts } from "@/lib/loadEventContacts";

function clean(v: FormDataEntryValue | null): string | null {
  const s = (v ?? "").toString().trim();
  return s === "" ? null : s;
}

/** Rebuild the ordered block list from the builder: manifest carries order/type,
    each text block's html arrives via its rich-text editor's hidden input. */
function blocksFromForm(formData: FormData): DocBlock[] {
  let manifest: unknown = [];
  try {
    manifest = JSON.parse((formData.get("block_manifest") ?? "[]").toString());
  } catch {
    manifest = [];
  }
  return sanitizeBlocks(manifest).map((b) => {
    if (b.type === "text") {
      const html = (formData.get(`block_html_${b.id}`) ?? "").toString();
      // Alternate copy when financials are hidden (Villa Toscana). Separate field so
      // large HTML is not only stuck inside the JSON manifest. When the alternate
      // editor is omitted (hide-block checked), keep whatever is already in options.
      const options = { ...(b.options ?? {}) };
      const altField = formData.get(`block_financials_hidden_html_${b.id}`);
      if (altField != null) {
        const altRaw = altField.toString();
        if (altRaw.trim()) options.financialsHiddenHtml = altRaw;
        else delete options.financialsHiddenHtml;
      }
      return Object.keys(options).length ? { ...b, html, options } : { ...b, html, options: undefined };
    }
    if (b.type === "section") {
      return {
        ...b,
        title: (formData.get(`block_title_${b.id}`) ?? "").toString(),
        html: (formData.get(`block_html_${b.id}`) ?? "").toString(),
      };
    }
    return b;
  });
}

/* ---------------- templates ---------------- */

export async function createTemplate(formData: FormData) {
  await requireModule("documents", "edit", { mode: "throw" });
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("document_templates")
    .insert({
      name: clean(formData.get("name")) ?? "New Document",
      doc_type: clean(formData.get("doc_type")) ?? "contract",
      blocks: [
        { id: crypto.randomUUID(), type: "event_details" },
        { id: crypto.randomUUID(), type: "text", html: "" },
        { id: crypto.randomUUID(), type: "fee_table" },
        { id: crypto.randomUUID(), type: "payment_schedule" },
        { id: crypto.randomUUID(), type: "signature" },
      ],
    })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  revalidatePath("/documents");
  redirect(`/documents/templates/${data.id}`);
}

export async function updateTemplate(id: string, formData: FormData) {
  await requireModule("documents", "edit", { mode: "throw" });
  const supabase = await createClient();
  const { error } = await supabase
    .from("document_templates")
    .update({
      name: clean(formData.get("name")) ?? "Untitled",
      doc_type: clean(formData.get("doc_type")) ?? "contract",
      header_kicker: clean(formData.get("header_kicker")),
      title_format: clean(formData.get("title_format")),
      pdf_filename: clean(formData.get("pdf_filename")),
      fresh_on_attach: formData.get("fresh_on_attach") === "on" || formData.get("fresh_on_attach") === "true",
      after_sign_url: (() => {
        const raw = clean(formData.get("after_sign_url"));
        if (!raw) return null;
        return safeRelativePath(raw) ?? safeAbsoluteHttpUrl(raw);
      })(),
      after_sign_helper_id: clean(formData.get("after_sign_helper_id")),
      blocks: blocksFromForm(formData),
      updated_at: new Date().toISOString(),
    })
    .eq("id", id);
  if (error) throw new Error(error.message);
  revalidatePath(`/documents/templates/${id}`);
  revalidatePath("/documents");
}

export async function duplicateTemplate(id: string) {
  await requireModule("documents", "edit", { mode: "throw" });
  const supabase = await createClient();
  const { data: t, error } = await supabase.from("document_templates").select("*").eq("id", id).single();
  if (error || !t) throw new Error(error?.message ?? "Template not found");
  const { data: copy, error: insError } = await supabase
    .from("document_templates")
    .insert({
      name: `${t.name} (copy)`,
      doc_type: t.doc_type,
      blocks: t.blocks,
      header_kicker: t.header_kicker ?? null,
      title_format: t.title_format ?? null,
      pdf_filename: t.pdf_filename ?? null,
      fresh_on_attach: t.fresh_on_attach ?? false,
      photo_release: t.photo_release ?? false,
    })
    .select("id")
    .single();
  if (insError) throw new Error(insError.message);
  revalidatePath("/documents");
  redirect(`/documents/templates/${copy.id}`);
}

export async function deleteTemplate(id: string) {
  await requireModule("documents", "edit", { mode: "throw" });
  const supabase = await createClient();
  const { error } = await supabase
    .from("document_templates")
    .update({ is_active: false })
    .eq("id", id);
  if (error) throw new Error(error.message);
  revalidatePath("/documents");
}

/* ---------------- generated documents ---------------- */

export async function generateDocument(formData: FormData) {
  await requireModule("documents", "edit", { mode: "throw" });
  const templateId = clean(formData.get("template_id"));
  const eventId = clean(formData.get("event_id"));
  if (!templateId || !eventId) return;

  const supabase = await createClient();
  const doc = await generateDocumentRow(supabase, templateId, eventId);
  if (!doc) throw new Error("Could not render document for this event");
  revalidatePath("/documents");
  revalidatePath(`/events/${eventId}`);
  redirect(`/documents/${doc.id}`);
}

export async function updateDocumentBlocks(id: string, formData: FormData) {
  await requireModule("documents", "edit", { mode: "throw" });
  const supabase = await createClient();
  // one-off edits: text blocks editable; smart blocks keep their frozen html
  const { data: doc } = await supabase.from("documents").select("blocks, signed_at").eq("id", id).single();
  if (!doc) throw new Error("Document not found");
  if (doc.signed_at) throw new Error("Signed documents are locked.");

  const existing = new Map(sanitizeBlocks(doc.blocks).map((b) => [b.id, b]));
  const next = blocksFromForm(formData).map((b) =>
    b.type === "text" ? b : { ...b, html: existing.get(b.id)?.html ?? b.html }
  );

  const { error } = await supabase
    .from("documents")
    .update({ blocks: next, updated_at: new Date().toISOString() })
    .eq("id", id);
  if (error) throw new Error(error.message);
  revalidatePath(`/documents/${id}`);
  revalidatePath("/documents");
}

export async function regenerateDocument(id: string) {
  await requireModule("documents", "edit", { mode: "throw" });
  const supabase = await createClient();
  const { data: doc } = await supabase
    .from("documents")
    .select("event_id, template_id, signed_at")
    .eq("id", id)
    .single();
  if (!doc) throw new Error("Document not found");
  if (doc.signed_at) throw new Error("Signed documents are locked.");
  const { data: template } = await supabase
    .from("document_templates")
    .select("blocks")
    .eq("id", doc.template_id)
    .single();
  if (!template) throw new Error("Original template no longer exists");

  const rendered = await renderBlocks(supabase, doc.event_id, sanitizeBlocks(template.blocks));
  if (!rendered) throw new Error("Could not render document");
  const { error } = await supabase
    .from("documents")
    .update({ blocks: rendered, updated_at: new Date().toISOString() })
    .eq("id", id);
  if (error) throw new Error(error.message);
  revalidatePath(`/documents/${id}`);
}

export async function setDocumentStatus(id: string, status: string) {
  await requireModule("documents", "edit", { mode: "throw" });
  const supabase = await createClient();
  const { error } = await supabase
    .from("documents")
    .update({ status, updated_at: new Date().toISOString() })
    .eq("id", id);
  if (error) throw new Error(error.message);
  revalidatePath(`/documents/${id}`);
  revalidatePath("/documents");
}

/** Event contacts for the send-for-signature recipient picker. */
export async function getDocumentSendContacts(documentId: string) {
  await requireModule("documents", "edit", { mode: "throw" });
  const supabase = await createClient();
  const { data: doc } = await supabase.from("documents").select("event_id").eq("id", documentId).maybeSingle();
  if (!doc?.event_id) return [];
  return loadEventContacts(supabase, doc.event_id);
}

export async function previewSendForSignature(documentId: string, clientIds?: string[]) {
  await requireModule("documents", "edit", { mode: "throw" });
  const supabase = await createClient();
  const input: DocumentSendRecipientInput | undefined =
    clientIds && clientIds.length > 0 ? { clientIds } : undefined;
  return previewDocumentSend(supabase, documentId, input);
}

/** Emails the chosen contacts their signing link and marks the document as sent.
    Recipient selection changes who gets the email; the signer of record is still
    whoever opens /sign/[token] and signs. */
export async function sendForSignature(id: string, clientIds?: string[]) {
  await requireModule("documents", "edit", { mode: "throw" });
  const { assertNotImpersonating } = await import("@/lib/impersonationServer");
  await assertNotImpersonating();
  const supabase = await createClient();
  const input: DocumentSendRecipientInput | undefined =
    clientIds && clientIds.length > 0 ? { clientIds } : undefined;
  const sent = await sendDocumentForSignature(supabase, id, input);
  revalidatePath(`/documents/${id}`);
  if (sent.eventId) revalidatePath(`/events/${sent.eventId}`);
  revalidatePath("/documents");
  return sent;
}

export async function setDocumentVisibility(id: string, eventId: string, visible: boolean) {
  await requireModule("documents", "edit", { mode: "throw" });
  const supabase = await createClient();
  const { error } = await supabase
    .from("documents")
    .update({ visible_to_client: visible, updated_at: new Date().toISOString() })
    .eq("id", id);
  if (error) throw new Error(error.message);
  revalidatePath(`/events/${eventId}`);
  revalidatePath(`/documents/${id}`);
}

export async function deleteDocument(id: string) {
  await requireModule("documents", "edit", { mode: "throw" });
  const supabase = await createClient();
  const { data: doc } = await supabase.from("documents").select("signed_at").eq("id", id).single();
  if (doc?.signed_at) throw new Error("Signed documents can't be deleted — void them instead.");
  const { error } = await supabase.from("documents").delete().eq("id", id);
  if (error) throw new Error(error.message);
  revalidatePath("/documents");
  redirect("/documents");
}
